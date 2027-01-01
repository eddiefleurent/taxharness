import { allocateProportionallyExact, sumSafeCents } from "./money.js";
import type { ScheduleESmallLandlordSafeHarbor } from "./schemas-safe-harbors.js";

export const SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS = 100_000_000;
export const SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS = 1_000_000_000;
const SMALL_LANDLORD_ANNUAL_CAP_CENTS = 1_000_000;

export function smallLandlordAnnualCapCents(unadjustedBuildingBasisCents: number): number {
  const twoPercentCents = Number((BigInt(unadjustedBuildingBasisCents) * 2n * 2n + 100n) / 200n);
  return Math.min(twoPercentCents, SMALL_LANDLORD_ANNUAL_CAP_CENTS);
}

export function smallLandlordSafeHarborAllowedCents(
  sh: ScheduleESmallLandlordSafeHarbor | undefined,
  otherAnnualMaintenanceCents: number,
  line: (cents: number) => number = (cents) => cents,
): number {
  if (!sh?.electSafeHarbor) return 0;
  const basis = line(sh.unadjustedBuildingBasisCents);
  const grossReceipts = line(sh.averageAnnualGrossReceiptsCents);
  const qualifying = line(sh.qualifyingMaintenanceAndImprovementsCents);
  if (basis <= 0 || qualifying <= 0) return 0;
  if (basis > SMALL_LANDLORD_MAX_BUILDING_BASIS_CENTS || grossReceipts > SMALL_LANDLORD_MAX_GROSS_RECEIPTS_CENTS) return 0;
  const totalAnnualBuildingMaintenanceCents = sumSafeCents([otherAnnualMaintenanceCents, qualifying]);
  return totalAnnualBuildingMaintenanceCents <= smallLandlordAnnualCapCents(basis) ? qualifying : 0;
}

export function prorateRentalDaysCents(amountCents: number, rentalDays: number, totalDaysUsed: number): number {
  if (amountCents <= 0 || rentalDays <= 0 || totalDaysUsed <= 0) return 0;
  if (rentalDays >= totalDaysUsed) return amountCents;
  const numerator = BigInt(amountCents) * BigInt(rentalDays);
  const denominator = BigInt(totalDaysUsed);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

export function capTierAmounts(raw: readonly number[], allowedCents: number): number[] {
  if (sumSafeCents([...raw]) <= allowedCents) return [...raw];
  return allocateProportionallyExact(allowedCents, [...raw], (num, den) => Number((num * 2n + den) / (den * 2n)));
}
