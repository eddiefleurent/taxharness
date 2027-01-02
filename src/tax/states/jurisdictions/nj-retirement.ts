import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { filerCount, taxableAfter } from "../brackets.js";
import { isJointSpouseReturn } from "../joint-spouse.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { stateTreasuryDividendSummary } from "../treasury-dividends.js";
import type { StateFederalContext } from "../types.js";
import { njW2WagesCents } from "./nj-wages.js";

type Owner = "primary" | "spouse";

const OWNERS: readonly Owner[] = ["primary", "spouse"];

interface NjRetirementExclusionInput {
  input: TaxReturnInput;
  federal: StateFederalContext;
  math: LineMath;
  entireYearGrossCents: number;
  entireYearEarnedCents: number;
  line27Cents: number;
  prorateCap: (capCents: number) => number;
}

export interface NjRetirementExclusion {
  pensionCents: number;
  otherCents: number;
}

function njRetirementEligible(input: TaxReturnInput, owner: Owner): boolean {
  if (owner === "primary") return (input.primaryAge ?? 0) >= 62 || input.primaryBlind === true;
  return filerCount(input) === 2 && ((input.spouseAge ?? 0) >= 62 || input.spouseBlind === true);
}

function njOtherRetirementEligible(input: TaxReturnInput, owner: Owner): boolean {
  if (owner === "primary") return (input.primaryAge ?? 0) >= 62;
  return filerCount(input) === 2 && (input.spouseAge ?? 0) >= 62;
}

function njPensionCentsForOwner(federal: StateFederalContext, owner: Owner): number {
  const pensionCents =
    owner === "primary"
      ? sumSafeCents([federal.primaryTaxableNonIraPensionCents ?? 0, federal.primaryTaxableIraDistributionCents ?? 0])
      : sumSafeCents([federal.spouseTaxableNonIraPensionCents ?? 0, federal.spouseTaxableIraDistributionCents ?? 0]);
  return Math.max(0, pensionCents);
}

function njAttributedIncomeCents(input: TaxReturnInput, federal: StateFederalContext, owner: Owner, math: LineMath): number {
  const form1099Ints = input.form1099Ints.filter((form) => form.owner === owner);
  const form1099Divs = input.form1099Divs.filter((form) => form.owner === owner);
  const muni = stateMuniInterestSummary({ ...input, form1099Ints, form1099Divs }, "NJ", math);
  const treasuryDividends = stateTreasuryDividendSummary({ form1099Divs }, "NJ", 0);
  return sumSafeCents([
    ...input.w2s.filter((w2) => w2.owner === owner).map(njW2WagesCents),
    math.line(sumSafeCents([...form1099Ints.map((form) => form.box1InterestCents), muni.taxableIntCents])),
    taxableAfter(
      math.line(sumSafeCents([...form1099Divs.map((form) => form.box1aOrdinaryDividendsCents), muni.taxableDivCents])),
      math.line(treasuryDividends.deductibleDividendCents),
    ),
    njPensionCentsForOwner(federal, owner),
  ]);
}

function njExclusionPercentage(input: TaxReturnInput, entireYearGrossCents: number): readonly [bigint, bigint] {
  const upperTier = entireYearGrossCents > d(125_000);
  if (isJointSpouseReturn(input)) return upperTier ? [1n, 4n] : [1n, 2n];
  if (input.filingStatus === "mfs") return upperTier ? [1n, 8n] : [1n, 4n];
  return upperTier ? [3n, 16n] : [3n, 8n];
}

export function njRetirementExclusion(params: NjRetirementExclusionInput): NjRetirementExclusion {
  const { input, federal, math, entireYearGrossCents, entireYearEarnedCents, line27Cents, prorateCap } = params;
  if (entireYearGrossCents <= 0 || entireYearGrossCents > d(150_000) || line27Cents <= 0) return { pensionCents: 0, otherCents: 0 };
  const reportedCents = Math.min(line27Cents, entireYearGrossCents);
  const onReturn = (entireYearCents: number) =>
    math.applyRationalRate(entireYearCents, BigInt(reportedCents), BigInt(entireYearGrossCents));
  const line20aCents = onReturn(
    sumSafeCents(OWNERS.filter((owner) => njRetirementEligible(input, owner)).map((owner) => njPensionCentsForOwner(federal, owner))),
  );
  const [num, den] = njExclusionPercentage(input, entireYearGrossCents);
  const usesFixedCap = entireYearGrossCents <= d(100_000);
  const maximumCents = usesFixedCap
    ? prorateCap(d(isJointSpouseReturn(input) ? 100_000 : input.filingStatus === "mfs" ? 50_000 : 75_000))
    : math.applyRationalRate(line27Cents, num, den);
  const pensionCents = usesFixedCap ? Math.min(line20aCents, maximumCents) : math.applyRationalRate(line20aCents, num, den);
  const otherOwners = OWNERS.filter((owner) => njOtherRetirementEligible(input, owner));
  if (otherOwners.length === 0 || entireYearEarnedCents > d(3_000) || maximumCents <= pensionCents) return { pensionCents, otherCents: 0 };
  const eligibleIncomeCents =
    otherOwners.length === filerCount(input)
      ? line27Cents
      : onReturn(sumSafeCents(otherOwners.map((owner) => njAttributedIncomeCents(input, federal, owner, math))));
  const otherCents = Math.min(sumSafeCents([maximumCents, -pensionCents]), Math.max(0, sumSafeCents([eligibleIncomeCents, -pensionCents])));
  return { pensionCents, otherCents };
}
