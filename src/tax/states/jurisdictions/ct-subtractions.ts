import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

export interface CtSubtractions {
  treasuryCents: number;
  refundSubtractionCents: number;
  ssSubtractionCents: number;
  pensionSubtractionCents: number;
}

const CT_SS_EXEMPT_LIMIT: Record<FilingStatus, number> = { single: d(75_000), mfs: d(75_000), mfj: d(100_000), hoh: d(100_000) };

const CT_IRA_PHASEIN_PERCENT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 25n, 2024: 50n, 2025: 75n, 2026: 100n };

function ctPensionPhaseoutPermille(federalAgiCents: number, joint: boolean): number {
  const bands: readonly (readonly [number, number])[] = joint
    ? [
        [100_000, 850],
        [105_000, 700],
        [110_000, 550],
        [115_000, 400],
        [120_000, 250],
        [125_000, 100],
        [130_000, 50],
        [140_000, 25],
        [150_000, 0],
      ]
    : [
        [75_000, 850],
        [77_500, 700],
        [80_000, 550],
        [82_500, 400],
        [85_000, 250],
        [87_500, 100],
        [90_000, 50],
        [95_000, 25],
        [100_000, 0],
      ];
  for (let index = bands.length - 1; index >= 0; index--) {
    const band = bands[index];
    if (band !== undefined && federalAgiCents >= d(band[0])) return band[1];
  }
  return 1000;
}

export function ctPensionSubtractionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const hasSpouse = isJointSpouseReturn(input);
  const nonIraPensionCents = sumSafeCents([
    math.line(federal.primaryTaxableNonIraPensionCents ?? 0),
    hasSpouse ? math.line(federal.spouseTaxableNonIraPensionCents ?? 0) : 0,
  ]);
  const iraCents = sumSafeCents([
    math.line(federal.primaryTaxableIraDistributionCents ?? 0),
    hasSpouse ? math.line(federal.spouseTaxableIraDistributionCents ?? 0) : 0,
  ]);
  if (nonIraPensionCents <= 0 && iraCents <= 0) return 0;
  const iraBaseCents = math.applyRationalRate(Math.max(0, iraCents), CT_IRA_PHASEIN_PERCENT[input.taxYear], 100n);
  const baseCents = sumSafeCents([Math.max(0, nonIraPensionCents), iraBaseCents]);
  if (baseCents <= 0) return 0;
  const joint = input.filingStatus === "mfj";
  if (input.taxYear < 2024) {
    const limitCents = joint ? d(100_000) : d(75_000);
    return federal.agiCents < limitCents ? baseCents : 0;
  }
  const permille = ctPensionPhaseoutPermille(federal.agiCents, joint);
  if (permille <= 0) return 0;
  return math.applyRationalRate(baseCents, BigInt(permille), 1000n);
}

function ctBenefitsBaseCents(input: TaxReturnInput): number {
  if (isJointSpouseReturn(input)) return d(32_000);
  return input.filingStatus === "mfs" && input.mfsLivedApartAllYear !== true ? 0 : d(25_000);
}

export function ctSocialSecuritySubtractionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const taxableSs = math.line(federal.socialSecurityTaxableCents ?? 0);
  if (taxableSs <= 0) return 0;
  if (federal.agiCents < CT_SS_EXEMPT_LIMIT[input.filingStatus]) return taxableSs;
  const benefitsCents = math.line(federal.socialSecurityGrossCents ?? 0);
  const incomeOverBaseCents =
    federal.incomeExceptSocialSecurityCents === undefined
      ? benefitsCents
      : Math.max(
          0,
          sumSafeCents([
            federal.incomeExceptSocialSecurityCents,
            math.applyRationalRate(benefitsCents, 1n, 2n),
            -ctBenefitsBaseCents(input),
          ]),
        );
  const connecticutTaxableCents = math.applyRationalRate(Math.min(benefitsCents, incomeOverBaseCents), 25n, 100n);
  return Math.max(0, sumSafeCents([taxableSs, -connecticutTaxableCents]));
}
