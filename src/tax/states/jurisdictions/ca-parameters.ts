import type { FilingStatus, TaxYear } from "../../core/schemas.js";

import type { CalEitcTableYear } from "./ca-caleitc-table.js";

type Schedule = "single" | "mfj" | "hoh";

export const CA_SCHEDULE: Record<FilingStatus, Schedule> = { single: "single", mfs: "single", mfj: "mfj", hoh: "hoh" };
export const CA_PHASEOUT_STEP_DOLLARS: Record<FilingStatus, number> = { single: 2_500, mfj: 2_500, hoh: 2_500, mfs: 1_250 };

interface CalEitcEstimateYear {
  maxCredits: readonly [number, number, number, number];
  phaseoutStarts: readonly [number, number, number, number];
  kinkCredits: readonly [zeroChildren: number, withChildren: number];
}

export interface CaliforniaYear {
  singleDeduction: number;
  dependentMinimum: number;
  dependentEarnedAddon: number;
  personalCredit: number;
  dependentCredit: number;
  calEitcMaxIncome: number;
  calEitcInvestmentLimit: number;
  calEitc: CalEitcTableYear | CalEitcEstimateYear;
  yctcMaxCredit: number;
  yctcMaxNetLoss: number;
  yctcPhaseoutStart: number;
  yctcReductionCentsPer100Dollars?: bigint;
  phaseoutStart: Record<Schedule, number>;
  bracketUpperBounds: Record<Schedule, readonly number[]>;
}

export const CA_EITC_RATES = [65_025n, 289_000n, 340_000n, 382_500n] as const;

export const CA_YEARS: Record<TaxYear, CaliforniaYear> = {
  2022: {
    singleDeduction: 5_202,
    dependentMinimum: 1_150,
    dependentEarnedAddon: 400,
    personalCredit: 140,
    dependentCredit: 433,
    calEitcMaxIncome: 30_000,
    calEitcInvestmentLimit: 4_389,
    calEitc: { earnedIncomeAmounts: [4_248, 6_379, 8_954, 8_954], phaseoutEndCents: [3_004_380, 2_998_618, 2_998_797, 2_997_952] },
    yctcMaxCredit: 1_083,
    yctcMaxNetLoss: 32_490,
    yctcPhaseoutStart: 25_000,
    yctcReductionCentsPer100Dollars: 2_166n,
    phaseoutStart: { single: 229_908, mfj: 459_821, hoh: 344_867 },
    bracketUpperBounds: {
      single: [10_099, 23_942, 37_788, 52_455, 66_295, 338_639, 406_364, 677_275],
      mfj: [20_198, 47_884, 75_576, 104_910, 132_590, 677_278, 812_728, 1_354_550],
      hoh: [20_212, 47_887, 61_730, 76_397, 90_240, 460_547, 552_658, 921_095],
    },
  },
  2023: {
    singleDeduction: 5_363,
    dependentMinimum: 1_250,
    dependentEarnedAddon: 400,
    personalCredit: 144,
    dependentCredit: 446,
    calEitcMaxIncome: 30_950,
    calEitcInvestmentLimit: 4_525,
    calEitc: { earnedIncomeAmounts: [4_380, 6_577, 9_232, 9_232], phaseoutEndCents: [3_097_525, 3_091_478, 3_091_675, 3_090_812] },
    yctcMaxCredit: 1_117,
    yctcMaxNetLoss: 33_497,
    yctcPhaseoutStart: 25_775,
    yctcReductionCentsPer100Dollars: 2_166n,
    phaseoutStart: { single: 237_035, mfj: 474_075, hoh: 355_558 },
    bracketUpperBounds: {
      single: [10_412, 24_684, 38_959, 54_081, 68_350, 349_137, 418_961, 698_271],
      mfj: [20_824, 49_368, 77_918, 108_162, 136_700, 698_274, 837_922, 1_396_542],
      hoh: [20_839, 49_371, 63_644, 78_765, 93_037, 474_824, 569_790, 949_649],
    },
  },
  2024: {
    singleDeduction: 5_540,
    dependentMinimum: 1_300,
    dependentEarnedAddon: 450,
    personalCredit: 149,
    dependentCredit: 461,
    calEitcMaxIncome: 31_950,
    calEitcInvestmentLimit: 4_674,
    calEitc: { earnedIncomeAmounts: [4_525, 6_794, 9_537, 9_537], phaseoutEndCents: [3_199_740, 3_193_542, 3_193_630, 3_192_842] },
    yctcMaxCredit: 1_154,
    yctcMaxNetLoss: 34_602,
    yctcPhaseoutStart: 26_626,
    yctcReductionCentsPer100Dollars: 2_167n,
    phaseoutStart: { single: 244_857, mfj: 489_719, hoh: 367_291 },
    bracketUpperBounds: {
      single: [10_756, 25_499, 40_245, 55_866, 70_606, 360_659, 432_787, 721_314],
      mfj: [21_512, 50_998, 80_490, 111_732, 141_212, 721_318, 865_574, 1_442_628],
      hoh: [21_527, 51_000, 65_744, 81_364, 96_107, 490_493, 588_593, 980_987],
    },
  },
  2025: {
    singleDeduction: 5_706,
    dependentMinimum: 1_350,
    dependentEarnedAddon: 450,
    personalCredit: 153,
    dependentCredit: 475,
    calEitcMaxIncome: 32_900,
    calEitcInvestmentLimit: 4_814,
    calEitc: { earnedIncomeAmounts: [4_661, 6_998, 9_823, 9_823], phaseoutEndCents: [3_295_812, 3_289_440, 3_289_470, 3_288_637] },
    yctcMaxCredit: 1_189,
    yctcMaxNetLoss: 35_640,
    yctcPhaseoutStart: 27_425,
    yctcReductionCentsPer100Dollars: 2_171n,
    phaseoutStart: { single: 252_203, mfj: 504_411, hoh: 378_310 },
    bracketUpperBounds: {
      single: [11_079, 26_264, 41_452, 57_542, 72_724, 371_479, 445_771, 742_953],
      mfj: [22_158, 52_528, 82_904, 115_084, 145_448, 742_958, 891_542, 1_485_906],
      hoh: [22_173, 52_530, 67_716, 83_805, 98_990, 505_208, 606_251, 1_010_417],
    },
  },
  2026: {
    singleDeduction: 5_900,
    dependentMinimum: 1_400,
    dependentEarnedAddon: 450,
    personalCredit: 158,
    dependentCredit: 491,
    calEitcMaxIncome: 34_050,
    calEitcInvestmentLimit: 4_978,
    calEitc: { earnedIncomeAmounts: [4_819, 7_236, 10_157, 10_157], phaseoutEndCents: [3_407_692, 3_401_231, 3_401_222, 3_400_536] },
    yctcMaxCredit: 1_229,
    yctcMaxNetLoss: 36_852,
    yctcPhaseoutStart: 28_357,
    yctcReductionCentsPer100Dollars: 2_158n,
    phaseoutStart: { single: 260_778, mfj: 521_561, hoh: 391_173 },
    bracketUpperBounds: {
      single: [11_456, 27_157, 42_861, 59_498, 75_197, 384_109, 460_927, 768_213],
      mfj: [22_912, 54_314, 85_722, 118_996, 150_394, 768_218, 921_854, 1_536_426],
      hoh: [22_927, 54_316, 70_018, 86_654, 102_356, 522_385, 626_864, 1_044_771],
    },
  },
};
