import type { RefStatus, RefTaxYear } from "./oracle-reference-params.js";

const D = (dollars: number): number => Math.round(dollars * 100);

export interface RefSaltParams {
  capCents: number;
  floorCents: number;
  phaseDown?: { thresholdCents: number; rateNum: number; rateDen: number; separateHalf: boolean };
}

export interface RefObbbStepCap {
  eligible: boolean;
  maxCents: number;
  startCents: number;
  stepCents: number;
  dropCents: number;
}

export interface RefObbbStatusParams {
  tips: RefObbbStepCap;
  overtime: RefObbbStepCap;
  senior: { eligible: boolean; perCents: number; maxCount: number; startCents: number; rateNum: number; rateDen: number };
  auto: RefObbbStepCap;
  charityCapCents: number;
}

export interface RefAmtStatusParams {
  exemptionCents: number;
  phaseoutThresholdCents: number;
  rate28ThresholdCents: number;
}

export interface RefForm2441Stage {
  startCents: number;
  stepCents: number;
  floorPercent: number;
}

export interface RefForm2441StatusParams {
  oneLimitCents: number;
  twoLimitCents: number;
  exclLimitCents: number;
  deemedOneCents: number;
  deemedTwoCents: number;
  maxRatePercent: number;
  mfsNeedsException: boolean;
  stages: readonly RefForm2441Stage[];
}

export interface RefForm8962Tier {
  minFpl: number;
  maxFpl: number;
  startBps: number;
  endBps: number;
}

export interface RefForm8962YearParams {
  fpl: Record<"contiguous" | "alaska" | "hawaii", { baseCents: number; incrementCents: number }>;
  has400Cliff: boolean;
  tiers: readonly RefForm8962Tier[];
  atOrAbove400Bps: number | null;
  repaymentCaps: Record<"single" | "other", { under200Cents: number; under300Cents: number; under400Cents: number }> | null;
}

export type RefQuad = readonly [number, number, number, number];

export interface RefEicYearParams {
  creditRateBps: RefQuad;
  phaseoutRateBps: RefQuad;
  investmentIncomeLimitCents: number;
  earnedIncomeAmountCents: RefQuad;
  maxCreditCents: RefQuad;
  phaseoutStartOtherCents: RefQuad;
  phaseoutStartJointCents: RefQuad;
  completedPhaseoutOtherCents: RefQuad;
  completedPhaseoutJointCents: RefQuad;
}

export interface RefIraRange {
  startCents: number;
  endCents: number;
}

export interface RefIraYearParams {
  contributionLimitCents: number;
  catchUpLimitCents: number;
  covered: Record<RefStatus, RefIraRange>;
  nonCoveredSpouseCovered: Record<RefStatus, RefIraRange | null>;
}

export interface RefForm5695YearParams {
  partIActive: boolean;
  partICarryforwardAllowed: boolean;
  batteryEligible: boolean;
  partIIActive: boolean;
  partIIRegime: "pre_ira_2022" | "ira_2023_2025" | "repealed_2026";
}

export interface RefExtraYearParams {
  agedAdditionalCents: Record<RefStatus, number>;
  salt: Record<RefStatus, RefSaltParams>;
  charitableFloorNum: number;
  charitableFloorDen: number;
  pmiEligible: boolean;
  obbb?: Record<RefStatus, RefObbbStatusParams>;
  amtPhaseoutNum: number;
  amtPhaseoutDen: number;
  amt: Record<RefStatus, RefAmtStatusParams>;
  form2441: Record<RefStatus, RefForm2441StatusParams>;
  form8962: RefForm8962YearParams;
  hsa: { selfCents: number; familyCents: number; catchUpCents: number };
  eic: RefEicYearParams;
  ira: RefIraYearParams;
  form5695: RefForm5695YearParams;
}

const aged = (married: number, unmarried: number): Record<RefStatus, number> => ({
  single: D(unmarried),
  hoh: D(unmarried),
  mfj: D(married),
  mfs: D(married),
});

const FIXED_SALT: Record<RefStatus, RefSaltParams> = {
  single: { capCents: D(10_000), floorCents: D(10_000) },
  mfj: { capCents: D(10_000), floorCents: D(10_000) },
  hoh: { capCents: D(10_000), floorCents: D(10_000) },
  mfs: { capCents: D(5_000), floorCents: D(5_000) },
};

const salt2025 = (): Record<RefStatus, RefSaltParams> => ({
  single: {
    capCents: D(40_000),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(500_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  mfj: {
    capCents: D(40_000),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(500_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  hoh: {
    capCents: D(40_000),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(500_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  mfs: {
    capCents: D(20_000),
    floorCents: D(5_000),
    phaseDown: { thresholdCents: D(250_000), rateNum: 3, rateDen: 10, separateHalf: true },
  },
});

const salt2026 = (): Record<RefStatus, RefSaltParams> => ({
  single: {
    capCents: D(40_400),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(505_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  mfj: {
    capCents: D(40_400),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(505_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  hoh: {
    capCents: D(40_400),
    floorCents: D(10_000),
    phaseDown: { thresholdCents: D(505_000), rateNum: 3, rateDen: 10, separateHalf: false },
  },
  mfs: {
    capCents: D(20_200),
    floorCents: D(5_000),
    phaseDown: { thresholdCents: D(252_500), rateNum: 3, rateDen: 10, separateHalf: true },
  },
});

const stepCap = (eligible: boolean, max: number, start: number, drop: number): RefObbbStepCap => ({
  eligible,
  maxCents: D(max),
  startCents: D(start),
  stepCents: D(1_000),
  dropCents: D(drop),
});

const OBBB_2025: Record<RefStatus, RefObbbStatusParams> = {
  single: {
    tips: stepCap(true, 25_000, 150_000, 100),
    overtime: stepCap(true, 12_500, 150_000, 100),
    senior: { eligible: true, perCents: D(6_000), maxCount: 1, startCents: D(75_000), rateNum: 6, rateDen: 100 },
    auto: stepCap(true, 10_000, 100_000, 200),
    charityCapCents: 0,
  },
  hoh: {
    tips: stepCap(true, 25_000, 150_000, 100),
    overtime: stepCap(true, 12_500, 150_000, 100),
    senior: { eligible: true, perCents: D(6_000), maxCount: 1, startCents: D(75_000), rateNum: 6, rateDen: 100 },
    auto: stepCap(true, 10_000, 100_000, 200),
    charityCapCents: 0,
  },
  mfj: {
    tips: stepCap(true, 25_000, 300_000, 100),
    overtime: stepCap(true, 25_000, 300_000, 100),
    senior: { eligible: true, perCents: D(6_000), maxCount: 2, startCents: D(150_000), rateNum: 6, rateDen: 100 },
    auto: stepCap(true, 10_000, 200_000, 200),
    charityCapCents: 0,
  },
  mfs: {
    tips: stepCap(false, 0, 0, 0),
    overtime: stepCap(false, 0, 0, 0),
    senior: { eligible: false, perCents: 0, maxCount: 0, startCents: 0, rateNum: 6, rateDen: 100 },
    auto: stepCap(true, 10_000, 100_000, 200),
    charityCapCents: 0,
  },
};

const OBBB_2026: Record<RefStatus, RefObbbStatusParams> = {
  single: { ...OBBB_2025.single, charityCapCents: D(1_000) },
  hoh: { ...OBBB_2025.hoh, charityCapCents: D(1_000) },
  mfj: { ...OBBB_2025.mfj, charityCapCents: D(2_000) },
  mfs: { ...OBBB_2025.mfs, charityCapCents: D(1_000) },
};

const f2441 = (
  excl: number,
  maxRatePercent: number,
  mfsNeedsException: boolean,
  stages: readonly RefForm2441Stage[],
): RefForm2441StatusParams => ({
  oneLimitCents: D(3_000),
  twoLimitCents: D(6_000),
  exclLimitCents: D(excl),
  deemedOneCents: D(250),
  deemedTwoCents: D(500),
  maxRatePercent,
  mfsNeedsException,
  stages,
});

const F2441_LEGACY_STAGE: readonly RefForm2441Stage[] = [{ startCents: D(15_000), stepCents: D(2_000), floorPercent: 20 }];
const F2441_PRE2026: Record<RefStatus, RefForm2441StatusParams> = {
  single: f2441(5_000, 35, false, F2441_LEGACY_STAGE),
  mfj: f2441(5_000, 35, false, F2441_LEGACY_STAGE),
  hoh: f2441(5_000, 35, false, F2441_LEGACY_STAGE),
  mfs: f2441(2_500, 35, true, F2441_LEGACY_STAGE),
};
const F2441_2026_STD: readonly RefForm2441Stage[] = [
  { startCents: D(15_000), stepCents: D(2_000), floorPercent: 35 },
  { startCents: D(75_000), stepCents: D(2_000), floorPercent: 20 },
];
const F2441_2026_MFJ: readonly RefForm2441Stage[] = [
  { startCents: D(15_000), stepCents: D(2_000), floorPercent: 35 },
  { startCents: D(150_000), stepCents: D(4_000), floorPercent: 20 },
];
const F2441_2026: Record<RefStatus, RefForm2441StatusParams> = {
  single: f2441(7_500, 50, false, F2441_2026_STD),
  mfj: f2441(7_500, 50, false, F2441_2026_MFJ),
  hoh: f2441(7_500, 50, false, F2441_2026_STD),
  mfs: f2441(3_750, 50, true, F2441_2026_STD),
};

const IRA_TIERS_8962: readonly RefForm8962Tier[] = [
  { minFpl: 0, maxFpl: 150, startBps: 0, endBps: 0 },
  { minFpl: 150, maxFpl: 200, startBps: 0, endBps: 200 },
  { minFpl: 200, maxFpl: 250, startBps: 200, endBps: 400 },
  { minFpl: 250, maxFpl: 300, startBps: 400, endBps: 600 },
  { minFpl: 300, maxFpl: 400, startBps: 600, endBps: 850 },
];
const STATUTORY_2026_TIERS_8962: readonly RefForm8962Tier[] = [
  { minFpl: 0, maxFpl: 133, startBps: 210, endBps: 210 },
  { minFpl: 133, maxFpl: 150, startBps: 314, endBps: 419 },
  { minFpl: 150, maxFpl: 200, startBps: 419, endBps: 660 },
  { minFpl: 200, maxFpl: 250, startBps: 660, endBps: 844 },
  { minFpl: 250, maxFpl: 300, startBps: 844, endBps: 996 },
  { minFpl: 300, maxFpl: 400, startBps: 996, endBps: 996 },
];

const EIC_CREDIT_BPS: RefQuad = [765, 3400, 4000, 4500];
const EIC_PHASEOUT_BPS: RefQuad = [765, 1598, 2106, 2106];
const quad = (a: number, b: number, c: number, e: number): RefQuad => [D(a), D(b), D(c), D(e)];
const amt = (ex: number, ph: number, r28: number): RefAmtStatusParams => ({
  exemptionCents: D(ex),
  phaseoutThresholdCents: D(ph),
  rate28ThresholdCents: D(r28),
});
const ira = (limit: number, catchUp: number, s: [number, number], mc: [number, number], mn: [number, number]): RefIraYearParams => ({
  contributionLimitCents: D(limit),
  catchUpLimitCents: D(catchUp),
  covered: {
    single: { startCents: D(s[0]), endCents: D(s[1]) },
    hoh: { startCents: D(s[0]), endCents: D(s[1]) },
    mfj: { startCents: D(mc[0]), endCents: D(mc[1]) },
    mfs: { startCents: 0, endCents: D(10_000) },
  },
  nonCoveredSpouseCovered: {
    single: null,
    hoh: null,
    mfj: { startCents: D(mn[0]), endCents: D(mn[1]) },
    mfs: { startCents: 0, endCents: D(10_000) },
  },
});

const EXTRA_ROWS: Record<RefTaxYear, RefExtraYearParams> = {
  2022: {
    agedAdditionalCents: aged(1_400, 1_750),
    salt: FIXED_SALT,
    charitableFloorNum: 0,
    charitableFloorDen: 1,
    pmiEligible: false,
    amtPhaseoutNum: 1,
    amtPhaseoutDen: 4,
    amt: {
      single: amt(75_900, 539_900, 206_100),
      hoh: amt(75_900, 539_900, 206_100),
      mfj: amt(118_100, 1_079_800, 206_100),
      mfs: amt(59_050, 539_900, 103_050),
    },
    form2441: F2441_PRE2026,
    form8962: {
      fpl: {
        contiguous: { baseCents: D(12_880), incrementCents: D(4_540) },
        alaska: { baseCents: D(16_090), incrementCents: D(5_680) },
        hawaii: { baseCents: D(14_820), incrementCents: D(5_220) },
      },
      has400Cliff: false,
      tiers: IRA_TIERS_8962,
      atOrAbove400Bps: 850,
      repaymentCaps: {
        single: { under200Cents: D(325), under300Cents: D(825), under400Cents: D(1_400) },
        other: { under200Cents: D(650), under300Cents: D(1_650), under400Cents: D(2_800) },
      },
    },
    hsa: { selfCents: D(3_650), familyCents: D(7_300), catchUpCents: D(1_000) },
    eic: {
      creditRateBps: EIC_CREDIT_BPS,
      phaseoutRateBps: EIC_PHASEOUT_BPS,
      investmentIncomeLimitCents: D(10_300),
      earnedIncomeAmountCents: quad(7_320, 10_980, 15_410, 15_410),
      maxCreditCents: quad(560, 3_733, 6_164, 6_935),
      phaseoutStartOtherCents: quad(9_160, 20_130, 20_130, 20_130),
      phaseoutStartJointCents: quad(15_290, 26_260, 26_260, 26_260),
      completedPhaseoutOtherCents: [1_648_000, 4_349_200, 4_939_900, 5_305_700],
      completedPhaseoutJointCents: [2_261_000, 4_962_200, 5_552_900, 5_918_700],
    },
    ira: ira(6_000, 1_000, [68_000, 78_000], [109_000, 129_000], [204_000, 214_000]),
    form5695: {
      partIActive: true,
      partICarryforwardAllowed: true,
      batteryEligible: false,
      partIIActive: true,
      partIIRegime: "pre_ira_2022",
    },
  },
  2023: {
    agedAdditionalCents: aged(1_500, 1_850),
    salt: FIXED_SALT,
    charitableFloorNum: 0,
    charitableFloorDen: 1,
    pmiEligible: false,
    amtPhaseoutNum: 1,
    amtPhaseoutDen: 4,
    amt: {
      single: amt(81_300, 578_150, 220_700),
      hoh: amt(81_300, 578_150, 220_700),
      mfj: amt(126_500, 1_156_300, 220_700),
      mfs: amt(63_250, 578_150, 110_350),
    },
    form2441: F2441_PRE2026,
    form8962: {
      fpl: {
        contiguous: { baseCents: D(13_590), incrementCents: D(4_720) },
        alaska: { baseCents: D(16_990), incrementCents: D(5_900) },
        hawaii: { baseCents: D(15_630), incrementCents: D(5_430) },
      },
      has400Cliff: false,
      tiers: IRA_TIERS_8962,
      atOrAbove400Bps: 850,
      repaymentCaps: {
        single: { under200Cents: D(350), under300Cents: D(900), under400Cents: D(1_500) },
        other: { under200Cents: D(700), under300Cents: D(1_800), under400Cents: D(3_000) },
      },
    },
    hsa: { selfCents: D(3_850), familyCents: D(7_750), catchUpCents: D(1_000) },
    eic: {
      creditRateBps: EIC_CREDIT_BPS,
      phaseoutRateBps: EIC_PHASEOUT_BPS,
      investmentIncomeLimitCents: D(11_000),
      earnedIncomeAmountCents: quad(7_840, 11_750, 16_510, 16_510),
      maxCreditCents: quad(600, 3_995, 6_604, 7_430),
      phaseoutStartOtherCents: quad(9_800, 21_560, 21_560, 21_560),
      phaseoutStartJointCents: quad(16_370, 28_120, 28_120, 28_120),
      completedPhaseoutOtherCents: [1_764_000, 4_656_000, 5_291_800, 5_683_800],
      completedPhaseoutJointCents: [2_421_000, 5_312_000, 5_947_800, 6_339_800],
    },
    ira: ira(6_500, 1_000, [73_000, 83_000], [116_000, 136_000], [218_000, 228_000]),
    form5695: {
      partIActive: true,
      partICarryforwardAllowed: true,
      batteryEligible: true,
      partIIActive: true,
      partIIRegime: "ira_2023_2025",
    },
  },
  2024: {
    agedAdditionalCents: aged(1_550, 1_950),
    salt: FIXED_SALT,
    charitableFloorNum: 0,
    charitableFloorDen: 1,
    pmiEligible: false,
    amtPhaseoutNum: 1,
    amtPhaseoutDen: 4,
    amt: {
      single: amt(85_700, 609_350, 232_600),
      hoh: amt(85_700, 609_350, 232_600),
      mfj: amt(133_300, 1_218_700, 232_600),
      mfs: amt(66_650, 609_350, 116_300),
    },
    form2441: F2441_PRE2026,
    form8962: {
      fpl: {
        contiguous: { baseCents: D(14_580), incrementCents: D(5_140) },
        alaska: { baseCents: D(18_210), incrementCents: D(6_430) },
        hawaii: { baseCents: D(16_770), incrementCents: D(5_910) },
      },
      has400Cliff: false,
      tiers: IRA_TIERS_8962,
      atOrAbove400Bps: 850,
      repaymentCaps: {
        single: { under200Cents: D(375), under300Cents: D(950), under400Cents: D(1_575) },
        other: { under200Cents: D(750), under300Cents: D(1_900), under400Cents: D(3_150) },
      },
    },
    hsa: { selfCents: D(4_150), familyCents: D(8_300), catchUpCents: D(1_000) },
    eic: {
      creditRateBps: EIC_CREDIT_BPS,
      phaseoutRateBps: EIC_PHASEOUT_BPS,
      investmentIncomeLimitCents: D(11_600),
      earnedIncomeAmountCents: quad(8_260, 12_390, 17_400, 17_400),
      maxCreditCents: quad(632, 4_213, 6_960, 7_830),
      phaseoutStartOtherCents: quad(10_330, 22_720, 22_720, 22_720),
      phaseoutStartJointCents: quad(17_250, 29_640, 29_640, 29_640),
      completedPhaseoutOtherCents: [1_859_100, 4_908_400, 5_576_800, 5_989_900],
      completedPhaseoutJointCents: [2_551_100, 5_600_400, 6_268_800, 6_681_900],
    },
    ira: ira(7_000, 1_000, [77_000, 87_000], [123_000, 143_000], [230_000, 240_000]),
    form5695: {
      partIActive: true,
      partICarryforwardAllowed: true,
      batteryEligible: true,
      partIIActive: true,
      partIIRegime: "ira_2023_2025",
    },
  },
  2025: {
    agedAdditionalCents: aged(1_600, 2_000),
    salt: salt2025(),
    charitableFloorNum: 0,
    charitableFloorDen: 1,
    pmiEligible: false,
    obbb: OBBB_2025,
    amtPhaseoutNum: 1,
    amtPhaseoutDen: 4,
    amt: {
      single: amt(88_100, 626_350, 239_100),
      hoh: amt(88_100, 626_350, 239_100),
      mfj: amt(137_000, 1_252_700, 239_100),
      mfs: amt(68_500, 626_350, 119_550),
    },
    form2441: F2441_PRE2026,
    form8962: {
      fpl: {
        contiguous: { baseCents: D(15_060), incrementCents: D(5_380) },
        alaska: { baseCents: D(18_810), incrementCents: D(6_730) },
        hawaii: { baseCents: D(17_310), incrementCents: D(6_190) },
      },
      has400Cliff: false,
      tiers: IRA_TIERS_8962,
      atOrAbove400Bps: 850,
      repaymentCaps: {
        single: { under200Cents: D(375), under300Cents: D(975), under400Cents: D(1_625) },
        other: { under200Cents: D(750), under300Cents: D(1_950), under400Cents: D(3_250) },
      },
    },
    hsa: { selfCents: D(4_300), familyCents: D(8_550), catchUpCents: D(1_000) },
    eic: {
      creditRateBps: EIC_CREDIT_BPS,
      phaseoutRateBps: EIC_PHASEOUT_BPS,
      investmentIncomeLimitCents: D(11_950),
      earnedIncomeAmountCents: quad(8_490, 12_730, 17_880, 17_880),
      maxCreditCents: quad(649, 4_328, 7_152, 8_046),
      phaseoutStartOtherCents: quad(10_620, 23_350, 23_350, 23_350),
      phaseoutStartJointCents: quad(17_730, 30_470, 30_470, 30_470),
      completedPhaseoutOtherCents: [1_910_400, 5_043_400, 5_731_000, 6_155_500],
      completedPhaseoutJointCents: [2_621_400, 5_755_400, 6_443_000, 6_867_500],
    },
    ira: ira(7_000, 1_000, [79_000, 89_000], [126_000, 146_000], [236_000, 246_000]),
    form5695: {
      partIActive: true,
      partICarryforwardAllowed: true,
      batteryEligible: true,
      partIIActive: true,
      partIIRegime: "ira_2023_2025",
    },
  },
  2026: {
    agedAdditionalCents: aged(1_650, 2_050),
    salt: salt2026(),
    charitableFloorNum: 5,
    charitableFloorDen: 1_000,
    pmiEligible: true,
    obbb: OBBB_2026,
    amtPhaseoutNum: 1,
    amtPhaseoutDen: 2,
    amt: {
      single: amt(90_100, 500_000, 244_500),
      hoh: amt(90_100, 500_000, 244_500),
      mfj: amt(140_200, 1_000_000, 244_500),
      mfs: amt(70_100, 500_000, 122_250),
    },
    form2441: F2441_2026,
    form8962: {
      fpl: {
        contiguous: { baseCents: D(15_650), incrementCents: D(5_500) },
        alaska: { baseCents: D(19_550), incrementCents: D(6_880) },
        hawaii: { baseCents: D(17_990), incrementCents: D(6_330) },
      },
      has400Cliff: true,
      tiers: STATUTORY_2026_TIERS_8962,
      atOrAbove400Bps: null,
      repaymentCaps: null,
    },
    hsa: { selfCents: D(4_400), familyCents: D(8_750), catchUpCents: D(1_000) },
    eic: {
      creditRateBps: EIC_CREDIT_BPS,
      phaseoutRateBps: EIC_PHASEOUT_BPS,
      investmentIncomeLimitCents: D(12_200),
      earnedIncomeAmountCents: quad(8_680, 13_020, 18_290, 18_290),
      maxCreditCents: quad(664, 4_427, 7_316, 8_231),
      phaseoutStartOtherCents: quad(10_860, 23_890, 23_890, 23_890),
      phaseoutStartJointCents: quad(18_140, 31_160, 31_160, 31_160),
      completedPhaseoutOtherCents: [1_954_000, 5_159_300, 5_862_900, 6_297_400],
      completedPhaseoutJointCents: [2_682_000, 5_886_300, 6_589_900, 7_024_400],
    },
    ira: ira(7_500, 1_100, [81_000, 91_000], [129_000, 149_000], [242_000, 252_000]),
    form5695: {
      partIActive: false,
      partICarryforwardAllowed: true,
      batteryEligible: false,
      partIIActive: false,
      partIIRegime: "repealed_2026",
    },
  },
};

export function referenceExtraYearParams(taxYear: RefTaxYear): RefExtraYearParams {
  return EXTRA_ROWS[taxYear];
}
