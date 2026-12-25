import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { MctmtZone, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { applyMillionths, isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext, StateReturnLine } from "../types.js";

const MCTMT_ZONE1_RATES: Record<TaxYear, number> = { 2022: 3_400, 2023: 4_700, 2024: 6_000, 2025: 6_000, 2026: 6_000 };

const MCTMT_ZONE2_RATE = 3_400;

export const NY_MCTMT_ZONE_REVIEW_WARNING: EngineWarning = {
  code: "NY_MCTMT_ZONE_REVIEW",
  message:
    "Self-employment earnings exceed the NY MCTMT threshold. If you work in the Metropolitan Commuter Transportation District (NYC or surrounding counties), set mctmtZone to 'zone1' or 'zone2' (or 'none' if outside the MCTD).",
};

function mctmtThresholdCents(taxYear: TaxYear): number {
  return taxYear >= 2026 ? d(150_000) : d(50_000);
}

function mctmtRateMillionths(zone: "zone1" | "zone2", taxYear: TaxYear): number {
  return zone === "zone1" ? MCTMT_ZONE1_RATES[taxYear] : MCTMT_ZONE2_RATE;
}

interface NyMctmtResult {
  zone: MctmtZone | undefined;
  baseCents: number;
  taxCents: number;
  rateMillionths: number;
  exceedsThresholdWithoutZone: boolean;
}

export function nyMctmtLines(mctmt: NyMctmtResult): StateReturnLine[] {
  if (mctmt.taxCents <= 0) return [];
  return [
    { line: "54a", label: "MCTMT net earnings base", amountCents: mctmt.baseCents },
    {
      line: "54b",
      label: `MCTMT (Zone ${mctmt.zone === "zone1" ? "1" : "2"}, ${(mctmt.rateMillionths / 10_000).toFixed(2)}%)`,
      amountCents: mctmt.taxCents,
    },
  ];
}

export function nyPartYearCityMctmtRatio(
  input: TaxReturnInput,
  nycPartYear: boolean,
  yonkersPartYear: boolean,
  nycMonths: number,
): { num: bigint; den: bigint } | undefined {
  const explicitZone = input.nyLocalResidency?.mctmtZone ?? input.mctmtZone;
  if (explicitZone === "none") return undefined;
  const effectiveZone = explicitZone ?? (nycPartYear ? "zone1" : yonkersPartYear ? "zone2" : undefined);
  if (effectiveZone === "zone1") {
    return nycPartYear ? { num: BigInt(nycMonths), den: 12n } : undefined;
  }
  if (effectiveZone === "zone2") {
    if (!yonkersPartYear) return undefined;
    const yonkersBps = input.nyLocalResidency?.yonkersIncomePercentageBps;
    return yonkersBps !== undefined
      ? { num: BigInt(yonkersBps), den: 10_000n }
      : { num: BigInt(input.nyLocalResidency?.yonkersMonthsResident ?? 12), den: 12n };
  }
  return undefined;
}

export function calculateNyMctmt(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  nycActive: boolean,
  yonkersActive: boolean,
  allocationRatio?: { num: bigint; den: bigint },
): NyMctmtResult {
  const explicitZone = input.nyLocalResidency?.mctmtZone ?? input.mctmtZone;
  const zone: MctmtZone | undefined = explicitZone ?? (nycActive ? "zone1" : yonkersActive ? "zone2" : undefined);
  const hasSplitProfits = federal.primarySeProfitCents !== undefined || federal.spouseSeProfitCents !== undefined;
  const primaryFedNetSeCents = hasSplitProfits
    ? math.applyRationalRate(Math.max(0, federal.primarySeProfitCents ?? 0), 9_235n, 10_000n)
    : Math.max(0, federal.selfEmploymentNetEarningsCents ?? 0);
  const spouseFedNetSeCents =
    hasSplitProfits && isJointSpouseReturn(input)
      ? math.applyRationalRate(Math.max(0, federal.spouseSeProfitCents ?? 0), 9_235n, 10_000n)
      : 0;
  const scaleMctd = (fedNetSeCents: number): number => {
    if (fedNetSeCents <= 0 || !allocationRatio) return fedNetSeCents;
    if (allocationRatio.den <= 0n || allocationRatio.num <= 0n) return 0;
    if (allocationRatio.num >= allocationRatio.den) return fedNetSeCents;
    return math.applyRationalRate(fedNetSeCents, allocationRatio.num, allocationRatio.den);
  };
  const explicitPrimary = input.nyLocalResidency?.mctdNetEarningsCents;
  const explicitSpouse = input.nyLocalResidency?.spouseMctdNetEarningsCents;
  const primaryNetSeCents = explicitPrimary !== undefined ? math.line(explicitPrimary) : scaleMctd(primaryFedNetSeCents);
  const spouseNetSeCents = isJointSpouseReturn(input)
    ? explicitSpouse !== undefined
      ? math.line(explicitSpouse)
      : scaleMctd(spouseFedNetSeCents)
    : 0;
  const thresholdCents = mctmtThresholdCents(input.taxYear);
  const anyAboveThreshold = primaryNetSeCents > thresholdCents || spouseNetSeCents > thresholdCents;
  if (!zone || zone === "none") {
    return { zone, baseCents: 0, taxCents: 0, rateMillionths: 0, exceedsThresholdWithoutZone: !zone && anyAboveThreshold };
  }
  const rateMillionths = mctmtRateMillionths(zone, input.taxYear);
  let baseCents = 0;
  let taxCents = 0;
  for (const netSeCents of [primaryNetSeCents, spouseNetSeCents]) {
    if (netSeCents > thresholdCents) {
      baseCents = sumSafeCents([baseCents, netSeCents]);
      taxCents = sumSafeCents([taxCents, applyMillionths(netSeCents, rateMillionths, math)]);
    }
  }
  return { zone, baseCents, taxCents, rateMillionths, exceedsThresholdWithoutZone: false };
}
