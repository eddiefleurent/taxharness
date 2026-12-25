import { sumSafeCents } from "./money.js";
import type { Form1099R } from "./schemas.js";

const NON_PENALTY_CODES = new Set(["2", "3", "4", "7", "8", "G", "H", "N", "P", "Q", "R"]);
const NON_TAXABLE_DEFAULT_CODES = new Set(["G", "H", "N", "R"]);
const PENALTY_FREE_AGE = 61;

export function parseBox7DistributionCodes(raw: string): readonly string[] {
  const compact = raw
    .trim()
    .toUpperCase()
    .replace(/[\s,/-]+/g, "");
  if (compact.length === 0 || compact.length > 2 || !/^[A-Z0-9]+$/.test(compact)) {
    return [];
  }
  return [...compact];
}

export function nonRollover1099RGrossCents(form: Form1099R): number {
  return Math.max(0, sumSafeCents([form.box1GrossDistributionCents, -(form.rolloverCents ?? 0)]));
}

export function taxableAmountFor1099R(form: Form1099R): number {
  const netGrossCents = nonRollover1099RGrossCents(form);
  if (form.box2aTaxableAmountCents !== undefined) {
    return Math.min(form.box2aTaxableAmountCents, netGrossCents);
  }
  if (parseBox7DistributionCodes(form.box7DistributionCode).some((code) => NON_TAXABLE_DEFAULT_CODES.has(code))) {
    return 0;
  }
  return netGrossCents;
}

export function isEarlyDistribution(form: Form1099R, recipientAge?: number): boolean {
  if (form.isRothConversion) return false;
  if (recipientAge !== undefined && recipientAge >= PENALTY_FREE_AGE) return false;
  const codes = parseBox7DistributionCodes(form.box7DistributionCode);
  if (codes.some((code) => NON_PENALTY_CODES.has(code))) return false;
  if (codes.includes("1") || codes.includes("S")) return true;
  return form.recipientUnderAge59Half === true;
}

export function isSubjectToEarlyDistributionPenalty(form: Form1099R, recipientAge?: number): boolean {
  return !form.earlyDistributionException && isEarlyDistribution(form, recipientAge);
}
