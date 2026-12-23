import { d } from "./params-years.js";
import type { FilingStatus } from "./schemas-primitives.js";
import type { TaxYear } from "./tax-year.js";

type EicQuad = readonly [number, number, number, number];

interface EicYearParams {
  creditRateBps: EicQuad;
  phaseoutRateBps: EicQuad;
  investmentIncomeLimitCents: number;
  earnedIncomeAmountCents: EicQuad;
  maxCreditCents: EicQuad;
  phaseoutStartOtherCents: EicQuad;
  phaseoutStartJointCents: EicQuad;
  completedPhaseoutOtherCents: EicQuad;
  completedPhaseoutJointCents: EicQuad;
}

interface EicFilingStatusRule {
  jointThresholds: boolean;
  mfsRestricted: boolean;
}

export const EIC_FILING_STATUS_RULES: Record<FilingStatus, EicFilingStatusRule> = {
  single: { jointThresholds: false, mfsRestricted: false },
  hoh: { jointThresholds: false, mfsRestricted: false },
  mfj: { jointThresholds: true, mfsRestricted: false },
  mfs: { jointThresholds: false, mfsRestricted: true },
};

const CREDIT_RATE_BPS: EicQuad = [765, 3400, 4000, 4500];
const PHASEOUT_RATE_BPS: EicQuad = [765, 1598, 2106, 2106];

const quad = (values: readonly [number, number, number, number]): EicQuad => [d(values[0]), d(values[1]), d(values[2]), d(values[3])];

export const EIC_YEAR_PARAMS: Record<TaxYear, EicYearParams> = {
  2022: {
    creditRateBps: CREDIT_RATE_BPS,
    phaseoutRateBps: PHASEOUT_RATE_BPS,
    investmentIncomeLimitCents: d(10_300),
    earnedIncomeAmountCents: quad([7_320, 10_980, 15_410, 15_410]),
    maxCreditCents: quad([560, 3_733, 6_164, 6_935]),
    phaseoutStartOtherCents: quad([9_160, 20_130, 20_130, 20_130]),
    phaseoutStartJointCents: quad([15_290, 26_260, 26_260, 26_260]),
    completedPhaseoutOtherCents: [1_648_000, 4_349_200, 4_939_900, 5_305_700],
    completedPhaseoutJointCents: [2_261_000, 4_962_200, 5_552_900, 5_918_700],
  },
  2023: {
    creditRateBps: CREDIT_RATE_BPS,
    phaseoutRateBps: PHASEOUT_RATE_BPS,
    investmentIncomeLimitCents: d(11_000),
    earnedIncomeAmountCents: quad([7_840, 11_750, 16_510, 16_510]),
    maxCreditCents: quad([600, 3_995, 6_604, 7_430]),
    phaseoutStartOtherCents: quad([9_800, 21_560, 21_560, 21_560]),
    phaseoutStartJointCents: quad([16_370, 28_120, 28_120, 28_120]),
    completedPhaseoutOtherCents: [1_764_000, 4_656_000, 5_291_800, 5_683_800],
    completedPhaseoutJointCents: [2_421_000, 5_312_000, 5_947_800, 6_339_800],
  },
  2024: {
    creditRateBps: CREDIT_RATE_BPS,
    phaseoutRateBps: PHASEOUT_RATE_BPS,
    investmentIncomeLimitCents: d(11_600),
    earnedIncomeAmountCents: quad([8_260, 12_390, 17_400, 17_400]),
    maxCreditCents: quad([632, 4_213, 6_960, 7_830]),
    phaseoutStartOtherCents: quad([10_330, 22_720, 22_720, 22_720]),
    phaseoutStartJointCents: quad([17_250, 29_640, 29_640, 29_640]),
    completedPhaseoutOtherCents: [1_859_100, 4_908_400, 5_576_800, 5_989_900],
    completedPhaseoutJointCents: [2_551_100, 5_600_400, 6_268_800, 6_681_900],
  },
  2025: {
    creditRateBps: CREDIT_RATE_BPS,
    phaseoutRateBps: PHASEOUT_RATE_BPS,
    investmentIncomeLimitCents: d(11_950),
    earnedIncomeAmountCents: quad([8_490, 12_730, 17_880, 17_880]),
    maxCreditCents: quad([649, 4_328, 7_152, 8_046]),
    phaseoutStartOtherCents: quad([10_620, 23_350, 23_350, 23_350]),
    phaseoutStartJointCents: quad([17_730, 30_470, 30_470, 30_470]),
    completedPhaseoutOtherCents: [1_910_400, 5_043_400, 5_731_000, 6_155_500],
    completedPhaseoutJointCents: [2_621_400, 5_755_400, 6_443_000, 6_867_500],
  },
  2026: {
    creditRateBps: CREDIT_RATE_BPS,
    phaseoutRateBps: PHASEOUT_RATE_BPS,
    investmentIncomeLimitCents: d(12_200),
    earnedIncomeAmountCents: quad([8_680, 13_020, 18_290, 18_290]),
    maxCreditCents: quad([664, 4_427, 7_316, 8_231]),
    phaseoutStartOtherCents: quad([10_860, 23_890, 23_890, 23_890]),
    phaseoutStartJointCents: quad([18_140, 31_160, 31_160, 31_160]),
    completedPhaseoutOtherCents: [1_954_000, 5_159_300, 5_862_900, 6_297_400],
    completedPhaseoutJointCents: [2_682_000, 5_886_300, 6_589_900, 7_024_400],
  },
};
