import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import type { FilingStatus, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { parseIsoDate } from "../move-dates.js";

const SINGLE_AGI_LIMIT_DOLLARS: Record<TaxYear, number> = { 2022: 49_220, 2023: 50_746, 2024: 52_421, 2025: 53_994, 2026: 55_830 };
const FULL_CREDIT_DOLLARS: Record<FilingStatus, number> = { single: 60, mfs: 60, mfj: 120, hoh: 120 };
const MINIMUM_MONTHS = 6;
const MONTHS_IN_YEAR = 12;
const FEWEST_DAYS_PER_FULL_MONTH = 30;

type ResidencyMonths = Pick<StateResidency, "residency" | "residentMonths" | "residentDays" | "startDate" | "endDate">;

function fullMonthsBetween(startDate: string | undefined, endDate: string | undefined, taxYear: TaxYear): number {
  const start = parseIsoDate(startDate ?? "");
  const end = parseIsoDate(endDate ?? "");
  if (start?.year !== taxYear || end?.year !== taxYear) return MONTHS_IN_YEAR;
  const dayAfterEnd = `${taxYear}-${String(end.month).padStart(2, "0")}-${String(end.day + 1).padStart(2, "0")}`;
  const firstFullMonth = start.day === 1 ? start.month : start.month + 1;
  const lastFullMonth = parseIsoDate(dayAfterEnd) === null ? end.month : end.month - 1;
  return Math.max(0, lastFullMonth - firstFullMonth + 1);
}

function maximumResidentMonths(entry: ResidencyMonths, taxYear: TaxYear): number {
  return Math.min(
    entry.residentMonths ?? MONTHS_IN_YEAR,
    fullMonthsBetween(entry.startDate, entry.endDate, taxYear),
    entry.residentDays === undefined ? MONTHS_IN_YEAR : Math.floor(entry.residentDays / FEWEST_DAYS_PER_FULL_MONTH),
  );
}

function fullYearCreditCents(input: TaxReturnInput, californiaAgiCents: number): number {
  const claim = input.caRentersCredit;
  if (!claim || claim.rentalExemptFromPropertyTax) return 0;
  const { filingStatus } = input;
  const larger = filingStatus === "mfj" || filingStatus === "hoh";
  if (californiaAgiCents > d(SINGLE_AGI_LIMIT_DOLLARS[input.taxYear] * (larger ? 2 : 1))) return 0;
  if (claim.livedWithPersonClaimingYou && (input.primaryClaimable || (filingStatus === "mfj" && input.spouseClaimable))) return 0;
  const fullCents = d(FULL_CREDIT_DOLLARS[filingStatus]);
  const separate = claim.spousesLivedApartAllYear;
  if (claim.homeownersExemption === "none")
    return filingStatus === "mfs" && claim.claimsBothSpousesShare && !separate ? 2 * fullCents : fullCents;
  if (claim.homeownersExemption === "both" || !separate) return 0;
  if (filingStatus === "mfj") return fullCents / 2;
  return claim.homeownersExemption === "spouse" ? fullCents : 0;
}

export function caRentersCreditCents(input: TaxReturnInput, californiaAgiCents: number, math: LineMath, entry?: ResidencyMonths): number {
  const residency = entry?.residency ?? "full_year";
  if (residency === "nonresident") return 0;
  const rentedMonths = input.caRentersCredit?.fullMonthsRented ?? 0;
  const months = entry && residency === "part_year" ? Math.min(rentedMonths, maximumResidentMonths(entry, input.taxYear)) : rentedMonths;
  if (months < MINIMUM_MONTHS) return 0;
  const creditCents = fullYearCreditCents(input, californiaAgiCents);
  return residency === "part_year" ? math.applyRationalRate(creditCents, BigInt(months), BigInt(MONTHS_IN_YEAR)) : creditCents;
}

export function caRentersCreditWarnings(taxYear: TaxYear, creditCents: number): EngineWarning[] {
  if (taxYear !== 2026 || creditCents <= 0) return [];
  return [
    {
      code: "CA_RENTERS_CREDIT_2026_AMOUNT_REVIEW",
      message:
        "The 2026 California renter's credit uses the $60 and $120 amounts that apply unless a Budget Act bill sets the larger $250 and $500 credit (R&TC 17053.5(k)). Confirm the amount on the 2026 Form 540 instructions.",
    },
  ];
}
