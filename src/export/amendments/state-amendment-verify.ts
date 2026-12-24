import type { FormFieldValues } from "../field-format.js";
import type { PdfFillDiagnostic } from "../pdf/pdf-merge.js";

export interface AmendmentPageManifest {
  readonly corePages: readonly number[];
  readonly mandatoryAmendmentPages: readonly number[];
  readonly conditionalSchedulePages: readonly number[];
}

interface LineSumTerm {
  field: string;
  sign?: 1 | -1;
  negField?: string;
  centsField?: string;
}

export interface LineSumCheck {
  label: string;
  left: readonly LineSumTerm[];
  right: readonly LineSumTerm[];
}

export interface OfficialAmendedFormEntry {
  templateKey: string;
  label: string;
  values: FormFieldValues;
  reconcileFields: readonly [string, string][];
  reconcileCheckboxes?: readonly string[];
  reconcileRadios?: readonly [string, string][];
  reconcileLineSums?: readonly LineSumCheck[];
  pageIndices: readonly number[];
  pageManifest?: AmendmentPageManifest;
  expectedTemplateSha256?: string;
}

export function makeAmendedFormEntry(
  templateKey: string,
  label: string,
  values: FormFieldValues,
  fields: readonly string[],
  checkboxes: readonly string[],
  expectedTemplateSha256: string,
  pageIndices: readonly number[],
  pageManifest?: AmendmentPageManifest,
  reconcileLineSums?: readonly LineSumCheck[],
): OfficialAmendedFormEntry {
  return {
    templateKey,
    label,
    values,
    pageIndices,
    ...(pageManifest ? { pageManifest } : {}),
    expectedTemplateSha256,
    reconcileFields: reconcilePairs(values, fields),
    reconcileCheckboxes: checkboxes,
    reconcileRadios: reconcileRadioPairs(values, Object.keys(values.radios ?? {})),
    ...(reconcileLineSums ? { reconcileLineSums } : {}),
  };
}

export const NJ_1040X_2025_TEMPLATE_SHA256 = "db4c04403083cd1323f1339567b24712bcf5ddedb483eb9371905274ae7a273d";
export const NY_IT201X_2025_TEMPLATE_SHA256 = "2a65eb64b735ed0e6b96c51e5eee8b90999ca9e44e37435c4834dd31fcae5ab9";
export const NJ_1040X_FORM_PAGE_INDICES = [5, 6, 7, 8] as const;

const term = (field: string, sign: 1 | -1 = 1, negField?: string, centsField?: string): LineSumTerm => ({
  field,
  ...(sign === -1 ? { sign } : {}),
  ...(negField ? { negField } : {}),
  ...(centsField ? { centsField } : {}),
});
const terms = (fields: readonly string[]): LineSumTerm[] => fields.map((f) => term(f));
const sumCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({ label, left, right });
const coq = (n: number, sign: 1 | -1 = 1) => term(`Form Question ${n}`, sign);
const RI_P2 = "topmostSubform[0].Page2[0].";
const riTerm = (name: string, sign: 1 | -1 = 1, centsName?: string): LineSumTerm =>
  term(`${RI_P2}${name}[0]`, sign, undefined, `${RI_P2}${centsName ?? `${name}-00`}[0]`);

export const RESIDENT_AMENDMENT_LINE_SUMS = {
  OH: [
    sumCheck("L17 = L14 + L15 + L16", [term("L17")], terms(["L14", "L15", "L16"])),
    sumCheck("L19 = L17 - L18", [term("L19", 1, "L19_NEG")], [term("L17"), term("L18", -1)]),
    sumCheck("L23 - L20 = L19 - L13", [term("L23"), term("L20", -1)], [term("L19", 1, "L19_NEG"), term("L13", -1)]),
    sumCheck("L22 = L20", [term("L22")], [term("L20")]),
    sumCheck("L26 = L23", [term("L26")], [term("L23")]),
  ],
  MI: [
    sumCheck(
      "Line 34 = sum(Lines 26..33c)",
      [term("Line 34")],
      terms(["Line 26", "Line 27", "Line 28b", "Line 29", "Line 30", "Line 31", "Line 32", "Line 33c"]),
    ),
    sumCheck("Line 37 - Line 36 = Line 34 - Line 25", [term("Line 37"), term("Line 36", -1)], [term("Line 34"), term("Line 25", -1)]),
    sumCheck("Line 39 = Line 37 - Line 38", [term("Line 39")], [term("Line 37"), term("Line 38", -1)]),
  ],
  MN: [
    sumCheck(
      "Line 24 = sum(15C..22C) + Line 23",
      [term("24")],
      terms(["undefined_13", "undefined_14", "1_11", "2_11", "1_13", "2_13", "1_15", "2_15", "23"]),
    ),
    sumCheck("Line 26 = Line 24 - Line 25", [term("26")], [term("24"), term("25", -1)]),
    sumCheck("Line 27 - Line 29 = Line 26 - Line 14C", [term("27"), term("29", -1)], [term("26"), term("undefined_11", -1)]),
    sumCheck("Line 31 = Line 29 + Line 30", [term("31")], terms(["29", "30"])),
    sumCheck("Line 33 = Line 31 + Line 32", [term("33")], terms(["31", "32"])),
  ],
  CO: [
    sumCheck(
      "Line 33 = sum(Lines 24..32)",
      [coq(33)],
      [24, 25, 26, 27, 44, 29, 30, 31, 32].map((n) => coq(n)),
    ),
    sumCheck("Line 39 = Line 33 + Line 38", [coq(39)], [coq(33), coq(38)]),
    sumCheck("Line 40 - Line 42 = Line 39 - Line 23", [coq(40), coq(43, -1)], [coq(39), coq(23, -1)]),
    sumCheck("Line 46 = Line 44 + Line 45", [coq(48)], [coq(46), coq(47)]),
    sumCheck(
      "Line 50 = sum(Lines 46..49)",
      [coq(59)],
      [48, 49, 50, 58].map((n) => coq(n)),
    ),
    sumCheck("Line 53 = Line 51 + Line 52", [coq(53)], [coq(51), coq(52)]),
    sumCheck("Line 55 = Line 53 - Line 54", [coq(55)], [coq(53), coq(54, -1)]),
  ],
  AL: [
    sumCheck(
      "TOTPMT = TOTALWH + ESTMEXTSIONPMT + REFUNDABLERC + AMENDEDPAYMENTS",
      [term("TOTPMT")],
      terms(["TOTALWH", "ESTMEXTSIONPMT", "REFUNDABLERC", "AMENDEDPAYMENTS"]),
    ),
    sumCheck(
      "ADJUSTEDTOTALPAYMENTS = TOTPMT - AMENDEDRETURNONLY",
      [term("ADJUSTEDTOTALPAYMENTS")],
      [term("TOTPMT"), term("AMENDEDRETURNONLY", -1)],
    ),
    sumCheck(
      "OVERPAID - AMTOWE = ADJUSTEDTOTALPAYMENTS - TOTTAXLIB",
      [term("OVERPAID"), term("AMTOWE", -1)],
      [term("ADJUSTEDTOTALPAYMENTS"), term("TOTTAXLIB", -1)],
    ),
    sumCheck("REFTOYOU = OVERPAID", [term("REFTOYOU")], [term("OVERPAID")]),
  ],
  AR: [
    sumCheck("Line 44 = Line 39a + Line 40 + Prior Paid", [term("F_NR-3-7")], terms(["F_NR-3-1", "F_NR-3-2", "F_NR-3-4"])),
    sumCheck("Line 46 = Line 44 - Prior Refund", [term("F_NR-3-9")], [term("F_NR-3-7"), term("F_NR-3-8", -1)]),
    sumCheck(
      "Line 47 - Line 51 = Line 46 - Line 38",
      [term("F_NR-3-10"), term("F_NR-3-14", -1)],
      [term("F_NR-3-9"), term("F_NR0-2-74", -1)],
    ),
    sumCheck("Line 50 = Line 47", [term("F_NR-3-13")], [term("F_NR-3-10")]),
    sumCheck("Line 52c = Line 51", [term("F_NR-3-17")], [term("F_NR-3-14")]),
  ],
  UT: [
    sumCheck("Line 32 = Line 27 + Line 29", [term("40 Line 32")], terms(["40 Line 27", "40 Line 29"])),
    sumCheck("Line 38 = Line 33 + Line 34 + Line 35", [term("40 Line 38")], terms(["40 Line 33", "40 Line 34", "40 Line 35"])),
    sumCheck(
      "Line 42 - Line 39 = Line 38 - Line 32",
      [term("40 Line 42"), term("40 Line 39", -1)],
      [term("40 Line 38"), term("40 Line 32", -1)],
    ),
    sumCheck("Line 41 = Line 39", [term("40 Line 41")], [term("40 Line 39")]),
  ],
  ID: [
    sumCheck(
      "Line 50 = Line 43 + Line 46 + Line 47",
      [term("PymntOtherCreditL50 Total 3")],
      terms(["FoodCreditL43-1 Amount 1", "PymntOtherCreditL46", "PymntOtherCreditL47"]),
    ),
    sumCheck(
      "Line 55 - Line 54 = Line 50 - Line 41",
      [term("TxDueRefundL55"), term("TxDueRefundL54", -1)],
      [term("PymntOtherCreditL50 Total 3"), term("DonationsL41", -1)],
    ),
    sumCheck("AmendL58 = Line 54 - Line 55", [term("AmendL58")], [term("TxDueRefundL54"), term("TxDueRefundL55", -1)]),
    sumCheck("AmendL61 = AmendL58 + AmendL59 - AmendL60", [term("AmendL61")], [term("AmendL58"), term("AmendL59"), term("AmendL60", -1)]),
  ],
  NE: [
    sumCheck("Line 53 = sum(36..44) + Line 52", [term("53")], terms(["36", "37", "38", "39", "40", "42", "44", "52"])),
    sumCheck("Line 55 = Line 53 - Line 54", [term("55")], [term("53"), term("54", -1)]),
    sumCheck("Line 60 - Line 59 = Line 55 - Line 35", [term("60"), term("59", -1)], [term("55"), term("35", -1)]),
    sumCheck("Line 63 = Line 60", [term("63")], [term("60")]),
  ],
  MT: [
    sumCheck(
      "Line 21 = Line 11 + Line 12 + Line 15 + Line 18 - Line 20",
      [term("Page 1 Line 21")],
      [term("Page 1 Line 11"), term("Page 1 Line 12"), term("Page 1 Line 15"), term("Page 1 Line 18"), term("Page 1 Line 20", -1)],
    ),
    sumCheck(
      "Line 23 - Line 22 = Line 21 - Line 10",
      [term("Page 1 Line 23"), term("Page 1 Line 22", -1)],
      [term("Page 1 Line 21"), term("Page 1 Line 10", -1)],
    ),
    sumCheck("Line 26 = Line 23", [term("Page 1 Line 26")], [term("Page 1 Line 23")]),
  ],
  DE: [
    sumCheck("Line 48 = Line 40 + Line 34", [term("ln48ColB")], terms(["ln40ColB", "ln34ColB"])),
    sumCheck("Line 50 = Line 48 + Line 49", [term("ln50ColB")], terms(["ln48ColB", "ln49ColB"])),
    sumCheck("Line 53 = Line 50 - Line 51 - Line 52", [term("ln53ColB")], [term("ln50ColB"), term("ln51ColB", -1), term("ln52ColB", -1)]),
    sumCheck("Line 55 - Line 54 = Line 53 - Line 33", [term("ln55ColB"), term("ln54ColB", -1)], [term("ln53ColB"), term("ln33ColB", -1)]),
    sumCheck("Line 58 = Line 54 + Line 57", [term("ln58ColB")], terms(["ln54ColB", "ln57ColB"])),
    sumCheck("Line 59 = Line 55 - Line 56", [term("ln59ColB")], [term("ln55ColB"), term("ln56ColB", -1)]),
  ],
  DC: [
    sumCheck(
      "TOTAL_PAYMENT = TOTALCR + DC_TAX_WITHHELD + EST_PMT + EXTEN + TAX AMEND PAID",
      [term("TOTAL_PAYMENT")],
      terms(["TOTALCR", "DC_TAX_WITHHELD", "EST_PMT", "EXTEN", "TAX AMEND PAID"]),
    ),
    sumCheck(
      "OVERPAYMENT - TAX_DUE = TOTAL_PAYMENT - TAX AMEND REF - D40_Line_26",
      [term("OVERPAYMENT"), term("TAX_DUE", -1)],
      [term("TOTAL_PAYMENT"), term("TAX AMEND REF", -1), term("D40_Line_26", -1)],
    ),
    sumCheck("TOTAL AMOUNT DUE = TAX_DUE", [term("TOTAL AMOUNT DUE")], [term("TAX_DUE")]),
    sumCheck("NET_REFUND = OVERPAYMENT", [term("NET_REFUND")], [term("OVERPAYMENT")]),
  ],
  WI: [
    sumCheck(
      "Line 37 = sum(Lines 28..36)",
      [term("37")],
      terms(["line28", "line29", "line30", "line31a", "line31b", "line32", "33", "34", "35", "36"]),
    ),
    sumCheck("Line 39 = Line 37 - Line 38", [term("39")], [term("37"), term("38", -1)]),
    sumCheck("Line 40 - Line 43 = Line 39 - Line 27", [term("40"), term("43", -1)], [term("39"), term("27", -1)]),
    sumCheck("Line 41 = Line 40 - Line 42", [term("41")], [term("40"), term("42", -1)]),
    sumCheck("Line 45 = Line 43 + Line 44", [term("45")], terms(["43", "44"])),
  ],
  RI: [
    sumCheck(
      "Line 14g = sum(14a..14f)",
      [riTerm("TotalPaymentsAndCredits")],
      [
        riTerm("RIWithholding"),
        riTerm("EstimatedTaxPayments"),
        riTerm("PropertyTaxReliefCredit"),
        riTerm("RIEarnedIncomeCredit"),
        riTerm("RIResidentialLeadPaintCredit"),
        riTerm("OtherPayments"),
      ],
    ),
    sumCheck(
      "Line 14i = Line 14g - Line 14h",
      [riTerm("NetPayments")],
      [riTerm("TotalPaymentsAndCredits"), riTerm("PreviouslyIssuedRefunds", -1)],
    ),
    sumCheck(
      "Line 16 - Line 15a = Line 14i - Line 13b",
      [riTerm("AmountOverpaid"), riTerm("AmountDue", -1)],
      [riTerm("NetPayments"), riTerm("TotalRITax", -1, "RIIncomeTax-00")],
    ),
    sumCheck("Line 15c = Line 15a + Line 15b", [riTerm("TotalAmountDue")], [riTerm("AmountDue"), riTerm("UnderestimatingInterestDue")]),
    sumCheck("Line 17 = Line 16 - Line 18", [riTerm("AmountToBeRefunded")], [riTerm("AmountOverpaid"), riTerm("AmountToBeApplied", -1)]),
  ],
} as const;

const BLOCKING_FILL_DIAGNOSTIC_CODES = new Set([
  "missing_field",
  "wrong_field_type",
  "numeric_truncation",
  "readback_mismatch",
  "pdf_field_error",
]);

export function parseWholeDollarsCents(raw: string | undefined): number {
  const n = Number((raw ?? "0").trim());
  return Number.isFinite(n) ? Math.trunc(n) * 100 : 0;
}

export function reconcilePairs(
  values: FormFieldValues,
  required: readonly string[],
  optional: readonly string[] = [],
): Array<[string, string]> {
  const out: Array<[string, string]> = required.map((k) => [k, values.text[k] ?? "0"]);
  for (const k of optional) {
    const val = values.text[k];
    if (val !== undefined) out.push([k, val]);
  }
  return out;
}

export function reconcileRadioPairs(values: FormFieldValues, keys: readonly string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const k of keys) {
    const val = values.radios?.[k];
    if (typeof val === "string") out.push([k, val]);
  }
  return out;
}

export function findBlockingFillDiagnostics(diagnostics: readonly PdfFillDiagnostic[]): PdfFillDiagnostic[] {
  return diagnostics.filter((d) => BLOCKING_FILL_DIAGNOSTIC_CODES.has(d.code));
}

function readLineSumTerm(readback: FormFieldValues, term: LineSumTerm): { ok: true; value: number } | { ok: false; raw: string } {
  const raw = (readback.text[term.field] ?? "").trim();
  if (term.centsField) {
    const rawCents = (readback.text[term.centsField] ?? "").trim();
    if (raw === "" && rawCents === "") return { ok: true, value: 0 };
    if (raw !== "" && !/^-?\d+$/.test(raw)) return { ok: false, raw };
    if (rawCents !== "" && !/^\d{1,2}$/.test(rawCents)) return { ok: false, raw: rawCents };
    const dollars = raw === "" ? 0 : Number(raw);
    const cents = rawCents === "" ? 0 : Number(rawCents);
    const sign = raw.startsWith("-") ? -1 : 1;
    const totalCents = sign * (Math.abs(dollars) * 100 + cents);
    return { ok: true, value: (term.sign ?? 1) * totalCents };
  }
  if (raw === "") return { ok: true, value: 0 };
  if (!/^-?\d+$/.test(raw)) return { ok: false, raw };
  let amount = Number(raw);
  if (term.negField && (readback.text[term.negField] ?? "").trim() === "-") {
    amount = -Math.abs(amount);
  }
  return { ok: true, value: (term.sign ?? 1) * amount };
}

function sumLineTerms(
  readback: FormFieldValues,
  terms: readonly LineSumTerm[],
): { ok: true; total: number } | { ok: false; field: string; raw: string } {
  let total = 0;
  for (const term of terms) {
    const parsed = readLineSumTerm(readback, term);
    if (!parsed.ok) return { ok: false, field: term.field, raw: parsed.raw };
    total += parsed.value;
  }
  return { ok: true, total };
}

export function verifyReconciliation(entry: OfficialAmendedFormEntry, readback: FormFieldValues): string | undefined {
  for (const [field, expected] of entry.reconcileFields) {
    const actual = (readback.text[field] ?? "").trim();
    if (actual !== expected.trim()) {
      return `${entry.label} field "${field}" readback mismatch (expected "${expected}", got "${actual}").`;
    }
  }
  for (const checkbox of entry.reconcileCheckboxes ?? []) {
    const actual = readback.checkboxes[checkbox];
    if (actual !== true && (typeof actual !== "string" || actual === "Off")) {
      return `${entry.label} checkbox "${checkbox}" was not set.`;
    }
  }
  for (const [radio, expected] of entry.reconcileRadios ?? []) {
    const actual = readback.radios?.[radio];
    if (actual !== expected) {
      return `${entry.label} radio "${radio}" readback mismatch (expected "${expected}", got "${String(actual ?? "")}").`;
    }
  }
  for (const check of entry.reconcileLineSums ?? []) {
    const left = sumLineTerms(readback, check.left);
    if (!left.ok) {
      return `${entry.label} line-sum check "${check.label}" non-numeric field "${left.field}" ("${left.raw}").`;
    }
    const right = sumLineTerms(readback, check.right);
    if (!right.ok) {
      return `${entry.label} line-sum check "${check.label}" non-numeric field "${right.field}" ("${right.raw}").`;
    }
    if (left.total !== right.total) {
      return `${entry.label} line-sum check "${check.label}" failed (left=${left.total}, right=${right.total}).`;
    }
  }
  return undefined;
}
