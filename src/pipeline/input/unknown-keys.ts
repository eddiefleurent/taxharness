import { z } from "zod";
import { isRecord } from "../../tax/core/guards.js";
import { TaxReturnInputSchema } from "../../tax/core/schemas.js";

type JsonSchema = Record<string, unknown>;

interface UnknownKey {
  path: string;
  key: string;
  suggestion?: string;
}

const MAX_UNKNOWN_KEYS = 25;
const MAX_DEPTH = 64;
const IDENTIFIER = /^(?=.*[A-Za-z])[A-Za-z0-9_]{1,64}$/;
let cachedSchema: JsonSchema | null = null;

export function taxInputJsonSchema(): JsonSchema {
  if (cachedSchema === null) cachedSchema = z.toJSONSchema(TaxReturnInputSchema, { io: "input" });
  return cachedSchema;
}

function alnum(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function letters(key: string): string {
  return key.toLowerCase().replace(/[^a-z]/g, "");
}

const KEY_SUGGESTIONS: ReadonlyMap<string, string> = new Map([
  ["form3921s", "isoExercises"],
  ["form3921", "isoExercises"],
  ["wagescents", "box1WagesCents"],
  ["federalwithholdingcents", "box2FedWithheldCents"],
  ["box2federalwithheldcents", "box2FedWithheldCents"],
  ["box2federalwithholdingcents", "box2FedWithheldCents"],
  ["socialsecuritywagescents", "box3SsWagesCents"],
  ["box3socialsecuritywagescents", "box3SsWagesCents"],
  ["socialsecuritytaxcents", "socialSecurityTaxWithheldCents"],
  ["box4sswithheldcents", "socialSecurityTaxWithheldCents"],
  ["box4socialsecuritywithheldcents", "socialSecurityTaxWithheldCents"],
  ["box4socialsecuritytaxwithheldcents", "socialSecurityTaxWithheldCents"],
  ["medicarewagescents", "box5MedicareWagesCents"],
  ["medicaretaxcents", "box6MedicareWithheldCents"],
  ["box6medicaretaxwithheldcents", "box6MedicareWithheldCents"],
  ["box3ussavingsbondinterestcents", "box3UsTreasuryInterestCents"],
  ["box3usbondinterestcents", "box3UsTreasuryInterestCents"],
  ["box4federaltaxwithheldcents", "box4FedWithheldCents"],
  ["box4federalwithheldcents", "box4FedWithheldCents"],
  ["rsuordinaryincomecents", "esppOrdinaryIncomeCents"],
  ["rsubasisadjustmentcents", "esppOrdinaryIncomeCents"],
  ["vestordinaryincomecents", "esppOrdinaryIncomeCents"],
  ["ny", "nyLocalResidency"],
]);

const FORM_3921_KEY_HINT =
  ' Use "isoExercises" on TaxReturnInput (each item requires id, corporation, exercisePricePerShareMicros, fmvPerShareAtExerciseMicros, sharesTransferred, and bargainElementCents), or submit raw form3921s rows via taxharness_submit_extraction.';

const DEPENDENTS_KEY_HINT =
  ' Use "federalDependentCredits": { dependents: [...] } on TaxReturnInput (or { dependents: [] } when there are no dependents).';

const SE_RETIREMENT_KEY_HINT =
  ' Use "seRetirement": { planType: "sep_ira", employerContributionCents: ... } on TaxReturnInput (planType accepts "sep_ira" or "solo_401k").';

const KEY_HINTS: ReadonlyMap<string, string> = new Map([
  ["form3921s", FORM_3921_KEY_HINT],
  ["form3921", FORM_3921_KEY_HINT],
  ["dependents", DEPENDENTS_KEY_HINT],
  ["sepira", SE_RETIREMENT_KEY_HINT],
  ["sepiracents", SE_RETIREMENT_KEY_HINT],
  ["sepcontributioncents", SE_RETIREMENT_KEY_HINT],
]);

function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i += 1) {
    const curr = new Array<number>(n + 1);
    curr[0] = i;
    for (let j = 1; j <= n; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min((prev[j] ?? 0) + 1, (curr[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = curr;
  }
  return prev[n] ?? 0;
}

function boxNumber(key: string): string | undefined {
  return /^box(\d+[a-z]?)(?=[A-Z])/.exec(key)?.[1];
}

function sameBoxCandidate(key: string, known: readonly string[]): string | undefined {
  const box = boxNumber(key);
  const matches = box === undefined ? [] : known.filter((candidate) => boxNumber(candidate) === box);
  return matches.length === 1 ? matches[0] : undefined;
}

function suggestionFor(key: string, known: readonly string[]): string | undefined {
  const mapped = KEY_SUGGESTIONS.get(key.toLowerCase());
  if (mapped !== undefined && known.includes(mapped)) return mapped;
  const needle = alnum(key);
  const needleLetters = letters(key);
  if (needle.length < 3) return undefined;
  let bestCandidate: string | undefined;
  let bestTier = Number.POSITIVE_INFINITY;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const candidate of known) {
    const hay = alnum(candidate);
    const hayLetters = letters(candidate);
    let tier = Number.POSITIVE_INFINITY;
    let gap = Number.POSITIVE_INFINITY;
    if (hay.includes(needle)) {
      tier = 0;
      gap = hay.length - needle.length;
    } else {
      const maxLen = Math.max(needle.length, hay.length);
      const maxDist = maxLen >= 5 ? Math.floor(maxLen / 5) : 0;
      const dist = maxDist > 0 && Math.abs(needle.length - hay.length) <= maxDist ? editDistance(needle, hay) : maxDist + 1;
      if (dist > 0 && dist <= maxDist) {
        tier = 1;
        gap = dist / maxLen;
      } else if (needle.includes(hay)) {
        tier = 2;
        gap = needle.length - hay.length;
      } else if (needleLetters.length >= 4 && hayLetters.length >= 4 && hayLetters.includes(needleLetters)) {
        tier = 3;
        gap = hayLetters.length - needleLetters.length;
      } else if (needleLetters.length >= 4 && hayLetters.length >= 4 && needleLetters.includes(hayLetters)) {
        tier = 4;
        gap = needleLetters.length - hayLetters.length;
      }
    }
    if (tier < bestTier || (tier === bestTier && gap < bestGap)) {
      bestCandidate = candidate;
      bestTier = tier;
      bestGap = gap;
    }
  }
  return bestCandidate ?? sameBoxCandidate(key, known);
}

export function safeKeyLabel(key: string): string {
  return IDENTIFIER.test(key) ? key : "<non-identifier key>";
}

interface RawUnknownKey {
  path: string;
  key: string;
  known: readonly string[];
}

function describeUnknown(entry: RawUnknownKey): UnknownKey {
  const safe = IDENTIFIER.test(entry.key);
  const suggestion = safe ? suggestionFor(entry.key, entry.known) : undefined;
  return { path: entry.path, key: safe ? entry.key : "<non-identifier key>", ...(suggestion ? { suggestion } : {}) };
}

function matchesKind(alt: JsonSchema, value: unknown): boolean {
  if (Array.isArray(alt.anyOf) || Array.isArray(alt.oneOf)) return true;
  if (Array.isArray(value)) return alt.type === "array";
  return isRecord(value) && (alt.type === "object" || isRecord(alt.properties));
}

function knownMatches(schema: unknown, value: unknown): number {
  if (!isRecord(schema) || !isRecord(value) || !isRecord(schema.properties)) return 0;
  let matches = 0;
  for (const key of Object.keys(value)) if (Object.hasOwn(schema.properties, key)) matches += 1;
  return matches;
}

function collect(schema: unknown, value: unknown, path: string, depth: number): RawUnknownKey[] {
  if (!isRecord(schema) || depth > MAX_DEPTH) return [];
  const alts: unknown[] = Array.isArray(schema.anyOf) ? schema.anyOf : Array.isArray(schema.oneOf) ? schema.oneOf : [];
  if (alts.length > 0) {
    let best: RawUnknownKey[] | null = null;
    let bestMatches = -1;
    for (const alt of alts) {
      if (!isRecord(alt) || !matchesKind(alt, value)) continue;
      const found = collect(alt, value, path, depth + 1);
      const matches = knownMatches(alt, value);
      if (best === null || found.length < best.length || (found.length === best.length && matches > bestMatches)) {
        best = found;
        bestMatches = matches;
      }
    }
    return best ?? [];
  }
  if (Array.isArray(value)) {
    return schema.type === "array" && isRecord(schema.items)
      ? value.flatMap((item, index) => collect(schema.items, item, path ? `${path}.${index}` : String(index), depth + 1))
      : [];
  }
  if (!isRecord(value)) return [];
  const props = isRecord(schema.properties) ? schema.properties : undefined;
  const extra = isRecord(schema.additionalProperties) ? schema.additionalProperties : undefined;
  if (props === undefined && extra === undefined) return [];
  const open = (schema.additionalProperties !== undefined && schema.additionalProperties !== false) || schema.propertyNames !== undefined;
  const found: RawUnknownKey[] = [];
  const known = props === undefined ? [] : Object.keys(props);
  for (const [key, child] of Object.entries(value)) {
    if (props !== undefined && Object.hasOwn(props, key)) {
      found.push(...collect(props[key], child, path ? `${path}.${key}` : key, depth + 1));
    } else if (extra !== undefined) {
      const segment = safeKeyLabel(key);
      found.push(...collect(extra, child, path ? `${path}.${segment}` : segment, depth + 1));
    } else if (!open && !(depth === 0 && key === "$schema")) {
      found.push({ path, key, known });
    }
  }
  return found;
}

export function findUnknownKeys(raw: unknown, schema: Record<string, unknown> = taxInputJsonSchema()): UnknownKey[] {
  return collect(schema, raw, "", 0).slice(0, MAX_UNKNOWN_KEYS).map(describeUnknown);
}

export function unknownKeyIssues(
  unknownKeys: readonly UnknownKey[],
  handling: "ignore" | "reject" = "ignore",
): Array<{ path: string; message: string }> {
  return unknownKeys.map((entry) => {
    const path = entry.path ? `${entry.path}.${entry.key}` : entry.key;
    const where = entry.path ? ` in "${entry.path}"` : "";
    const detailHint = entry.path === "" ? KEY_HINTS.get(entry.key.toLowerCase()) : undefined;
    const hint = detailHint ?? (entry.suggestion ? ` Did you mean "${entry.suggestion}"?` : "");
    const effect = handling === "reject" ? "is not accepted" : "would be silently ignored";
    const lookup = JSON.stringify(entry.path.split(".")[0] || "*");
    return {
      path,
      message: `Unknown field "${entry.key}"${where} ${effect}.${hint} Check spelling with taxharness_template({ fields: [${lookup}] }).`,
    };
  });
}
