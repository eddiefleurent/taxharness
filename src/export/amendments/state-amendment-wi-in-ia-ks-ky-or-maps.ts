import { allocateWholeDollarsCents, roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import type { FormFieldValues } from "../field-format.js";
import { IN_IT40_FIELDS, mapInIt40Fields } from "../states/co-az-md-in-field-maps.js";
import { KY_740_FIELDS, mapKy740Fields } from "../states/la-ky-or-field-maps.js";
import { mapOr40Fields } from "../states/or-field-map.js";
import { wholeDollarDigits as w } from "../states/state-field-map-kit.js";
import { IA_1040_FIELDS, KS_K40_FIELDS, mapIa1040Fields, mapKsK40Fields } from "../states/ut-ia-ks-field-maps.js";
import { mapWiForm1Fields, WI_FORM1_FIELDS, wiForm1RawPaymentCents } from "../states/wi-mn-field-maps.js";
import type { StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import {
  makeAmendedFormEntry as makeEntry,
  type OfficialAmendedFormEntry,
  parseWholeDollarsCents,
  RESIDENT_AMENDMENT_LINE_SUMS,
} from "./state-amendment-verify.js";

export const WI_SCHEDULE_AR_2025_TEMPLATE_SHA256 = "dfbf3d55b7469e4c28b0f6cbb1ad1b5158e33eb1a208373f9bf97b2c2be06bce";
export const IA_102_2025_TEMPLATE_SHA256 = "5b7e6a1aecf96d2bc8f4352256b9a4e8d1db7ef41caba505f6d5c7d6de3b0963";
const IA_102_2026_TEMPLATE_SHA256 = "da8702e92f4870d53166ef6b8eadfe210b9407d36c6a9456a524027a054a077f";
const IA_1040_2026_TEMPLATE_SHA256 = "25e5d3137d2e9eab4cbcf6f5c3119323b274288fcd46641db244d22d11d19042";
const IA_102_FORM_PAGE_INDICES = [0, 1] as const;
const OR_40_2026_TEMPLATE_SHA256 = "155f0c5cc66e4a8c427df7418b6eb5c514ff30419ee2113ce6431b9272243b35";

const RESIDENT_SHA256: Record<string, string> = {
  wi_form1: "a9b0d9b75bcb55ec0e20984c28872a893765fea66e0f1edd9a7c47b60ceae14e",
  in_it40: "0b5d74cffea1dc758eff500a8d74bf020b53b977b57e04b12ce344316234b785",
  ia_1040: "623a3d5afbcec87d74d3596c426ae3bab109304af23efe02dc165544a3cd2f6b",
  ks_k40: "dfff7caae33d2527ae9655f562a3469835556cc6ec6ab40297641caf10379fdb",
  ky_740: "cb68242eb8351dcd909425cd8edc032ef3169f7eaa86f17fa3ac6c1cb4136ca2",
  or_40: "eaa5ca450083c7717e46846ce69d1b71ea64bcc58ae48d7f9c25ed9c8e9a56e6",
};

export const WI_SCHEDULE_AR_FIELDS = { federalAmended: "16ck", otherReason: "20ck", detail: "detail" } as const;

export const IA_102_FIELDS = {
  taxPeriod: "Tax Period MMDDYYYY",
  includedWith: "Tax return this schedule is included with:",
  reasonCode: "Reason for amendement",
  explanation: "Explanation of changes to income, deductions, or credits",
} as const;

export const WI_FORM1_AMENDED_FIELDS = { amendedCheckbox: "amended" } as const;

export const IN_IT40_AMENDED_FIELDS = { amendedCheckbox: "Amending" } as const;

export const IA_1040_AMENDED_FIELDS = {
  amendedCheckbox: "Check the box if - Amended return",
  previousRefunds: "31b AMENDED RETURN ONLY. Previous refunds",
} as const;

export const KS_K40_AMENDED_FIELDS = {
  amendedFederal: "amended return - amended federal tax return",
  amendedKansasOnly: "amended return - amended affects kansas only",
  priorPaid: "24 payments remitted with original return",
  priorOverpayment: "26 overpayment from original return",
  totalRefundableNegative: "27 if a negative check this field",
} as const;

export const KY_740_AMENDED_FIELDS = {
  amendedCheckbox: "AmendedCheckbox",
  priorOverpayment: "740Line29",
  priorPaid: "740Line31h",
} as const;

export const OR_40_AMENDED_FIELDS = { amendedCheckbox: "or-40-p1-2", amendedStatement: "or-40-p8-1" } as const;

function parseIaSplitCents(text: Record<string, string>, field: string): number {
  const dollars = parseWholeDollarsCents(text[field]);
  const rem = Math.trunc(Number((text[`${field} (cents)`] ?? "0").trim()) || 0);
  return dollars < 0 ? sumSafeCents([dollars, -Math.abs(rem)]) : sumSafeCents([dollars, Math.abs(rem)]);
}

function setIaSplitCents(text: Record<string, string>, field: string, cents: number): void {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  text[field] = `${neg ? "-" : ""}${Math.trunc(abs / 100)}`;
  text[`${field} (cents)`] = String(abs % 100).padStart(2, "0");
}

export function planWiInIaKsKyOrAmendment({
  code,
  input,
  afterState: s,
  after,
  stateReport,
  report,
}: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  const settlement = stateReport.settlement;
  if (!settlement) return undefined;
  const paid = round(settlement.priorPaidCents);
  const prior = round(settlement.priorOverpaymentCents);
  const refund = round(settlement.additionalRefundCents);
  const due = round(settlement.additionalOwedCents);
  const federalChanged = report.rows.some((row) => row.changeCents !== 0);

  if (code === "WI") {
    const arValues: FormFieldValues = {
      text: { [WI_SCHEDULE_AR_FIELDS.detail]: report.explanation.slice(0, 500) },
      checkboxes: { [WI_SCHEDULE_AR_FIELDS.federalAmended]: federalChanged, [WI_SCHEDULE_AR_FIELDS.otherReason]: !federalChanged },
      warnings: [],
    };
    const v = mapWiForm1Fields(input, s, after);
    const F = WI_FORM1_FIELDS;
    const A = WI_FORM1_AMENDED_FIELDS;
    const wiTax27 = parseWholeDollarsCents(v.text[F.totalTax]);
    const rawPayments = wiForm1RawPaymentCents(input, s, after);
    const paymentFields = [
      F.withholding,
      F.estimatedPayments,
      F.eitc,
      F.farmlandA,
      F.farmlandB,
      F.repaymentCredit,
      F.homesteadCredit,
      F.veteransCredit,
      F.refundableScheduleCr,
      F.previousPayments,
    ] as const;
    const paymentAmounts = [rawPayments[0], rawPayments[1], rawPayments[2], 0, 0, 0, 0, 0, 0, settlement.priorPaidCents];
    const targetNet39 = sumSafeCents([wiTax27, refund, -due]);
    const paymentFloorTotal = sumSafeCents(paymentAmounts.map((amount) => Math.floor(amount / 100) * 100));
    const targetTotal37 = Math.max(
      paymentFloorTotal,
      Math.max(0, Math.min(sumSafeCents([targetNet39, prior]), round(sumSafeCents(paymentAmounts)))),
    );
    const allocatedPayments = allocateWholeDollarsCents(paymentAmounts, targetTotal37);
    for (const [index, field] of paymentFields.entries()) {
      v.text[field] = w(allocatedPayments[index] ?? 0);
    }
    const total37 = sumSafeCents(allocatedPayments);
    const net39 = sumSafeCents([total37, -prior]);
    const wiOverpaid = Math.max(0, sumSafeCents([net39, -wiTax27]));
    const wiUnderpaid = Math.max(0, sumSafeCents([wiTax27, -net39]));
    v.checkboxes[A.amendedCheckbox] = true;
    Object.assign(v.text, {
      [F.totalPayments]: w(total37),
      [F.previousRefunds]: w(prior),
      [F.netPayments]: w(net39),
      [F.overpaid]: w(wiOverpaid),
      [F.refund]: w(wiOverpaid),
      [F.underpaid]: w(wiUnderpaid),
      [F.amountOwed]: w(wiUnderpaid),
    });
    return [
      makeEntry(
        "wi_schedule_ar",
        "WI Schedule AR",
        arValues,
        [WI_SCHEDULE_AR_FIELDS.detail],
        [federalChanged ? WI_SCHEDULE_AR_FIELDS.federalAmended : WI_SCHEDULE_AR_FIELDS.otherReason],
        WI_SCHEDULE_AR_2025_TEMPLATE_SHA256,
        [0],
      ),
      makeEntry(
        "wi_form1",
        "WI Form 1 (Amended)",
        v,
        [F.previousPayments, F.totalPayments, F.previousRefunds, F.netPayments, F.overpaid, F.refund, F.underpaid, F.amountOwed],
        [A.amendedCheckbox],
        RESIDENT_SHA256.wi_form1 ?? "",
        [0, 1, 2, 3, 4],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.WI,
      ),
    ];
  }

  if (code === "IN") {
    const baseIn = mapInIt40Fields(input, s, after);
    const v: FormFieldValues = { text: { ...baseIn.text }, checkboxes: { ...baseIn.checkboxes }, warnings: [...baseIn.warnings] };
    const F = IN_IT40_FIELDS;
    const A = IN_IT40_AMENDED_FIELDS;
    const baseCredits12 = parseWholeDollarsCents(v.text[F.credits]);
    const offsetCredits13 = parseWholeDollarsCents(v.text[F.offsetCredits]);
    const totalTaxes15 = parseWholeDollarsCents(v.text[F.taxesCarried]);
    const credits12 = sumSafeCents([baseCredits12, paid]);
    const totalCredits14 = sumSafeCents([credits12, offsetCredits13]);
    const overpayment16 = Math.max(0, sumSafeCents([totalCredits14, -totalTaxes15]));
    const taxDue23 = Math.max(0, sumSafeCents([totalTaxes15, -totalCredits14]));
    v.checkboxes[A.amendedCheckbox] = true;
    Object.assign(v.text, {
      [F.credits]: w(credits12),
      [F.totalCredits]: w(totalCredits14),
      [F.excessCredits]: w(overpayment16),
      [F.overpayment]: w(overpayment16),
      [F.refund]: w(overpayment16),
      [F.amountDueBeforePenalties]: w(taxDue23),
      [F.amountOwed]: w(taxDue23),
    });
    v.warnings.push(
      `Attach Indiana Schedule 5 (including prior ${input.taxYear} payments), Schedule 7, and a written explanation of changes. Do not subtract any prior ${input.taxYear} refund on Form IT-40; Indiana DOR adjusts for original refunds automatically.`,
    );
    return [
      makeEntry(
        "in_it40",
        "IN Form IT-40 (Amended)",
        v,
        [F.credits, F.totalCredits, F.excessCredits, F.overpayment, F.refund, F.amountDueBeforePenalties, F.amountOwed],
        [A.amendedCheckbox],
        RESIDENT_SHA256.in_it40 ?? "",
        [0, 1],
      ),
    ];
  }

  if (code === "IA") {
    const ia102Values: FormFieldValues = {
      text: {
        [IA_102_FIELDS.taxPeriod]: `1231${input.taxYear}`,
        [IA_102_FIELDS.reasonCode]: federalChanged ? "3" : "9",
        [IA_102_FIELDS.explanation]: report.explanation.slice(0, 500),
      },
      checkboxes: { [IA_102_FIELDS.includedWith]: "1040" },
      warnings: [],
    };
    const v = mapIa1040Fields(input, s, after);
    const F = IA_1040_FIELDS;
    const A = IA_1040_AMENDED_FIELDS;
    const iaPaid = settlement.priorPaidCents;
    const iaPrior = settlement.priorOverpaymentCents;
    const baseEst29 = parseIaSplitCents(v.text, F.estimatedPayments);
    const baseTotal30 = parseIaSplitCents(v.text, F.totalPayments);
    const totalTax22 = parseIaSplitCents(v.text, F.totalWithContributions);
    const est29 = sumSafeCents([baseEst29, iaPaid]);
    const total30 = sumSafeCents([baseTotal30, iaPaid]);
    const overpayment31a = Math.max(0, sumSafeCents([total30, -totalTax22]));
    const refund32 = Math.max(0, sumSafeCents([overpayment31a, -iaPrior]));
    const due34 = Math.max(0, sumSafeCents([totalTax22, iaPrior, -total30]));
    v.checkboxes[A.amendedCheckbox] = true;
    setIaSplitCents(v.text, F.estimatedPayments, est29);
    setIaSplitCents(v.text, F.totalPayments, total30);
    setIaSplitCents(v.text, F.overpayment, overpayment31a);
    setIaSplitCents(v.text, A.previousRefunds, iaPrior);
    setIaSplitCents(v.text, F.refund, refund32);
    setIaSplitCents(v.text, F.amountDueBeforePenalty, due34);
    setIaSplitCents(v.text, F.totalAmountDue, due34);
    return [
      makeEntry(
        "ia_102",
        "IA Schedule IA 102",
        ia102Values,
        [IA_102_FIELDS.taxPeriod, IA_102_FIELDS.reasonCode, IA_102_FIELDS.explanation],
        [],
        input.taxYear === 2026 ? IA_102_2026_TEMPLATE_SHA256 : IA_102_2025_TEMPLATE_SHA256,
        IA_102_FORM_PAGE_INDICES,
      ),
      makeEntry(
        "ia_1040",
        "IA Form IA 1040 (Amended)",
        v,
        [F.estimatedPayments, F.totalPayments, F.overpayment, A.previousRefunds, F.refund, F.amountDueBeforePenalty, F.totalAmountDue],
        [A.amendedCheckbox],
        input.taxYear === 2026 ? IA_1040_2026_TEMPLATE_SHA256 : (RESIDENT_SHA256.ia_1040 ?? ""),
        [0, 1, 2, 3, 4, 5],
      ),
    ];
  }

  if (code === "KS") {
    const v = mapKsK40Fields(input, s, after);
    const F = KS_K40_FIELDS;
    const A = KS_K40_AMENDED_FIELDS;
    const ksTax18 = parseWholeDollarsCents(v.text[F.totalTaxBalance]);
    const ksBasePayments = sumSafeCents([
      parseWholeDollarsCents(v.text[F.withholding]),
      parseWholeDollarsCents(v.text[F.estimatedPayments]),
      parseWholeDollarsCents(v.text[F.extensionPayments]),
      parseWholeDollarsCents(v.text[F.eitcRefundable]),
      parseWholeDollarsCents(v.text[F.refundableOther]),
      parseWholeDollarsCents(v.text[F.ptetCredit]),
    ]);
    const ksTotal27 = sumSafeCents([ksBasePayments, paid, -prior]);
    const ksDue = Math.max(0, sumSafeCents([ksTax18, -ksTotal27]));
    const ksRefund = Math.max(0, sumSafeCents([ksTotal27, -ksTax18]));
    v.checkboxes[A.amendedFederal] = federalChanged;
    v.checkboxes[A.amendedKansasOnly] = !federalChanged;
    v.checkboxes[A.totalRefundableNegative] = ksTotal27 < 0;
    Object.assign(v.text, {
      [A.priorPaid]: w(paid),
      [A.priorOverpayment]: w(prior),
      [F.totalRefundable]: w(Math.abs(ksTotal27)),
      [F.underpayment]: w(ksDue),
      [F.amountOwed]: w(ksDue),
      [F.overpayment]: w(ksRefund),
      [F.refund]: w(ksRefund),
    });
    return [
      makeEntry(
        "ks_k40",
        "KS Form K-40 (Amended)",
        v,
        [A.priorPaid, A.priorOverpayment, F.totalRefundable, F.underpayment, F.amountOwed, F.overpayment, F.refund],
        [federalChanged ? A.amendedFederal : A.amendedKansasOnly],
        RESIDENT_SHA256.ks_k40 ?? "",
        [0, 1],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.KS,
      ),
    ];
  }

  if (code === "KY") {
    const v = mapKy740Fields(input, s, after);
    const F = KY_740_FIELDS;
    const A = KY_740_AMENDED_FIELDS;
    const kyTax28 = parseWholeDollarsCents(v.text[F.line28]);
    const taxPlusPrior = sumSafeCents([kyTax28, prior]);
    const kyBasePayments = sumSafeCents([
      parseWholeDollarsCents(v.text[F.line31a]),
      parseWholeDollarsCents(v.text[F.line31b]),
      parseWholeDollarsCents(v.text[F.line31g]),
    ]);
    const totalPayments = sumSafeCents([kyBasePayments, paid]);
    const kyDue = Math.max(0, sumSafeCents([taxPlusPrior, -totalPayments]));
    const kyRefund = Math.max(0, sumSafeCents([totalPayments, -taxPlusPrior]));
    v.checkboxes[A.amendedCheckbox] = true;
    Object.assign(v.text, {
      [A.priorOverpayment]: w(prior),
      [F.line30]: w(taxPlusPrior),
      [A.priorPaid]: w(paid),
      [F.line32]: w(totalPayments),
      [F.line33]: w(kyDue),
      [F.line36]: w(kyDue),
      [F.line37]: w(kyRefund),
      [F.line41]: w(kyRefund),
    });
    v.warnings.push("Attach a written explanation of changes and any amended Kentucky schedules with Form 740.");
    return [
      makeEntry(
        "ky_740",
        "KY Form 740 (Amended)",
        v,
        [A.priorOverpayment, F.line30, A.priorPaid, F.line32, F.line33, F.line36, F.line37, F.line41],
        [A.amendedCheckbox],
        RESIDENT_SHA256.ky_740 ?? "",
        [0, 1, 2],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.KY,
      ),
    ];
  }

  if (code === "OR") {
    const v = mapOr40Fields(input, s, after);
    const A = OR_40_AMENDED_FIELDS;
    v.checkboxes[A.amendedCheckbox] = true;
    v.text[A.amendedStatement] = report.explanation.slice(0, 500);
    v.warnings.push(
      `Oregon Form OR-40 reports corrected as-if-original figures on Lines 31-53; reconcile prior ${input.taxYear} payments and prior refunds on the Oregon Amended Worksheet and attach all supporting forms and schedules.`,
    );
    return [
      makeEntry(
        "or_40",
        "OR Form OR-40 (Amended)",
        v,
        [A.amendedStatement],
        [A.amendedCheckbox],
        input.taxYear >= 2026 ? OR_40_2026_TEMPLATE_SHA256 : (RESIDENT_SHA256.or_40 ?? ""),
        [0, 1, 2, 3, 4, 5, 6, 7],
      ),
    ];
  }

  return undefined;
}
