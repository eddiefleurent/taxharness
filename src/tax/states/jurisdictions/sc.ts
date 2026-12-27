import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateReturnLine } from "../../core/state-types.js";
import { buildCalculatedStateResult, federalTreasuryIncomeCents, positiveNetLongTermGainCents, taxableAfter } from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { prorateCentsByIncome } from "../ostc-income-share.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { governmentRetirementWarnings } from "./nc-sc-retirement.js";
import {
  scAgeDeductionsCents,
  scDependentCareCreditCents,
  scDependentDeductionsCents,
  scEarnedIncomeCreditCents,
  scFederalDeductionAdjustments,
  scTwoWageEarnerCreditCents,
} from "./sc-deductions.js";
import { incomeAdjustedDeductionCents, scIncomeTaxCents } from "./sc-rate-schedule.js";
import { scScheduleNrApportionment } from "./sc-schedule-nr.js";

const FORM_NAME = "South Carolina SC1040";
const SC_OSTC_PERCENT_SCALE = 10_000n;

const nonzero = (rows: readonly (readonly [string, string, number])[]): StateReturnLine[] =>
  rows.filter(([, , amountCents]) => amountCents !== 0).map(([line, label, amountCents]) => ({ line, label, amountCents }));

function scReviewWarnings(input: TaxReturnInput, federal: StateFederalContext): EngineWarning[] {
  const hasProperty = (federal.scheduleEOrdinaryIncomeCents ?? 0) !== 0 || (input.scheduleEProperties?.length ?? 0) > 0;
  const nonresident = input.partYearStates?.some((entry) => entry.state === "SC" && entry.residency === "nonresident") ?? false;
  return [
    ...governmentRetirementWarnings(input),
    ...(hasProperty && !nonresident && input.scOtherAdditionsCents === 0 && input.scOtherSubtractionsCents === 0
      ? [
          {
            code: "SC_OUT_OF_STATE_PROPERTY_REVIEW" as const,
            message:
              "South Carolina does not tax a resident's rental, real estate or business income from outside the state, and does not allow a loss from it. If any of this income is from outside South Carolina, enter the net income in scOtherSubtractionsCents (SC1040 line h) or the net loss in scOtherAdditionsCents (line b).",
          },
        ]
      : []),
    ...((federal.bonusDepreciationCents ?? 0) > 0 && input.scOtherAdditionsCents === 0
      ? [
          {
            code: "SC_BONUS_DEPRECIATION_ADDBACK_REVIEW" as const,
            message:
              "South Carolina does not allow federal bonus depreciation. Refigure depreciation without it and enter the difference in scOtherAdditionsCents (SC1040 line e), then subtract the extra regular depreciation in later years with scOtherSubtractionsCents.",
          },
        ]
      : []),
  ];
}

function residentIncome(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const { taxYear, filingStatus } = input;
  const muni = stateMuniInterestSummary(input, "SC", math);
  const additionsCents = sumSafeCents([muni.outOfStateMuniInterestCents, math.line(input.scOtherAdditionsCents)]);
  if (taxYear === 2026) {
    const grossCents = sumSafeCents([federal.agiCents, additionsCents]);
    const deductionCents = incomeAdjustedDeductionCents(grossCents, filingStatus);
    return {
      muni,
      grossCents,
      proratedDeductionCents: deductionCents,
      scDeductionCents: deductionCents,
      startLines: [{ line: "1", label: "Federal AGI", amountCents: federal.agiCents }],
    };
  }
  const { stateTaxCents, allowedCents } = scFederalDeductionAdjustments(input, federal, math);
  const incomeCents = sumSafeCents([federal.agiCents, -allowedCents]);
  const negativeIncomeCents = Math.min(
    0,
    sumSafeCents([federal.agiCents, -federal.deductionCents, -federal.qbiDeductionCents, -(federal.obbbTotalDeductionCents ?? 0)]),
  );
  const otherFederalCents = sumSafeCents([incomeCents, -federal.taxableIncomeCents, -negativeIncomeCents, -stateTaxCents]);
  return {
    muni,
    grossCents: sumSafeCents([incomeCents, additionsCents]),
    proratedDeductionCents: allowedCents,
    scDeductionCents: 0,
    startLines: [
      { line: "1", label: "Federal taxable income", amountCents: federal.taxableIncomeCents },
      ...nonzero([
        ["a", "State tax addback", stateTaxCents],
        ["e", "Federal deductions South Carolina has not adopted", otherFederalCents],
        ["r", "Negative federal taxable income", negativeIncomeCents],
      ]),
    ],
  };
}

export const SC_STATE_MODULE: StateModule<"SC"> = {
  code: "SC",
  calculate: (input, federal, math) => {
    const { taxYear } = input;
    const { muni, grossCents, proratedDeductionCents, scDeductionCents, startLines } = residentIncome(input, federal, math);
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const refundCents = math.line(federal.taxableStateTaxRefundCents ?? 0);
    const socialSecurityCents = federal.socialSecurityTaxableCents ?? 0;
    const gainDeductionCents = math.applyRationalRate(positiveNetLongTermGainCents(federal), 44n, 100n);
    const ptetExclusionCents = ptetExclusionForStateCents(input, "SC", math);
    const otherSubtractionsCents = math.line(input.scOtherSubtractionsCents);
    const { exemptionCents, under6Cents } = scDependentDeductionsCents(input);
    const { militaryCents, retirementCents, age65Cents } = scAgeDeductionsCents(input, federal, math);
    const subtractionsCents = sumSafeCents([
      treasuryCents,
      refundCents,
      socialSecurityCents,
      gainDeductionCents,
      ptetExclusionCents,
      otherSubtractionsCents,
      exemptionCents,
      under6Cents,
      militaryCents,
      retirementCents,
      age65Cents,
    ]);
    const taxableIncomeCents = taxableAfter(grossCents, sumSafeCents([subtractionsCents, scDeductionCents]));
    const taxBeforeCreditsCents = scIncomeTaxCents(taxableIncomeCents, taxYear);
    const twoWageCents = scTwoWageEarnerCreditCents(input, federal, math);
    const dependentCareCents = scDependentCareCreditCents(input, federal, math);
    const eitcCents = scEarnedIncomeCreditCents(taxYear, federal, math);
    const creditsCents = Math.min(taxBeforeCreditsCents, sumSafeCents([twoWageCents, dependentCareCents, eitcCents]));
    const taxCents = sumSafeCents([taxBeforeCreditsCents, -creditsCents]);
    const warnings = [...muni.muniInterestWarnings, ...scReviewWarnings(input, federal)];
    const resident = buildCalculatedStateResult(input, math, {
      code: "SC",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: [
        ...startLines,
        ...nonzero([
          ["MUNI-ADD", "South Carolina taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents],
          ["OTHER-ADD", "Other South Carolina additions", math.line(input.scOtherAdditionsCents)],
          ["PTET-EXCL", "South Carolina PTET pass-through income exclusion", ptetExclusionCents],
          ["f", "State tax refund included in federal income", refundCents],
        ]),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        { line: "2b", label: "South Carolina net capital gain deduction (44%)", amountCents: gainDeductionCents },
        ...nonzero([
          ["SS", "Social Security taxed on the federal return", socialSecurityCents],
          ["p-4", "Military retirement deduction", militaryCents],
          ["OTHER-SUB", "Other South Carolina subtractions", otherSubtractionsCents],
        ]),
        {
          line: "2c",
          label: "South Carolina dependent exemption, retirement deduction, and age-65 deduction",
          amountCents: sumSafeCents([exemptionCents, under6Cents, retirementCents, age65Cents]),
        },
        ...(taxYear === 2026 ? [{ line: "SCIAD", label: "South Carolina income adjusted deduction", amountCents: scDeductionCents }] : []),
        { line: "3", label: "South Carolina taxable income", amountCents: taxableIncomeCents },
        ...(creditsCents > 0
          ? nonzero([
              ["TAX", "South Carolina tax before credits", taxBeforeCreditsCents],
              ["CR-CARE", "Child and dependent care credit", dependentCareCents],
              ["CR-WAGE", "Two wage earner credit", twoWageCents],
              ["CR-EITC", "South Carolina earned income tax credit", eitcCents],
            ])
          : []),
        { line: "4", label: "South Carolina income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
    const totalIncomeCents = federal.totalIncomeCents ?? federal.agiCents;
    const ostcIncomeBaseCents = Math.max(
      0,
      sumSafeCents([totalIncomeCents, muni.outOfStateMuniInterestCents, math.line(input.scOtherAdditionsCents), -subtractionsCents]),
    );
    return {
      ...resident,
      ostcIncomeBaseCents,
      otherStateIncomeTaxCents: (incomeCents) =>
        prorateCentsByIncome(math.line(taxBeforeCreditsCents), incomeCents, ostcIncomeBaseCents, math, SC_OSTC_PERCENT_SCALE),
      apportionment: scScheduleNrApportionment(input, federal, math, {
        muniCents: muni.outOfStateMuniInterestCents,
        proratedDeductionCents,
        excludedIncomeCents: sumSafeCents([treasuryCents, refundCents, socialSecurityCents]),
        ptetExclusionCents,
      }),
    };
  },
};
