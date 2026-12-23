import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { MctmtZone, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { applyMillionths, isJointSpouseReturn } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const MCTMT_ZONE1_RATES: Record<TaxYear, number> = { 2022: 3_400, 2023: 4_700, 2024: 6_000, 2025: 6_000, 2026: 6_000 };

const MCTMT_ZONE2_RATE = 3_400;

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

export function calculateNyMctmt(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  nycFullYear: boolean,
  yonkersFullYear: boolean,
): NyMctmtResult {
  const explicitZone = input.nyLocalResidency?.mctmtZone ?? input.mctmtZone;
  const zone: MctmtZone | undefined = explicitZone ?? (nycFullYear ? "zone1" : yonkersFullYear ? "zone2" : undefined);
  const hasSplitProfits = federal.primarySeProfitCents !== undefined || federal.spouseSeProfitCents !== undefined;
  const primaryNetSeCents = hasSplitProfits
    ? math.applyRationalRate(Math.max(0, federal.primarySeProfitCents ?? 0), 9_235n, 10_000n)
    : Math.max(0, federal.selfEmploymentNetEarningsCents ?? 0);
  const spouseNetSeCents =
    hasSplitProfits && isJointSpouseReturn(input)
      ? math.applyRationalRate(Math.max(0, federal.spouseSeProfitCents ?? 0), 9_235n, 10_000n)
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
