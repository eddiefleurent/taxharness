import { transferDeferredCredits } from "../../src/tax/carryover-credits.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { FORM_2210_QUARTERLY_RATE_BPS } from "../../src/tax/core/schedule-h-form-2210-params.ts";
import { Form5695InputSchema } from "../../src/tax/core/schemas-individual-breaks.ts";
import { calculateForm5695PartI, calculateForm5695PartII, combineForm5695 } from "../../src/tax/form-5695.ts";
import { calculateScheduleH } from "../../src/tax/schedule-h.ts";
import { run as dependentCareFacts } from "./dependent_care_sync.js";
import { run as foreignCreditInputs } from "./foreign_credit_inputs_sync.js";
import { run as foreignIncomeReturn } from "./foreign_income_return_sync.js";
import { run as foreignTaxVintages } from "./foreign_tax_vintages_sync.js";
import { run as statementBoxes } from "./statement_boxes_sync.js";

function evalHouseholdEstimateParams(c) {
  if (c.kind === "rate") return { annualRateBps: FORM_2210_QUARTERLY_RATE_BPS[c.year][c.quarter] };
  const result = calculateScheduleH(
    { cashWagesCents: c.wages, socialSecurityMedicareWithheldCents: 0, federalIncomeTaxWithheldCents: 0 },
    taxParamsFor(c.year),
    makeLineMath(c.mode),
  );
  return {
    thresholdCents: result.thresholdCents,
    exempt: result.socialSecurityMedicareExempt,
    medicareTaxableCents: result.socialSecurityMedicareExempt ? 0 : result.medicareTaxableWagesCents,
  };
}

function carryoverFederal(c) {
  const { mortgage, office, adoption } = c;
  const [two, one, current] = mortgage?.byAge ?? [0, 0, 0];
  return {
    ...(c.investmentInterest !== undefined && { form4952: { carryforwardOutCents: c.investmentInterest } }),
    ...((mortgage || office || adoption || c.cleanEnergy !== undefined) && {
      individualBreaks: {
        ...(mortgage &&
          !mortgage.noCredit && {
            form8396: {
              carryforwardOutCents: two + one + current,
              carryforwardOutFromTwoYearsAgoCents: two,
              carryforwardOutFromOneYearAgoCents: one,
              carryforwardOutFromCurrentYearCents: current,
            },
          }),
        ...(adoption && {
          adoptionCredit: {
            carryforwardsOut: adoption.map(([originYear, fromPriorJointReturn, amountCents]) => ({ originYear, fromPriorJointReturn, amountCents })),
          },
        }),
        ...(office &&
          !office.noResult && {
            form8829: {
              method: office.regular ? "regular" : "simplified",
              operatingCarryoverOutCents: office.computed?.[0] ?? undefined,
              depreciationCarryoverOutCents: office.computed?.[1] ?? undefined,
            },
          }),
        ...(c.cleanEnergy !== undefined && { form5695: { carryforwardToNextYearCents: c.cleanEnergy } }),
      },
    }),
    ...(c.housing && {
      form2555: { people: c.housing.people.map(([owner, housingDeductionCarryforwardOutCents]) => ({ owner, housingDeductionCarryforwardOutCents })) },
    }),
    ...(c.depletion && {
      oilGasBreaks: {
        properties: c.depletion.map((item, index) => ({
          id: item.id,
          propertyName: `Property ${index}`,
          isWorkingInterest: item.working,
          nonpassiveWorkingInterest: item.nonpassive,
          isIndependentProducer: item.independent,
          depletionCarryforwardOutCents: item.amount,
        })),
      },
    }),
  };
}

function carryoverInput(c) {
  const { mortgage, office } = c;
  return {
    taxYear: c.year,
    ...(mortgage && !mortgage.noInput && { form8396: { certificateCreditRatePercent: mortgage.rate, ownershipSharePercent: mortgage.share } }),
    ...(office &&
      !office.noInput && {
        homeOffice: {
          squareFeet: office.squareFeet,
          totalHomeSquareFeet: office.total,
          owner: office.owner,
          priorYearOperatingCarryoverCents: office.prior?.[0] ?? undefined,
          priorYearDepreciationCarryoverCents: office.prior?.[1] ?? undefined,
        },
      }),
    ...(c.housing?.sources && { foreignEarnedIncome: c.housing.sources.map(([owner, qualifyingTest]) => ({ owner, qualifyingTest })) }),
  };
}

function evalCarryoverCredits(c) {
  const seed = {};
  const entries = [];
  const warnings = new Set();
  transferDeferredCredits(carryoverInput(c), carryoverFederal(c), seed, entries, warnings);
  const warned = (prefix) => [...warnings].some((message) => message.startsWith(prefix));
  return {
    entries,
    seed,
    seedFields: Object.keys(seed).sort(),
    officeWarning: warned("Home office carryovers"),
    housingWarning: warned("Enter next year's Form 2555"),
    depletionWarning: warned("Depletion carryovers"),
  };
}

const REPEALED_PART_II = "FORM_5695_PART_II_REPEALED_2026";
const UNITEMIZED_DOORS = "FORM_5695_EXTERIOR_DOORS_UNITEMIZED";
const messageOf = (warnings, code) => warnings.find((w) => w.code === code)?.message;

function batteryNotice(message) {
  if (message === undefined) return 0;
  return message.includes("at least 3 kWh") ? 1 : 2;
}

function carryforwardMessageCents(message) {
  if (message === undefined) return -1;
  const [, dollars, cents] = /\$([\d,]+)\.(\d\d)/.exec(message);
  return Number(`${dollars.replaceAll(",", "")}${cents}`);
}

function evalForm5695(c) {
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(c.year);
  const input = Form5695InputSchema.parse({
    ...c.input,
    ...(c.capacityE10 !== undefined && { fuelCellCapacityKw: c.capacityE10 / 1e10 }),
  });
  const first = calculateForm5695PartI(input, params, c.limitI, math);
  const second = calculateForm5695PartII(input, params, c.limitII, math);
  const { fuelCellCapacityKw, ...partI } = first.result;
  const combined = combineForm5695(c.omit === 1 ? undefined : first.result, c.omit === 2 ? undefined : second.result);
  const doorMessage = messageOf(second.warnings, UNITEMIZED_DOORS);
  const codes = new Set(second.warnings.map((w) => w.code));
  return {
    partI: {
      ...partI,
      fuelCellHalfKwUnits: fuelCellCapacityKw * 2,
      batteryNotice: batteryNotice(messageOf(first.warnings, "FORM_5695_BATTERY_STORAGE_INELIGIBLE")),
      repealNotice: messageOf(first.warnings, "FORM_5695_PART_I_REPEALED_2026") !== undefined,
      carryforwardNoticeCents: carryforwardMessageCents(messageOf(first.warnings, "FORM_5695_PART_I_CARRYFORWARD")),
    },
    partII: {
      ...second.result,
      splitDoorNotice: Number(/across (\d+) doors \(/.exec(doorMessage ?? "")?.[1] ?? 0),
      singleDoorNotice: doorMessage?.includes("single-door limit") ?? false,
      panelNotice: codes.has("FORM_5695_ELECTRICAL_PANEL_INELIGIBLE_2022"),
      auditNotice: codes.has("FORM_5695_HOME_ENERGY_AUDIT_INELIGIBLE_2022"),
      repealNotice: messageOf(second.warnings, REPEALED_PART_II)?.includes("was repealed for property") ?? false,
      inactiveNotice: codes.has("FORM_5695_PART_II_INACTIVE_YEAR"),
    },
    combined: combined
      ? {
          partICreditCents: combined.partICreditCents,
          partIICreditCents: combined.partIICreditCents,
          totalCreditCents: combined.totalCreditCents,
          carryforwardToNextYearCents: combined.carryforwardToNextYearCents,
          keepsParts: combined.partI === first.result && combined.partII === second.result,
        }
      : null,
  };
}

const EVALUATORS = {
  form5695Credits: evalForm5695,
  householdEstimateParams: evalHouseholdEstimateParams,
  carryoverCredits: evalCarryoverCredits,
  foreignCreditInputs,
  foreignIncomeReturn,
  foreignTaxVintages,
  dependentCareFacts,
  statementBoxes,
};

export function runCreditCarryoverSync(extraForms) {
  return Object.fromEntries(Object.entries(EVALUATORS).map(([key, evaluate]) => [key, (extraForms[key] ?? []).map(evaluate)]));
}
