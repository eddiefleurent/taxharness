import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { exemptionCount, filerCount, isQss, qualifyingChildUnder17Count, seniorCount, taxableAfter } from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import type { StateFederalContext } from "../types.js";
import { wiDependentCareExclusionLimitCents } from "./wi-conformity.js";
import { wiSpouseEarnedCents } from "./wi-earned-income.js";
import { wiFormTaxCents, wiStandardDeductionTableCents } from "./wi-tables.js";

const PERSONAL_EXEMPTION_CENTS = d(700);
const SENIOR_EXEMPTION_CENTS = d(250);
const DEPENDENT_FILER_DEDUCTION: Record<TaxYear, readonly [earnedAddonDollars: number, minimumDollars: number]> = {
  2022: [400, 1_150],
  2023: [400, 1_250],
  2024: [450, 1_300],
  2025: [450, 1_350],
  2026: [450, 1_350],
};

function claimableFilers(input: TaxReturnInput): { primary: boolean; spouse: boolean } {
  return { primary: input.primaryClaimable === true, spouse: filerCount(input) === 2 && input.spouseClaimable === true };
}

export function wiExemptionCents(input: TaxReturnInput): number {
  const claimable = claimableFilers(input);
  const claimableCount = Number(claimable.primary) + Number(claimable.spouse);
  const claimableSeniors =
    Number(claimable.primary && isPrimaryAtLeastAge(input, 65)) + Number(claimable.spouse && isSpouseAtLeastAge(input, 65));
  return sumSafeCents([
    PERSONAL_EXEMPTION_CENTS * (exemptionCount(input) - claimableCount),
    SENIOR_EXEMPTION_CENTS * (seniorCount(input) - claimableSeniors),
  ]);
}

export function dependentFilerDeductionLimitCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const claimable = claimableFilers(input);
  if (!claimable.primary && !claimable.spouse) return Number.POSITIVE_INFINITY;
  const [earnedAddon, minimum] = DEPENDENT_FILER_DEDUCTION[input.taxYear];
  const earnedCents =
    federal.eicEarnedIncomeCents ??
    sumSafeCents([wiSpouseEarnedCents(input, "primary", federal), wiSpouseEarnedCents(input, "spouse", federal)]);
  return Math.max(d(minimum), sumSafeCents([Math.max(0, earnedCents), d(earnedAddon)]));
}

export function marriedCoupleCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  earnedOf: (owner: "primary" | "spouse") => number,
  prorate: (cents: number) => number,
  math: LineMath,
): number {
  if (filerCount(input) !== 2) return 0;
  const qualifiedCents = (owner: "primary" | "spouse") => {
    const deductionsCents =
      owner === "primary"
        ? sumSafeCents([federal.primaryIraDeductionCents ?? 0, federal.primarySeRetirementDeductionCents ?? 0])
        : sumSafeCents([federal.spouseIraDeductionCents ?? 0, federal.spouseSeRetirementDeductionCents ?? 0]);
    return Math.max(0, sumSafeCents([earnedOf(owner), -prorate(deductionsCents)]));
  };
  const lowerCents = Math.min(qualifiedCents("primary"), qualifiedCents("spouse"));
  return lowerCents > 0 ? math.applyRationalRate(Math.min(lowerCents, d(16_000)), 3n, 100n) : 0;
}

export function wiCdccCreditCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const fedCdcc = federal.childAndDependentCareCreditCents ?? 0;
  if (input.taxYear < 2024) {
    const tentativeCents = federal.childAndDependentCareTentativeCreditCents ?? fedCdcc;
    return tentativeCents > 0 ? math.applyRationalRate(tentativeCents, 50n, 100n) : 0;
  }
  if (input.filingStatus === "mfs" && !input.dependentCareMfsException) return 0;
  const persons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  if (persons <= 0 || input.dependentCareExpensesCents <= 0) {
    return fedCdcc;
  }
  const primaryEarned = wiSpouseEarnedCents(input, "primary", federal);
  const earnedCap =
    federal.form2441EarnedIncomeLimitCents ??
    (filerCount(input) === 2 ? Math.min(primaryEarned, wiSpouseEarnedCents(input, "spouse", federal)) : primaryEarned);
  const excludedCents = Math.min(
    excludedDependentCareBenefitsCents(input, federal, input.dependentCareExpensesCents, earnedCap, math),
    wiDependentCareExclusionLimitCents(input),
  );
  const netExpensesCents = Math.max(0, sumSafeCents([input.dependentCareExpensesCents, -excludedCents]));
  if (netExpensesCents <= 0) return 0;
  const wiCap = persons >= 2 ? d(20_000) : d(10_000);
  const allowableExpenses = Math.min(netExpensesCents, wiCap, earnedCap);
  if (allowableExpenses <= 0) return 0;
  const agiExcess = Math.max(0, sumSafeCents([federal.agiCents, -d(15_000)]));
  const reductionPct = Math.min(15, Math.ceil(agiExcess / d(2_000)));
  const ratePct = BigInt(input.taxYear >= 2026 ? (federal.form2441CreditRatePercent ?? 35 - reductionPct) : 35 - reductionPct);
  return math.applyRationalRate(allowableExpenses, ratePct, 100n);
}

export function wiTaxBase(
  input: TaxReturnInput,
  wiIncomeCents: number,
  exemptionCents: number,
  math: LineMath,
  deductionLimitCents: number,
  line31IncomeCents = wiIncomeCents,
) {
  const wiStatus = isQss(input) ? "hoh" : input.filingStatus;
  const deductionCents = wiStandardDeductionTableCents(line31IncomeCents, wiStatus, input.taxYear);
  const standardDeductionCents = math.line(Math.min(deductionCents, deductionLimitCents));
  const taxableIncomeCents = taxableAfter(wiIncomeCents, sumSafeCents([standardDeductionCents, exemptionCents]));
  return { standardDeductionCents, taxableIncomeCents, grossTaxCents: wiFormTaxCents(taxableIncomeCents, wiStatus, input.taxYear) };
}
