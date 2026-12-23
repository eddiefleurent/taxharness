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
  AL: booklet("single"),
  AR: booklet("single"),
  AZ: booklet("single"),
  CA: booklet("single", "hoh", "mfs"),
  CO: booklet("single"),
  CT: booklet("single", "hoh", "mfs"),
  DC: booklet("single", "hoh"),
  DE: booklet("single"),
  GA: booklet("single", "mfs"),
  HI: booklet("single", "mfs"),
  IA: booklet("single"),
  ID: booklet("single"),
  IL: booklet("single"),
  IN: booklet("single"),
  KS: booklet("single", "hoh"),
  KY: booklet("single"),
  LA: booklet("single"),
  MA: booklet("single"),
  MD: booklet("single", "hoh"),
  ME: booklet("single"),
  MI: booklet("single"),
  MN: booklet("single", "hoh"),
  MO: booklet("single"),
  MS: booklet("single"),
  MT: booklet("single"),
  NC: { tier: "filed_golden", verifiedStatuses: ["mfj", "hoh", "mfs"], filedGoldenStatuses: ["mfj"] },
  ND: booklet("single"),
  NE: booklet("single"),
  NJ: booklet("single", "hoh", "mfs"),
  NM: booklet("single"),
  NY: booklet("single", "hoh", "mfs"),
  OH: booklet("single"),
  OK: booklet("single"),
  OR: booklet("single", "hoh"),
  PA: booklet("single"),
  RI: booklet("single"),
  SC: booklet("single"),
  UT: booklet("single"),
  VA: booklet("single"),
  VT: booklet("single"),
  WI: booklet("single", "mfs"),
  WV: booklet("single"),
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
