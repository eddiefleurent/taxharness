import type { EngineWarning } from "./engine-warning.js";
import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import { type ReturnTaxParams, taxParamsFor } from "./params.js";
import type { FilingStatus, TaxReturnInput } from "./schemas.js";

interface SocialSecurityThreshold {
  baseCents: number;
  adjustedBaseCents: number;
  isMfs: boolean;
}

const THRESHOLDS_BY_STATUS: Record<FilingStatus, SocialSecurityThreshold> = {
  single: { baseCents: 2_500_000, adjustedBaseCents: 3_400_000, isMfs: false },
  hoh: { baseCents: 2_500_000, adjustedBaseCents: 3_400_000, isMfs: false },
  mfj: { baseCents: 3_200_000, adjustedBaseCents: 4_400_000, isMfs: false },
  mfs: { baseCents: 0, adjustedBaseCents: 0, isMfs: true },
};

const MFS_LIVED_APART_THRESHOLD = { baseCents: 2_500_000, adjustedBaseCents: 3_400_000 };

export function includedSsa1099s<T extends { recipient?: "primary" | "spouse" }>(ssa1099s: readonly T[], includesSpouse: boolean): T[] {
  return ssa1099s.filter((s) => includesSpouse || s.recipient !== "spouse");
}

export interface SocialSecurityWorksheet {
  provisionalIncomeCents: number;
  baseCents: number;
  adjustedBaseCents: number;
}

interface SocialSecurityBenefitsResult {
  grossCents: number;
  taxableCents: number;
  withholdingCents: number;
  mfsLivedApart: boolean;
  warnings: EngineWarning[];
  worksheet?: SocialSecurityWorksheet;
}

export function calculateSocialSecurityBenefits(
  input: Pick<TaxReturnInput, "taxYear" | "filingStatus" | "qualifyingSurvivingSpouse" | "ssa1099s" | "mfsLivedApartAllYear">,
  magiExSocialSecurityCents: number,
  taxExemptInterestCents: number,
  math: LineMath,
  params?: ReturnTaxParams,
): SocialSecurityBenefitsResult {
  const { line, applyRationalRate } = math;
  const effectiveParams = params ?? taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const ssa1099s = includedSsa1099s(input.ssa1099s, effectiveParams.includesSpouseWages);
  const grossCents = line(sumSafeCents(ssa1099s.map((s) => s.box5NetBenefitsCents)));
  const withholdingCents = line(sumSafeCents(ssa1099s.map((s) => s.box6FederalTaxWithheldCents)));
  if (grossCents <= 0) {
    const warnings: EngineWarning[] =
      grossCents < 0
        ? [
            {
              code: "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW",
              message:
                "Net Social Security benefits (SSA-1099 Box 5) are negative because repayments exceeded benefits. Taxable Social Security benefits are $0; review IRS Pub. 915 and IRC section 1341 repayment rules before filing.",
            },
          ]
        : [];
    return { grossCents, taxableCents: 0, withholdingCents, mfsLivedApart: false, warnings };
  }

  const warnings: EngineWarning[] = [];
  const statusThreshold = THRESHOLDS_BY_STATUS[input.filingStatus];
  if (statusThreshold.isMfs && input.mfsLivedApartAllYear === undefined) {
    warnings.push({
      code: "MFS_SOCIAL_SECURITY_LIVED_APART_CHECK",
      message: "Married filing separately uses a $0 Social Security base amount unless you lived apart from your spouse all year.",
    });
  }

  const mfsLivedApart = statusThreshold.isMfs && input.mfsLivedApartAllYear === true;
  const { baseCents, adjustedBaseCents } = mfsLivedApart
    ? MFS_LIVED_APART_THRESHOLD
    : effectiveParams.isQualifyingSurvivingSpouse
      ? MFS_LIVED_APART_THRESHOLD
      : statusThreshold;

  const halfGrossCents = applyRationalRate(grossCents, 1n, 2n);
  const provisionalIncomeCents = sumSafeCents([halfGrossCents, magiExSocialSecurityCents, taxExemptInterestCents]);

  const worksheet = { provisionalIncomeCents, baseCents, adjustedBaseCents };
  if (provisionalIncomeCents <= baseCents) {
    return { grossCents, taxableCents: 0, withholdingCents, mfsLivedApart, warnings, worksheet };
  }

  const maxTaxableCents = applyRationalRate(grossCents, 85n, 100n);
  if (adjustedBaseCents === 0) {
    const taxableCents = Math.min(maxTaxableCents, applyRationalRate(provisionalIncomeCents, 85n, 100n));
    return { grossCents, taxableCents, withholdingCents, mfsLivedApart, warnings, worksheet };
  }

  const excessOverBaseCents = sumSafeCents([provisionalIncomeCents, -baseCents]);
  const tier1Cents = Math.min(halfGrossCents, applyRationalRate(excessOverBaseCents, 1n, 2n));
  if (provisionalIncomeCents <= adjustedBaseCents) {
    return { grossCents, taxableCents: tier1Cents, withholdingCents, mfsLivedApart, warnings, worksheet };
  }

  const tier1CapCents = applyRationalRate(sumSafeCents([adjustedBaseCents, -baseCents]), 1n, 2n);
  const cappedTier1Cents = Math.min(tier1Cents, tier1CapCents);
  const excessOverAdjustedBaseCents = sumSafeCents([provisionalIncomeCents, -adjustedBaseCents]);
  const tier2Cents = applyRationalRate(excessOverAdjustedBaseCents, 85n, 100n);
  const taxableCents = Math.min(maxTaxableCents, sumSafeCents([cappedTier1Cents, tier2Cents]));
  return { grossCents, taxableCents, withholdingCents, mfsLivedApart, warnings, worksheet };
}
