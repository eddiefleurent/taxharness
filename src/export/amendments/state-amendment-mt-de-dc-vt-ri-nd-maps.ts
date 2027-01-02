import { roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import { deFieldsForYear, dePitResFieldForYear } from "../states/de-acroform-fields.js";
import { dePitResFieldsForYear, mapDePitResFields, mapVtIn111Fields } from "../states/de-vt-field-maps.js";
import { DC_D40_FIELDS, mapDcD40Fields, mapMtForm2Fields } from "../states/id-dc-mt-field-maps.js";
import { mtForm2FieldsForYear } from "../states/mt-form2-field-map.js";
import { mapNdNd1Fields, mapRiRi1040Fields, RI_RI1040_FIELDS } from "../states/nd-ri-field-maps.js";
import { wholeDollarDigits as w } from "../states/state-field-map-kit.js";
import { mandatoryPagesOf, STATE_AMENDMENT_PAGE_MANIFESTS } from "./state-amendment-page-manifests.js";
import type { StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import {
  type LineSumCheck,
  makeAmendedFormEntry as makeEntry,
  type OfficialAmendedFormEntry,
  parseWholeDollarsCents,
  RESIDENT_AMENDMENT_LINE_SUMS,
  sumWholeDollarsCents as sumPrinted,
} from "./state-amendment-verify.js";

const RESIDENT_SHA256: Record<string, string> = {
  mt_form2: "4671aef667749732670c07fd51cbeed6bc824dc6466cfe19597787b3d6ba2b37",
  de_pit_res: "7b7ae51e2ede914167ced0c7278c4896e02612f40913545aa722befe078145da",
  dc_d40: "bb8898a4fc8fb3895e24b34343dc604dd880e40ca77f35bc9366994b5ab2698e",
  vt_in111: "728c6d2a4f14d9a6c6fd5939e72a954c8c727db42daef4fd74568de6306827fc",
  ri_ri1040: "ac024a0d865fd08ca8cc6a907ae78b0aa74a3f3bd3b6c35d845f4294ba4d9f52",
  nd_nd1: "e7c35d515b7b1e101bef3ceb04cd8363d5df3e44da19654982b8f26bfeed83da",
};

export const MT_FORM2_AMENDED_FIELDS = {
  amendedCheckbox: "Amended Return Designation",
  adjustmentTypeCheckbox: "Adjustment Type",
  priorPaid: "Page 1 Line 18",
  priorOverpayment: "Page 1 Line 20",
  schVForm1: "Schedule V Form or Schedule Line 1",
  schVLine1: "Schedule V Line or Box Line 1",
  schVReason1: "Schedule V Reason Line 1",
} as const;

const MT_FORM2_2026_AMENDED_OVERRIDES = { priorPaid: "Page 1 Line 19", priorOverpayment: "Page 1 Line 21" } as const;

const MT_FORM2_2026_AMENDED_MAP = { ...MT_FORM2_AMENDED_FIELDS, ...MT_FORM2_2026_AMENDED_OVERRIDES } as const;

export function mtForm2AmendedFieldsForYear(taxYear?: number): Record<keyof typeof MT_FORM2_AMENDED_FIELDS, string> {
  return (taxYear ?? 2025) >= 2026 ? MT_FORM2_2026_AMENDED_MAP : MT_FORM2_AMENDED_FIELDS;
}

const MT_2026_AMENDED_LINE_SUMS: readonly LineSumCheck[] = [
  {
    label: "Line 22 = Line 12 + Line 13 + Line 16 + Line 19 - Line 20 - Line 21",
    left: [{ field: "Page 1 Line 22" }],
    right: [
      { field: "Page 1 Line 12" },
      { field: "Page 1 Line 13" },
      { field: "Page 1 Line 16" },
      { field: "Page 1 Line 19" },
      { field: "Page 1 Line 20", sign: -1 },
      { field: "Page 1 Line 21", sign: -1 },
    ],
  },
  {
    label: "Line 24 - Line 23 = Line 22 - Line 11",
    left: [{ field: "Page 1 Line 24" }, { field: "Page 1 Line 23", sign: -1 }],
    right: [{ field: "Page 1 Line 22" }, { field: "Page 1 Line 11", sign: -1 }],
  },
  { label: "Line 27 = Line 24", left: [{ field: "Page 1 Line 27" }], right: [{ field: "Page 1 Line 24" }] },
];

export const DE_PIT_RES_AMENDED_FIELDS = {
  amendedCheckbox: "amendedChk",
  totalRefundable48: "ln48ColB",
  priorPaid49: "ln49ColB",
  subtotal50: "ln50ColB",
  priorRefund51: "ln51ColB",
  priorCarryover52: "ln52ColB",
  netPayments53: "ln53ColB",
  balanceDue54: "ln54ColB",
  overpayment55: "ln55ColB",
  appliedNextYear56: "ln56ColB",
  penaltiesInterest57: "ln57ColB",
  netBalanceDue58: "ln58ColB",
  netRefund59: "ln59ColB",
  amendedFederalRadio: "amendedFederal",
  auditAdvisedRadio: "auditAdvised",
  protectiveClaimRadio: "protectiveClaim",
  line60Detail: "ln60Detail",
  line62Detail: "ln62Detail",
} as const;

export const DC_D40_AMENDED_FIELDS = {
  amendedCheckbox: "AMENDED",
  priorPaid: "TAX AMEND PAID",
  priorOverpayment: "TAX AMEND REF",
} as const;

export const VT_IN111_AMENDED_FIELDS = { amendedCheckbox: "Amended" } as const;

export const RI_RI1040_AMENDED_FIELDS = { amendedCheckbox: "topmostSubform[0].Page1[0].AmendedReturn[0]" } as const;

export const ND_ND1_AMENDED_FIELDS = { amendedGeneralCheckbox: "general" } as const;

const riCentsField = (dollarsField: string): string => {
  const index = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, index)}-00[0]`;
};

function parseRiMoneyCents(text: Record<string, string>, dollarsField: string, centsField?: string): number {
  const rawDollars = (text[dollarsField] ?? "0").trim();
  const rawCents = (text[centsField ?? riCentsField(dollarsField)] ?? "0").trim();
  const dollars = Number(rawDollars);
  const cents = Number(rawCents);
  if (!Number.isFinite(dollars) || !Number.isFinite(cents)) return 0;
  const sign = rawDollars.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Math.trunc(dollars)) * 100 + Math.abs(Math.trunc(cents)));
}

function setRiMoney(text: Record<string, string>, dollarsField: string, cents: number): void {
  const magnitude = Math.abs(cents);
  const dollars = Math.trunc(magnitude / 100);
  text[dollarsField] = cents < 0 ? `-${dollars}` : String(dollars);
  text[riCentsField(dollarsField)] = String(magnitude % 100).padStart(2, "0");
}

export function planMtDeDcVtRiNdAmendment(args: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  const { code, input, afterState: s, after, stateReport, report } = args;
  if (!stateReport.settlement) return undefined;
  const paid = round(stateReport.settlement.priorPaidCents);
  const prior = round(stateReport.settlement.priorOverpaymentCents);
  const federalChanged = report.rows.some((row) => row.changeCents !== 0);

  if (code === "MT") {
    const v = mapMtForm2Fields(input, s, after);
    const is2026 = (input.taxYear ?? 2025) >= 2026;
    const F = mtForm2FieldsForYear(input.taxYear);
    const A = mtForm2AmendedFieldsForYear(input.taxYear);
    const taxAfterCredits10 = parseWholeDollarsCents(v.text[F.taxAfterCredits]);
    const basePayments = sumPrinted(v.text, [F.totalWithholding, F.estimatedPayments, F.earnedIncomeCredit]);
    const totalPayments21 = sumSafeCents([basePayments, paid, -prior]);
    const due22 = Math.max(0, sumSafeCents([taxAfterCredits10, -totalPayments21]));
    const overpaid23 = Math.max(0, sumSafeCents([totalPayments21, -taxAfterCredits10]));
    v.checkboxes[A.amendedCheckbox] = true;
    v.checkboxes[A.adjustmentTypeCheckbox] = federalChanged ? "Amended#20federal#20return" : "Montana#20adjustment";
    Object.assign(v.text, {
      [A.priorPaid]: w(paid),
      [A.priorOverpayment]: w(prior),
      [F.totalPayments]: w(totalPayments21),
      [F.taxDue]: w(due22),
      [F.overpaid]: w(overpaid23),
      [F.refund]: w(overpaid23),
      [A.schVForm1]: "Form 2",
      [A.schVLine1]: "Page 1",
      [A.schVReason1]: report.explanation.slice(0, 200),
    });
    v.warnings.push("Verify Montana Form 2 Schedule V (Page 9) and attach federal Form 1040-X if applicable before filing.");
    return [
      makeEntry(
        "mt_form2",
        "MT Form 2 (Amended)",
        v,
        [A.priorPaid, A.priorOverpayment, F.totalPayments, F.taxDue, F.overpaid, F.refund, A.schVForm1, A.schVLine1, A.schVReason1],
        [A.amendedCheckbox, A.adjustmentTypeCheckbox],
        RESIDENT_SHA256.mt_form2 ?? "",
        mandatoryPagesOf(STATE_AMENDMENT_PAGE_MANIFESTS.mt_form2),
        STATE_AMENDMENT_PAGE_MANIFESTS.mt_form2,
        is2026 ? MT_2026_AMENDED_LINE_SUMS : RESIDENT_AMENDMENT_LINE_SUMS.MT,
      ),
    ];
  }

  if (code === "DE") {
    const v = mapDePitResFields(input, s, after);
    const F = dePitResFieldsForYear(input.taxYear);
    const rename = (field: string) => dePitResFieldForYear(field, input.taxYear);
    const A = deFieldsForYear(DE_PIT_RES_AMENDED_FIELDS, rename);
    const renameTerm = (term: LineSumCheck["left"][number]) => ({ ...term, field: rename(term.field) });
    const balance33 = parseWholeDollarsCents(v.text[F.balanceAfterCredits]);
    const eitc34 = parseWholeDollarsCents(v.text[F.earnedIncomeCredit]);
    const totalRefundable40 = parseWholeDollarsCents(v.text[F.totalRefundableCredits]);
    const line48 = sumSafeCents([totalRefundable40, eitc34]);
    const subtotal50 = sumSafeCents([line48, paid]);
    const netPayments53 = sumSafeCents([subtotal50, -prior]);
    const due54 = Math.max(0, sumSafeCents([balance33, -netPayments53]));
    const overpaid55 = Math.max(0, sumSafeCents([netPayments53, -balance33]));
    delete v.text[F.balanceDue];
    delete v.text[F.overpayment];
    delete v.text[F.contributions];
    delete v.text[F.appliedToNextYear];
    delete v.text[F.penaltiesInterest];
    delete v.text[F.netBalanceDue];
    delete v.text[F.netRefund];
    v.checkboxes[A.amendedCheckbox] = true;
    v.radios = {
      ...(v.radios ?? {}),
      [A.amendedFederalRadio]: federalChanged ? "true" : "false",
      [A.auditAdvisedRadio]: "false",
      [A.protectiveClaimRadio]: "No",
    };
    const explanation = report.explanation.slice(0, 500);
    Object.assign(v.text, {
      [A.totalRefundable48]: w(line48),
      [A.priorPaid49]: w(paid),
      [A.subtotal50]: w(subtotal50),
      [A.priorRefund51]: w(prior),
      [A.priorCarryover52]: w(0),
      [A.netPayments53]: w(netPayments53),
      [A.balanceDue54]: w(due54),
      [A.overpayment55]: w(overpaid55),
      [A.appliedNextYear56]: w(0),
      [A.penaltiesInterest57]: w(0),
      [A.netBalanceDue58]: w(due54),
      [A.netRefund59]: w(overpaid55),
      [A.line62Detail]: explanation,
      ...(!federalChanged ? { [A.line60Detail]: explanation } : {}),
    });
    v.warnings.push("Attach federal Form 1040-X (if amended federally) and supporting schedules with Delaware Form PIT-RES.");
    return [
      makeEntry(
        "de_pit_res",
        "DE Form PIT-RES (Amended)",
        v,
        [
          A.totalRefundable48,
          A.priorPaid49,
          A.subtotal50,
          A.priorRefund51,
          A.netPayments53,
          A.balanceDue54,
          A.overpayment55,
          A.netBalanceDue58,
          A.netRefund59,
          A.line62Detail,
        ],
        [A.amendedCheckbox],
        (input.taxYear ?? 2025) >= 2026
          ? "0e45a8eb57215a80e543665576175468352065e8bd2f3d6897694ce888e63ead"
          : (RESIDENT_SHA256.de_pit_res ?? ""),
        [0, 1, 2, 3],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.DE.map((check) => ({
          ...check,
          left: check.left.map(renameTerm),
          right: check.right.map(renameTerm),
        })),
      ),
    ];
  }

  if (code === "DC") {
    const v = mapDcD40Fields(input, s, after);
    const F = DC_D40_FIELDS;
    const A = DC_D40_AMENDED_FIELDS;
    const totalTax26 = parseWholeDollarsCents(v.text[F.totalTax]);
    const basePayments = sumPrinted(v.text, [F.totalRefundableCredits, F.withholding, F.estimatedPayments, F.extensionPayment]);
    const totalPayments36 = sumSafeCents([basePayments, paid]);
    const netPayments = sumSafeCents([totalPayments36, -prior]);
    const due37 = Math.max(0, sumSafeCents([totalTax26, -netPayments]));
    const overpaid38 = Math.max(0, sumSafeCents([netPayments, -totalTax26]));
    v.checkboxes[A.amendedCheckbox] = true;
    Object.assign(v.text, {
      [A.priorPaid]: w(paid),
      [A.priorOverpayment]: w(prior),
      [F.totalPayments]: w(totalPayments36),
      [F.taxDue]: w(due37),
      [F.overpayment]: w(overpaid38),
      [F.totalAmountDue]: w(due37),
      [F.refund]: w(overpaid38),
    });
    v.warnings.push(
      "Attach a written explanation of changes, changed DC schedules, and federal Form 1040-X if applicable with DC Form D-40.",
    );
    return [
      makeEntry(
        "dc_d40",
        "DC Form D-40 (Amended)",
        v,
        [A.priorPaid, A.priorOverpayment, F.totalPayments, F.taxDue, F.overpayment, F.totalAmountDue, F.refund],
        [A.amendedCheckbox],
        RESIDENT_SHA256.dc_d40 ?? "",
        [0, 1, 2],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.DC,
      ),
    ];
  }

  if (code === "VT") {
    const v = mapVtIn111Fields(input, s, after);
    const A = VT_IN111_AMENDED_FIELDS;
    const refundNow = round(stateReport.settlement.additionalRefundCents);
    const dueNow = round(stateReport.settlement.additionalOwedCents);
    v.checkboxes[A.amendedCheckbox] = true;
    v.warnings.push(
      `Vermont Form IN-111 reports corrected amounts on Lines 1-32, but the "For Amended Returns Only" box at the bottom of Page 2 has no fillable PDF fields; hand-enter Original refund received $${w(prior)}, Original payment $${w(paid)}, Refund due now $${w(refundNow)}, and Amount due now $${w(dueNow)}, and attach federal Form 1040-X and a written explanation.`,
    );
    return [makeEntry("vt_in111", "VT Form IN-111 (Amended)", v, [], [A.amendedCheckbox], RESIDENT_SHA256.vt_in111 ?? "", [0, 1])];
  }

  if (code === "RI") {
    const v = mapRiRi1040Fields(input, s, after);
    const F = RI_RI1040_FIELDS;
    const A = RI_RI1040_AMENDED_FIELDS;
    const riPaid = stateReport.settlement.priorPaidCents;
    const riPrior = stateReport.settlement.priorOverpaymentCents;
    const totalTax13b = parseRiMoneyCents(v.text, F.totalTax13b, F.totalTax13bCents);
    const basePayments = parseRiMoneyCents(v.text, F.totalPayments);
    const baseOtherPayments = parseRiMoneyCents(v.text, F.otherPayments);
    const totalPayments14g = sumSafeCents([basePayments, riPaid]);
    const netPayments14i = sumSafeCents([totalPayments14g, -riPrior]);
    const due15a = Math.max(0, sumSafeCents([totalTax13b, -netPayments14i]));
    const overpaid16 = Math.max(0, sumSafeCents([netPayments14i, -totalTax13b]));
    v.checkboxes[A.amendedCheckbox] = true;
    setRiMoney(v.text, F.otherPayments, sumSafeCents([baseOtherPayments, riPaid]));
    setRiMoney(v.text, F.totalPayments, totalPayments14g);
    setRiMoney(v.text, F.previouslyIssued, riPrior);
    setRiMoney(v.text, F.netPayments, netPayments14i);
    setRiMoney(v.text, F.amountDue15a, due15a);
    setRiMoney(v.text, F.totalAmountDue, due15a);
    setRiMoney(v.text, F.amountOverpaid, overpaid16);
    setRiMoney(v.text, F.refund, overpaid16);
    v.warnings.push(
      "Attach the Rhode Island Explanation of Changes supplemental page and federal Form 1040-X if applicable with Form RI-1040.",
    );
    return [
      makeEntry(
        "ri_ri1040",
        "RI Form RI-1040 (Amended)",
        v,
        [F.otherPayments, F.totalPayments, F.previouslyIssued, F.netPayments, F.amountDue15a, F.totalAmountDue, F.amountOverpaid, F.refund],
        [A.amendedCheckbox],
        RESIDENT_SHA256.ri_ri1040 ?? "",
        [0, 1, 2, 3, 4],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.RI,
      ),
    ];
  }

  if (code === "ND") {
    const v = mapNdNd1Fields(input, s, after);
    const A = ND_ND1_AMENDED_FIELDS;
    const refundNow = round(stateReport.settlement.additionalRefundCents);
    const dueNow = round(stateReport.settlement.additionalOwedCents);
    v.checkboxes[A.amendedGeneralCheckbox] = true;
    v.warnings.push(
      `North Dakota Form ND-1 reports corrected amounts with "Amended: General" checked, but has no separate prior-payment or prior-refund lines; follow ND amended-return instructions for Lines 26-28 (prior paid $${w(paid)}, prior refund $${w(prior)}, net refund $${w(refundNow)} / additional due $${w(dueNow)}) and attach a written explanation and federal Form 1040-X if applicable.`,
    );
    return [makeEntry("nd_nd1", "ND Form ND-1 (Amended)", v, [], [A.amendedGeneralCheckbox], RESIDENT_SHA256.nd_nd1 ?? "", [0, 1])];
  }

  return undefined;
}
