import { sumSafeCents } from "../../tax/core/money.js";
import type { FormFieldValues } from "../field-format.js";
import type { PdfFillDiagnostic } from "../pdf/pdf-merge.js";
import { exactLineSums, type LineSumCheck, type LineSumTerm, RESIDENT_AMENDMENT_LINE_SUMS } from "./state-amendment-line-sums.js";

export { exactLineSums, type LineSumCheck, RESIDENT_AMENDMENT_LINE_SUMS };

export interface AmendmentPageManifest {
  readonly corePages: readonly number[];
  readonly mandatoryAmendmentPages: readonly number[];
  readonly conditionalSchedulePages: readonly number[];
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

export function sumWholeDollarsCents(text: Record<string, string>, fields: readonly string[]): number {
  return sumSafeCents(fields.map((f) => parseWholeDollarsCents(text[f])));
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
  if (term.negField) {
    const negText = (readback.text[term.negField] ?? "").trim();
    const negCheck = readback.checkboxes[term.negField];
    if (negText === "-" || negCheck === true || (typeof negCheck === "string" && negCheck !== "" && negCheck !== "Off")) {
      amount = -Math.abs(amount);
    }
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
    const expectedRight = check.floorZero ? Math.max(0, right.total) : right.total;
    if (Math.abs(left.total - expectedRight) > (check.maxRoundingDiffDollars ?? 0)) {
      return `${entry.label} line-sum check "${check.label}" failed (left=${left.total}, right=${expectedRight}).`;
    }
  }
  return undefined;
}
