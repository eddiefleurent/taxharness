import type { FilingStatus } from "../tax/core/schemas.js";
import type { OwnerAttribution, W2OwnerHints } from "./types.js";

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "esq"]);

function rawNameTokens(text: string): string[] {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[.,\p{Pd}\u2212]/gu, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1);
}

function stripTrailingSuffixes(tokens: string[], minLength: number): string[] {
  const result = [...tokens];
  while (result.length > minLength && NAME_SUFFIXES.has(result.at(-1) ?? "")) result.pop();
  return result;
}

function nameTokens(name: string): string[] {
  return stripTrailingSuffixes(rawNameTokens(name), 2);
}

function parseCommaName(name: string): { surname: string[]; given: string[] } | null {
  const commaIndex = name.indexOf(",");
  if (commaIndex === -1) return null;
  const beforeTokens = rawNameTokens(name.slice(0, commaIndex));
  const afterTokens = rawNameTokens(name.slice(commaIndex + 1));
  if (beforeTokens.length === 0 || afterTokens.length === 0) return null;
  if (afterTokens.every((token) => NAME_SUFFIXES.has(token))) return null;
  return { surname: stripTrailingSuffixes(beforeTokens, 1), given: stripTrailingSuffixes(afterTokens, 1) };
}

function endsWithTokens(tokens: readonly string[], suffix: readonly string[]): boolean {
  if (tokens.length <= suffix.length) return false;
  const offset = tokens.length - suffix.length;
  return suffix.every((token, index) => tokens[offset + index] === token);
}

export function namesMatch(recipient: string, candidate: string): boolean {
  const a = recipient.trim().toLowerCase();
  const b = candidate.trim().toLowerCase();
  if (a === b) return true;
  const left = nameTokens(recipient);
  const right = nameTokens(candidate);
  if (left.length < 2 || right.length < 2) return false;
  if (left.join(" ") === right.join(" ")) return true;
  const recipientComma = parseCommaName(recipient);
  const candidateComma = parseCommaName(candidate);
  if (recipientComma && candidateComma) {
    return (
      recipientComma.given[0] === candidateComma.given[0] &&
      recipientComma.surname.length === candidateComma.surname.length &&
      recipientComma.surname.every((token, index) => token === candidateComma.surname[index])
    );
  }
  if (recipientComma || candidateComma) {
    const commaSide = recipientComma ?? candidateComma;
    const otherSide = recipientComma ? right : left;
    return Boolean(commaSide && commaSide.given[0] === otherSide[0] && endsWithTokens(otherSide, commaSide.surname));
  }
  return left[0] === right[0] && left[left.length - 1] === right[right.length - 1];
}

const PII_RECIPIENT_TOKEN_RE = /^<[a-z][a-z0-9_]*_[a-f0-9]{8}>$/;

export function recipientNameBucketKeys(name: string): string[] {
  const keys: string[] = [];
  const comma = parseCommaName(name);
  if (comma) {
    const first = comma.given[0];
    const last = comma.surname.at(-1);
    if (first && last) keys.push(`${first}\u0000${last}`);
  }
  const tokens = nameTokens(name);
  if (tokens.length >= 2) {
    const first = tokens[0];
    const last = tokens.at(-1);
    const key = first && last ? `${first}\u0000${last}` : undefined;
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

export function canonicalRecipientName(name: string): string {
  const collapsed = name.trim().replace(/\s+/g, " ").toLowerCase();
  if (PII_RECIPIENT_TOKEN_RE.test(collapsed)) return collapsed;
  const comma = parseCommaName(name);
  if (comma) return [...comma.given, ...comma.surname].join(" ");
  const tokens = nameTokens(name);
  if (tokens.length >= 2) return tokens.join(" ");
  return collapsed;
}

export function ownerForRecipient(
  name: string | undefined,
  hints: W2OwnerHints | undefined,
  ownerHint?: string | null,
): { owner: "primary" | "spouse"; uncertain: boolean } {
  const matches = (names: readonly string[] | undefined) => Boolean(name && names?.some((candidate) => namesMatch(name, candidate)));
  const primary = matches(hints?.primaryNames) || matches(hints?.primaryTokens);
  const spouse = matches(hints?.spouseNames) || matches(hints?.spouseTokens);
  if (primary !== spouse) return { owner: spouse ? "spouse" : "primary", uncertain: false };
  if (primary && spouse) return { owner: "primary", uncertain: true };
  return { owner: ownerHint === "spouse" ? "spouse" : "primary", uncertain: true };
}

export function hasOwnerRoster(hints: W2OwnerHints | undefined): boolean {
  if (!hints) return false;
  return [hints.primaryNames, hints.spouseNames, hints.primaryTokens, hints.spouseTokens].some((values) => (values?.length ?? 0) > 0);
}

export function w2OwnershipUncertain(
  attribution: OwnerAttribution | null,
  hints: W2OwnerHints | undefined,
  filingStatus: FilingStatus | undefined,
): boolean {
  if ((filingStatus ?? "mfj") !== "mfj") return false;
  if (!hasOwnerRoster(hints)) return true;
  return attribution === null || attribution === "ambiguous" || attribution === "unmatched";
}
