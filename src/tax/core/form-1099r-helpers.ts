import type { Form1099R } from "./schemas.js";

const NON_PENALTY_CODES = new Set(["2", "3", "4", "7", "G", "H", "Q"]);
const ROLLOVER_CODES = new Set(["G", "H"]);
const PENALTY_FREE_AGE = 61;

export function taxableAmountFor1099R(form: Form1099R): number {
  if (form.box2aTaxableAmountCents !== undefined) {
    return Math.min(form.box2aTaxableAmountCents, form.box1GrossDistributionCents);
  }
  if (ROLLOVER_CODES.has(form.box7DistributionCode)) {
    return 0;
  }
  return form.box1GrossDistributionCents;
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
