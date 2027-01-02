import type { McpToolDefinition } from "./core/protocol.js";
import { DOMAIN_STOPWORDS, INTENT_SYNONYMS, QUERY_STOPWORDS, TOOL_SEARCH_ALIASES } from "./tool-search-aliases.js";
import {
  collectTokens,
  indexField,
  isFormToken,
  MAX_QUERY_TOKENS,
  normalizeFormToken,
  normalizePhrase,
  tokenizeQuery,
} from "./tool-search-tokenize.js";

export { TOOL_SEARCH_ALIASES };

const ALPHA_RE = /^[a-z]+$/;
const ALPHA_NUM_RE = /^[a-z0-9]+$/;
const MAX_IDENTIFIER_SPAN = 6;

function matchDescriptionIdentifiers(
  queryTokens: readonly string[],
  descDirect: ReadonlySet<string>,
  required: ReadonlySet<string>,
  covered: Set<string>,
): number {
  let points = 0;
  for (let start = 0; start < queryTokens.length; start++) {
    let joined = queryTokens[start] ?? "";
    if (!ALPHA_NUM_RE.test(joined)) continue;
    let hasRequired = required.has(joined);
    for (let end = start + 1; end < queryTokens.length && end - start < MAX_IDENTIFIER_SPAN; end++) {
      const part = queryTokens[end] ?? "";
      if (!ALPHA_NUM_RE.test(part)) break;
      joined += part;
      if (required.has(part)) hasRequired = true;
      if (!hasRequired || !descDirect.has(joined)) continue;
      points += 4;
      for (let k = start; k <= end; k++) {
        const token = queryTokens[k];
        if (token !== undefined && required.has(token)) covered.add(token);
      }
    }
  }
  return points;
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

function scoreTool(
  tool: McpToolDefinition,
  category: string,
  queryTokens: readonly string[],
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
  const descriptionTokens = indexField(tool.description, false);
  let total = 0;
  let phraseHits = 0;
  let nonDescHits = 0;
  const covered = new Set<string>();
  const hasContentWord = [...direct].some((word) => !QUERY_STOPWORDS.has(word));
  const useDomainFallback = !hasContentWord && [...direct].some((word) => DOMAIN_STOPWORDS.has(word));
  const scoreable = (word: string): boolean => !QUERY_STOPWORDS.has(word) || (useDomainFallback && DOMAIN_STOPWORDS.has(word));
  const required = new Set([...direct].filter(scoreable));
  for (const phrase of phraseAliases) {
    const norm = normalizePhrase(phrase);
    if (norm.length > 0 && paddedQuery.includes(` ${norm} `)) {
      total += 8;
      phraseHits++;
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
    const nonDescPoints = name.points + cat.points + title.points + alias.points;
    const derivedNonDesc =
      nameTokens.derived.has(word) || categoryTokens.derived.has(word) || titleTokens.derived.has(word) || aliasTokens.derived.has(word);
    let points = Math.min(nonDescPoints + desc.points, form ? 10 : 8);
    if (points === 0 && (derivedNonDesc || descriptionTokens.derived.has(word))) {
      points = 2;
    }
    if (points > 0) {
      if (direct.has(word) && (nonDescPoints > 0 || derivedNonDesc)) nonDescHits++;
      total += direct.has(word) ? points : points / 4;
      if (required.has(word) && (name.strong || cat.strong || title.strong || alias.strong || desc.strong)) covered.add(word);
    }
  }
  total += matchDescriptionIdentifiers(queryTokens, descriptionTokens.direct, required, covered);
  if (required.size > 1 && phraseHits === 0 && nonDescHits === 0 && covered.size < required.size) return 0;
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
    .map((tool) => ({ tool, points: scoreTool(tool, categoryOf(tool.name) ?? "", tokens, words, direct, paddedQuery) }))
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
