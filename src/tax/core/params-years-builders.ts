import type {
  FederalStatusTable,
  Form2441PhaseDownStage,
  Form2441StatusParams,
  ObbbDeductionsStatusParams,
  ObbbSeniorParams,
  ObbbStepPhaseoutCap,
  SaltLimit,
  TaxBracket,
} from "./params-year-shape.js";
import type { FilingStatus } from "./schemas-primitives.js";

export const d = (dollars: number): number => Math.round(dollars * 100);

export const ORDINARY_RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37] as const;

export const ltcgBrackets = (zeroRateTopDollars: number, fifteenRateTopDollars: number): TaxBracket[] => [
  { upToCents: d(zeroRateTopDollars), rate: 0.0 },
  { upToCents: d(fifteenRateTopDollars), rate: 0.15 },
  { upToCents: Number.POSITIVE_INFINITY, rate: 0.2 },
];

export const fixedSaltLimits = {
  single: { capCents: d(10_000), floorCents: d(10_000) },
  mfj: { capCents: d(10_000), floorCents: d(10_000) },
  hoh: { capCents: d(10_000), floorCents: d(10_000) },
  mfs: { capCents: d(5_000), floorCents: d(5_000) },
};

export const saltPhaseDown = (cap: number, floor: number, threshold: number, rate: number, separateReturnHalf = false): SaltLimit => ({
  capCents: d(cap),
  floorCents: d(floor),
  phaseDown: { thresholdCents: d(threshold), rate, ...(separateReturnHalf && { separateReturnHalf: true }) },
});

const f2441 = (excl: number, maxRate: number, mfsNeedsEx: boolean, stages: readonly Form2441PhaseDownStage[]): Form2441StatusParams => ({
  oneLimit: d(3_000),
  twoLimit: d(6_000),
  exclLimit: d(excl),
  deemedOne: d(250),
  deemedTwo: d(500),
  maxRate,
  mfsNeedsEx,
  stages,
});

const STG_LEGACY: readonly Form2441PhaseDownStage[] = [{ at: d(15_000), step: d(2_000), floor: 20 }];
const STG_26_STD: readonly Form2441PhaseDownStage[] = [
  { at: d(15_000), step: d(2_000), floor: 35 },
  { at: d(75_000), step: d(2_000), floor: 20 },
];
const STG_26_MFJ: readonly Form2441PhaseDownStage[] = [
  { at: d(15_000), step: d(2_000), floor: 35 },
  { at: d(150_000), step: d(4_000), floor: 20 },
];

const f2441PreStd = f2441(5_000, 35, false, STG_LEGACY);
export const form2441Pre2026: Record<FilingStatus, Form2441StatusParams> = {
  single: f2441PreStd,
  mfj: f2441PreStd,
  hoh: f2441PreStd,
  mfs: f2441(2_500, 35, true, STG_LEGACY),
};

const f2441Year26Std = f2441(7_500, 50, false, STG_26_STD);
export const form2441Year2026: Record<FilingStatus, Form2441StatusParams> = {
  single: f2441Year26Std,
  mfj: f2441(7_500, 50, false, STG_26_MFJ),
  hoh: f2441Year26Std,
  mfs: f2441(3_750, 50, true, STG_26_STD),
};

const sCap = (ok: boolean, max: number, at: number, drop: number): ObbbStepPhaseoutCap => ({
  ok,
  max: d(max),
  at: d(at),
  step: d(1_000),
  drop: d(drop),
});

const srCap = (ok: boolean, per: number, maxN: number, at: number): ObbbSeniorParams => ({ ok, per: d(per), maxN, at: d(at), rate: 0.06 });

const obbbS = (
  tips: ObbbStepPhaseoutCap,
  overtime: ObbbStepPhaseoutCap,
  senior: ObbbSeniorParams,
  auto: ObbbStepPhaseoutCap,
  charity: number,
): ObbbDeductionsStatusParams => ({ tips, overtime, senior, auto, charityCap: d(charity) });

const noCap = sCap(false, 0, 0, 0);
const autoStd = sCap(true, 10_000, 100_000, 200);
const obbbSingle2025 = obbbS(sCap(true, 25_000, 150_000, 100), sCap(true, 12_500, 150_000, 100), srCap(true, 6_000, 1, 75_000), autoStd, 0);
export const obbbDeductions2025: Record<FilingStatus, ObbbDeductionsStatusParams> = {
  single: obbbSingle2025,
  mfj: obbbS(
    sCap(true, 25_000, 300_000, 100),
    sCap(true, 25_000, 300_000, 100),
    srCap(true, 6_000, 2, 150_000),
    sCap(true, 10_000, 200_000, 200),
    0,
  ),
  hoh: obbbSingle2025,
  mfs: obbbS(noCap, noCap, srCap(false, 0, 0, 0), autoStd, 0),
};

export const obbbDeductions2026: Record<FilingStatus, ObbbDeductionsStatusParams> = {
  single: { ...obbbDeductions2025.single, charityCap: d(1_000) },
  mfj: { ...obbbDeductions2025.mfj, charityCap: d(2_000) },
  hoh: { ...obbbDeductions2025.hoh, charityCap: d(1_000) },
  mfs: { ...obbbDeductions2025.mfs, charityCap: d(1_000) },
};

export const agedAdd = (married: number, unmarried: number): Record<FilingStatus, number> => ({
  single: d(unmarried),
  hoh: d(unmarried),
  mfj: d(married),
  mfs: d(married),
});

const ordinaryBrackets = (edgesDollars: readonly number[]): TaxBracket[] =>
  ORDINARY_RATES.map((rate, i) => {
    const edge = edgesDollars[i];
    return { upToCents: edge === undefined ? Number.POSITIVE_INFINITY : d(edge), rate };
  });

export const status = (
  standardDeductionDollars: number,
  ordinaryEdgesDollars: readonly number[],
  [zeroTop, fifteenTop]: readonly [number, number],
  [qbiThresholdDollars, qbiPhaseInRangeDollars]: readonly [number, number],
  [amtExemptionDollars, amtPhaseoutDollars, amtRate28Dollars]: readonly [number, number, number],
): FederalStatusTable => ({
  standardDeductionCents: d(standardDeductionDollars),
  ordinaryBrackets: ordinaryBrackets(ordinaryEdgesDollars),
  ltcgBrackets: ltcgBrackets(zeroTop, fifteenTop),
  qbiThresholdCents: d(qbiThresholdDollars),
  qbiPhaseInRangeCents: d(qbiPhaseInRangeDollars),
  amt: { exemptionCents: d(amtExemptionDollars), phaseoutThresholdCents: d(amtPhaseoutDollars), rate28ThresholdCents: d(amtRate28Dollars) },
});
