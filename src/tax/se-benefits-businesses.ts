import type { ScheduleCBusinessProfit } from "./business-investor-breaks.js";
import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { type ReturnTaxParams, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";

export interface OwnerSeBusiness {
  sepContributionCents?: number;
  id?: string;
  businessName?: string;
  profitCents: number;
}

export interface OwnerSeEarnings {
  profitCents: number;
  deductibleHalfSeTaxCents: number;
  businesses?: readonly OwnerSeBusiness[];
  otherScheduleCProfitCents?: number;
  positiveProfitCents?: number;
}

export interface SeEarningsSnapshot {
  primary: OwnerSeEarnings;
  spouse: OwnerSeEarnings;
  totalProfitCents: number;
  totalDeductibleHalfSeTaxCents: number;
}

export function buildOwnerSeEarnings(
  owner: "primary" | "spouse",
  scheduleCProfitCents: number,
  farmProfitCents: number,
  k1SeEarningsCents: number,
  k1PositiveSeEarningsCents: number | undefined,
  deductibleHalfSeTaxCents: number,
  allBusinesses: readonly ScheduleCBusinessProfit[] | undefined,
): OwnerSeEarnings {
  const businesses = (allBusinesses ?? [])
    .filter((b) => b.owner === owner)
    .map(({ id, businessName, profitCents, sepContributionCents }) => ({
      ...(sepContributionCents ? { sepContributionCents } : {}),
      ...(id !== undefined ? { id } : {}),
      ...(businessName !== undefined ? { businessName } : {}),
      profitCents,
    }));
  const businessesTotalCents = sumSafeCents(businesses.map((b) => b.profitCents));
  const otherScheduleCProfitCents = sumSafeCents([scheduleCProfitCents, -businessesTotalCents]);
  const positiveProfitCents = sumSafeCents([
    ...businesses.map((b) => Math.max(0, b.profitCents)),
    Math.max(0, otherScheduleCProfitCents),
    Math.max(0, farmProfitCents),
    k1PositiveSeEarningsCents ?? Math.max(0, k1SeEarningsCents),
  ]);
  return {
    profitCents: sumSafeCents([scheduleCProfitCents, farmProfitCents, k1SeEarningsCents]),
    deductibleHalfSeTaxCents,
    businesses,
    otherScheduleCProfitCents,
    positiveProfitCents,
  };
}

export function ownerSeProfitAndHalfTax(
  owner: "primary" | "spouse",
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
): { profitCents: number; halfSeTaxCents: number } {
  if (owner === "primary") {
    return { profitCents: se.primary.profitCents, halfSeTaxCents: se.primary.deductibleHalfSeTaxCents };
  }
  if (!params.includesSpouseWages) {
    return { profitCents: 0, halfSeTaxCents: 0 };
  }
  return { profitCents: se.spouse.profitCents, halfSeTaxCents: se.spouse.deductibleHalfSeTaxCents };
}

function matchOwnerBusiness(businesses: readonly OwnerSeBusiness[] | undefined, key: string): OwnerSeBusiness | undefined {
  if (!businesses?.length) return undefined;
  const byId = businesses.find((b) => b.id === key);
  if (byId) return byId;
  const byName = businesses.filter((b) => b.businessName === key);
  return byName.length === 1 ? byName[0] : undefined;
}

export function resolveSponsoringSePlan(
  plan: NonNullable<TaxReturnInput["seRetirement"]>,
  defaultOwner: "primary" | "spouse",
  includesSpouse: boolean,
  se: SeEarningsSnapshot,
): { owner: "primary" | "spouse"; matched?: OwnerSeBusiness; notFound: boolean } {
  const key = plan.scheduleCBusinessId;
  if (!key) return { owner: defaultOwner, notFound: false };
  const candidates: Array<"primary" | "spouse"> = plan.owner
    ? includesSpouse || plan.owner === "primary"
      ? [plan.owner]
      : []
    : includesSpouse
      ? defaultOwner === "primary"
        ? ["primary", "spouse"]
        : ["spouse", "primary"]
      : ["primary"];
  for (const candidate of candidates) {
    const matched = matchOwnerBusiness(se[candidate].businesses, key);
    if (matched) return { owner: candidate, matched, notFound: false };
  }
  return { owner: defaultOwner, notFound: true };
}

export function seRetirementEarnings(
  owner: "primary" | "spouse",
  matched: OwnerSeBusiness | undefined,
  params: ReturnTaxParams,
  se: SeEarningsSnapshot,
  applyRationalRate: LineMath["applyRationalRate"],
): { profitCents: number; halfSeTaxCents: number } {
  const ownerSe = ownerSeProfitAndHalfTax(owner, params, se);
  if (!matched) return ownerSe;
  const positiveTotalCents =
    owner === "primary" ? (se.primary.positiveProfitCents ?? 0) : params.includesSpouseWages ? (se.spouse.positiveProfitCents ?? 0) : 0;
  const halfSeTaxCents =
    matched.profitCents > 0 && positiveTotalCents > 0
      ? applyRationalRate(ownerSe.halfSeTaxCents, BigInt(matched.profitCents), BigInt(positiveTotalCents))
      : 0;
  return { profitCents: matched.profitCents, halfSeTaxCents };
}

export function seBusinessWarnings(
  input: TaxReturnInput,
  sources: {
    primarySeProfitCents: number;
    spouseSeProfitCents: number;
    primaryFarmProfitCents: number;
    spouseFarmProfitCents: number;
    seEarnings?: SeEarningsSnapshot;
  },
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const scoped = [sources.seEarnings?.primary, sources.seEarnings?.spouse].some((earnings) =>
    earnings?.businesses?.some((b) => b.sepContributionCents),
  );
  const plan = scoped ? undefined : input.seRetirement;
  if (scoped && input.seRetirement) {
    warnings.push({
      code: "SE_MULTIPLE_BUSINESSES_REVIEW",
      message:
        "Schedule C retirement contributions were used and the separate top-level retirement plan was excluded. Reconcile the two inputs before filing.",
      target: { section: "review-section-breaks-seRetirement" },
    });
  }
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const retRes =
    plan && sources.seEarnings
      ? resolveSponsoringSePlan(plan, plan.owner ?? input.scheduleCOwner, includesSpouse, sources.seEarnings)
      : undefined;
  if (retRes?.notFound && plan?.scheduleCBusinessId) {
    warnings.push({
      code: "SE_RETIREMENT_BUSINESS_NOT_FOUND",
      message: `Self-employed retirement plan names Schedule C business "${plan.scheduleCBusinessId}", which was not found for this owner. Combined self-employment earnings were used instead; select an existing Schedule C business or clear scheduleCBusinessId.`,
      target: { section: "review-section-breaks-seRetirement" },
    });
  }
  const healthOwner = input.seHealthInsurance ? (input.seHealthInsurance.owner ?? input.scheduleCOwner) : undefined;
  const unscopedRetOwner = plan && !retRes?.matched ? (retRes?.owner ?? plan.owner ?? input.scheduleCOwner) : undefined;
  const owners = new Set([healthOwner, unscopedRetOwner].filter((o): o is "primary" | "spouse" => o !== undefined));
  for (const owner of owners) {
    const snap = sources.seEarnings?.[owner];
    const farm = owner === "primary" ? sources.primaryFarmProfitCents : sources.spouseFarmProfitCents;
    const schedC = snap?.businesses?.length
      ? [...snap.businesses.map((b) => b.profitCents), ...(snap.otherScheduleCProfitCents ? [snap.otherScheduleCProfitCents] : [])]
      : [owner === "primary" ? sources.primarySeProfitCents : sources.spouseSeProfitCents].filter(Boolean);
    const k1s = (input.k1s ?? [])
      .filter((k) => (k.owner ?? "primary") === owner && k.selfEmploymentEarningsCents)
      .map((k) => k.selfEmploymentEarningsCents ?? 0);
    const streams = [...schedC, ...(farm ? [farm] : []), ...k1s];
    if (streams.length > 1) {
      const hasLoss = streams.some((cents) => cents < 0);
      const isRet = owner === unscopedRetOwner;
      warnings.push({
        code: "SE_MULTIPLE_BUSINESSES_REVIEW",
        message:
          isRet && hasLoss
            ? "Self-employed retirement limit combined earnings from multiple businesses for one owner, including a business loss, because no sponsoring Schedule C business was named. Under IRC 404(a)(8) and IRS Pub. 560, if only one business has the plan, set seRetirement.scheduleCBusinessId to that business so losses from other businesses do not reduce its deduction limit."
            : isRet
              ? "The estimate combines earnings from multiple businesses for one owner. If only one Schedule C business sponsors the retirement plan, set seRetirement.scheduleCBusinessId to that business; verify any Form 7206 deduction separately by sponsoring business."
              : "The estimate combines earnings from multiple businesses for one owner. Verify each health or retirement plan's deduction using the earnings of the business that established it.",
        target: { section: isRet ? "review-section-breaks-seRetirement" : "review-section-breaks-seHealthInsurance" },
      });
      break;
    }
  }
  return warnings;
}
