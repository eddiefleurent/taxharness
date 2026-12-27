import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, W2 } from "../../core/schemas.js";
import { roundRatioToFourDecimals } from "../apportionment-ratio.js";
import { dayOfYear, daysInTaxYear } from "../move-dates.js";

interface CaNrEntry {
  residency: string;
  residentDays?: number;
  startDate?: string;
  endDate?: string;
}

export function ca540NrCreditEligible(entry: CaNrEntry, taxYear: number): boolean {
  if (entry.residency === "nonresident") return false;
  if (entry.residency !== "part_year") return true;
  let days = entry.residentDays;
  if (days === undefined && entry.startDate && entry.endDate) {
    const start = dayOfYear(entry.startDate);
    const end = dayOfYear(entry.endDate);
    if (start !== null && end !== null) days = end - start + 1;
  }
  return days === undefined || days > Math.floor(daysInTaxYear(taxYear) / 2);
}

export function caQualifyingChildrenUnder6Count(input: TaxReturnInput): number {
  if (input.earnedIncomeCredit?.qualifyingChildrenCount === 0) return 0;
  return (
    input.federalDependentCredits?.dependents?.filter((dep) => {
      const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
      const disqualified =
        dep.eicDetails?.qualifyingForEic === false || (dep.eicDetails?.qualifyingForEic !== true && dep.qualifyingChildUnder17 === false);
      return age !== undefined && age < 6 && !disqualified;
    }).length ?? 0
  );
}

type StateWageW2 = Partial<Pick<W2, "state" | "box16StateWagesCents" | "additionalStates">>;

const caExtraRows = (w2: StateWageW2) => (w2.additionalStates ?? []).filter((row) => row.state === "CA");

export function caStatedWagesCents(w2s: readonly StateWageW2[]): number {
  return sumSafeCents(
    w2s.flatMap((w2) => [w2.state === "CA" ? (w2.box16StateWagesCents ?? 0) : 0, ...caExtraRows(w2).map((row) => row.incomeCents ?? 0)]),
  );
}

export function caSourcedEarnedIncomeCents(
  w2s: readonly W2[],
  federalWagesCents: number,
  rawEarnedIncomeCents: number,
  prorate: (amountCents: number) => number,
): number {
  const caW2s = w2s.filter((w2) => w2.state === "CA");
  const caBox16Cents = caStatedWagesCents(w2s);
  const caBox1Cents = sumSafeCents(caW2s.map((w2) => w2.box1WagesCents));
  const hasOtherStateW2 = w2s.some((w2) => w2.state !== "" && w2.state !== "CA");
  if (caBox16Cents > 0 || hasOtherStateW2) {
    const unassignedW2s =
      caW2s.length > 0 ? [] : w2s.filter((w2) => w2.state === "" || caExtraRows(w2).some((row) => row.incomeCents === undefined));
    const unassignedCents = prorate(sumSafeCents(unassignedW2s.map((w2) => w2.box1WagesCents)));
    const caWageCents = caBox16Cents > 0 ? caBox16Cents : sumSafeCents([caBox1Cents, unassignedCents]);
    const nonWageRawCents = sumSafeCents([rawEarnedIncomeCents, -federalWagesCents]);
    return sumSafeCents([caWageCents, prorate(nonWageRawCents)]);
  }
  return prorate(rawEarnedIncomeCents);
}

export function caNrCreditPercentage(
  worldwidePreFloorCents: number,
  caPreFloorCents: number,
  taxableIncomeCents: number,
  exemptionRatio: { num: bigint; den: bigint },
  ratio: { num: bigint; den: bigint },
): { num: bigint; den: bigint } {
  if (worldwidePreFloorCents <= 0 && caPreFloorCents <= 0) {
    const absW = -worldwidePreFloorCents;
    const absCa = -caPreFloorCents;
    if (absCa <= absW) return { num: 1n, den: 1n };
    if (absW <= 0) return { num: 0n, den: 1n };
    return roundRatioToFourDecimals({ num: BigInt(Math.max(0, 2 * absW - absCa)), den: BigInt(absW) });
  }
  return taxableIncomeCents > 0 ? exemptionRatio : ratio;
}
