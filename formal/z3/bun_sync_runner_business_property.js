import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateScheduleF, calculateScheduleJ } from "../../src/tax/farm-schedule.ts";
import {
  applyIrc280fPassengerAutoCap,
  applyIrc280fVehiclePreRules,
  bonusAcquisitionDateWarning,
  bonusFortyPercentElectionWarnings,
  classifyVehicleCategory,
  expandCostSegregationAssets,
  parsePlacedDate,
  resolveBonusDepreciationRate,
} from "../../src/tax/form-4562-vehicles-costseg.ts";
import { calculateForm4684, calculateForm4684Income } from "../../src/tax/form-4684.ts";
import {
  calculateSimplifiedForm8829,
  FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS,
  FORM_8829_SIMPLIFIED_MAX_SQFT,
  FORM_8829_SIMPLIFIED_RATE_CENTS,
} from "../../src/tax/form-8829.ts";
import {
  applyCappedIndependentIdcPreference,
  calculateOilGasBreaks,
  capIndependentProducerIdcPreferenceCents,
  updateOilGasWarnings,
} from "../../src/tax/oil-gas-breaks.ts";
import {
  oilGasDeferralAmtPreferenceCents,
  reconcilePassiveOilGasAmt,
  resolveFederalIncomeAndDeductions,
} from "../../src/tax/oil-gas-fixed-point.ts";
import { run as macrsSection179 } from "./macrs_section179_sync.js";

function usdCents(message) {
  return [...message.matchAll(/(-?)\$([\d,]+)\.(\d\d)/g)].map(([, sign, d, c]) => Number(`${sign}${d.replaceAll(",", "")}${c}`));
}

const messageYears = (message) => [...message.matchAll(/\b(20\d\d)\b/g)].map(([year]) => Number(year));

function evalCasualty(c) {
  const params = taxParamsFor(c.taxYear, "single");
  const math = makeLineMath(c.mode);
  const project = (evaluation) =>
    evaluation
      ? {
          result: evaluation.result,
          warnings: evaluation.warnings.map((w) => ({ code: w.code, cents: usdCents(w.message), years: messageYears(w.message) })),
        }
      : null;
  return {
    preAgi: project(calculateForm4684Income(c.input ?? undefined, params, math, c.offsets ?? undefined)),
    final: project(calculateForm4684(c.input ?? undefined, c.agi, params, math, c.offsets ?? undefined)),
  };
}

function evalHomeOffice(c) {
  const params = taxParamsFor(2025, c.joint ? "mfj" : "single");
  const result = calculateSimplifiedForm8829(c.input ?? undefined, c.defaultOwner, c.primaryProfit, c.spouseProfit, params, makeLineMath(c.mode));
  return {
    rateCents: FORM_8829_SIMPLIFIED_RATE_CENTS,
    maxSquareFeet: FORM_8829_SIMPLIFIED_MAX_SQFT,
    maxDeductionCents: FORM_8829_SIMPLIFIED_MAX_DEDUCTION_CENTS,
    result: result ?? null,
  };
}

const project = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key] ?? null]));

const ASSET_KEYS = [
  "activity",
  "businessUsePercent",
  "placedInServiceYear",
  "vehicleCategory",
  "description",
  "costBasisCents",
  "recoveryPeriodYears",
  "convention",
  "method",
  "bonusEligible",
  "section179ElectedCents",
  "priorDepreciationCents",
  "priorExpensingCents",
  "priorYearSection179CarryforwardCents",
  "costSegregation",
];

const WARNING_LABEL = /^(?:Cost segregation (?:for|applied to) (.*?) \(\$|Vehicle "(.*?)" has)/;

function vehicleWarning(w) {
  const label = WARNING_LABEL.exec(w.message);
  const recoveryYear = /recovery year (\d+) of/.exec(w.message)?.[1];
  return {
    code: w.code,
    cents: usdCents(w.message),
    ...(label ? { label: label[1] ?? label[2] } : {}),
    ...(recoveryYear !== undefined ? { recoveryYear: Number(recoveryYear) } : {}),
  };
}

function evalExpansion(c) {
  const { expanded, warnings } = expandCostSegregationAssets(c.assets, makeLineMath(c.mode));
  return {
    expanded: expanded.map((row) => ({
      asset: project(row.asset, ASSET_KEYS),
      ...project(row, ["exactDepreciableBasisCents", "costSegComponent"]),
    })),
    warnings: warnings.map(vehicleWarning),
  };
}

function evalPreRules(c) {
  const warnings = [];
  const params = taxParamsFor(c.taxYear, "single");
  const result = applyIrc280fVehiclePreRules(c.asset, c.category, c.eligible, c.method, params, warnings);
  return { ...result, warnings: warnings.map(vehicleWarning) };
}

function evalAutoCap(c) {
  const warnings = [];
  const result = applyIrc280fPassengerAutoCap(
    c.category,
    c.placedYear,
    c.taxYear,
    c.businessUsePercent,
    c.bonusNow,
    c.section179,
    c.bonus,
    c.macrs,
    taxParamsFor(c.paramsYear, "single"),
    makeLineMath(c.mode),
    warnings,
  );
  return {
    ...project(result, ["section179TentativeAssetCents", "bonusCents", "macrsCents", "capAppliedCents"]),
    warnings: warnings.map(vehicleWarning),
  };
}

const VEHICLE_KINDS = {
  classify: (c) => classifyVehicleCategory(c.asset),
  expand: evalExpansion,
  preRules: evalPreRules,
  autoCap: evalAutoCap,
  bonus: (c) => ({
    ...resolveBonusDepreciationRate(c.asset, c.taxYear),
    warningLabel: bonusAcquisitionDateWarning(c.asset).message.split(" has no acquisitionDate")[0],
  }),
  placed: (c) => parsePlacedDate(c.asset, c.fallbackYear),
  election: (c) => bonusFortyPercentElectionWarnings(c.claims).map((w) => w.code),
};

function projectFarm(evaluation) {
  if (!evaluation) return null;
  return { result: evaluation.result, warnings: evaluation.warnings.map((w) => ({ code: w.code, cents: usdCents(w.message) })) };
}

function evalFarm(c) {
  const math = makeLineMath(c.mode);
  if (c.kind === "scheduleF") return projectFarm(calculateScheduleF(c.input ?? undefined, c.joint, math));
  const params = { ...taxParamsFor(c.paramsYear, c.status), taxYear: c.taxYear };
  const average = (regularTaxCents) =>
    calculateScheduleJ(c.input ?? undefined, c.taxable, regularTaxCents, params, c.mode, math, c.gains ?? undefined);
  if (c.regularOverAveraged === undefined) return projectFarm(average(c.regular));
  return projectFarm(average(average(0).result.line23ScheduleJTaxCents + c.regularOverAveraged));
}

const oilGasWarning = (w) => ({
  code: w.code,
  cents: usdCents(w.message),
  nonpassive: w.message.includes("qualifies for the IRC 469(c)(3) nonpassive"),
  limited: w.message.includes("limited-liability working interest"),
});

const staleWarnings = (codes) => codes.map((code) => ({ code, message: "stale" }));

function runOilGasBreaks(c) {
  const evaluation = calculateOilGasBreaks(c.input ?? undefined, c.extras, c.taxableBase, makeLineMath(c.mode));
  return evaluation ? { result: evaluation.result, warnings: evaluation.warnings.map(oilGasWarning) } : null;
}

const OIL_GAS_KINDS = {
  breaks: runOilGasBreaks,
  exception: (c) => capIndependentProducerIdcPreferenceCents(c.amti, c.excess ?? undefined, makeLineMath(c.mode)),
  warnings: (c) => {
    const warnings = staleWarnings(c.codes);
    updateOilGasWarnings({ ...runOilGasBreaks(c.breaks).result, ...c.overrides }, warnings);
    return warnings.map(oilGasWarning);
  },
  capped: (c) => {
    const warnings = staleWarnings(c.codes);
    const evaluation = runOilGasBreaks(c.breaks);
    const current = evaluation ? { ...evaluation.result, ...c.overrides } : undefined;
    return { result: applyCappedIndependentIdcPreference(current, c.capped, warnings) ?? null, warnings: warnings.map(oilGasWarning) };
  },
};

function oilGasReturnInput(c) {
  return TaxReturnInputSchema.parse({
    taxYear: c.taxYear,
    filingStatus: "single",
    roundingMode: c.mode,
    state: "none",
    w2s: [{ id: "w1", employer: "Synthetic", owner: "primary", box1WagesCents: c.wages, box2FedWithheldCents: 0 }],
    ...(c.contractorWages > 0 && { form8919: { employers: [{ reasonCode: "G", totalWagesCents: c.contractorWages }] } }),
    ...(c.benefits > 0 && { ssa1099s: [{ box5NetBenefitsCents: c.benefits }] }),
    ...(c.reitDividends > 0 && {
      form1099Divs: [
        { id: "d1", payer: "Synthetic", box1aOrdinaryDividendsCents: c.reitDividends, section199aDividendsCents: c.reitDividends },
      ],
    }),
    ...(c.passiveIncome.length > 0 && {
      passiveActivities: c.passiveIncome.map((cents, index) => ({
        name: `Partnership ${index}`,
        activityKind: "k1_partnership",
        currentIncomeOrLossCents: cents,
        priorSuspendedLossCents: 0,
        activeRentalParticipation: false,
      })),
    }),
    ...(c.royalties.length > 0 && {
      scheduleEProperties: c.royalties.map(({ name, cents }) => ({ name, propertyType: "6", royaltiesReceivedCents: cents })),
    }),
    ...(c.businesses.length > 0 && { scheduleCBusinesses: c.businesses }),
    ...((c.properties.length > 0 || c.override !== null) && {
      oilGasBreaks: { properties: c.properties, ...(c.override !== null && { taxableIncomeBeforeDepletionOverrideCents: c.override }) },
    }),
  });
}

function reconcileWithReversedActivities({ sources, adj }) {
  const form8582 = adj.form8582 && { ...adj.form8582, activities: adj.form8582.activities.toReversed() };
  return reconcilePassiveOilGasAmt(sources, { ...adj, form8582 }, []);
}

function resolveOilGasReturn(c) {
  const expansion = c.charity > 0 ? { unmergedCharitableCashCents: c.charity } : undefined;
  const pass = resolveFederalIncomeAndDeductions(
    oilGasReturnInput(c),
    taxParamsFor(c.taxYear, "single"),
    makeLineMath(c.mode),
    undefined,
    expansion,
  );
  const oilGas = pass.sources.oilGasBreaks;
  const warnings = oilGas ? staleWarnings(["OIL_GAS_IDC_WORKING_INTEREST", "OIL_GAS_PERCENTAGE_DEPLETION"]) : [];
  const reconciled = reconcilePassiveOilGasAmt(pass.sources, pass.adj, warnings);
  return {
    wagesCents: pass.wagesCents,
    agiCents: pass.adj.agiCents,
    scheduleECents: pass.adj.scheduleEOrdinaryIncomeCents,
    taxableBeforeQbiCents: pass.taxableBeforeQbiCents,
    taxableIncomeBeforeFloorCents: pass.taxableIncomeBeforeFloorCents,
    oilGas: oilGas ?? null,
    reconciled: reconciled ?? null,
    reorderedMatches: JSON.stringify(reconcileWithReversedActivities(pass)) === JSON.stringify(reconciled),
    warnings: warnings.map(oilGasWarning),
    deferralCents: oilGasDeferralAmtPreferenceCents(reconciled),
  };
}

const ROW_STEP_BUDGET = 5_000_000;

function underStepBudget(evaluate) {
  const native = Number.isSafeInteger;
  let steps = 0;
  Number.isSafeInteger = (value) => {
    steps += 1;
    if (steps > ROW_STEP_BUDGET) throw new RangeError("replay row exceeded its step budget without converging");
    return native(value);
  };
  try {
    return evaluate();
  } finally {
    Number.isSafeInteger = native;
  }
}

const EVALUATORS = {
  oilGasIncomeLimit: (c) =>
    c.kind === "deferral" ? oilGasDeferralAmtPreferenceCents(c.breaks ?? undefined) : underStepBudget(() => resolveOilGasReturn(c)),
  oilGasProperties: (c) => underStepBudget(() => OIL_GAS_KINDS[c.kind](c)),
  farmSchedule: evalFarm,
  vehicleCostSegregation: (c) => VEHICLE_KINDS[c.kind](c),
  macrsSection179,
  casualtyLoss: evalCasualty,
  homeOffice: evalHomeOffice,
};

export function runBusinessPropertySync(extraForms) {
  return Object.fromEntries(Object.entries(EVALUATORS).map(([key, evaluate]) => [key, (extraForms[key] ?? []).map(evaluate)]));
}
