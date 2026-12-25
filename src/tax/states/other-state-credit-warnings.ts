import type { EngineWarning } from "../core/engine-warning.js";
import type { Rational } from "../core/money.js";
import type { StateResidency } from "../core/schemas.js";
import type { FilingStateCode } from "./types.js";

export const RECIPROCAL_PAIRS: ReadonlySet<string> = new Set([
  "DC:MD",
  "DC:VA",
  "IA:IL",
  "IL:KY",
  "IL:MI",
  "IL:WI",
  "IN:KY",
  "IN:MI",
  "IN:OH",
  "IN:PA",
  "IN:WI",
  "KY:MI",
  "KY:OH",
  "KY:VA",
  "KY:WI",
  "KY:WV",
  "MD:PA",
  "MD:VA",
  "MD:WV",
  "MI:MN",
  "MI:OH",
  "MI:WI",
  "MN:ND",
  "MT:ND",
  "NJ:PA",
  "OH:PA",
  "OH:WV",
  "PA:VA",
  "PA:WV",
  "VA:WV",
]);

export const REVERSE_CREDIT_PAIRS: ReadonlySet<string> = new Set(["AZ:CA", "AZ:IN", "AZ:OR", "AZ:VA", "CA:OR", "CA:VA", "IN:OR", "OR:VA"]);

const pairKey = (a: FilingStateCode, b: FilingStateCode): string => (a < b ? `${a}:${b}` : `${b}:${a}`);

function isReciprocalPair(stateA: FilingStateCode, stateB: FilingStateCode): boolean {
  return RECIPROCAL_PAIRS.has(pairKey(stateA, stateB));
}

export function isReverseCreditPair(stateA: FilingStateCode, stateB: FilingStateCode): boolean {
  return REVERSE_CREDIT_PAIRS.has(pairKey(stateA, stateB));
}

export function hasWageReciprocity(residentState: FilingStateCode, workState: FilingStateCode): boolean {
  return isReciprocalPair(residentState, workState) || workState === "DC";
}

export function otherStateCreditWarnings(entries: readonly StateResidency[], options?: { wageOnly?: boolean }): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const wageOnly = options?.wageOnly ?? false;
  for (const resident of entries.filter((entry) => entry.residency !== "nonresident")) {
    for (const work of entries.filter((entry) => entry.residency === "nonresident")) {
      if (isReverseCreditPair(resident.state, work.state)) {
        warnings.push({
          code: "STATE_REVERSE_CREDIT_REVIEW",
          message: `${resident.state} and ${work.state} apply reverse-credit rules: the credit is applied on the ${work.state} nonresident return rather than the ${resident.state} resident return. Review both states' instructions and exceptions.`,
        });
      }
      if (isReciprocalPair(resident.state, work.state)) {
        warnings.push({
          code: "STATE_RECIPROCITY_REVIEW",
          message: wageOnly
            ? `${resident.state} and ${work.state} have a wage reciprocity agreement. Claim a refund of any ${work.state} tax withheld on exempt wages on the ${work.state} nonresident return.`
            : `${resident.state} and ${work.state} have a wage reciprocity agreement for compensation. Review eligibility, withholding, and non-wage income sourcing on both returns.`,
        });
      }
      if (work.state === "DC" && !isReciprocalPair(resident.state, work.state)) {
        warnings.push({
          code: "STATE_RECIPROCITY_REVIEW",
          message: wageOnly
            ? "DC does not tax nonresident wages. Claim a refund of any DC withholding on exempt wages."
            : "DC generally does not tax nonresident wages. Review the source and character of income and any DC withholding.",
        });
      }
    }
  }
  return warnings;
}

export function allocationWarnings(entries: readonly StateResidency[], ratios: readonly (Rational | undefined)[]): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const isWaLtcgOnlyPartYear = (entry: StateResidency | undefined): boolean =>
    entry?.residency === "part_year" &&
    entry.state === "WA" &&
    entry.stateSourceIncomeCents === undefined &&
    entry.apportionmentRatio === undefined &&
    entry.stateSourceLongTermCapitalGainCents !== undefined;
  const hasWaLtcgOnlyPartYear = entries.some((entry) => isWaLtcgOnlyPartYear(entry));
  const moverRatios = ratios.filter((_, index) => entries[index]?.residency === "part_year" && !isWaLtcgOnlyPartYear(entries[index]));
  const millionths = moverRatios.reduce((t, r) => (r ? t + (r.num * 1_000_000n + r.den / 2n) / r.den : t), 0n);
  const ratioOutOfBounds = hasWaLtcgOnlyPartYear ? millionths > 1_000_100n : millionths < 999_900n || millionths > 1_000_100n;
  if (moverRatios.length > 1 && moverRatios.every((ratio) => ratio !== undefined) && ratioOutOfBounds) {
    warnings.push({
      code: "STATE_APPORTIONMENT_RATIO_TOTAL",
      message: "Part-year state ratios do not add up to about 100%. Review state income sourcing and adjustments.",
    });
  }
  const unverifiedSource = entries.some(
    (entry) =>
      entry.residency !== "full_year" &&
      entry.apportionmentRatio === undefined &&
      (entry.stateSourceIncomeCents !== undefined || entry.stateSourceFederalAgiCents !== undefined),
  );
  if (unverifiedSource) {
    warnings.push({
      code: "STATE_APPORTIONMENT_RATIO_UNVERIFIED",
      message: "Confirm sourced income and worldwide income adjustments against the applicable state return instructions.",
    });
  }
  if (entries.some((entry) => entry.residency !== "full_year")) {
    warnings.push({
      code: "STATE_APPORTIONMENT_ESTIMATE",
      message: "Verify source income, state adjustments, and any credit for tax paid to another state before filing.",
    });
  }
  return warnings;
}
