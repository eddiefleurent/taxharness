import { MAX_TAX_FORM_RECORDS } from "../../tax/core/schemas.js";

const MAX_SUBMIT_TOTAL_ROWS = 10_000;
export const MAX_PRE_DEDUPE_FORM_ROWS = 5 * MAX_TAX_FORM_RECORDS;

export function createRowBudgetTracker(): (key: string, count: number) => string | undefined {
  let totalRows = 0;
  const perForm = new Map<string, number>();
  return (key, count) => {
    totalRows += count;
    if (totalRows > MAX_SUBMIT_TOTAL_ROWS) return "Invalid documents: too many records.";
    if (key === "capitalLots") return undefined;
    const next = (perForm.get(key) ?? 0) + count;
    perForm.set(key, next);
    if (next > MAX_PRE_DEDUPE_FORM_ROWS) {
      return `Invalid documents: too many ${key} records (${next} exceeds pre-dedupe limit of ${MAX_PRE_DEDUPE_FORM_ROWS}).`;
    }
    return undefined;
  };
}

export const DOCUMENT_METADATA_KEYS = [
  "sourcePath",
  "filename",
  "documentId",
  "pageNumber",
  "pageCount",
  "pageKind",
  "taxYear",
  "legibility",
  "formTypes",
  "uncertainFields",
  "note",
] as const;

const FORM_TYPE_KEYS = new Map<string, string>([
  ["w-2", "w2s"],
  ["1099-int", "form1099Ints"],
  ["1099-div", "form1099Divs"],
  ["1099-b", "capitalLots"],
  ["1099-da", "capitalLots"],
  ["1099-r", "form1099Rs"],
  ["1099-nec", "form1099Necs"],
  ["1099-misc", "form1099Miscs"],
  ["1099-g", "form1099Gs"],
  ["1099-k", "form1099Ks"],
  ["1099-q", "form1099Qs"],
  ["1099-sa", "form1099SAs"],
  ["1099-ltc", "form1099Ltcs"],
  ["1099-c", "form1099Cs"],
  ["k-1", "scheduleK1s"],
  ["1098", "form1098s"],
  ["1098-e", "form1098Es"],
  ["1098-t", "form1098Ts"],
  ["1095-a", "form1095As"],
  ["ssa-1099", "ssa1099s"],
  ["w-2g", "formW2Gs"],
  ["3921", "form3921s"],
  ["3922", "form3922s"],
]);

export const KIND_KEYS = new Map<string, string>([
  ["w2", "w2s"],
  ["1099_int", "form1099Ints"],
  ["1099_div", "form1099Divs"],
  ["1099_b", "capitalLots"],
  ["crypto", "capitalLots"],
  ["1099_r", "form1099Rs"],
  ["1099_nec", "form1099Necs"],
  ["1099_misc", "form1099Miscs"],
  ["1099_g", "form1099Gs"],
  ["1099_k", "form1099Ks"],
  ["1099_q", "form1099Qs"],
  ["1099_sa", "form1099SAs"],
  ["1099_ltc", "form1099Ltcs"],
  ["1099_c", "form1099Cs"],
  ["schedule_k1", "scheduleK1s"],
  ["form_1098", "form1098s"],
  ["1098_e", "form1098Es"],
  ["1098_t", "form1098Ts"],
  ["1095_a", "form1095As"],
  ["ssa_1099", "ssa1099s"],
  ["w2_g", "formW2Gs"],
  ["form_3921", "form3921s"],
  ["form_3922", "form3922s"],
]);

function normalizeFormName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^(?:form|schedule)[\s._-]+/, "")
    .replace(/[\s._-]+/g, "");
}

const NORMALIZED_FORM_TARGETS = new Map<string, string>([
  ...[...FORM_TYPE_KEYS.entries()].map(([key, target]): [string, string] => [normalizeFormName(key), target]),
  ...[...KIND_KEYS.entries()].map(([key, target]): [string, string] => [normalizeFormName(key), target]),
]);

export const ACCEPTED_FORM_TYPES = [...FORM_TYPE_KEYS.keys()].join(", ");
export const ACCEPTED_KINDS = [...KIND_KEYS.keys()].join(", ");

export function resolveFormTarget(raw: string): string | undefined {
  const normalized = normalizeFormName(raw);
  if (normalized === "5498") return "unsupported";
  return NORMALIZED_FORM_TARGETS.get(normalized);
}

export function canonicalBrokerFormType(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const normalized = normalizeFormName(raw);
  if (normalized === "1099da") return "1099-da";
  if (normalized === "1099b") return "1099-b";
  return raw.trim().toLowerCase();
}
