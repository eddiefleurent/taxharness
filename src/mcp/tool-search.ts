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
  taxharness_ingest_files: [
    "w-2",
    "k-1",
    "schedule k-1",
    "1099",
    "1098",
    "pdf",
    "csv",
    "upload",
    "import",
    "extract",
    "files",
    "documents",
  ],
  taxharness_submit_extraction: [
    "k-1",
    "schedule k-1",
    "1099-c",
    "1099-ltc",
    "partnership",
    "s-corp",
    "ocr",
    "extract",
    "upload",
    "pdf",
    "submit",
    "extraction",
    "documents",
    "pages",
    "validate",
    "merge",
  ],
  taxharness_txf: ["turbotax", "hrblock", "taxact", "txf", "file", "export", "print"],
  taxharness_transfer_sheet: ["turbotax", "freetaxusa", "hrblock", "manual entry"],
  taxharness_reconcile_external: ["turbotax", "freetaxusa", "hrblock", "cpa", "provider"],
  taxharness_inspect_wash_sales: ["1099-b", "8949", "wash sale", "wash-sale", "capital loss"],
  taxharness_filing_packet: [
    "8949",
    "schedule d",
    "schedule b",
    "pdf",
    "paper",
    "mail",
    "freetaxusa",
    "file",
    "filing",
    "export",
    "print",
    "printable",
    "voucher",
  ],
  taxharness_filing_plan: ["file", "filing", "export", "print", "paper", "readiness", "channels", "options", "how to file"],
  taxharness_calculate: ["1040", "federal", "state", "refund", "owe", "nonresident", "part-year"],
  taxharness_cross_check: ["transcript", "verify", "compare"],
  taxharness_second_opinion: ["audit", "review", "filed"],
  taxharness_check_gaps: [
    "missing",
    "opportunities",
    "deductions",
    "credits",
    "tax breaks",
    "qualify",
    "military",
    "retirement",
    "pension",
    "rental",
    "missing documents",
    "gaps",
  ],
  taxharness_explain_line: [
    "schedule",
    "worksheet",
    "citation",
    "trace",
    "why",
    "formula",
    "audit",
    "explain",
    "steps",
    "breakdown",
    "line",
    "calculated",
  ],
  taxharness_receipts: ["receipts", "why", "formula", "audit", "citations", "steps", "explain", "how calculated", "source"],
  taxharness_interview: [
    "tax breaks",
    "deductions",
    "credits",
    "qualify",
    "questions",
    "checklist",
    "missing facts",
    "interview",
    "inventory",
    "answers",
  ],
  taxharness_diff_returns: [
    "compare",
    "comparison",
    "what if",
    "scenario",
    "versus",
    "vs",
    "before after",
    "deductions",
    "credits",
    "qualify",
    "tax breaks",
  ],
};
const INTENT_SYNONYMS: Readonly<Record<string, readonly string[]>> = {
  "tax breaks": ["deductions", "credits", "qualify"],
  deductions: ["credits", "qualify"],
  credits: ["deductions", "qualify"],
  qualify: ["deductions", "credits"],
  upload: ["ingest", "pdf", "documents"],
  pdf: ["upload", "documents"],
  file: ["filing", "export", "print"],
  export: ["filing", "print"],
  print: ["file", "filing", "export"],
  compare: ["diff"],
  "what if": ["compare", "scenario"],
  audit: ["explain", "why", "formula"],
  why: ["explain", "formula"],
  formula: ["why", "explain"],
};

const SEGMENT_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const HYPHENATED_FORM_RE = /^(?:[a-z]+-\d+[a-z]?|\d+[a-z]?-[a-z0-9]+)$/;
const LETTER_FORM_COMPACT_RE = /^(w|k)(\d+[a-z]?)$/;
const LETTER_FORM_PLURAL_RE = /^(w|k)-?(\d+)s$/;
const NUMERIC_FORM_COMPACT_RE = /^(1040|1095|1098|1099|5498)([a-z]{1,4})$/;
const NUMERIC_FORM_PLURAL_RE = /^(\d{4})s$/;
const ALPHA_RE = /^[a-z]+$/;
const NUMERIC_PART_RE = /^\d+[a-z]?$/;
const KNOWN_NUMERIC_BASES: ReadonlySet<string> = new Set(["1040", "1095", "1098", "1099", "5498"]);
const SPECIFIC_FORM_TOKENS: ReadonlySet<string> = new Set(
  Object.values(TOOL_SEARCH_ALIASES)
    .flatMap((aliases) => aliases.flatMap((alias) => alias.toLowerCase().match(SEGMENT_RE) ?? []))
    .filter((token) => HYPHENATED_FORM_RE.test(token)),
);
const COMMON_SPACED_WORDS: ReadonlySet<string> = new Set([
  "and",
  "box",
  "can",
  "csv",
  "due",
  "for",
  "irs",
  "new",
  "pdf",
  "per",
  "tax",
  "the",
  "txt",
  "use",
  "via",
  "you",
  "zip",
]);

function stripFormPlural(form: string): string {
  const hyphen = form.lastIndexOf("-");
  if (hyphen < 0) return form;
  const suffix = form.slice(hyphen + 1);
  if (suffix.length > 1 && suffix !== "es" && suffix.endsWith("s")) return form.slice(0, -1);
  return form;
}

function normalizeFormToken(raw: string): string | undefined {
  const letterPlural = LETTER_FORM_PLURAL_RE.exec(raw);
  if (letterPlural) return `${letterPlural[1]}-${letterPlural[2]}`;
  const numericPlural = NUMERIC_FORM_PLURAL_RE.exec(raw);
  if (numericPlural?.[1]) return numericPlural[1];
  if (HYPHENATED_FORM_RE.test(raw)) return stripFormPlural(raw);
  const letterCompact = LETTER_FORM_COMPACT_RE.exec(raw);
  if (letterCompact) return `${letterCompact[1]}-${letterCompact[2]}`;
  const numericCompact = NUMERIC_FORM_COMPACT_RE.exec(raw);
  if (numericCompact) return stripFormPlural(`${numericCompact[1]}-${numericCompact[2]}`);
  return undefined;
}

function spacedFormToken(segment: string, next: string): string | undefined {
  if ((segment === "w" || segment === "k") && /^\d+[a-z]?$/.test(next)) return normalizeFormToken(`${segment}-${next}`);
  if (segment === "ssa" && /^\d{4}$/.test(next)) return normalizeFormToken(`${segment}-${next}`);
  if (!KNOWN_NUMERIC_BASES.has(segment) || COMMON_SPACED_WORDS.has(next)) return undefined;
  if (next === "misc" || next === "patr" || /^[a-z]{1,3}$/.test(next)) return normalizeFormToken(`${segment}-${next}`);
  return undefined;
}

function isFormToken(token: string): boolean {
  return HYPHENATED_FORM_RE.test(token);
}

function splitCamelCase(text: string): string {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z]{2})/g, "$1 $2");
}

function collectTokens(text: string, includeWholeHyphenated: boolean, maxUnique?: number): string[] {
  const out: string[] = [];
  const seen = maxUnique === undefined ? undefined : new Set<string>();
  const emit = (token: string): boolean => {
    if (seen !== undefined && maxUnique !== undefined) {
      if (seen.size >= maxUnique) return true;
      if (!seen.has(token)) {
        seen.add(token);
        out.push(token);
      }
      return seen.size >= maxUnique;
    }
    out.push(token);
    return false;
  };
  const emitForm = (form: string): boolean => {
    if (emit(form)) return true;
    const parts = form.split("-");
    const base = parts.find((part) => NUMERIC_PART_RE.test(part) && part.length > 1) ?? parts[0];
    if (base && base.length > 1 && base !== form && (includeWholeHyphenated || !SPECIFIC_FORM_TOKENS.has(form))) {
      return emit(base);
    }
    return false;
  };
  const lower = text.toLowerCase();
  const pattern = new RegExp(SEGMENT_RE.source, "g");
  let current = pattern.exec(lower)?.[0];
  let next = current === undefined ? undefined : pattern.exec(lower)?.[0];
  while (current !== undefined) {
    if (next !== undefined) {
      const spaced = spacedFormToken(current, next);
      if (spaced) {
        if (emitForm(spaced)) return out;
        current = pattern.exec(lower)?.[0];
        next = current === undefined ? undefined : pattern.exec(lower)?.[0];
        continue;
      }
    }
    const form = normalizeFormToken(current);
    if (form) {
      if (emitForm(form)) return out;
    } else if (current.includes("-")) {
      if (includeWholeHyphenated && current.length > 1 && emit(current)) return out;
      let start = 0;
      for (;;) {
        const dash = current.indexOf("-", start);
        const part = dash < 0 ? current.slice(start) : current.slice(start, dash);
        if (part.length > 1 && part !== "taxharness" && emit(part)) return out;
        if (dash < 0) break;
        start = dash + 1;
      }
    } else if (current.length > 1 && current !== "taxharness" && emit(current)) {
      return out;
    }
    current = next;
    next = current === undefined ? undefined : pattern.exec(lower)?.[0];
  }
  return out;
}

const MAX_QUERY_TOKENS = 32;

function tokenizeQuery(query: string): string[] {
  return collectTokens(splitCamelCase(query), false, MAX_QUERY_TOKENS);
}

function expandQueryWords(text: string, words: readonly string[]): string[] {
  const padded = ` ${text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()} `;
  const seen = new Set(words);
  const out = [...words];
  for (const [trigger, additions] of Object.entries(INTENT_SYNONYMS)) {
    const matched = trigger.includes(" ") ? padded.includes(` ${trigger} `) : words.includes(trigger);
    if (!matched) continue;
    for (const addition of additions) {
      if (seen.has(addition) || out.length >= MAX_QUERY_TOKENS * 2) continue;
      seen.add(addition);
      out.push(addition);
    }
  }
  return out;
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

function scoreTool(tool: McpToolDefinition, category: string, words: readonly string[], direct: ReadonlySet<string>): number {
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
      fieldPoints(aliasTokens, word, form ? 8 : 6, 2) +
      fieldPoints(descriptionTokens, word, form ? 6 : 2, 1);
    if (points > 0) {
      total += direct.has(word) ? points : points / 4;
      if (direct.has(word)) matchedWords++;
    }
  }
  if (direct.size > 1 && matchedWords === direct.size) total += 6;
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
  const tokens = tokenizeQuery(text);
  if (tokens.length === 0) return [];
  const words = expandQueryWords(text, tokens);
  const direct = new Set(tokens);
  return inArea
    .map((tool) => ({ tool, points: scoreTool(tool, categoryOf(tool.name) ?? "", words, direct) }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points || a.tool.name.localeCompare(b.tool.name))
    .map((entry) => entry.tool);
}
