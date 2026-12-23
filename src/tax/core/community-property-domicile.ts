import type { TaxReturnInputDraft } from "./schemas.js";

export const COMMUNITY_PROPERTY_STATES: readonly string[] = ["AZ", "CA", "ID", "LA", "NV", "NM", "TX", "WA", "WI"];

const normalizeState = (value: string | undefined): string => (value ?? "").trim().toUpperCase();

function domiciledStates(input: Pick<TaxReturnInputDraft, "state" | "partYearStates"> | undefined, fallbackStateCode?: string): string[] {
  const entries = input?.partYearStates;
  if (entries && entries.length > 0) {
    return entries
      .filter((entry) => entry.residency === "full_year" || entry.residency === "part_year")
      .map((entry) => normalizeState(entry.state))
      .filter((code) => code !== "" && code !== "NONE");
  }
  const primary = normalizeState(input?.state ?? fallbackStateCode);
  return primary !== "" && primary !== "NONE" ? [primary] : [];
}

export function isDomiciledInState(
  input: Pick<TaxReturnInputDraft, "state" | "partYearStates"> | undefined,
  code: string,
  fallbackStateCode?: string,
): boolean {
  return domiciledStates(input, fallbackStateCode).includes(normalizeState(code));
}

export function isCommunityPropertyDomiciled(
  input: Pick<TaxReturnInputDraft, "state" | "partYearStates"> | undefined,
  fallbackStateCode?: string,
): boolean {
  return domiciledStates(input, fallbackStateCode).some((code) => COMMUNITY_PROPERTY_STATES.includes(code));
}
