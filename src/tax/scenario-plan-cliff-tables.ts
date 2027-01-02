import type { FilingStatus, TaxYear } from "./core/schemas.js";

export type ScenarioCliffId =
  | "ordinary_12_bracket"
  | "ordinary_22_bracket"
  | "ordinary_24_bracket"
  | "ordinary_32_bracket"
  | "ordinary_35_bracket"
  | "ordinary_37_bracket"
  | "ltcg_15_bracket"
  | "ltcg_20_bracket"
  | "niit_threshold"
  | "irmaa_tier1"
  | "irmaa_tier2"
  | "irmaa_tier3"
  | "irmaa_tier4"
  | "irmaa_tier5"
  | "salt_phaseout"
  | "ctc_phaseout"
  | "qbi_threshold"
  | "eitc_phaseout"
  | "eitc_complete_phaseout"
  | "eitc_investment_cliff"
  | "obbb_senior_phaseout"
  | "obbb_tips_phaseout"
  | "obbb_overtime_phaseout"
  | "obbb_auto_loan_phaseout"
  | "amt_exemption_phaseout";

interface OrdinaryBracketCliffMeta {
  index: number;
  id: ScenarioCliffId;
  label: string;
}

export const ORDINARY_BRACKET_CLIFFS: readonly OrdinaryBracketCliffMeta[] = [
  { index: 0, id: "ordinary_12_bracket", label: "Federal ordinary 10% to 12% bracket jump" },
  { index: 1, id: "ordinary_22_bracket", label: "Federal ordinary 12% to 22% bracket jump" },
  { index: 2, id: "ordinary_24_bracket", label: "Federal ordinary 22% to 24% bracket jump" },
  { index: 3, id: "ordinary_32_bracket", label: "Federal ordinary 24% to 32% bracket jump" },
  { index: 4, id: "ordinary_35_bracket", label: "Federal ordinary 32% to 35% bracket jump" },
  { index: 5, id: "ordinary_37_bracket", label: "Federal ordinary 35% to 37% bracket jump" },
];

interface IrmaaTierSpec {
  id: ScenarioCliffId;
  label: string;
  thresholdCents: number;
  inclusive: boolean;
}

const IRMAA_SINGLE_TIERS_CENTS: Record<TaxYear, readonly [number, number, number, number, number]> = {
  2022: [9_100_000, 11_400_000, 14_200_000, 17_000_000, 50_000_000],
  2023: [9_700_000, 12_300_000, 15_300_000, 18_300_000, 50_000_000],
  2024: [10_300_000, 12_900_000, 16_100_000, 19_300_000, 50_000_000],
  2025: [10_600_000, 13_300_000, 16_700_000, 20_000_000, 50_000_000],
  2026: [10_900_000, 13_700_000, 17_100_000, 20_500_000, 50_000_000],
};

const IRMAA_MFJ_TIERS_CENTS: Record<TaxYear, readonly [number, number, number, number, number]> = {
  2022: [18_200_000, 22_800_000, 28_400_000, 34_000_000, 75_000_000],
  2023: [19_400_000, 24_600_000, 30_600_000, 36_600_000, 75_000_000],
  2024: [20_600_000, 25_800_000, 32_200_000, 38_600_000, 75_000_000],
  2025: [21_200_000, 26_600_000, 33_400_000, 40_000_000, 75_000_000],
  2026: [21_800_000, 27_400_000, 34_200_000, 41_000_000, 75_000_000],
};

const IRMAA_MFS_TOGETHER_TIERS_CENTS: Record<TaxYear, readonly [number, number]> = {
  2022: [9_100_000, 40_900_000],
  2023: [9_700_000, 40_300_000],
  2024: [10_300_000, 39_700_000],
  2025: [10_600_000, 39_400_000],
  2026: [10_900_000, 39_100_000],
};

export function isIrmaaCliffId(id: ScenarioCliffId): boolean {
  return id === "irmaa_tier1" || id === "irmaa_tier2" || id === "irmaa_tier3" || id === "irmaa_tier4" || id === "irmaa_tier5";
}

export function irmaaTiersFor(taxYear: TaxYear, effectiveStatus: FilingStatus, mfsLivedApartAllYear: boolean): IrmaaTierSpec[] {
  if (effectiveStatus === "mfs" && !mfsLivedApartAllYear) {
    const [t1, t5] = IRMAA_MFS_TOGETHER_TIERS_CENTS[taxYear];
    return [
      { id: "irmaa_tier1", label: "Medicare IRMAA Tier 1 cliff", thresholdCents: t1, inclusive: false },
      { id: "irmaa_tier5", label: "Medicare IRMAA Tier 5 cliff", thresholdCents: t5, inclusive: true },
    ];
  }
  const [t1, t2, t3, t4, t5] = effectiveStatus === "mfj" ? IRMAA_MFJ_TIERS_CENTS[taxYear] : IRMAA_SINGLE_TIERS_CENTS[taxYear];
  return [
    { id: "irmaa_tier1", label: "Medicare IRMAA Tier 1 cliff", thresholdCents: t1, inclusive: false },
    { id: "irmaa_tier2", label: "Medicare IRMAA Tier 2 cliff", thresholdCents: t2, inclusive: false },
    { id: "irmaa_tier3", label: "Medicare IRMAA Tier 3 cliff", thresholdCents: t3, inclusive: false },
    { id: "irmaa_tier4", label: "Medicare IRMAA Tier 4 cliff", thresholdCents: t4, inclusive: false },
    { id: "irmaa_tier5", label: "Medicare IRMAA Tier 5 cliff", thresholdCents: t5, inclusive: true },
  ];
}
