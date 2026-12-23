import { type Rows, retained } from "./native-pdf-empty-rows.js";
import { moneySignature, moneySignatureEntries, type NormalizedPage } from "./native-pdf-money.js";
import { RECORD_ARRAY_KEYS } from "./native-pdf-schema.js";

export const COUNT_DISPUTE_SHAPES = [
  "count_all_zero_extra",
  "count_continuation_extra",
  "count_flagged_summary_extra",
  "count_total_label_extra",
  "count_distinct_nonzero_extra",
] as const;

export type CountDisputeShape = (typeof COUNT_DISPUTE_SHAPES)[number];

const ANONYMOUS_DISPUTE_KEY = new RegExp(
  `^(?:other|candidate_parse_failure|taxYear|legibility|(?:${[...RECORD_ARRAY_KEYS, "priorYearForm1040"].join("|")})\\.(?:count|amounts|fields|accountLast4|(?:${COUNT_DISPUTE_SHAPES.join("|")})))$`,
);

export function sanitizeDisputeKeys(keys: readonly string[]): string[] {
  return keys.filter((key) => ANONYMOUS_DISPUTE_KEY.test(key));
}

const TOTAL_LABEL = /\b(?:sub-?totals?|totals?|summary|combined)\b/i;

function shapeOf(row: Record<string, unknown>, page: NormalizedPage): CountDisputeShape {
  const hasTaxFlag = row.voided === true || row.corrected === true || (Array.isArray(row.states) && row.states.length > 0);
  if (!hasTaxFlag && moneyFree(row)) return "count_all_zero_extra";
  if (page.pageKind === "continuation") return "count_continuation_extra";
  if (row.isSummary === true) return "count_flagged_summary_extra";
  if (typeof row.label === "string" && TOTAL_LABEL.test(row.label)) return "count_total_label_extra";
  return "count_distinct_nonzero_extra";
}

function moneyFree(row: object): boolean {
  return moneySignatureEntries(row).every(([, value]) => value === 0);
}

function extraRows(larger: Rows, smaller: Rows): Rows {
  const open = new Map<string, number>();
  for (const row of smaller) open.set(moneySignature(row), (open.get(moneySignature(row)) ?? 0) + 1);
  return larger.filter((row) => {
    const sig = moneySignature(row);
    const left = open.get(sig) ?? 0;
    if (left > 0) open.set(sig, left - 1);
    return left === 0;
  });
}

export function countDisputeShapeKeys(a: NormalizedPage, b: NormalizedPage, disputes: readonly string[]): string[] {
  const keys = new Set<string>();
  for (const key of RECORD_ARRAY_KEYS) {
    if (!disputes.includes(`${key} (record count)`)) continue;
    const left = retained(key, a, b).rows;
    const right = retained(key, b, a).rows;
    const [larger, smaller, page] = left.length >= right.length ? ([left, right, a] as const) : ([right, left, b] as const);
    for (const row of extraRows(larger, smaller)) keys.add(`${key}.${shapeOf(row, page)}`);
  }
  return [...keys];
}
