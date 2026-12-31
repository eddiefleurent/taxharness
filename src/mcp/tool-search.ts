import type { McpToolDefinition } from "./core/protocol.js";
import { DOMAIN_STOPWORDS, INTENT_SYNONYMS, QUERY_STOPWORDS, TOOL_SEARCH_ALIASES } from "./tool-search-aliases.js";

export { TOOL_SEARCH_ALIASES };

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

function collectTokens(text: string, includeWholeHyphenated: boolean, maxUnique?: number, derivedOut?: Set<string>): string[] {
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

interface FieldIndex {
  direct: Set<string>;
  derived: Set<string>;
}

function indexField(text: string): FieldIndex {
  const direct = new Set<string>();
  const derived = new Set<string>();
  for (const token of collectTokens(text, true, undefined, derived)) direct.add(token);
  for (const token of collectTokens(splitCamelCase(text), true, undefined, derived)) direct.add(token);
  for (const token of direct) derived.delete(token);
  return { direct, derived };
}

function fieldMatch(
  field: ReadonlySet<string>,
  word: string,
  exactWeight: number,
  boundaryWeight: number,
): { points: number; strong: boolean } {
  if (field.has(word)) return { points: exactWeight, strong: true };
  if (isFormToken(word) || !ALPHA_RE.test(word)) return { points: 0, strong: false };
  if (word.length >= 3 && (field.has(`${word}s`) || field.has(`${word}es`))) return { points: boundaryWeight, strong: true };
  if (word.length >= 4) {
    const singular =
      (word.endsWith("es") && word.length >= 5 && field.has(word.slice(0, -2))) || (word.endsWith("s") && field.has(word.slice(0, -1)));
    if (singular) return { points: boundaryWeight, strong: true };
    for (const token of field) {
      if (token.startsWith(word)) return { points: boundaryWeight, strong: false };
    }
  }
  return { points: 0, strong: false };
}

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

function normalizePhrase(text: string): string {
  const words = splitCamelCase(text)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, " ")
    .trim()
    .split(" ")
    .filter((w) => w.length > 0 && w !== "taxharness" && !PHRASE_FILLER_WORDS.has(w))
    .slice(0, MAX_QUERY_TOKENS);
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

function scoreTool(
  tool: McpToolDefinition,
  category: string,
  words: readonly string[],
  direct: ReadonlySet<string>,
  paddedQuery: string,
): number {
  const aliases = TOOL_SEARCH_ALIASES[tool.name] ?? [];
  const singleAliases = aliases.filter((alias) => !alias.includes(" "));
  const phraseAliases = aliases.filter((alias) => alias.includes(" "));
  const exactAliases = new Set(singleAliases.map((alias) => normalizeFormToken(alias.toLowerCase()) ?? alias.toLowerCase()));
  const nameTokens = indexField(tool.name.replace(/^taxharness_/, "").replaceAll("_", " "));
  const categoryTokens = indexField(category);
  const titleTokens = indexField(tool.title ?? "");
  const aliasTokens = indexField(singleAliases.join(" "));
  const descriptionTokens = indexField(tool.description);
  let total = 0;
  const covered = new Set<string>();
  const hasContentWord = [...direct].some((word) => !QUERY_STOPWORDS.has(word));
  const useDomainFallback = !hasContentWord && [...direct].some((word) => DOMAIN_STOPWORDS.has(word));
  const scoreable = (word: string): boolean => !QUERY_STOPWORDS.has(word) || (useDomainFallback && DOMAIN_STOPWORDS.has(word));
  const required = new Set([...direct].filter(scoreable));
  for (const phrase of phraseAliases) {
    const norm = normalizePhrase(phrase);
    if (norm.length > 0 && paddedQuery.includes(` ${norm} `)) {
      total += 8;
      for (const token of collectTokens(norm, false)) {
        if (required.has(token)) covered.add(token);
      }
    }
  }
  for (const word of words) {
    if (!scoreable(word)) continue;
    const form = isFormToken(word);
    const literalNumeric = /^\d+$/.test(word) && exactAliases.has(word);
    const name = fieldMatch(nameTokens.direct, word, form ? 10 : 5, 2);
    const cat = fieldMatch(categoryTokens.direct, word, form ? 6 : 4, 2);
    const title = fieldMatch(titleTokens.direct, word, form ? 8 : 4, 2);
    const alias = literalNumeric ? { points: 8, strong: true } : fieldMatch(aliasTokens.direct, word, form ? 8 : 6, 2);
    const desc = fieldMatch(descriptionTokens.direct, word, form ? 6 : 2, 1);
    let points = Math.min(name.points + cat.points + title.points + alias.points + desc.points, form ? 10 : 8);
    if (
      points === 0 &&
      (nameTokens.derived.has(word) ||
        categoryTokens.derived.has(word) ||
        titleTokens.derived.has(word) ||
        aliasTokens.derived.has(word) ||
        descriptionTokens.derived.has(word))
    ) {
      points = 2;
    }
    if (points > 0) {
      total += direct.has(word) ? points : points / 4;
      if (required.has(word) && (name.strong || cat.strong || title.strong || alias.strong || desc.strong)) covered.add(word);
    }
  }
  if (required.size > 1 && covered.size === required.size) total += 8;
  return total;
}

export function rankTools(
  inArea: readonly McpToolDefinition[],
  text: string,
  categoryOf: (name: string) => string | undefined,
): McpToolDefinition[] {
  if (text.length === 0) return [...inArea];
  const lower = text.toLowerCase();
  const exact = inArea.filter((tool) => tool.name === lower || tool.name === `taxharness_${lower}`);
  if (exact.length > 0) return exact;
  const fragment = lower.replace(/^taxharness_/, "");
  const directNames = fragment.length >= 3 ? inArea.filter((tool) => tool.name.slice("taxharness_".length).includes(fragment)) : [];
  const tokens = tokenizeQuery(text);
  if (tokens.length === 0) return directNames;
  const hasMeaningfulToken = tokens.some((token) => !QUERY_STOPWORDS.has(token) || DOMAIN_STOPWORDS.has(token));
  const words = expandQueryWords(text, tokens);
  const direct = new Set(tokens);
  const paddedQuery = ` ${normalizePhrase(text)} `;
  const scored = inArea
    .map((tool) => ({ tool, points: scoreTool(tool, categoryOf(tool.name) ?? "", words, direct, paddedQuery) }))
    .filter((entry) => entry.points > 0)
    .sort((a, b) => b.points - a.points || a.tool.name.localeCompare(b.tool.name));
  const top = scored[0]?.points ?? 0;
  const floor = top >= 8 ? top * 0.3 : 0;
  const ranked = scored.filter((entry) => entry.points >= floor).map((entry) => entry.tool);
  if (!hasMeaningfulToken) return ranked;
  const prefixes = directNames.filter((tool) => tool.name.startsWith(`taxharness_${fragment}`));
  return [...new Set([...prefixes, ...directNames, ...ranked])];
}

export function lookupToolsByName(
  tools: readonly McpToolDefinition[],
  names: readonly string[],
): { found: McpToolDefinition[]; notFound: string[] } {
  const byName = new Map<string, McpToolDefinition>();
  for (const tool of tools) {
    const lower = tool.name.toLowerCase();
    byName.set(lower, tool);
    if (lower.startsWith("taxharness_")) {
      const short = lower.slice("taxharness_".length);
      if (!byName.has(short)) byName.set(short, tool);
    }
  }
  const seenFound = new Set<string>();
  const seenMissing = new Set<string>();
  const found: McpToolDefinition[] = [];
  const notFound: string[] = [];
  for (const rawName of names) {
    const trimmed = rawName.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    const match = byName.get(key);
    if (match) {
      if (!seenFound.has(match.name)) {
        seenFound.add(match.name);
        found.push(match);
      }
    } else if (!seenMissing.has(key)) {
      seenMissing.add(key);
      notFound.push(trimmed);
    }
  }
  return { found, notFound };
}
