import { isPrimaryAtLeastAge, isSpouseAtLeastAge, makeLineMath } from "../../tax/core/index.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { parseReturnDraft } from "../../tax/index.js";
import { enumerateStateWithholding, type StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { va760Checkboxes } from "./state-checkbox-maps.js";
import {
  mapStandard,
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export const VA_760_FIELDS = {
  filingStatus: "Filing Status",
  spouseExemption: "Spouse if Filing Status 2",
  dependents: "Dependents",
  exemptionCountA: "Total Exemptions Section A",
  exemptionDollarsA: "Total Exemptions Dollar Amount Section A",
  youOver65: "You over 65",
  spouseOver65: "Spouse over 65",
  youBlind: "You Blind",
  spouseBlind: "Spouse Blind",
  exemptionCountB: "Total Exemptions Section B",
  exemptionDollarsB: "Total Exemption Dollar Amount Section B",
  federalAgi: "1. Federal Adjusted Gross Income",
  additions: "2. Additions",
  line3Subtotal: "3. Add Lines 1 and 2",
  youAgeDeduction: "You Age Deduction",
  spouseAgeDeduction: "Spouse Age Deduction",
  ageDeduction: "4. Total Age Deduction",
  socialSecurity: "5. Soc Sec and Rail benefits",
  stateRefund: "6. State Income tax refund or overpayment",
  subtractions: "7. Subtractions",
  totalSubtractions: "8. Add lines 4,5,6 and 7",
  vaAgi: "9. Virginia Adjusted Gross Income",
  itemizedDeductions: "10. Itemized Deductions",
  standardDeduction: "11. Standard Deduction",
  exemptions: "12. Total Exemptions Section A plus Section B above",
  scheduleAdjDeductions: "13 Total Deductions",
  totalDeductions: "14. Add Lines 10,11, 12 and 13",
  taxableIncome: "15. Virginia Taxable income",
  taxAmount: "16. Amount of tax",
  spouseVagi: "17. Spouse Tax Adjustment",
  spouseTaxAdjustment: "17a Spouse Tax Adjustment Dollar Amount",
  netTax: "18. Net Amount of Tax",
  withholding: "19a Your Virginia Witholding",
  spouseWithholding: "19b Spouse's Virginia Witholding",
  estimatedPayments: "20. Estimated Payments Made",
  priorYearApplied: "21. 2022 Overpayment applied to 2023",
  extensionPayments: "22. Extension Payments",
  creditLowIncome: "23. Tax Credit for Low Income or Earned Income",
  creditOtherState: "24. Credit for Taxes paid to another State",
  creditSchCr: "25. Credits from SCH CR",
  totalPayments: "26. Add Lines 19a Through 25",
  taxOwed: "27. Tax you owe",
  overpayment: "28. Overpayment",
  useTax: "33. Consumer's Use Tax",
  amountOwed: "35. Amount You Owe",
  refund: "36. Your Refund",
} as const;

type Pair = readonly [string, string];

const whenPositive = (field: string, cents: number): Pair[] => (cents > 0 ? [[field, wholeDollarDigits(cents)]] : []);
const countWhenPositive = (field: string, count: number): Pair[] => (count > 0 ? [[field, String(count)]] : []);

function exemptionPairs(input: TaxReturnInput, joint: boolean, line12Cents: number): Pair[] {
  const F = VA_760_FIELDS;
  const dependents = input.federalDependentCredits?.dependents?.length ?? 0;
  const countA = (joint ? 2 : 1) + dependents;
  const dollarsA = 93_000 * countA;
  const sectionA: Pair[] = [
    ...countWhenPositive(F.spouseExemption, joint ? 1 : 0),
    ...countWhenPositive(F.dependents, dependents),
    [F.exemptionCountA, String(countA)],
    [F.exemptionDollarsA, wholeDollarDigits(dollarsA)],
  ];
  const dollarsB = sumSafeCents([line12Cents, -dollarsA]);
  if (dollarsB <= 0) return sectionA;
  const youOver65 = Number(isPrimaryAtLeastAge(input, 65));
  const spouseOver65 = Number(joint && isSpouseAtLeastAge(input, 65));
  const youBlind = Number(Boolean(input.primaryBlind));
  const spouseBlind = Number(joint && Boolean(input.spouseBlind));
  return [
    ...sectionA,
    ...countWhenPositive(F.youOver65, youOver65),
    ...countWhenPositive(F.spouseOver65, spouseOver65),
    ...countWhenPositive(F.youBlind, youBlind),
    ...countWhenPositive(F.spouseBlind, spouseBlind),
    [F.exemptionCountB, String(youOver65 + spouseOver65 + youBlind + spouseBlind)],
    [F.exemptionDollarsB, wholeDollarDigits(dollarsB)],
  ];
}

function primaryAgeDeductionCents(input: TaxReturnInput, joint: boolean, totalCents: number): number {
  if (!joint || !isSpouseAtLeastAge(input, 65)) return totalCents;
  if (!isPrimaryAtLeastAge(input, 65)) return 0;
  const bornBefore1939Age = input.taxYear - 1938;
  const primaryFixed = isPrimaryAtLeastAge(input, bornBefore1939Age);
  const spouseFixed = isSpouseAtLeastAge(input, bornBefore1939Age);
  if (primaryFixed) return 1_200_000;
  const incomeBasedCents = sumSafeCents([totalCents, spouseFixed ? -1_200_000 : 0]);
  return spouseFixed ? incomeBasedCents : Math.round(incomeBasedCents / 2);
}

function agePairs(input: TaxReturnInput, joint: boolean, totalCents: number): Pair[] {
  if (totalCents <= 0) return [];
  const F = VA_760_FIELDS;
  const youCents = roundToWholeDollarsCents(primaryAgeDeductionCents(input, joint, totalCents));
  return [
    ...whenPositive(F.youAgeDeduction, youCents),
    ...whenPositive(F.spouseAgeDeduction, sumSafeCents([roundToWholeDollarsCents(totalCents), -youCents])),
    [F.ageDeduction, wholeDollarDigits(totalCents)],
  ];
}

export function vaSpouseWithholdingCents(input: TaxReturnInput, joint: boolean, s: StateReturnResult): number {
  if (!joint) return 0;
  const math = makeLineMath(input.roundingMode);
  const spouseEntries = enumerateStateWithholding(input, "VA", "spouse");
  const spouseSumCents = math.line(sumSafeCents(spouseEntries.map((entry) => entry.withheldCents)));
  return Math.min(roundToWholeDollarsCents(s.withholdingCents), roundToWholeDollarsCents(spouseSumCents));
}

function withholdingPairs(input: TaxReturnInput, joint: boolean, s: StateReturnResult): Pair[] {
  const F = VA_760_FIELDS;
  const spouseCents = vaSpouseWithholdingCents(input, joint, s);
  const primaryCents = sumSafeCents([roundToWholeDollarsCents(s.withholdingCents), -spouseCents]);
  return [[F.withholding, wholeDollarDigits(primaryCents)], ...whenPositive(F.spouseWithholding, spouseCents)];
}

export function mapVa760Fields(draft: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = VA_760_FIELDS;
  const input = parseReturnDraft(draft);
  const joint = input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;
  const line = (number: string): number => stateLineCents(s, number) ?? 0;
  const additions = Math.max(line("2"), stateAdditionsCentsOf(s));
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const netTax = stateLineCents(s, "18") ?? sumSafeCents([s.totalTaxCents, ptetCreditAppliedCentsOf(s)]);
  const priorYear = line("21");
  const extension = line("22");
  const credit23 = stateLineCents(s, "23") ?? Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const line24 = line("24");
  const ostc = Math.max(otherStateCreditCentsOf(s), line24);
  const line26 = stateLineCents(s, "26");
  const basePay =
    line26 ?? sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, priorYear, extension, credit23]);
  const totalPay = sumSafeCents([basePay, ostc, -(line24 > 0 && line26 !== undefined ? Math.min(line24, ostc) : 0), ptetTotal]);
  const preUseBalance = sumSafeCents([totalPay, -netTax]);
  const itemized = s.lines.some((row) => row.line === "11" && row.label === "Virginia itemized deductions");
  const totalSubtractions = sumSafeCents([line("4"), line("5"), line("6"), line("7")]);
  const mapped = mapStandard(
    s,
    r,
    { agi: F.federalAgi, taxable: F.taxableIncome, tax: F.netTax, estimated: F.estimatedPayments, totalPayments: F.totalPayments },
    [
      [F.filingStatus, joint ? "2" : input.filingStatus === "mfs" ? "3" : "1"],
      ...exemptionPairs(input, joint, line("12")),
      ...whenPositive(F.additions, additions),
      [F.line3Subtotal, wholeDollarDigits(sumSafeCents([r.federal.agiCents, additions]))],
      ...agePairs(input, joint, line("4")),
      ...whenPositive(F.socialSecurity, line("5")),
      ...whenPositive(F.stateRefund, line("6")),
      ...whenPositive(F.subtractions, line("7")),
      ...whenPositive(F.totalSubtractions, totalSubtractions),
      [F.vaAgi, wholeDollarDigits(stateLineCents(s, "9") ?? stateLineCents(s, "10") ?? r.federal.agiCents)],
      [itemized ? F.itemizedDeductions : F.standardDeduction, wholeDollarDigits(line("11"))],
      [F.exemptions, wholeDollarDigits(line("12"))],
      ...whenPositive(F.scheduleAdjDeductions, line("13")),
      [F.totalDeductions, wholeDollarDigits(line("14"))],
      [F.taxableIncome, wholeDollarDigits(stateLineCents(s, "15") ?? s.taxableIncomeCents)],
      [F.taxAmount, wholeDollarDigits(line("16"))],
      ...whenPositive(F.spouseVagi, line("17a")),
      ...whenPositive(F.spouseTaxAdjustment, line("17")),
      [F.netTax, wholeDollarDigits(netTax)],
      ...withholdingPairs(input, joint, s),
      [F.priorYearApplied, wholeDollarDigits(priorYear)],
      [F.extensionPayments, wholeDollarDigits(extension)],
      ...whenPositive(F.creditLowIncome, credit23),
      ...whenPositive(F.creditOtherState, ostc),
      ...whenPositive(F.creditSchCr, ptetTotal),
      [F.totalPayments, wholeDollarDigits(totalPay)],
      [F.taxOwed, wholeDollarDigits(Math.max(0, -preUseBalance))],
      [F.overpayment, wholeDollarDigits(Math.max(0, preUseBalance))],
      [F.useTax, wholeDollarDigits(line("33"))],
      [F.amountOwed, wholeDollarDigits(s.amountOwedCents)],
      [F.refund, wholeDollarDigits(s.refundCents)],
    ],
  );
  return { ...mapped, checkboxes: va760Checkboxes(draft) };
}
