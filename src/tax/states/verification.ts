import type { FilingStatus } from "../core/schemas.js";
import type { FilingStateCode } from "./registry.js";

export type StateVerificationTier = "filed_golden" | "booklet_holdout" | "unverified";

export type StateVerificationFilingStatus = FilingStatus | "qss";

export interface StateVerificationRecord {
  readonly tier: StateVerificationTier;
  readonly verifiedStatuses: readonly StateVerificationFilingStatus[];
  readonly filedGoldenStatuses: readonly StateVerificationFilingStatus[];
}

const UNVERIFIED_RECORD: StateVerificationRecord = { tier: "unverified", verifiedStatuses: [], filedGoldenStatuses: [] };

const booklet = (...verifiedStatuses: readonly StateVerificationFilingStatus[]): StateVerificationRecord => ({
  tier: "booklet_holdout",
  verifiedStatuses,
  filedGoldenStatuses: [],
});

export const STATE_VERIFICATION: Partial<Record<FilingStateCode, StateVerificationRecord>> = {
  AL: booklet("single", "mfj"),
  AR: booklet("single", "mfj", "hoh"),
  AZ: booklet("single", "mfj"),
  CA: booklet("single", "mfj", "hoh", "mfs"),
  CO: booklet("single", "mfj", "qss"),
  CT: booklet("single", "mfj", "hoh", "mfs"),
  DC: booklet("single", "hoh"),
  DE: booklet("single", "mfj", "hoh"),
  GA: booklet("single", "mfs"),
  HI: booklet("single", "mfs"),
  IA: booklet("single", "mfj", "hoh", "qss"),
  ID: booklet("single", "mfj"),
  IL: booklet("single", "mfj", "hoh"),
  IN: booklet("single", "mfj", "hoh"),
  KS: booklet("single", "hoh"),
  KY: booklet("single", "mfj"),
  LA: booklet("single", "mfj"),
  MA: booklet("single", "mfj"),
  MD: booklet("single", "mfj", "hoh"),
  ME: booklet("single", "mfj", "hoh"),
  MI: booklet("single", "mfj", "hoh"),
  MN: booklet("single", "mfj", "hoh"),
  MO: booklet("single", "mfj", "hoh"),
  MS: booklet("single", "mfj"),
  MT: booklet("single", "mfj", "hoh"),
  NC: { tier: "filed_golden", verifiedStatuses: ["mfj", "hoh", "mfs"], filedGoldenStatuses: ["mfj"] },
  ND: booklet("single", "mfj", "hoh"),
  NE: booklet("single", "mfj", "hoh"),
  NH: booklet("single", "mfj"),
  NJ: booklet("single", "mfj", "hoh", "mfs"),
  NM: booklet("single", "hoh"),
  NY: booklet("single", "mfj", "hoh", "mfs"),
  OH: booklet("single", "mfj"),
  OK: booklet("single", "hoh"),
  OR: booklet("single", "mfj", "hoh"),
  PA: booklet("single", "mfj", "hoh", "qss"),
  RI: booklet("single", "mfj", "hoh"),
  SC: booklet("single", "mfj"),
  UT: booklet("single", "mfs"),
  VA: booklet("single", "qss"),
  VT: booklet("single", "mfs"),
  WA: booklet("single", "mfj"),
  WI: booklet("single", "mfj", "mfs"),
  WV: booklet("single", "mfj", "hoh", "mfs"),
};

export function stateVerification(code: FilingStateCode): StateVerificationRecord {
  return STATE_VERIFICATION[code] ?? UNVERIFIED_RECORD;
}

export function stateVerificationTier(code: FilingStateCode): StateVerificationTier {
  return stateVerification(code).tier;
}

export function hasFiledStateGolden(code: FilingStateCode): boolean {
  return stateVerificationTier(code) === "filed_golden";
}

export function isStateFilingStatusVerified(code: FilingStateCode, status: StateVerificationFilingStatus): boolean {
  return stateVerification(code).verifiedStatuses.includes(status);
}

export function isStateFilingStatusFiledGolden(code: FilingStateCode, status: StateVerificationFilingStatus): boolean {
  return stateVerification(code).filedGoldenStatuses.includes(status);
}
