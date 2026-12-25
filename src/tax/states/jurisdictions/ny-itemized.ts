import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { pre2018MortgageInterestDetail, resolveStateScheduleAComponents, stateItemizedDeductionCents } from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const NY_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(100_000), mfs: d(100_000), hoh: d(150_000), mfj: d(200_000) };

function nyPhaseoutItemizedCents(raw: number, charityCents: number, agiCents: number, status: FilingStatus, math: LineMath): number {
  if (raw <= 0) return 0;
  const startCents = NY_ITEMIZED_PHASE_START[status];
  if (agiCents <= startCents) return raw;
  if (agiCents > d(10_000_000)) return math.applyRationalRate(charityCents, 25n, 100n);
  if (agiCents > d(1_000_000)) return math.applyRationalRate(charityCents, 50n, 100n);
  if (agiCents > d(525_000)) return sumSafeCents([raw, -math.applyRationalRate(raw, 50n, 100n)]);
  if (agiCents > d(475_000)) {
    const extraPhase = sumSafeCents([agiCents, -d(475_000)]);
    const reduction = sumSafeCents([
      math.applyRationalRate(raw, 25n, 100n),
      math.applyRationalRate(raw, BigInt(extraPhase), BigInt(d(50_000)) * 4n),
    ]);
    return Math.max(0, sumSafeCents([raw, -reduction]));
  }
  const phase = Math.min(d(50_000), sumSafeCents([agiCents, -startCents]));
  const reduction = math.applyRationalRate(raw, BigInt(phase), BigInt(d(50_000)) * 4n);
  return Math.max(0, sumSafeCents([raw, -reduction]));
}

export function nyItemizedDeductionDetail(input: TaxReturnInput, federal: StateFederalContext, agiCents: number, math: LineMath) {
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return { itemizedCents: 0, uncappedItemizedCents: 0, hasUnverifiedPre1987Debt: false };
  const raw = stateItemizedDeductionCents(input, federal.agiCents, {
    federal,
    math,
    medicalFloorPercent: 10,
    mortgageMode: "pre2018",
    gamblingMode: "uncapped90",
  });
  const charityCents = sumSafeCents([Math.max(0, components.charitableCashCents), Math.max(0, components.charitableNonCashCents)]);
  const mortgageDetail = pre2018MortgageInterestDetail(input, components, math, true);
  const uncappedRaw = sumSafeCents([raw, mortgageDetail.uncappedCents, -mortgageDetail.allowedCents]);
  return {
    itemizedCents: nyPhaseoutItemizedCents(raw, charityCents, agiCents, input.filingStatus, math),
    uncappedItemizedCents: nyPhaseoutItemizedCents(uncappedRaw, charityCents, agiCents, input.filingStatus, math),
    hasUnverifiedPre1987Debt: mortgageDetail.hasUnverifiedPre1987Debt,
  };
}
