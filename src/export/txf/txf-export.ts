import { foldForDetection } from "../../redaction/index.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { stripContactPii } from "../contact-pii.js";
import { txfCostBasisCents } from "../federal/txf-capital-amounts.js";
import { reconcileTxfExport } from "../reconcile/runtime-reconcile.js";
import type { TxfRecord } from "./txf-record.js";
import { buildCategorizedTxfRecords, type CategorizedTxfRecords, type TxfRecordBuildOptions } from "./txf-records.js";

export { txfCostBasisCents };

const LINE_BREAK = "\r\n";
const RECORD_END = "^";
const IDENTIFIER_SEPARATOR = /(?<=[\d*-])[\u0000-\u001f\u007f\u0085\u2028\u2029^]+(?=[\d*-])/g;
const LABEL_SEPARATOR = /[\u0000-\u0020\u007f\u0085\u2028\u2029^\s]+/g;
const SSN = /(?:\d{3}|\*{3})-(?:\d{2}|\*{2})-(?:\d{4}|\*{4})/g;
const EIN = /\d{2}-\d{7}/g;
const PO_BOX = /\b(?:P\.? *O\.? *|Post Office )Box +#?\d+[A-Z]?\b/gi;
const STREET_SUFFIX =
  /\b\d{1,8} (?:[\p{L}\p{M}\d.'’-]+ ){1,6}?(?:street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|lane|ln|court|ct|way|parkway|pkwy|place|pl|terrace|ter|circle|cir|highway|hwy|trail|trl|square|sq|plaza|loop|pike)\b\.?(?:,? +(?:(?:apartment|apt|unit|suite|ste|floor|fl|building|bldg|room|rm)\b\.? *#?|#)[A-Z\d-]+\b)?/giu;
const STREET_PREFIX = /\b\d{1,8} (?:rue|avenue|boulevard|chemin|impasse|route|calle|via) [\p{L}\p{M}.'’-]+(?: [\p{L}\p{M}.'’-]+){0,5}/giu;
const ACCOUNT_NUMBER = /\d{6,}/g;
const MAX_LABEL_LENGTH = 80;

function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

function safeLabel(value: string, fallback: string): string {
  const separated = value.replace(IDENTIFIER_SEPARATOR, "").replace(LABEL_SEPARATOR, " ");
  const cleaned = stripContactPii(foldForDetection(separated))
    .replace(SSN, " ")
    .replace(EIN, " ")
    .replace(PO_BOX, " ")
    .replace(STREET_SUFFIX, " ")
    .replace(STREET_PREFIX, " ")
    .replace(ACCOUNT_NUMBER, " ")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, MAX_LABEL_LENGTH)
    .trim();
  return cleaned || fallback;
}

function renderRecord(record: TxfRecord): string[] {
  const lines = [
    `T${record.type}`,
    `N${record.code}`,
    ...(record.copy !== undefined ? [`C${record.copy}`] : []),
    `L${record.line}`,
    ...(record.type === "D" ? [`P${record.description}`, ...(record.dates ?? []).map((date) => `D${date}`)] : []),
    ...record.amounts.map((amount) => `$${formatCents(amount)}`),
    ...(record.type === "S" ? [`P${record.description}`] : []),
    RECORD_END,
  ];
  return lines;
}

export function categorizedTxfRecords(
  rawInput: TaxReturnInput,
  result?: TaxCalculationResult,
  options?: TxfRecordBuildOptions,
): { input: TaxReturnInput; recordsByCategory: CategorizedTxfRecords } {
  return buildCategorizedTxfRecords(rawInput, result, safeLabel, options);
}

export function exportTxf(rawInput: TaxReturnInput, result?: TaxCalculationResult, options?: TxfRecordBuildOptions): string {
  const { input, recordsByCategory } = categorizedTxfRecords(rawInput, result, options);
  const records = [
    ...recordsByCategory.form_1099_int,
    ...recordsByCategory.form_1099_div,
    ...recordsByCategory.form_8949,
    ...recordsByCategory.w2,
    ...recordsByCategory.form_1099_r,
    ...recordsByCategory.form_1099_nec,
    ...recordsByCategory.schedule_a,
    ...recordsByCategory.schedule_c,
    ...recordsByCategory.schedule_e,
    ...recordsByCategory.k1,
    ...recordsByCategory.form_1099_g,
    ...recordsByCategory.form_1099_misc,
    ...recordsByCategory.ssa_1099,
    ...recordsByCategory.form_1098_e,
  ];
  const output = ["V042", "ATaxHarness", `D12/31/${input.taxYear}`, RECORD_END, ...records.flatMap(renderRecord)].join(LINE_BREAK);
  if (result) {
    reconcileTxfExport(input, result, output);
  }
  return output;
}
