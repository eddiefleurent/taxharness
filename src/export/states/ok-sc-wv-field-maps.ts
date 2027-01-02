import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { ok511Checkboxes } from "./state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetExclusionCentsOf,
  type StateAmendmentFieldInput,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const OK_511_FIELDS = {
  selfRegularExemption: "Exemptions 1",
  selfSpecialExemption: "Exemptions 2",
  selfBlindExemption: "Exemptions 3",
  selfTotalExemptions: "Exemptions 4",
  spouseRegularExemption: "Exemptions 5",
  spouseSpecialExemption: "Exemptions 6",
  spouseBlindExemption: "Exemptions 7",
  spouseTotalExemptions: "Exemptions 8",
  dependentsExemptionsCount: "Exemptions 9",
  totalExemptionsCount: "Exemptions 10",
  federalAgi: "511 Part 1 1",
  subtractions: "511 Part 1 2",
  afterSubtractions: "511 Part 1 3",
  outOfStateIncome: "511 Part 1 4b",
  afterOutOfState: "511 Part 1 5",
  additions: "511 Part 1 6",
  oklahomaAgi: "511 Part 1 7",
  adjustments: "511 Part 2 8",
  incomeAfterAdjustments: "511 Part 2 9",
  deduction: "511 Part 2 10",
  exemptionCount: "511 Part 2 11 A",
  exemptionAmount: "511 Part 2 11",
  totalDeductionsExemptions: "511 Part 2 12",
  taxableIncome: "511 Part 2 13",
  taxTable: "511 Part 2 14a",
  tax14b: "511 Part 2 14b",
  incomeTax14: "511 Part 2 14",
  childCredit15: "511 Part 2 15",
  otherStateCredit16: "511 Part 2 16",
  otherCredits17: "511 Part 2 17",
  incomeTax18: "511 Part 2 18",
  useTax19: "511 Part 2 19",
  balance20: "511 Part 3 20",
  withholding21: "511 Part 3 21",
  estimated22: "511 Part 3 22",
  extension23: "511 Part 3 23",
  lowIncomeProperty24: "511 Part 3 24",
  salesTaxRelief25: "511 Part 3 25",
  naturalDisaster26: "511 Part 3 26",
  form578Credit27: "511 Part 3 27",
  earnedIncomeCredit28: "511 Part 3 28",
  payments29: "511 Part 3 29",
  amendedPayments30: "511 Part 3 30",
  payments31: "511 Part 3 31",
  priorOverpayment32: "511 Part 3 32",
  totalPayments33: "511 Part 3 33",
  overpayment34: "511 Part 4 34",
  appliedToNextYear35: "511 Part 4 35",
  donations36: "511 Part 4 36",
  refundDeductions37: "511 Part 4 37",
  refund38: "511 Part 4 38",
  taxDue39: "511 Part 5 39",
  underpaymentInterest40: "511 Part 5 40",
  penalty41a: "511 Part 5 41a",
  interest41b: "511 Part 5 41b",
  totalDue42: "511 Part 5 42",
  schAUsObligations1: "511A 1",
  schASocialSecurity2: "511A 2",
  schAOtherRetirement6: "511A 6",
  schAIncomeTaxRefund13: "511A 13",
  schAOther17: "511A 17",
  schATotal18: "511A 18",
  useTaxCertifyCheckbox: "Part 3 20 ck",
  age65PrimaryCheckbox: "511 65 Yourself?",
  age65SpouseCheckbox: "511 65 Spouse?",
  amendedCheckbox: "Amended",
} as const;

const ok511Fields2026 = {
  ...OK_511_FIELDS,
  selfRegularExemption: "Exemptions Yourself Regular",
  selfSpecialExemption: "Exemptions Yourself Special",
  selfBlindExemption: "Exemptions Yourself Blind",
  selfTotalExemptions: "Exemptions Yourself Total",
  spouseRegularExemption: "Exemptions Spouse Regular",
  spouseSpecialExemption: "Exemptions Spouse Special",
  spouseBlindExemption: "Exemptions Spouse Blind",
  spouseTotalExemptions: "Exemptions Spouse Total",
  dependentsExemptionsCount: "Exemptions Number of Dependents",
  totalExemptionsCount: "Exemptions Add the Totals",
  federalAgi: "511 Part 1  Line 1 Federal Adjusted Gross Income",
  age65PrimaryCheckbox: "511 65 Yourself",
  age65SpouseCheckbox: "511 65 Spouse",
} as const;

export function ok511FieldsForYear(taxYear: number): Readonly<Record<keyof typeof OK_511_FIELDS, string>> {
  return taxYear >= 2026 ? ok511Fields2026 : OK_511_FIELDS;
}

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

export function mapOk511Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  _residency?: unknown,
  amendment?: StateAmendmentFieldInput,
): FormFieldValues {
  const F = ok511FieldsForYear(input.taxYear);
  const fedAgi = r.federal.agiCents;
  const treasury = lineOf(s, "2");
  const ssSubtraction = lineOf(s, "2b");
  const pensionSubtraction = lineOf(s, "2c");
  const refund = lineOf(s, "REFUND-SUB");
  const ptetExcl = ptetExclusionCentsOf(s);
  const additions = stateAdditionsCentsOf(s);
  const subtractions = sumSafeCents([treasury, ssSubtraction, pensionSubtraction, refund, ptetExcl]);
  const afterSubtractions = Math.max(0, sumSafeCents([fedAgi, -subtractions]));
  const okAgi = sumSafeCents([afterSubtractions, additions]);
  const deduction = lineOf(s, "3");
  const exemptionAmount = lineOf(s, "4");
  const exemptionCount = Math.round(exemptionAmount / 100_000);
  const childCredit = lineOf(s, "7");
  const eitcFull = lineOf(s, "13");
  const salesRelief = lineOf(s, "13b");
  const refundableLines = sumSafeCents([eitcFull, salesRelief]);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const appliedRefundable = Math.max(0, sumSafeCents([refundableLines, -refundableExcess]));
  const ostc = otherStateCreditCentsOf(s);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const isAmended = amendment?.isAmended === true;
  const priorPaidCents = isAmended ? amendment.priorPaidCents : 0;
  const priorOverpaymentCents = isAmended ? amendment.priorOverpaymentCents : 0;
  const basePayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableLines]);
  const payments31 = sumSafeCents([basePayments, priorPaidCents]);
  const totalPayments33 = sumSafeCents([payments31, -priorOverpaymentCents]);
  const grossTax = stateLineCents(s, "14g") ?? sumSafeCents([s.totalTaxCents, appliedRefundable, childCredit, ostc]);
  const appliedChild = Math.min(grossTax, childCredit);
  const incomeTax18 = Math.max(0, sumSafeCents([grossTax, -appliedChild, -ostc]));
  const balance20 = incomeTax18;
  const overpayment = Math.max(0, sumSafeCents([totalPayments33, -balance20]));
  const taxDue = Math.max(0, sumSafeCents([balance20, -totalPayments33]));
  const warnings: string[] = [];
  if (refundableExcess > 0 || appliedRefundable > 0) {
    warnings.push(
      "OK_REFUNDABLE_CREDITS_LINES_25_28: Oklahoma refundable credits (earned income credit on Line 28 and Sales Tax Relief Credit on Line 25, including any excess over tax) are included in total payments on Line 33 of this PDF export, so Line 20 balance does not reflect refundable credits; verify Lines 20 and 31-33 before filing.",
    );
  }
  if (salesRelief > 0) {
    warnings.push(
      input.taxYear >= 2026
        ? "OK_538S_DETAIL_UNMAPPED: The Sales Tax Relief Credit amount is entered on Line 25 of this PDF export but Form 538-S is not included; complete Form 538-S before filing."
        : "OK_538S_DETAIL_UNMAPPED: The Sales Tax Relief Credit amount is entered on Line 25 of this PDF export but Form 538-S household-income detail pages in the packet are not filled; complete Form 538-S before filing.",
    );
  }
  if (subtractions > 0) {
    warnings.push(
      "OK_SCHEDULE_511A_BUNDLED: Oklahoma subtractions are entered on Schedule 511-A Lines 1 (U.S. obligations), 2 (Social Security), 6 (other retirement), and 13 (income tax refund) on this PDF export so Line 2 equals total subtractions; verify Schedule 511-A before filing.",
    );
  }
  if (ostc > 0) {
    warnings.push(
      "OK_OTHER_STATE_CREDIT_BUNDLED: The credit for taxes paid to another state is included in Line 16 on this PDF export without Form 511-TX detail; attach Form 511-TX before filing.",
    );
  }
  if (childCredit > 0) {
    warnings.push(
      "OK_SCHEDULE_511F_DETAIL_UNMAPPED: The Oklahoma child tax / child care credit amount is entered on Line 15 of this PDF export but Schedule 511-F detail is not filled; complete Schedule 511-F before filing.",
    );
  }
  if (eitcFull > 0) {
    warnings.push(
      "OK_SCHEDULE_511G_DETAIL_UNMAPPED: The Oklahoma earned income credit amount is entered on Line 28 of this PDF export but Schedule 511-G detail is not filled; complete Schedule 511-G before filing.",
    );
  }
  const depTotal = depCount(input);
  if (depTotal > 0) {
    warnings.push(
      depTotal > 4
        ? "OK_DEPENDENT_ROWS_UNMAPPED: Page-1 dependent detail rows 1-4 on Form 511 are not filled by this PDF export and more than four dependents are claimed; complete the dependent rows and check the more-than-four-dependents box before filing."
        : "OK_DEPENDENT_ROWS_UNMAPPED: Page-1 dependent detail rows 1-4 on Form 511 are not filled by this PDF export; complete the dependent detail rows before filing.",
    );
  }
  const jointSpouse = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const seniorSpecialLimits: Record<string, number> = { single: 1_500_000, mfj: 2_500_000, hoh: 1_900_000, mfs: 1_250_000 };
  const filingStatusKey = input.filingStatus ?? "single";
  const primarySeniorLimit = filingStatusKey === "mfj" && !jointSpouse ? 1_500_000 : (seniorSpecialLimits[filingStatusKey] ?? 1_500_000);
  const selfRegular = 1;
  const spouseRegular = jointSpouse ? 1 : 0;
  const selfSpecial = isPrimaryAtLeastAge(input, 65) && fedAgi <= primarySeniorLimit ? 1 : 0;
  const spouseSpecial = jointSpouse && isSpouseAtLeastAge(input, 65) && fedAgi <= 2_500_000 ? 1 : 0;
  const selfBlind = input.primaryBlind === true ? 1 : 0;
  const spouseBlind = jointSpouse && input.spouseBlind === true ? 1 : 0;
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.subtractions, subtractions],
    [F.afterSubtractions, afterSubtractions],
    [F.outOfStateIncome, 0],
    [F.afterOutOfState, afterSubtractions],
    [F.additions, additions],
    [F.oklahomaAgi, okAgi],
    [F.adjustments, 0],
    [F.incomeAfterAdjustments, okAgi],
    [F.deduction, deduction],
    [F.exemptionAmount, exemptionAmount],
    [F.totalDeductionsExemptions, sumSafeCents([deduction, exemptionAmount])],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.taxTable, grossTax],
    [F.tax14b, 0],
    [F.incomeTax14, grossTax],
    [F.childCredit15, appliedChild],
    [F.otherStateCredit16, ostc],
    [F.otherCredits17, 0],
    [F.incomeTax18, incomeTax18],
    [F.useTax19, 0],
    [F.balance20, balance20],
    [F.withholding21, withholding],
    [F.estimated22, s.estimatedPaymentsCents],
    [F.extension23, 0],
    [F.lowIncomeProperty24, 0],
    [F.salesTaxRelief25, salesRelief],
    [F.naturalDisaster26, 0],
    [F.form578Credit27, 0],
    [F.earnedIncomeCredit28, eitcFull],
    [F.payments29, 0],
    [F.amendedPayments30, priorPaidCents],
    [F.payments31, payments31],
    [F.priorOverpayment32, priorOverpaymentCents],
    [F.totalPayments33, totalPayments33],
    [F.overpayment34, overpayment],
    [F.appliedToNextYear35, 0],
    [F.donations36, 0],
    [F.refundDeductions37, 0],
    [F.refund38, overpayment],
    [F.taxDue39, taxDue],
    [F.underpaymentInterest40, 0],
    [F.penalty41a, 0],
    [F.interest41b, 0],
    [F.totalDue42, taxDue],
    ...(!isAmended || subtractions > 0
      ? ([
          [F.schAUsObligations1, treasury],
          [F.schASocialSecurity2, ssSubtraction],
          [F.schAOtherRetirement6, pensionSubtraction],
          ...(refund > 0 ? ([[F.schAIncomeTaxRefund13, refund]] as const) : []),
          ...(ptetExcl > 0 ? ([[F.schAOther17, ptetExcl]] as const) : []),
          [F.schATotal18, subtractions],
        ] as const)
      : []),
  ]);
  text[F.selfRegularExemption] = String(selfRegular);
  text[F.selfSpecialExemption] = String(selfSpecial);
  text[F.selfBlindExemption] = String(selfBlind);
  text[F.selfTotalExemptions] = String(sumSafeCents([selfRegular, selfSpecial, selfBlind]));
  text[F.spouseRegularExemption] = String(spouseRegular);
  text[F.spouseSpecialExemption] = String(spouseSpecial);
  text[F.spouseBlindExemption] = String(spouseBlind);
  text[F.spouseTotalExemptions] = String(sumSafeCents([spouseRegular, spouseSpecial, spouseBlind]));
  text[F.dependentsExemptionsCount] = String(depCount(input));
  text[F.totalExemptionsCount] = String(exemptionCount);
  text[F.exemptionCount] = String(exemptionCount);
  return {
    text,
    checkboxes: {
      ...ok511Checkboxes(input),
      [F.useTaxCertifyCheckbox]: false,
      [F.age65PrimaryCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: jointSpouse && isSpouseAtLeastAge(input, 65),
      ...(isAmended ? { [F.amendedCheckbox]: true } : {}),
    },
    warnings,
  };
}
