import type { FilingStatus } from "./schemas-primitives.js";
import type { TaxYear } from "./tax-year.js";

export const FORM_8962_REGIONS = ["contiguous", "alaska", "hawaii"] as const;
export type Form8962Region = (typeof FORM_8962_REGIONS)[number];

interface FplGuideline {
  baseCents: number;
  incrementCents: number;
}

interface ApplicableFigureTier {
  minFplPercent: number;
  maxFplPercent: number;
  startBps: number;
  endBps: number;
}

interface RepaymentCapTierCents {
  under200Cents: number;
  under300Cents: number;
  under400Cents: number;
}

type RepaymentCapTier = "single" | "other";

interface Form8962StatusRule {
  eligibleByDefault: boolean;
  repaymentCapTier: RepaymentCapTier;
}

interface Form8962YearParams {
  fpl: Record<Form8962Region, FplGuideline>;
  has400Cliff: boolean;
  tiers: readonly ApplicableFigureTier[];
  atOrAbove400Bps: number | null;
  repaymentCaps: Record<RepaymentCapTier, RepaymentCapTierCents> | null;
}

const d = (dollars: number): number => dollars * 100;

export const FORM_8962_STATUS_RULES: Record<FilingStatus, Form8962StatusRule> = {
  single: { eligibleByDefault: true, repaymentCapTier: "single" },
  mfj: { eligibleByDefault: true, repaymentCapTier: "other" },
  hoh: { eligibleByDefault: true, repaymentCapTier: "other" },
  mfs: { eligibleByDefault: false, repaymentCapTier: "other" },
};

const IRA_ENHANCED_TIERS: readonly ApplicableFigureTier[] = [
  { minFplPercent: 0, maxFplPercent: 150, startBps: 0, endBps: 0 },
  { minFplPercent: 150, maxFplPercent: 200, startBps: 0, endBps: 200 },
  { minFplPercent: 200, maxFplPercent: 250, startBps: 200, endBps: 400 },
  { minFplPercent: 250, maxFplPercent: 300, startBps: 400, endBps: 600 },
  { minFplPercent: 300, maxFplPercent: 400, startBps: 600, endBps: 850 },
];

const STATUTORY_2026_TIERS: readonly ApplicableFigureTier[] = [
  { minFplPercent: 0, maxFplPercent: 133, startBps: 210, endBps: 210 },
  { minFplPercent: 133, maxFplPercent: 150, startBps: 314, endBps: 419 },
  { minFplPercent: 150, maxFplPercent: 200, startBps: 419, endBps: 660 },
  { minFplPercent: 200, maxFplPercent: 250, startBps: 660, endBps: 844 },
  { minFplPercent: 250, maxFplPercent: 300, startBps: 844, endBps: 996 },
  { minFplPercent: 300, maxFplPercent: 400, startBps: 996, endBps: 996 },
];

export const FORM_8962_YEAR_PARAMS: Record<TaxYear, Form8962YearParams> = {
  2022: {
    fpl: {
      contiguous: { baseCents: d(12_880), incrementCents: d(4_540) },
      alaska: { baseCents: d(16_090), incrementCents: d(5_680) },
      hawaii: { baseCents: d(14_820), incrementCents: d(5_220) },
    },
    has400Cliff: false,
    tiers: IRA_ENHANCED_TIERS,
    atOrAbove400Bps: 850,
    repaymentCaps: {
      single: { under200Cents: d(325), under300Cents: d(825), under400Cents: d(1_400) },
      other: { under200Cents: d(650), under300Cents: d(1_650), under400Cents: d(2_800) },
    },
  },
  2023: {
    fpl: {
      contiguous: { baseCents: d(13_590), incrementCents: d(4_720) },
      alaska: { baseCents: d(16_990), incrementCents: d(5_900) },
      hawaii: { baseCents: d(15_630), incrementCents: d(5_430) },
    },
    has400Cliff: false,
    tiers: IRA_ENHANCED_TIERS,
    atOrAbove400Bps: 850,
    repaymentCaps: {
      single: { under200Cents: d(350), under300Cents: d(900), under400Cents: d(1_500) },
      other: { under200Cents: d(700), under300Cents: d(1_800), under400Cents: d(3_000) },
    },
  },
  2024: {
    fpl: {
      contiguous: { baseCents: d(14_580), incrementCents: d(5_140) },
      alaska: { baseCents: d(18_210), incrementCents: d(6_430) },
      hawaii: { baseCents: d(16_770), incrementCents: d(5_910) },
    },
    has400Cliff: false,
    tiers: IRA_ENHANCED_TIERS,
    atOrAbove400Bps: 850,
    repaymentCaps: {
      single: { under200Cents: d(375), under300Cents: d(950), under400Cents: d(1_575) },
      other: { under200Cents: d(750), under300Cents: d(1_900), under400Cents: d(3_150) },
    },
  },
  2025: {
    fpl: {
      contiguous: { baseCents: d(15_060), incrementCents: d(5_380) },
      alaska: { baseCents: d(18_810), incrementCents: d(6_730) },
      hawaii: { baseCents: d(17_310), incrementCents: d(6_190) },
    },
    has400Cliff: false,
    tiers: IRA_ENHANCED_TIERS,
    atOrAbove400Bps: 850,
    repaymentCaps: {
      single: { under200Cents: d(375), under300Cents: d(975), under400Cents: d(1_625) },
      other: { under200Cents: d(750), under300Cents: d(1_950), under400Cents: d(3_250) },
    },
  },
  2026: {
    fpl: {
      contiguous: { baseCents: d(15_650), incrementCents: d(5_500) },
      alaska: { baseCents: d(19_550), incrementCents: d(6_880) },
      hawaii: { baseCents: d(17_990), incrementCents: d(6_330) },
    },
    has400Cliff: true,
    tiers: STATUTORY_2026_TIERS,
    atOrAbove400Bps: null,
    repaymentCaps: null,
  },
};

export function applicableFigureBpsFor(taxYear: TaxYear, fplPercent: number): number | null {
  const yearParams = FORM_8962_YEAR_PARAMS[taxYear];
  if (fplPercent > 400) {
    return yearParams.atOrAbove400Bps;
  }
  if (fplPercent === 400) {
    const lastTier = yearParams.tiers.at(-1);
    return yearParams.has400Cliff && lastTier ? lastTier.endBps : yearParams.atOrAbove400Bps;
  }
  const clamped = Math.max(0, Math.floor(fplPercent));
  for (const tier of yearParams.tiers) {
    if (clamped >= tier.minFplPercent && clamped < tier.maxFplPercent) {
      if (tier.startBps === tier.endBps) {
        return tier.startBps;
      }
      const span = tier.maxFplPercent - tier.minFplPercent;
      const offset = clamped - tier.minFplPercent;
      const delta = tier.endBps - tier.startBps;
      return tier.startBps + Math.floor((2 * delta * offset + span) / (2 * span));
    }
  }
  return yearParams.atOrAbove400Bps;
}

export function repaymentCapCentsFor(taxYear: TaxYear, tier: RepaymentCapTier, fplPercent: number): number | null {
  const yearCaps = FORM_8962_YEAR_PARAMS[taxYear].repaymentCaps;
  if (!yearCaps || fplPercent >= 400) {
    return null;
  }
  const caps = yearCaps[tier];
  if (fplPercent < 200) return caps.under200Cents;
  if (fplPercent < 300) return caps.under300Cents;
  return caps.under400Cents;
}
