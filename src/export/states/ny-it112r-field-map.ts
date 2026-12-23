import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { ApportionedStateReturn, OtherStateTaxCreditItem, StateReturnResult } from "../../tax/states/client.js";
import { retirementLines } from "../federal/f1040-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { formatRatio4, otherStateCreditCentsOf, productMatchesRatio4, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import type { StateReconciliationDescriptor } from "./state-pdf-plan.js";

export const NY_IT112R_FIELDS = {
  wagesA: "1a dollarsR",
  wagesB: "1b dollarsR",
  interestA: "2a dollarsR",
  dividendsA: "3a dollarsR",
  stateRefundA: "4a dollarsR",
  businessA: "6a dollarsR",
  capitalGainA: "7a dollarsR",
  otherGainsA: "8a dollarsR",
  iraA: "9a dollarsR",
  pensionsA: "10a dollarsR",
  scheduleEA: "11a dollarsR",
  farmA: "12a dollarsR",
  unemploymentA: "13a dollarsR",
  socialSecurityA: "14a dollarsR",
  otherIncomeA: "15a dollarsR",
  totalIncomeA: "16a dollarsR",
  totalIncomeB: "16b dollarsR",
  adjustmentsA: "17a dollarsR",
  federalAgiA: "18a dollarsR",
  federalAgiB: "18b dollarsR",
  nyAdjustmentsA: "19a dollarsR",
  nyAgiA: "20a dollarsR",
  nyAgiB: "20b dollarsR",
  line22A: "22a dollarsR",
  line22B: "22b dollarsR",
  otherStateAbbrev: "line 23R",
  taxPaidTaxpayer: "24a dollarsR",
  taxPaidPtet: "24b dollarsR",
  taxPaidTotal: "24 dollarsR",
  nyTaxPayable: "25 dollarsR",
  ratio: "26R left",
  nyTaxOnOverlap: "27 dollarsR",
  creditThisForm: "28 dollarsR",
  additionalCredits: "29 dollarsR",
  totalCreditBeforeCap: "30 dollarsR",
  taxDueBeforeCredits: "31 dollarsR",
  priorCredits: "32 dollarsR",
  taxAfterPriorCredits: "33 dollarsR",
  allowableCredit: "34 dollarsR",
  otherWithholdingAndEst: "35 dollarsR",
  otherOverpayment: "36 dollarsR",
  otherBalanceDue: "37 dollarsR",
} as const;

interface NyIt112rAmounts {
  items: readonly OtherStateTaxCreditItem[];
  primary: OtherStateTaxCreditItem | undefined;
  nyAgiCents: number;
  doubleTaxedCents: number;
  otherStateWagesMatch: boolean;
  otherStateAbbrev: string;
  taxPaidTaxpayerCents: number;
  taxPaidPtetCents: number;
  taxPaidTotalCents: number;
  taxDueBeforeCreditsCents: number;
  priorCreditsCents: number;
  taxAfterPriorCreditsCents: number;
  nyTaxPayableCents: number;
  ratioText: string;
  nyTaxOnOverlapCents: number;
  creditThisFormCents: number;
  additionalCreditsCents: number;
  totalCreditBeforeCapCents: number;
  allowableCreditCents: number;
  otherReturnPresent: boolean;
  otherWithholdingAndEstCents: number;
  otherOverpaymentCents: number;
  otherBalanceDueCents: number;
}

function hasOtherStateTaxCredits(s: StateReturnResult): s is ApportionedStateReturn {
  return "otherStateTaxCredits" in s && Array.isArray(s.otherStateTaxCredits);
}

function computeNyIt112rAmounts(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
): NyIt112rAmounts {
  const items = hasOtherStateTaxCredits(s) ? s.otherStateTaxCredits : [];
  const primary = items[0];
  const ostcCents = otherStateCreditCentsOf(s);
  const isPartYearOrNr = residency !== undefined && residency.residency !== "full_year";
  const nyAgiCents = isPartYearOrNr
    ? (stateLineCents(s, "31") ?? result.federal.agiCents)
    : (stateLineCents(s, "33") ?? result.federal.agiCents);
  const doubleTaxedCents =
    primary?.doubleTaxedIncomeCents !== undefined
      ? Math.max(0, primary.doubleTaxedIncomeCents)
      : primary
        ? Math.round(Math.max(0, nyAgiCents) * Math.min(1, Math.max(0, primary.overlapRatio)))
        : 0;
  const otherStateAbbrev = primary?.otherState ?? "";
  const otherStateW2WagesCents = otherStateAbbrev
    ? sumSafeCents(
        (input.w2s ?? []).filter((w2) => w2.state === otherStateAbbrev).map((w2) => w2.box16StateWagesCents ?? w2.box1WagesCents),
      )
    : 0;
  const otherStateWagesMatch = doubleTaxedCents > 0 && otherStateW2WagesCents === doubleTaxedCents;
  const taxPaidPtetCents = primary?.entityLevelPtetPaidCents ?? 0;
  const taxPaidTotalCents = primary
    ? (primary.actualOtherStateTaxPaidCents ??
      (primary.reverseCredit ? primary.residentTaxOnOverlapCents : primary.nonresidentTaxPaidOnOverlapCents))
    : ostcCents;
  const taxPaidTaxpayerCents = sumSafeCents([taxPaidTotalCents, -taxPaidPtetCents]);
  const taxDueBeforeCreditsCents = stateLineCents(s, isPartYearOrNr ? "46" : "39") ?? sumSafeCents([s.totalTaxCents, ostcCents]);
  const priorCreditsCents = isPartYearOrNr ? 0 : (stateLineCents(s, "40") ?? 0);
  const taxAfterPriorCreditsCents = Math.max(0, sumSafeCents([taxDueBeforeCreditsCents, -priorCreditsCents]));
  const nyTaxPayableCents = isPartYearOrNr ? (stateLineCents(s, "44") ?? taxAfterPriorCreditsCents) : taxAfterPriorCreditsCents;
  const ratio = nyAgiCents > 0 ? doubleTaxedCents / nyAgiCents : 0;
  const ratioText = formatRatio4(ratio, true);
  const cappedTaxOnOverlapCents = primary
    ? primary.reverseCredit
      ? primary.nonresidentTaxPaidOnOverlapCents
      : primary.residentTaxOnOverlapCents
    : ostcCents;
  const nyTaxOnOverlapCents = ratio > 1 ? Math.round(nyTaxPayableCents * Number(ratioText)) : cappedTaxOnOverlapCents;
  const creditThisFormCents = !primary ? ostcCents : ratio > 1 ? Math.min(taxPaidTotalCents, nyTaxOnOverlapCents) : primary.creditCents;
  const additionalCreditsCents = items.length > 1 ? sumSafeCents(items.slice(1).map((item) => item.creditCents)) : 0;
  const totalCreditBeforeCapCents = sumSafeCents([creditThisFormCents, additionalCreditsCents]);
  const allowableCreditCents = ostcCents;
  const otherReturn = primary ? result.stateReturns?.find((entry) => entry.code === primary.otherState) : undefined;
  const otherWithholdingAndEstCents = otherReturn ? sumSafeCents([otherReturn.withholdingCents, otherReturn.estimatedPaymentsCents]) : 0;

  return {
    items,
    primary,
    nyAgiCents,
    doubleTaxedCents,
    otherStateWagesMatch,
    otherStateAbbrev,
    taxPaidTaxpayerCents,
    taxPaidPtetCents,
    taxPaidTotalCents,
    taxDueBeforeCreditsCents,
    priorCreditsCents,
    taxAfterPriorCreditsCents,
    nyTaxPayableCents,
    ratioText,
    nyTaxOnOverlapCents,
    creditThisFormCents,
    additionalCreditsCents,
    totalCreditBeforeCapCents,
    allowableCreditCents,
    otherReturnPresent: otherReturn !== undefined,
    otherWithholdingAndEstCents,
    otherOverpaymentCents: otherReturn?.refundCents ?? 0,
    otherBalanceDueCents: otherReturn?.amountOwedCents ?? 0,
  };
}

export function mapNyIt112rFields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  result: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = NY_IT112R_FIELDS;
  const a = computeNyIt112rAmounts(input, s, result, residency);
  const f = result.federal;
  const w = wholeDollarDigits;
  const text: Record<string, string> = {
    [F.totalIncomeA]: w(f.totalIncomeCents),
    [F.federalAgiA]: w(f.agiCents),
    [F.nyAgiA]: w(a.nyAgiCents),
    [F.line22A]: w(a.nyAgiCents),
    [F.federalAgiB]: w(a.doubleTaxedCents),
    [F.nyAgiB]: w(a.doubleTaxedCents),
    [F.line22B]: w(a.doubleTaxedCents),
    [F.otherStateAbbrev]: a.otherStateAbbrev,
    [F.taxPaidTaxpayer]: w(a.taxPaidTaxpayerCents),
    [F.taxPaidTotal]: w(a.taxPaidTotalCents),
    [F.nyTaxPayable]: w(a.nyTaxPayableCents),
    [F.ratio]: a.ratioText,
    [F.nyTaxOnOverlap]: w(a.nyTaxOnOverlapCents),
    [F.creditThisForm]: w(a.creditThisFormCents),
    [F.totalCreditBeforeCap]: w(a.totalCreditBeforeCapCents),
    [F.taxDueBeforeCredits]: w(a.taxDueBeforeCreditsCents),
    [F.taxAfterPriorCredits]: w(a.taxAfterPriorCreditsCents),
    [F.allowableCredit]: w(a.allowableCreditCents),
  };

  const { iraTaxableCents, pensionTaxableCents } = retirementLines(parseExportInput(input), f);
  const incomeLines: ReadonlyArray<readonly [string, number | undefined]> = [
    [F.wagesA, f.wagesCents],
    [F.interestA, f.taxableInterestCents],
    [F.dividendsA, f.ordinaryDividendsCents],
    [F.stateRefundA, f.taxableStateTaxRefundCents],
    [F.businessA, f.scheduleCNetProfitCents],
    [F.capitalGainA, f.scheduleD.allowableCapitalGainLossCents],
    [F.otherGainsA, f.form4797OrdinaryLossCents],
    [F.iraA, iraTaxableCents],
    [F.pensionsA, pensionTaxableCents],
    [F.scheduleEA, f.scheduleEOrdinaryIncomeCents],
    [F.farmA, f.scheduleF?.line34NetFarmProfitCents],
    [F.unemploymentA, f.unemploymentCompensationCents],
    [F.socialSecurityA, f.socialSecurityTaxableCents],
    [F.otherIncomeA, sumSafeCents([f.otherIncomeCents, -(f.unemploymentCompensationCents ?? 0), -(f.taxableStateTaxRefundCents ?? 0)])],
  ];
  const optionalPart1A: ReadonlyArray<readonly [string, number | undefined]> = [
    ...incomeLines,
    [F.adjustmentsA, f.adjustmentsCents],
    [F.nyAdjustmentsA, sumSafeCents([a.nyAgiCents, -f.agiCents])],
  ];
  for (const [field, cents] of optionalPart1A) {
    if (cents !== undefined && cents !== 0) text[field] = w(cents);
  }
  if (a.otherStateWagesMatch) {
    text[F.wagesB] = w(a.doubleTaxedCents);
    text[F.totalIncomeB] = w(a.doubleTaxedCents);
  }
  if (a.taxPaidPtetCents > 0) text[F.taxPaidPtet] = w(a.taxPaidPtetCents);
  if (a.additionalCreditsCents > 0) text[F.additionalCredits] = w(a.additionalCreditsCents);
  if (a.priorCreditsCents > 0) text[F.priorCredits] = w(a.priorCreditsCents);
  if (a.otherReturnPresent) {
    text[F.otherWithholdingAndEst] = w(a.otherWithholdingAndEstCents);
    text[F.otherOverpayment] = w(a.otherOverpaymentCents);
    text[F.otherBalanceDue] = w(a.otherBalanceDueCents);
  }

  const warnings: string[] = [];
  const itemizedIncomeCents = sumSafeCents(incomeLines.map(([, cents]) => cents ?? 0));
  if (Math.abs(sumSafeCents([itemizedIncomeCents, -f.totalIncomeCents])) > incomeLines.length * 100) {
    warnings.push(
      `NY_IT112R_PART1_COL_A_REVIEW: Form IT-112-R Part 1 Column A lines 1-15 add to $${w(itemizedIncomeCents)} but line 16 is $${w(f.totalIncomeCents)}; copy each income line from your New York return before filing.`,
    );
  }
  if (!productMatchesRatio4(a.nyTaxPayableCents, a.ratioText, a.nyTaxOnOverlapCents)) {
    warnings.push(
      "NY_IT112R_CALCULATION_REVIEW: Form IT-112-R line 27 does not equal line 25 times line 26; confirm the New York tax payable and double-taxed income, then recompute lines 27, 28, 30, and 34 before filing.",
    );
  }
  if (!a.otherStateWagesMatch && a.doubleTaxedCents > 0) {
    warnings.push(
      `NY_IT112R_PART1_COL_B_BREAKDOWN: Form IT-112-R Part 1 Column B totals ($${w(a.doubleTaxedCents)}) are populated on lines 18b/20b/22b; verify line-by-line income category breakdown (lines 1b-17b) against the ${a.otherStateAbbrev || "other state"} return before filing.`,
    );
  }
  if (!a.otherReturnPresent) {
    warnings.push(
      `NY_IT112R_PART4_MANUAL_CHECK: Complete Form IT-112-R Part 4 (lines 35-37) with withholding/estimated payments, overpayment, and balance due from your ${a.otherStateAbbrev || "other state"} return before filing.`,
    );
  }
  if (a.items.length > 1) {
    const extraStates = a.items
      .slice(1)
      .map((item) => item.otherState)
      .join(", ");
    warnings.push(
      `NY_IT112R_MULTIPLE_STATES: New York Form IT-112-R requires a separate form per other taxing jurisdiction (${a.otherStateAbbrev} is detailed here and $${w(a.additionalCreditsCents)} from ${extraStates} is entered on line 29); complete and attach an additional Form IT-112-R for ${extraStates} before filing.`,
    );
  }
  return { text, checkboxes: {}, warnings };
}

export const NY_IT112R_RECONCILE_DESCRIPTOR: StateReconciliationDescriptor = {
  fields: [
    { field: NY_IT112R_FIELDS.nyAgiA, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).nyAgiCents },
    { field: NY_IT112R_FIELDS.line22B, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).doubleTaxedCents },
    { field: NY_IT112R_FIELDS.taxPaidTotal, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).taxPaidTotalCents },
    { field: NY_IT112R_FIELDS.nyTaxPayable, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).nyTaxPayableCents },
    { field: NY_IT112R_FIELDS.nyTaxOnOverlap, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).nyTaxOnOverlapCents },
    { field: NY_IT112R_FIELDS.creditThisForm, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).creditThisFormCents },
    { field: NY_IT112R_FIELDS.allowableCredit, expectedCents: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).allowableCreditCents },
  ],
  textFields: [
    { field: NY_IT112R_FIELDS.otherStateAbbrev, expected: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).otherStateAbbrev },
    { field: NY_IT112R_FIELDS.ratio, expected: (i, s, r, res) => computeNyIt112rAmounts(i, s, r, res).ratioText },
  ],
};
