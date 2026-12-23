import type { FilingStatus } from "../tax/core/schemas.js";
import type { OwnerAttribution, W2OwnerHints } from "./types.js";

const NAME_SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "md", "phd", "esq"]);

function nameTokens(name: string): string[] {
  const tokens = name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[.,]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 1);
  while (tokens.length > 2 && NAME_SUFFIXES.has(tokens.at(-1) ?? "")) tokens.pop();
  return tokens;
}

function namesMatch(recipient: string, candidate: string): boolean {
  const a = recipient.trim().toLowerCase();
  const b = candidate.trim().toLowerCase();
  if (a === b) return true;
  const left = nameTokens(recipient);
  const right = nameTokens(candidate);
  if (left.length < 2 || right.length < 2) return false;
  if (left.join(" ") === right.join(" ")) return true;
  const recipientComma = recipient.includes(",");
  const candidateComma = candidate.includes(",");
  if (recipientComma !== candidateComma) {
    const commaSide = recipientComma ? left : right;
    const otherSide = recipientComma ? right : left;
    if (commaSide[0] === otherSide[otherSide.length - 1] && commaSide[1] === otherSide[0]) return true;
  }
  return left[0] === right[0] && left[left.length - 1] === right[right.length - 1];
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
