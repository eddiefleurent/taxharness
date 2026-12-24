import { sumSafeCents } from "./money.js";
import type { Form1099R } from "./schemas.js";

const NON_PENALTY_CODES = new Set(["2", "3", "4", "7", "G", "H", "Q"]);
const ROLLOVER_CODES = new Set(["G", "H"]);
const PENALTY_FREE_AGE = 61;

export function nonRollover1099RGrossCents(form: Form1099R): number {
  return Math.max(0, sumSafeCents([form.box1GrossDistributionCents, -(form.rolloverCents ?? 0)]));
}

export function taxableAmountFor1099R(form: Form1099R): number {
  const netGrossCents = nonRollover1099RGrossCents(form);
  if (form.box2aTaxableAmountCents !== undefined) {
    return Math.min(form.box2aTaxableAmountCents, netGrossCents);
  }
  if (ROLLOVER_CODES.has(form.box7DistributionCode)) {
    return 0;
  }
  return netGrossCents;
}

export function isEarlyDistribution(form: Form1099R, recipientAge?: number): boolean {
  if (form.isRothConversion) return false;
  if (recipientAge !== undefined && recipientAge >= PENALTY_FREE_AGE) return false;
  const primaryCode = form.box7DistributionCode.charAt(0);
  if (primaryCode === "1" || primaryCode === "S") return true;
  return form.recipientUnderAge59Half === true && !NON_PENALTY_CODES.has(primaryCode);
}

export function isSubjectToEarlyDistributionPenalty(form: Form1099R, recipientAge?: number): boolean {
  return !form.earlyDistributionException && isEarlyDistribution(form, recipientAge);
}
