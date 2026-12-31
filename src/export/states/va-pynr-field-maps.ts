import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { va760PyCheckboxes, va763Checkboxes } from "./state-checkbox-maps.js";
import {
  apportionmentRatioOf,
  mapStandard,
  otherStateCreditCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { ptetPaymentExportAmounts } from "./state-ptet-export.js";

export const VA_760PY_2026_FIELD_OVERRIDES = { priorYearApplied: "Line 21 2022 overpayment" } as const;

const line = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const w = wholeDollarDigits;

export const VA_760PY_FIELDS = {
  federalAgi: "Line 1 Your Fed Adj Gross Income",
  subtotal: "Line 3 Your Subtotal",
  stateRefund: "Line 6 Your refund or overpayment credit",
  vagi: "Line 10 Your VAGI",
  standardDeduction: "Line 12 Your Standard Deduction",
  itemizedDeduction: "Line 11 Your Itemized Deductions",
  proratedExemptions: "Line 13 Your Prorated Exemptions",
  scheduleDeductions: "Line 14 Your Deductions",
  taxableIncome: "Line 16 Your Virginia Taxable Income",
  tax: "Line 17 Your Tax",
  totalTax: "Line 18 Subtotal",
  withholding: "Line 19a Your Virginia income tax withheld",
  estimatedPayments: "Line 20 Combined 2023 Estimated Tax Payments",
  priorYearApplied: "Line 21 overpayment",
  extensionPayments: "Line 22 Extension Payment",
  creditLowIncome: "Line 23 Tax Credit for Low-Income or Virginia Earned Income Credit",
  otherStateCredit: "Line 24 Credit for taxes paid to another state",
  totalPayments: "Line 26 Total payments and credits",
  taxOwed: "Line 27 Income Tax You Owe",
  overpayment: "Line 28 Overpayment Amount",
  useTax: "Line 33 Consumer's Use Tax",
  amountOwed: "Line 35 Amount you owe",
  refund: "Line 36 Refund Due",
} as const;

export const VA_763_FIELDS = {
  federalAgi: "Line 1 Adjusted Gross Income",
  additions: "Line 2 Additions",
  subtotal: "Line 3 Add Lines 1 and 2",
  stateRefund: "Line 6 refund or overpayment credit",
  vagi: "Line 9 Virginia Adjusted Gross Income",
  residentTaxable: "Line 15 Virginia Resident Taxable Income",
  allocationPercentage: "Line 16 Percentage Nonresident Allocation",
  taxableIncome: "Line 17 Nonresident Taxable Income",
  tax: "Line 18 Income Tax from Tax Table or Tax Rate Schedule",
  withholding: "Line 19a Your Virginia Income tax withheld",
  estimatedPayments: "Line 20 Estimated Tax Payments",
  priorYearApplied: "Line 21 overpayment credited",
  extensionPayments: "Line 22 Extension Payment",
  creditLowIncome: "Line 23 Credit for Low Income or Virginia Earned Income",
  otherStateCredit: "Line 24 Total credits from Schedule OSC",
  totalPayments: "Line 26 Total payments and credits",
  taxOwed: "Line 27 Income Tax you owe",
  overpayment: "Line 28 Overpayment amount",
  useTax: "Line 33 Sales and Use Tax",
  amountOwed: "Line 35 Amount You Owe",
  refund: "Line 36 Amount refunded to you",
} as const;

function vaAmounts(s: StateReturnResult) {
  const ptet = ptetPaymentExportAmounts(s);
  const otherStateCents = Math.max(otherStateCreditCentsOf(s), stateLineCents(s, "24") ?? 0);
  const grossTaxCents =
    stateLineCents(s, "18") ??
    ("apportionedTaxBeforeCreditsCents" in s && typeof s.apportionedTaxBeforeCreditsCents === "number"
      ? s.apportionedTaxBeforeCreditsCents
      : sumSafeCents([ptet.prePtetTaxCents, otherStateCents]));
  const credit23Cents = stateLineCents(s, "23") ?? ptet.nonPtetRefundableCents;
  const totalPaymentsCents = sumSafeCents([
    s.withholdingCents,
    s.localWithholdingCents ?? 0,
    s.estimatedPaymentsCents,
    line(s, "21"),
    line(s, "22"),
    credit23Cents,
    otherStateCents,
    ptet.ptetTotalCents,
  ]);
  return {
    ptet,
    grossTaxCents,
    otherStateCents,
    credit23Cents,
    totalPaymentsCents,
    preUseCents: sumSafeCents([totalPaymentsCents, -grossTaxCents]),
  };
}

type Va760PyFields = Readonly<Record<keyof typeof VA_760PY_FIELDS, string>>;

function vaPayments(
  s: StateReturnResult,
  fields: Va760PyFields | typeof VA_763_FIELDS,
  amounts: ReturnType<typeof vaAmounts>,
): Array<readonly [string, string]> {
  return [
    [fields.priorYearApplied, w(line(s, "21"))],
    [fields.extensionPayments, w(line(s, "22"))],
    ...(amounts.credit23Cents > 0 ? [[fields.creditLowIncome, w(amounts.credit23Cents)] as const] : []),
    ...(amounts.otherStateCents > 0 ? [[fields.otherStateCredit, w(amounts.otherStateCents)] as const] : []),
    [fields.totalPayments, w(amounts.totalPaymentsCents)],
    [fields.taxOwed, w(Math.max(0, -amounts.preUseCents))],
    [fields.overpayment, w(Math.max(0, amounts.preUseCents))],
    [fields.useTax, w(line(s, "33"))],
    [fields.amountOwed, w(s.amountOwedCents)],
    [fields.refund, w(s.refundCents)],
  ];
}

function vaStateRefund(fields: Va760PyFields | typeof VA_763_FIELDS, r: TaxCalculationResult): Array<readonly [string, string]> {
  const refundCents = r.federal.taxableStateTaxRefundCents ?? 0;
  return refundCents > 0 ? [[fields.stateRefund, w(refundCents)]] : [];
}

function vaPreAgeAgiCents(input: TaxReturnInputDraft, r: TaxCalculationResult): number {
  return Math.max(
    0,
    sumSafeCents([
      r.federal.agiCents,
      input.vaScheduleAdj?.additionsCents ?? 0,
      -(r.federal.socialSecurityTaxableCents ?? 0),
      -(input.vaScheduleAdj?.subtractionsCents ?? 0),
      -treasuryObligationCentsOf(input),
      -(r.federal.unemploymentCompensationCents ?? 0),
      -(r.federal.taxableStateTaxRefundCents ?? 0),
    ]),
  );
}

export function mapVa760PyFields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F: Va760PyFields = input.taxYear >= 2026 ? { ...VA_760PY_FIELDS, ...VA_760PY_2026_FIELD_OVERRIDES } : VA_760PY_FIELDS;
  const fedAgi = r.federal.agiCents;
  const additionsCents = stateLineCents(s, "2") ?? input.vaScheduleAdj?.additionsCents ?? 0;
  const vagiLineCents = stateLineCents(s, "10") ?? stateLineCents(s, "9");
  const vagi = vagiLineCents ?? vaPreAgeAgiCents(input, r);
  const amounts = vaAmounts(s);
  const itemizedUsed = r.federal.deductionUsed === "itemized";
  const line11Cents = stateLineCents(s, "11");
  const deductionCents = line11Cents ?? stateLineCents(s, "12") ?? 0;
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: [F.tax, F.totalTax],
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: F.refund,
      owed: F.amountOwed,
    },
    [
      [F.subtotal, w(sumSafeCents([fedAgi, additionsCents]))],
      ...vaStateRefund(F, r),
      [F.vagi, w(vagi)],
      ...(line11Cents !== undefined || itemizedUsed
        ? [[F.itemizedDeduction, w(deductionCents)] as const]
        : [[F.standardDeduction, w(deductionCents)] as const]),
      [F.proratedExemptions, w(line(s, "13"))],
      ...(line(s, "14") > 0 ? [[F.scheduleDeductions, w(line(s, "14"))] as const] : []),
      [F.tax, w(amounts.grossTaxCents)],
      [F.totalTax, w(amounts.grossTaxCents)],
      ...vaPayments(s, F, amounts),
    ],
  );
  if (vagiLineCents === undefined)
    mapped.warnings.push(
      "VA_760PY_VAGI_ESTIMATED: No Virginia AGI line was present on the engine result, so Line 10 VAGI was recomputed without part-year proration; verify Line 10 before filing.",
    );
  if (amounts.ptet.ptetTotalCents > 0)
    mapped.warnings.push(
      "VA_760PY_PTET_BUNDLED: Virginia pass-through entity tax credit is included in Form 760PY Line 26 (total payments and credits) without a separate Line 25 field on this PDF export; verify Schedule CR before filing.",
    );
  mapped.checkboxes = va760PyCheckboxes(input);
  return mapped;
}

export function mapVa763Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = VA_763_FIELDS;
  const ratio = apportionmentRatioOf(s, residency);
  const fedAgi = r.federal.agiCents;
  const additionsCents = stateLineCents(s, "2") ?? input.vaScheduleAdj?.additionsCents ?? 0;
  const vagiLineCents = stateLineCents(s, "9") ?? stateLineCents(s, "10");
  const vagi = vagiLineCents ?? vaPreAgeAgiCents(input, r);
  const residentTaxable = stateLineCents(s, "15") ?? s.taxableIncomeCents;
  const amounts = vaAmounts(s);
  const mapped = mapStandard(
    s,
    r,
    {
      agi: F.federalAgi,
      taxable: F.taxableIncome,
      tax: F.tax,
      withholding: F.withholding,
      estimated: F.estimatedPayments,
      totalPayments: F.totalPayments,
      refund: F.refund,
      owed: F.amountOwed,
    },
    [
      [F.additions, w(additionsCents)],
      [F.subtotal, w(sumSafeCents([fedAgi, additionsCents]))],
      ...vaStateRefund(F, r),
      [F.vagi, w(vagi)],
      [F.residentTaxable, w(residentTaxable)],
      [F.allocationPercentage, (Math.max(0, ratio) * 100).toFixed(1)],
      [F.tax, w(amounts.grossTaxCents)],
      ...vaPayments(s, F, amounts),
    ],
  );
  if ((input.vaScheduleAdj?.deductionsCents ?? 0) > 0)
    mapped.warnings.push(
      "VA_763_SCHEDULE_ADJ_DEDUCTIONS_NOT_ON_FORM: Virginia Schedule ADJ deductions are included in the resident taxable income computation but have no separate filled line on this Form 763 PDF export; verify Lines 10-15 before filing.",
    );
  if (vagiLineCents === undefined && ((input.primaryAge ?? 0) >= 65 || (input.spouseAge ?? 0) >= 65))
    mapped.warnings.push(
      "VA_763_VAGI_AGE_DEDUCTION_REVIEW: No Virginia AGI line was present on the engine result, so Line 9 VAGI was recomputed before the age deduction; verify the age deduction and Line 9 before filing.",
    );
  if (amounts.ptet.ptetTotalCents > 0)
    mapped.warnings.push(
      "VA_763_PTET_BUNDLED: Virginia pass-through entity tax credit is included in Form 763 Line 26 (total payments and credits) without a separate Line 25 field on this PDF export; verify Schedule CR before filing.",
    );
  mapped.checkboxes = va763Checkboxes(input);
  return mapped;
}
