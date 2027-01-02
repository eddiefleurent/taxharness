import { TOOL_SEARCH_ALIASES } from "./tool-search-aliases.js";

export const MAX_QUERY_TOKENS = 32;

const SEGMENT_RE = /[a-z0-9]+(?:-[a-z0-9]+)*/g;
const HYPHENATED_FORM_RE = /^(?:[a-z]+-\d+[a-z]?|\d+[a-z]?-[a-z0-9]+)$/;
const LETTER_FORM_COMPACT_RE = /^(w|k)(\d+[a-z]?)$/;
const LETTER_FORM_PLURAL_RE = /^(w|k)-?(\d+)s$/;
const NUMERIC_FORM_COMPACT_RE = /^(1040|1095|1098|1099|5498)([a-z]{1,4})$/;
const NUMERIC_FORM_PLURAL_RE = /^(\d{4})s$/;
const NUMERIC_PART_RE = /^\d+[a-z]?$/;
const KNOWN_NUMERIC_BASES: ReadonlySet<string> = new Set(["1040", "1095", "1098", "1099", "5498"]);

const EXPLICIT_SPECIFIC_FORM_TOKENS: readonly string[] = ["1040-v", "1-a", "1040-sr"];

const SPECIFIC_FORM_TOKENS: ReadonlySet<string> = new Set([
  ...EXPLICIT_SPECIFIC_FORM_TOKENS,
  ...Object.values(TOOL_SEARCH_ALIASES)
    .flatMap((aliases) => aliases.flatMap((alias) => alias.toLowerCase().match(SEGMENT_RE) ?? []))
    .filter((token) => HYPHENATED_FORM_RE.test(token)),
]);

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

const PHRASE_FILLER_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "for",
  "from",
  "her",
  "his",
  "in",
  "its",
  "my",
  "of",
  "on",
  "our",
  "that",
  "the",
  "their",
  "these",
  "this",
  "those",
  "to",
  "with",
  "your",
]);

function stripFormPlural(form: string): string {
  const hyphen = form.lastIndexOf("-");
  if (hyphen < 0) return form;
  const suffix = form.slice(hyphen + 1);
  if (suffix.length > 1 && suffix !== "es" && suffix.endsWith("s")) return form.slice(0, -1);
  return form;
}

export function normalizeFormToken(raw: string): string | undefined {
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

export function isFormToken(token: string): boolean {
  return HYPHENATED_FORM_RE.test(token);
}

function splitCamelCase(text: string): string {
  return text.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/([A-Z])([A-Z][a-z]{2})/g, "$1 $2");
}

export function collectTokens(text: string, includeWholeHyphenated: boolean, maxUnique?: number, derivedOut?: Set<string>): string[] {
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
    if (base && base.length > 1 && base !== form) {
      if (derivedOut !== undefined) {
        derivedOut.add(base);
        return false;
      }
      if (includeWholeHyphenated || !SPECIFIC_FORM_TOKENS.has(form)) {
        return emit(base);
      }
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

export function tokenizeQuery(query: string): string[] {
  return collectTokens(splitCamelCase(query), false, MAX_QUERY_TOKENS);
}

interface FieldIndex {
  direct: Set<string>;
  derived: Set<string>;
}

export function indexField(text: string, splitCamel = true): FieldIndex {
  const direct = new Set<string>();
  const derived = new Set<string>();
  for (const token of collectTokens(text, true, undefined, derived)) direct.add(token);
  if (splitCamel) {
    for (const token of collectTokens(splitCamelCase(text), true, undefined, derived)) direct.add(token);
  }
  for (const token of direct) derived.delete(token);
  return { direct, derived };
}

const SCHEDULE_A_FOLLOWERS: ReadonlySet<string> = new Set([
  "box",
  "cap",
  "casualty",
  "charitable",
  "charity",
  "contribution",
  "contributions",
  "deduction",
  "deductions",
  "expense",
  "expenses",
  "federal",
  "field",
  "fields",
  "floor",
  "form",
  "gap",
  "gaps",
  "input",
  "interest",
  "itemized",
  "limit",
  "line",
  "medical",
  "mortgage",
  "part",
  "pdf",
  "property",
  "return",
  "salt",
  "schema",
  "state",
  "taxes",
  "theft",
  "threshold",
  "total",
  "totals",
  "worksheet",
]);

function isScheduleAArticle(rawWords: readonly string[], index: number): boolean {
  if (rawWords[index] !== "a" || rawWords[index - 1] !== "schedule") return false;
  const next = rawWords[index + 1];
  if (next === undefined || PHRASE_FILLER_WORDS.has(next) || /^\d+$/.test(next)) return true;
  if (next === "tax") {
    const afterTax = rawWords[index + 2];
    return afterTax === undefined || SCHEDULE_A_FOLLOWERS.has(afterTax);
  }
  return SCHEDULE_A_FOLLOWERS.has(next);
}

export function normalizePhrase(text: string): string {
  const rawWords = splitCamelCase(text)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0 && w !== "taxharness");
  const words = rawWords.filter((w, i) => !PHRASE_FILLER_WORDS.has(w) || isScheduleAArticle(rawWords, i)).slice(0, MAX_QUERY_TOKENS);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const cur = words[i] ?? "";
    const next = words[i + 1];
    if (next !== undefined) {
      const spaced = spacedFormToken(cur, next);
      if (spaced) {
        out.push(spaced);
        i++;
        continue;
      }
    }
    out.push(normalizeFormToken(cur) ?? cur);
  }
  return out.join(" ");
}
