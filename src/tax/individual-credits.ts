import { ablePovertyLineCapCents, healthGivingParamsFor, ratioPhaseoutCents, taperRoundingFor } from "./core/index.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { AdoptionCreditInput, SaversContributor, SaversCreditInput } from "./core/schemas-individual-breaks.js";
import type { EngineWarning } from "./guards.js";

export interface SaversCreditResult {
  agiCents: number;
  ratePercent: 0 | 10 | 20 | 50;
  primaryContributionBaseCents: number;
  spouseContributionBaseCents: number;
  primaryAbleEligibleCents?: number;
  spouseAbleEligibleCents?: number;
  primaryAbleCapCents?: number;
  spouseAbleCapCents?: number;
  primaryAbleExcessCents?: number;
  spouseAbleExcessCents?: number;
  contributionBaseCents: number;
  tentativeCreditCents: number;
  taxLimitCents: number;
  creditCents: number;
}

interface AdoptionChildResult {
  id: string;
  maxCreditCents: number;
  tentativeCreditCents: number;
  phaseoutReductionCents: number;
  creditAfterPhaseoutCents: number;
  refundableCreditCents: number;
  nonrefundableCreditCents: number;
}

export interface AdoptionCreditResult {
  magiCents: number;
  children: AdoptionChildResult[];
  refundableCreditCents: number;
  nonrefundableAvailableCents: number;
  carryforwardInCents: number;
  eligibleCarryforwardCents: number;
  expiredCarryforwards: AdoptionCarryforwardBucket[];
  expiredCarryforwardCents: number;
  invalidCarryforwards: AdoptionCarryforwardBucket[];
  invalidCarryforwardCents: number;
  lapsedCarryforwardCents: number;
  taxLimitCents: number;
  nonrefundableCreditCents: number;
  carryforwardsOut: AdoptionCarryforwardBucket[];
  carryforwardOutCents: number;
  disallowedReason?: "married_filing_separately";
}

export interface AdoptionCarryforwardBucket {
  originYear: number;
  amountCents: number;
  fromPriorJointReturn: boolean;
}

export function calculateSaversCredit(
  input: SaversCreditInput | undefined,
  params: ReturnTaxParams,
  agiCents: number,
  taxLimitCents: number,
  math: LineMath,
): SaversCreditResult | undefined {
  if (!input) return undefined;
  const yearParams = individualBreaksParamsFor(params.taxYear);
  const limits = yearParams.saversCredit[params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus];
  const hgParams = healthGivingParamsFor(params.taxYear);
  const evaluateAble = (person: SaversContributor | undefined) => {
    if (!person || person.ineligible) return { eligibleCents: 0, capCents: 0, excessCents: 0 };
    const entered = math.line(person.ableContributionsCents ?? 0);
    if (entered <= 0) return { eligibleCents: 0, capCents: 0, excessCents: 0 };
    if (!person.ableDesignatedBeneficiary) return { eligibleCents: 0, capCents: 0, excessCents: entered };
    const povertyCap = ablePovertyLineCapCents(params.taxYear, person.ableJurisdiction ?? "contiguous");
    const ableToWorkAdd = person.ableEmployerPlanParticipant ? 0 : Math.min(math.line(person.ableToWorkEarnedIncomeCents ?? 0), povertyCap);
    const capCents = sumSafeCents([hgParams.ableAnnualBaseCapCents, ableToWorkAdd]);
    const eligibleCents = Math.min(entered, capCents);
    return { eligibleCents, capCents, excessCents: sumSafeCents([entered, -eligibleCents]) };
  };
  const primaryAble = evaluateAble(input.primary);
  const spouseAble = params.includesSpouseWages ? evaluateAble(input.spouse) : { eligibleCents: 0, capCents: 0, excessCents: 0 };
  const contributionBase = (person: SaversContributor | undefined, ableEligibleCents: number): number => {
    if (!person || person.ineligible) return 0;
    if (ableEligibleCents === 0) {
      const netCents = Math.max(0, math.line(person.contributionsCents) - math.line(person.distributionsCents));
      return Math.min(netCents, yearParams.saversContributionBaseCents);
    }
    const totalContrib = sumSafeCents([math.line(person.contributionsCents), ableEligibleCents]);
    return Math.min(
      Math.max(0, sumSafeCents([totalContrib, -math.line(person.distributionsCents)])),
      yearParams.saversContributionBaseCents,
    );
  };
  const primaryContributionBaseCents = contributionBase(input.primary, primaryAble.eligibleCents);
  const spouseContributionBaseCents = params.includesSpouseWages ? contributionBase(input.spouse, spouseAble.eligibleCents) : 0;
  const contributionBaseCents = sumSafeCents([primaryContributionBaseCents, spouseContributionBaseCents]);
  const ratePercent =
    agiCents <= limits.fiftyPercentCents ? 50 : agiCents <= limits.twentyPercentCents ? 20 : agiCents <= limits.tenPercentCents ? 10 : 0;
  const tentativeCreditCents = math.roundRational(BigInt(contributionBaseCents) * BigInt(ratePercent), 100n);
  const limitCents = Math.max(0, taxLimitCents);
  return {
    agiCents,
    ratePercent,
    primaryContributionBaseCents,
    spouseContributionBaseCents,
    ...(primaryAble.eligibleCents > 0 || primaryAble.excessCents > 0
      ? {
          primaryAbleEligibleCents: primaryAble.eligibleCents,
          primaryAbleCapCents: primaryAble.capCents,
          primaryAbleExcessCents: primaryAble.excessCents,
        }
      : {}),
    ...(spouseAble.eligibleCents > 0 || spouseAble.excessCents > 0
      ? {
          spouseAbleEligibleCents: spouseAble.eligibleCents,
          spouseAbleCapCents: spouseAble.capCents,
          spouseAbleExcessCents: spouseAble.excessCents,
        }
      : {}),
    contributionBaseCents,
    tentativeCreditCents,
    taxLimitCents: limitCents,
    creditCents: Math.min(tentativeCreditCents, limitCents),
  };
}

export function saversCreditWarnings(saversCredit: SaversCreditResult | undefined): EngineWarning[] {
  const ableExcessCents = sumSafeCents([saversCredit?.primaryAbleExcessCents ?? 0, saversCredit?.spouseAbleExcessCents ?? 0]);
  if (ableExcessCents <= 0) return [];
  return [
    {
      code: "SAVERS_ABLE_EXCESS_CONTRIBUTION",
      message: `ABLE account contributions exceed the IRC section 529A(b)(2)(B) annual and ABLE to Work limit by ${formatUsd(ableExcessCents)}. Verify designated-beneficiary eligibility and earned-income poverty-line caps.`,
    },
  ];
}

export function calculateAdoptionCredit(
  input: AdoptionCreditInput | undefined,
  params: ReturnTaxParams,
  magiCents: number,
  taxLimitCents: number,
  math: LineMath,
): AdoptionCreditResult | undefined {
  if (!input) return undefined;
  const yearParams = individualBreaksParamsFor(params.taxYear);
  const { adoption } = yearParams;
  const limitCents = Math.max(0, taxLimitCents);
  const currentYearAllowed = yearParams.adoptionAllowedByStatus[params.filingStatus] || input.mfsLivedApartException;
  const needsJointOrigin = yearParams.adoptionCarryforwardNeedsJointOriginByStatus[params.filingStatus] && !input.mfsLivedApartException;

  const buckets = input.carryforwards
    .map((b): AdoptionCarryforwardBucket => ({ ...b, amountCents: math.line(b.amountCents) }))
    .filter((b) => b.amountCents > 0);
  const invalidCarryforwards = buckets.filter((b) => b.originYear >= params.taxYear);
  const expiredCarryforwards = buckets.filter((b) => params.taxYear - b.originYear > adoption.carryforwardYears);
  const live = buckets
    .filter((b) => b.originYear < params.taxYear && params.taxYear - b.originYear <= adoption.carryforwardYears)
    .sort((a, b) => a.originYear - b.originYear);

  let roomCents = limitCents;
  const remaining = live.map((bucket) => {
    const eligible = !needsJointOrigin || bucket.fromPriorJointReturn;
    const usedCents = eligible ? Math.min(roomCents, bucket.amountCents) : 0;
    roomCents -= usedCents;
    return { bucket: { ...bucket, amountCents: bucket.amountCents - usedCents }, eligible, usedCents };
  });

  const rangeCents = sumSafeCents([adoption.phaseoutEndCents, -adoption.phaseoutStartCents]);
  const children = !currentYearAllowed
    ? []
    : input.children.map((child): AdoptionChildResult => {
        const maxCreditCents =
          child.maxCreditShareCents === undefined
            ? adoption.maxCreditCents
            : Math.min(math.line(child.maxCreditShareCents), adoption.maxCreditCents);
        const roomForChildCents = Math.max(0, maxCreditCents - math.line(child.priorYearExpensesCents));
        const tentativeCreditCents = child.specialNeedsFinalized
          ? roomForChildCents
          : Math.min(roomForChildCents, math.line(child.qualifiedExpensesCents));
        const creditAfterPhaseoutCents = ratioPhaseoutCents({
          maxCents: tentativeCreditCents,
          floorCents: 0,
          incomeCents: magiCents,
          startCents: adoption.phaseoutStartCents,
          rangeCents,
          rounding: taperRoundingFor(math),
          basis: "reduction",
        });
        const phaseoutReductionCents = sumSafeCents([tentativeCreditCents, -creditAfterPhaseoutCents]);
        const refundableCreditCents = Math.min(creditAfterPhaseoutCents, adoption.refundableCapCents);
        return {
          id: child.id,
          maxCreditCents,
          tentativeCreditCents,
          phaseoutReductionCents,
          creditAfterPhaseoutCents,
          refundableCreditCents,
          nonrefundableCreditCents: creditAfterPhaseoutCents - refundableCreditCents,
        };
      });
  const currentNonrefundableCents = sumSafeCents(children.map((child) => child.nonrefundableCreditCents));
  const currentUsedCents = Math.min(roomCents, currentNonrefundableCents);
  const currentRemainingCents = currentNonrefundableCents - currentUsedCents;

  const carryable = (bucket: AdoptionCarryforwardBucket): boolean => params.taxYear + 1 - bucket.originYear <= adoption.carryforwardYears;
  const carryforwardsOut: AdoptionCarryforwardBucket[] = [
    ...remaining.map((r) => r.bucket).filter((b) => b.amountCents > 0 && carryable(b)),
    ...(currentRemainingCents > 0
      ? [{ originYear: params.taxYear, amountCents: currentRemainingCents, fromPriorJointReturn: params.includesSpouseWages }]
      : []),
  ];
  const eligibleCarryforwardCents = sumSafeCents(remaining.filter((r) => r.eligible).map((r) => r.bucket.amountCents + r.usedCents));
  const attemptedExpenses = input.children.some((c) => c.specialNeedsFinalized || math.line(c.qualifiedExpensesCents) > 0);
  return {
    magiCents,
    children,
    refundableCreditCents: sumSafeCents(children.map((child) => child.refundableCreditCents)),
    nonrefundableAvailableCents: eligibleCarryforwardCents + currentNonrefundableCents,
    carryforwardInCents: sumSafeCents(live.map((b) => b.amountCents)),
    eligibleCarryforwardCents,
    expiredCarryforwards,
    expiredCarryforwardCents: sumSafeCents(expiredCarryforwards.map((b) => b.amountCents)),
    invalidCarryforwards,
    invalidCarryforwardCents: sumSafeCents(invalidCarryforwards.map((b) => b.amountCents)),
    lapsedCarryforwardCents: sumSafeCents(remaining.filter((r) => !carryable(r.bucket)).map((r) => r.bucket.amountCents)),
    taxLimitCents: limitCents,
    nonrefundableCreditCents: sumSafeCents([...remaining.map((r) => r.usedCents), currentUsedCents]),
    carryforwardsOut,
    carryforwardOutCents: sumSafeCents(carryforwardsOut.map((b) => b.amountCents)),
    ...(!currentYearAllowed && attemptedExpenses ? { disallowedReason: "married_filing_separately" as const } : {}),
  };
}
