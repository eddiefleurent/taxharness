import type { McpToolDefinition } from "./core/protocol.js";

export const TOOL_SEARCH_ALIASES: Readonly<Record<string, readonly string[]>> = {
  taxharness_workspace_confirm: ["w-2", "confirm", "approve", "signoff"],
  taxharness_reconcile_equity_comp: ["w-2", "1099-b", "rsu", "espp", "iso", "nso", "equity", "stock options", "3921", "3922"],
  taxharness_fill_wallet_basis: [
    "1099-da",
    "crypto",
    "bitcoin",
    "btc",
    "eth",
    "ethereum",
    "digital asset",
    "wallet",
    "cost basis",
    "fifo",
    "hifo",
  ],
  taxharness_amend_return: ["1040-x", "amend", "amended", "amendment", "superseding"],
  taxharness_ingest_files: ["w-2", "k-1", "schedule k-1", "1099", "1098", "pdf", "csv", "upload", "import", "extract"],
  taxharness_submit_extraction: ["k-1", "schedule k-1", "1099-c", "1099-ltc", "partnership", "s-corp", "ocr", "extract"],
  taxharness_txf: ["turbotax", "hrblock", "taxact", "txf"],
  taxharness_transfer_sheet: ["turbotax", "freetaxusa", "hrblock", "manual entry"],
  taxharness_reconcile_external: ["turbotax", "freetaxusa", "hrblock", "cpa", "provider"],
  taxharness_inspect_wash_sales: ["1099-b", "8949", "wash sale", "wash-sale", "capital loss"],
  taxharness_filing_packet: ["8949", "schedule d", "schedule b", "pdf", "paper", "mail", "freetaxusa"],
  taxharness_calculate: ["1040", "federal", "state", "refund", "owe"],
  taxharness_cross_check: ["transcript", "verify", "compare"],
  taxharness_second_opinion: ["audit", "review", "filed"],
  taxharness_check_gaps: ["missing", "opportunities", "deductions", "credits"],
  taxharness_explain_line: ["schedule", "worksheet", "citation", "trace"],
};

const SEGMENT_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const HYPHENATED_FORM_RE = /^(?:[a-z]+-\d+[a-z]?|\d+[a-z]?-[a-z0-9]+)$/;
const LETTER_FORM_COMPACT_RE = /^(w|k)(\d+[a-z]?)$/;
const LETTER_FORM_PLURAL_RE = /^(w|k)-?(\d+)s$/;
const NUMERIC_FORM_COMPACT_RE = /^(1040|1095|1098|1099|5498)([a-z]{1,4})$/;
const NUMERIC_FORM_PLURAL_RE = /^(\d{4})s$/;
const ALPHA_RE = /^[a-z]+$/;

function normalizeFormToken(raw: string): string | undefined {
  const letterPlural = LETTER_FORM_PLURAL_RE.exec(raw);
  if (letterPlural) return `${letterPlural[1]}-${letterPlural[2]}`;
  if (HYPHENATED_FORM_RE.test(raw)) return raw;
  const letterCompact = LETTER_FORM_COMPACT_RE.exec(raw);
  if (letterCompact) return `${letterCompact[1]}-${letterCompact[2]}`;
  const numericCompact = NUMERIC_FORM_COMPACT_RE.exec(raw);
  if (numericCompact) return `${numericCompact[1]}-${numericCompact[2]}`;
  return undefined;
}

function isFormToken(token: string): boolean {
  return HYPHENATED_FORM_RE.test(token);
}

function splitCamelCase(text: string): string {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
}

function collectTokens(text: string, includeWholeHyphenated: boolean): string[] {
  const out: string[] = [];
  const lower = text.toLowerCase();
  const segments = lower.match(SEGMENT_RE) ?? [];
  for (const segment of segments) {
    const form = normalizeFormToken(segment);
    if (form) {
      out.push(form);
      continue;
    }
    const numericPlural = NUMERIC_FORM_PLURAL_RE.exec(segment);
    if (numericPlural?.[1]) {
      out.push(numericPlural[1]);
      continue;
    }
    if (segment.includes("-")) {
      if (includeWholeHyphenated && segment.length > 1) out.push(segment);
      for (const part of segment.split("-")) {
        if (part.length > 1 && part !== "taxharness") out.push(part);
      }
      continue;
    }
    if (segment.length > 1 && segment !== "taxharness") out.push(segment);
  }
  return out;
}

function tokenizeQuery(query: string): string[] {
  const unique = new Set<string>();
  for (const token of collectTokens(splitCamelCase(query), false)) unique.add(token);
  return [...unique];
}

function indexField(text: string): Set<string> {
  const set = new Set<string>();
  for (const token of collectTokens(text, true)) set.add(token);
  for (const token of collectTokens(splitCamelCase(text), true)) set.add(token);
  return set;
}

function fieldPoints(field: ReadonlySet<string>, word: string, exactWeight: number, boundaryWeight: number): number {
  if (field.has(word)) return exactWeight;
  if (isFormToken(word) || !ALPHA_RE.test(word)) return 0;
  if (word.length >= 3 && (field.has(`${word}s`) || field.has(`${word}es`))) return boundaryWeight;
  if (word.length >= 4) {
    for (const token of field) {
      if (token.startsWith(word)) return boundaryWeight;
    }
  }
  return 0;
}

function scoreTool(tool: McpToolDefinition, category: string, words: readonly string[]): number {
  const nameTokens = indexField(tool.name.replace(/^taxharness_/, "").replaceAll("_", " "));
  const categoryTokens = indexField(category);
  const titleTokens = indexField(tool.title ?? "");
  const aliasTokens = indexField((TOOL_SEARCH_ALIASES[tool.name] ?? []).join(" "));
  const descriptionTokens = indexField(tool.description);
  let total = 0;
  let matchedWords = 0;
  for (const word of words) {
    const form = isFormToken(word);
    const points =
      fieldPoints(nameTokens, word, form ? 10 : 5, 2) +
      fieldPoints(categoryTokens, word, form ? 6 : 4, 2) +
      fieldPoints(titleTokens, word, form ? 8 : 4, 2) +
      fieldPoints(aliasTokens, word, form ? 8 : 4, 2) +
      fieldPoints(descriptionTokens, word, form ? 6 : 2, 1);
    if (points > 0) {
      total += points;
      matchedWords++;
    }
  }
  if (words.length > 1 && matchedWords === words.length) total += 3;
  return total;
}

export function rankTools(
  inArea: readonly McpToolDefinition[],
  text: string,
  categoryOf: (name: string) => string | undefined,
): McpToolDefinition[] {
  if (text.length === 0) return [...inArea];
  const lower = text.toLowerCase();
  const exact = inArea.filter((tool) => tool.name === lower);
  if (exact.length > 0) return exact;
  const words = tokenizeQuery(text);
  if (words.length === 0) return [];
  return inArea
    .map((tool) => ({ tool, points: scoreTool(tool, categoryOf(tool.name) ?? "", words) }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points || a.tool.name.localeCompare(b.tool.name))
    .map((entry) => entry.tool);
}
