import assert from "node:assert/strict";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  TAX_YEARS,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import {
  bigBrackets,
  bigDecimalRatio,
  bigLine,
  bigPerBracket,
  bigRational,
  bigRoundRatio,
  isOracleJointSpouse,
  ORACLE_FILING_STATUSES,
  oracleFilingInput,
  oracleSchemaFilingStatus,
  recordFormalCellPass,
  type FormalCellExecutionRecord,
} from "./state-oracle-math.js";
import { oracleMtWholeDollarOrdinaryTax2026 } from "./state-ty2026-rate-oracle.js";

export type PlainsMountainState =
  | "AR"
  | "DE"
  | "IA"
  | "KS"
  | "LA"
  | "MO"
  | "MT"
  | "NC"
  | "ND"
  | "NE"
  | "NM"
  | "OK"
  | "RI"
  | "UT"
  | "VT"
  | "WV";

export const PLAINS_MOUNTAIN_STATES: readonly PlainsMountainState[] = [
  "AR", "DE", "IA", "KS", "LA", "MO", "MT", "NC", "ND", "NE", "NM", "OK", "RI", "UT", "VT", "WV",
];

const AR_STD_DED_PER_FILER: Record<TaxYear, number> = {
  2022: 227_000, 2023: 234_000, 2024: 241_000, 2025: 247_000, 2026: 254_000,
};
interface ArSched {
  lowerEdges: readonly number[];
  lowerRates: readonly number[];
  lowerLimit: number;
  upperRate: number;
  upperSub: number;
  firstAdjDollars: number;
  wideMidpoints: readonly number[];
  highThreshold: number;
  highBaseTax: number;
  regularTableFromDollars?: number;
}
const AR_SCHEDULES: Record<TaxYear, ArSched> = {
  2022: {
    lowerEdges: [509_900, 1_029_900, 1_469_900, 2_429_900],
    lowerRates: [0, 20_000, 30_000, 34_000, 49_000],
    lowerLimit: 8_700_000, upperRate: 49_000, upperSub: 16_720, firstAdjDollars: 460,
    wideMidpoints: [8_750_000, 9_100_000], highThreshold: 9_400_000, highBaseTax: 443_880,
  },
  2023: {
    lowerEdges: [529_900, 1_059_900, 1_509_900, 2_499_900],
    lowerRates: [0, 20_000, 30_000, 34_000, 47_000],
    lowerLimit: 8_960_000, upperRate: 47_000, upperSub: 15_370, firstAdjDollars: 430,
    wideMidpoints: [9_010_000, 9_100_000, 9_370_000], highThreshold: 10_000_000, highBaseTax: 454_630,
  },
  2024: {
    lowerEdges: [549_900, 1_089_900, 1_559_900, 2_569_900],
    lowerRates: [0, 20_000, 30_000, 34_000, 39_000],
    lowerLimit: 9_230_000, upperRate: 39_000, upperSub: 8_740, firstAdjDollars: 310,
    wideMidpoints: [9_440_000], highThreshold: 10_000_000, highBaseTax: 381_260,
  },
  2025: {
    lowerEdges: [559_900, 1_119_900, 1_599_900, 2_639_900],
    lowerRates: [0, 20_000, 30_000, 34_000, 39_000],
    lowerLimit: 9_470_000, upperRate: 39_000, upperSub: 8_930, firstAdjDollars: 310,
    wideMidpoints: [], highThreshold: 10_000_000, highBaseTax: 380_900, regularTableFromDollars: 75_001,
  },
  2026: {
    lowerEdges: [579_900, 1_149_900, 1_649_900, 2_719_900],
    lowerRates: [0, 20_000, 30_000, 34_000, 37_000],
    lowerLimit: 9_750_000, upperRate: 37_000, upperSub: 8_160, firstAdjDollars: 290,
    wideMidpoints: [], highThreshold: 10_050_000, highBaseTax: 363_500, regularTableFromDollars: 75_001,
  },
};

const DE_TOPS = [200_000, 500_000, 1_000_000, 2_000_000, 2_500_000, 6_000_000];
const DE_RATES = [0, 22_000, 39_000, 48_000, 52_000, 55_500, 66_000];
const DE_STD: Record<FilingStatus, number> = { single: 325_000, hoh: 325_000, mfs: 325_000, mfj: 650_000 };

const IA_2022_BOUNDS = [174_300, 348_600, 697_200, 1_568_700, 2_614_500, 3_486_000, 5_229_000, 7_843_500];
const IA_SCHEDULES: Record<TaxYear, { joint: readonly number[]; other: readonly number[]; rates: readonly number[] } | null> = {
  2022: { joint: IA_2022_BOUNDS, other: IA_2022_BOUNDS, rates: [3_300, 6_700, 22_500, 41_400, 56_300, 59_600, 62_500, 74_400, 85_300] },
  2023: { joint: [1_200_000, 6_000_000, 15_000_000], other: [600_000, 3_000_000, 7_500_000], rates: [44_000, 48_200, 57_000, 60_000] },
  2024: { joint: [1_242_000, 6_210_000], other: [621_000, 3_105_000], rates: [44_000, 48_200, 57_000] },
  2025: null,
  2026: null,
};
const IA_ALT_RATE: Record<TaxYear, bigint> = { 2022: 85_300n, 2023: 60_000n, 2024: 57_000n, 2025: 43_000n, 2026: 43_000n };

const KS_STD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 350_000, mfj: 800_000, hoh: 600_000, mfs: 400_000 },
  2023: { single: 350_000, mfj: 800_000, hoh: 600_000, mfs: 400_000 },
  2024: { single: 360_500, mfj: 824_000, hoh: 618_000, mfs: 412_000 },
  2025: { single: 360_500, mfj: 824_000, hoh: 618_000, mfs: 412_000 },
  2026: { single: 360_500, mfj: 824_000, hoh: 618_000, mfs: 412_000 },
};
const KS_LATE_EX: Record<FilingStatus, number> = { single: 916_000, mfj: 1_832_000, hoh: 1_148_000, mfs: 916_000 };

const LA_SINGLE_DED: Record<TaxYear, number> = {
  2022: 450_000, 2023: 450_000, 2024: 450_000, 2025: 1_250_000, 2026: 1_283_800,
};

type ScheduledBand = readonly [upToCents: number, rateMillionths: number, baseCents: number];
const MO_BANDS: Record<TaxYear, readonly ScheduledBand[]> = {
  2022: [
    [112_100, 15_000, 0], [224_200, 20_000, 1_700], [336_300, 25_000, 3_900], [448_400, 30_000, 6_700],
    [560_500, 35_000, 10_100], [672_600, 40_000, 14_000], [784_700, 45_000, 18_500], [896_800, 50_000, 23_500],
    [Infinity, 53_000, 29_100],
  ],
  2023: [
    [120_700, 0, 0], [241_400, 20_000, 0], [362_100, 25_000, 2_400], [482_800, 30_000, 5_400],
    [603_500, 35_000, 9_000], [724_200, 40_000, 13_200], [844_900, 45_000, 18_000], [Infinity, 49_500, 23_400],
  ],
  2024: [
    [127_300, 0, 0], [254_600, 20_000, 0], [381_900, 25_000, 2_500], [509_200, 30_000, 5_700],
    [636_500, 35_000, 9_500], [763_800, 40_000, 14_000], [891_100, 45_000, 19_100], [Infinity, 48_000, 24_800],
  ],
  2025: [
    [131_300, 0, 0], [262_600, 20_000, 0], [393_900, 25_000, 2_600], [525_200, 30_000, 5_900],
    [656_500, 35_000, 9_800], [787_800, 40_000, 14_400], [919_100, 45_000, 19_700], [Infinity, 47_000, 25_600],
  ],
  2026: [
    [134_800, 0, 0], [269_600, 20_000, 0], [404_400, 25_000, 2_700], [539_200, 30_000, 6_100],
    [674_000, 35_000, 10_100], [808_800, 40_000, 14_800], [943_600, 45_000, 20_200], [Infinity, 47_000, 26_300],
  ],
};

const MT_SEVEN_RATES = [10_000, 20_000, 30_000, 40_000, 50_000, 60_000, 67_500];
const MT_EARLY_EDGES: Record<2022 | 2023, readonly number[]> = {
  2022: [330_000, 580_000, 890_000, 1_200_000, 1_540_000, 1_980_000],
  2023: [360_000, 630_000, 970_000, 1_300_000, 1_680_000, 2_160_000],
};
const MT_EARLY_DED: Record<2022 | 2023, { single: [number, number]; joint: [number, number]; ex: number }> = {
  2022: { single: [226_000, 509_000], joint: [452_000, 1_018_000], ex: 271_000 },
  2023: { single: [246_000, 554_000], joint: [492_000, 1_108_000], ex: 296_000 },
};
const MT_LATE_EDGE: Record<2024 | 2025 | 2026, { edges: Record<FilingStatus, number>; topRate: number }> = {
  2024: { edges: { single: 2_050_000, mfs: 2_050_000, mfj: 4_100_000, hoh: 3_075_000 }, topRate: 59_000 },
  2025: { edges: { single: 2_110_000, mfs: 2_110_000, mfj: 4_220_000, hoh: 3_170_000 }, topRate: 59_000 },
  2026: { edges: { single: 4_750_000, mfs: 4_750_000, mfj: 9_500_000, hoh: 7_125_000 }, topRate: 56_500 },
};


const NC_RATES: Record<TaxYear, bigint> = { 2022: 49_900n, 2023: 47_500n, 2024: 45_000n, 2025: 42_500n, 2026: 39_900n };
const NC_STD: Record<FilingStatus, number> = { single: 1_275_000, mfj: 2_550_000, hoh: 1_912_500, mfs: 1_275_000 };

const ND_FIVE_RATES = [11_000, 20_400, 22_700, 26_400, 29_000];
const ND_THREE_RATES = [0, 19_500, 25_000];
const ND_EDGES: Record<TaxYear, Record<FilingStatus, readonly number[]>> = {
  2022: {
    single: [4_177_500, 10_105_000, 21_082_500, 45_835_000],
    mfj: [6_970_000, 16_845_000, 25_665_000, 45_835_000],
    mfs: [3_485_000, 8_422_500, 12_832_500, 22_917_500],
    hoh: [5_590_000, 14_440_000, 23_375_000, 45_835_000],
  },
  2023: {
    single: [4_472_500, 22_597_500], mfj: [7_475_000, 27_510_000],
    mfs: [3_737_500, 13_755_000], hoh: [5_995_000, 25_055_000],
  },
  2024: {
    single: [4_715_000, 23_820_000], mfj: [7_877_500, 28_997_500],
    mfs: [3_937_500, 14_497_500], hoh: [6_317_500, 26_410_000],
  },
  2025: {
    single: [4_847_500, 24_482_500], mfj: [8_097_500, 29_807_500],
    mfs: [4_047_500, 14_902_500], hoh: [6_495_000, 27_145_000],
  },
  2026: {
    single: [4_957_500, 25_040_000], mfj: [8_280_000, 30_485_000],
    mfs: [4_140_000, 15_242_500], hoh: [6_640_000, 27_760_000],
  },
};

type NeStatus = Exclude<FilingStatus, "mfs">;
const NE_STD: Record<TaxYear, Record<NeStatus, number>> = {
  2022: { single: 735_000, mfj: 1_470_000, hoh: 1_075_000 },
  2023: { single: 790_000, mfj: 1_580_000, hoh: 1_160_000 },
  2024: { single: 835_000, mfj: 1_670_000, hoh: 1_225_000 },
  2025: { single: 860_000, mfj: 1_720_000, hoh: 1_260_000 },
  2026: { single: 885_000, mfj: 1_770_000, hoh: 1_295_000 },
};
const NE_EDGES: Record<Exclude<TaxYear, 2026>, Record<NeStatus, readonly number[]>> = {
  2022: { single: [344_000, 2_059_000, 3_318_000], mfj: [686_000, 4_119_000, 6_636_000], hoh: [641_000, 3_295_000, 4_920_000] },
  2023: { single: [370_000, 2_217_000, 3_573_000], mfj: [739_000, 4_435_000, 7_146_000], hoh: [690_000, 3_548_000, 5_298_000] },
  2024: { single: [390_000, 2_337_000, 3_767_000], mfj: [779_000, 4_676_000, 7_534_000], hoh: [727_000, 3_740_000, 5_585_000] },
  2025: { single: [403_000, 2_412_000, 3_887_000], mfj: [804_000, 4_825_000, 7_773_000], hoh: [751_000, 3_859_000, 5_763_000] },
};
const NE_UPPER_RATES: Record<Exclude<TaxYear, 2026>, readonly [number, number]> = {
  2022: [50_100, 68_400], 2023: [50_100, 66_400], 2024: [50_100, 58_400], 2025: [50_100, 52_000],
};
const NE_BANDS_2026: Record<NeStatus, readonly ScheduledBand[]> = {
  single: [[413_000, 24_600, 0], [2_476_000, 35_100, 10_160], [3_990_000, 45_500, 82_571], [Infinity, 45_500, 151_458]],
  mfj: [[825_000, 24_600, 0], [4_953_000, 35_100, 20_295], [7_980_000, 45_500, 165_188], [Infinity, 45_500, 302_916]],
  hoh: [[770_000, 24_600, 0], [3_962_000, 35_100, 18_942], [5_916_000, 45_500, 130_981], [Infinity, 45_500, 219_888]],
};
const NE_EX_CREDIT: Record<TaxYear, number> = { 2022: 14_600, 2023: 15_700, 2024: 16_600, 2025: 17_100, 2026: 17_600 };

const NM_RATES_EARLY = [17_000, 32_000, 47_000, 49_000, 59_000];
const NM_RATES_LATE = [15_000, 32_000, 43_000, 47_000, 49_000, 59_000];
const NM_EDGES_EARLY: Record<FilingStatus, readonly number[]> = {
  single: [550_000, 1_100_000, 1_600_000, 21_000_000],
  mfj: [800_000, 1_600_000, 2_400_000, 31_500_000],
  hoh: [800_000, 1_600_000, 2_400_000, 31_500_000],
  mfs: [400_000, 800_000, 1_200_000, 15_750_000],
};
const NM_EDGES_LATE: Record<FilingStatus, readonly number[]> = {
  single: [550_000, 1_650_000, 3_350_000, 6_650_000, 21_000_000],
  mfj: [800_000, 2_500_000, 5_000_000, 10_000_000, 31_500_000],
  hoh: [800_000, 2_500_000, 5_000_000, 10_000_000, 31_500_000],
  mfs: [400_000, 1_250_000, 2_500_000, 5_000_000, 15_750_000],
};
const NM_LMI_BASE: Record<FilingStatus, number> = { single: 2_000_000, mfj: 3_000_000, hoh: 3_000_000, mfs: 1_500_000 };
const NM_LMI_CEIL: Record<FilingStatus, number> = { single: 3_666_700, mfj: 5_500_000, hoh: 5_500_000, mfs: 2_750_000 };
const NM_LMI_PCT: Record<FilingStatus, bigint> = { single: 15n, mfj: 10n, hoh: 10n, mfs: 20n };

const OK_STD: Record<FilingStatus, number> = { single: 635_000, mfj: 1_270_000, hoh: 935_000, mfs: 635_000 };
const OK_SINGLE_EARLY = [100_000, 250_000, 375_000, 490_000, 720_000];
const OK_JOINT_EARLY = [200_000, 500_000, 750_000, 980_000, 1_220_000];
const OK_JOINT_2024_2025 = [200_000, 500_000, 750_000, 980_000, 1_440_000];
const OK_RATES_EARLY = [2_500, 7_500, 17_500, 27_500, 37_500, 47_500];
const OK_SINGLE_2026 = [375_000, 490_000, 720_000];
const OK_JOINT_2026 = [750_000, 980_000, 1_440_000];
const OK_RATES_2026 = [0, 25_000, 35_000, 45_000];

const RI_RATES = [37_500, 47_500, 59_900];
const RI_TOPS: Record<TaxYear, readonly [number, number]> = {
  2022: [6_820_000, 15_505_000], 2023: [7_345_000, 16_695_000], 2024: [7_745_000, 17_605_000],
  2025: [7_990_000, 18_165_000], 2026: [8_205_000, 18_645_000],
};
const RI_STD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 930_000, mfs: 930_000, hoh: 1_395_000, mfj: 1_860_000 },
  2023: { single: 1_000_000, mfs: 1_002_500, hoh: 1_505_000, mfj: 2_005_000 },
  2024: { single: 1_055_000, mfs: 1_057_500, hoh: 1_585_000, mfj: 2_115_000 },
  2025: { single: 1_090_000, mfs: 1_090_000, hoh: 1_635_000, mfj: 2_180_000 },
  2026: { single: 1_120_000, mfs: 1_120_000, hoh: 1_680_000, mfj: 2_240_000 },
};
const RI_EX: Record<TaxYear, number> = { 2022: 435_000, 2023: 470_000, 2024: 495_000, 2025: 510_000, 2026: 525_000 };
const RI_PHASEOUT: Record<TaxYear, readonly [number, number]> = {
  2022: [21_705_000, 620_000], 2023: [23_375_000, 670_000], 2024: [24_645_000, 705_000],
  2025: [25_425_000, 725_000], 2026: [26_100_000, 745_000],
};

const UT_RATE: Record<TaxYear, bigint> = { 2022: 48_500n, 2023: 46_500n, 2024: 45_500n, 2025: 45_000n, 2026: 44_500n };
const UT_PHASEOUT: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_554_800, mfs: 1_554_800, hoh: 2_332_200, mfj: 3_109_600 },
  2023: { single: 1_674_200, mfs: 1_674_200, hoh: 2_511_400, mfj: 3_348_400 },
  2024: { single: 1_765_200, mfs: 1_765_200, hoh: 2_647_800, mfj: 3_530_400 },
  2025: { single: 1_821_300, mfs: 1_821_300, hoh: 2_732_000, mfj: 3_642_600 },
  2026: { single: 1_869_600, mfs: 1_869_600, hoh: 2_804_500, mfj: 3_739_200 },
};

const VT_RATES = [33_500, 66_000, 76_000, 87_500];
const VT_TOPS: Record<TaxYear, Record<FilingStatus, readonly [number, number, number]>> = {
  2022: { single: [4_215_000, 10_220_000, 21_315_000], hoh: [5_650_000, 14_595_000, 23_635_000], mfj: [7_045_000, 17_030_000, 25_950_000], mfs: [3_522_500, 8_515_000, 12_975_000] },
  2023: { single: [4_540_000, 11_005_000, 22_955_000], hoh: [6_085_000, 15_715_000, 25_450_000], mfj: [7_585_000, 18_340_000, 27_945_000], mfs: [3_792_500, 9_170_000, 13_972_500] },
  2024: { single: [4_790_000, 11_600_000, 24_200_000], hoh: [6_420_000, 16_570_000, 26_830_000], mfj: [7_995_000, 19_330_000, 29_460_000], mfs: [3_997_500, 9_665_000, 14_730_000] },
  2025: { single: [4_940_000, 11_970_000, 24_970_000], hoh: [6_620_000, 17_100_000, 27_685_000], mfj: [8_250_000, 19_945_000, 30_400_000], mfs: [4_125_000, 9_972_500, 15_200_000] },
  2026: { single: [5_075_000, 12_285_000, 25_630_000], hoh: [6_800_000, 17_550_000, 28_415_000], mfj: [8_470_000, 20_475_000, 31_205_000], mfs: [4_235_000, 10_237_500, 15_602_500] },
};
const VT_STD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 650_000, mfs: 650_000, hoh: 980_000, mfj: 1_305_000 },
  2023: { single: 700_000, mfs: 700_000, hoh: 1_055_000, mfj: 1_405_000 },
  2024: { single: 740_000, mfs: 740_000, hoh: 1_110_000, mfj: 1_485_000 },
  2025: { single: 765_000, mfs: 765_000, hoh: 1_145_000, mfj: 1_530_000 },
  2026: { single: 785_000, mfs: 785_000, hoh: 1_180_000, mfj: 1_570_000 },
};
const VT_EX: Record<TaxYear, number> = { 2022: 450_000, 2023: 485_000, 2024: 510_000, 2025: 530_000, 2026: 540_000 };

const WV_FULL_EDGES = [1_000_000, 2_500_000, 4_000_000, 6_000_000];
const WV_MFS_EDGES = [500_000, 1_250_000, 2_000_000, 3_000_000];
const WV_RATES: Record<TaxYear, readonly number[]> = {
  2022: [30_000, 40_000, 45_000, 60_000, 65_000],
  2023: [23_600, 31_500, 35_400, 47_200, 51_200],
  2024: [23_600, 31_500, 35_400, 47_200, 51_200],
  2025: [22_200, 29_600, 33_300, 44_400, 48_200],
  2026: [21_100, 28_100, 31_600, 42_200, 45_800],
};

function bigCeilDiv(num: number, den: number): number {
  if (num <= 0) return 0;
  return Number((BigInt(num) + BigInt(den) - 1n) / BigInt(den));
}

function bigScheduledTax(taxableCents: number, bands: readonly ScheduledBand[]): number {
  if (taxableCents <= 0) return 0;
  let lower = 0;
  for (let i = 0; i < bands.length; i++) {
    const band = bands[i];
    if (band === undefined) continue;
    const [upTo, rate, base] = band;
    if (taxableCents <= upTo) {
      const inc = bigRational(Math.max(0, taxableCents - lower), BigInt(rate), 1_000_000n, "cents");
      const raw = base + inc;
      const next = bands[i + 1];
      return next !== undefined ? Math.min(raw, next[2]) : raw;
    }
    lower = upTo;
  }
  return 0;
}

function bigArUpperTax(taxableCents: number, sched: ArSched): number {
  const excess = taxableCents - sched.highThreshold;
  if (excess >= 0) {
    return sched.highBaseTax + bigRational(excess, BigInt(sched.upperRate), 1_000_000n, "cents");
  }
  const bands = bigCeilDiv(taxableCents - sched.lowerLimit, 10_000);
  const wide = sched.wideMidpoints.filter((edge) => taxableCents > edge).length;
  const adjCents = Math.max(0, sched.firstAdjDollars - (bands - wide - 1) * 10) * 100;
  const tax = bigRational(taxableCents, BigInt(sched.upperRate), 1_000_000n, "cents") - sched.upperSub - adjCents;
  return Math.min(tax, sched.highBaseTax);
}

function bigArTaxBeforeCredit(taxableCents: number, taxYear: TaxYear): number {
  const shift = AR_SCHEDULES[taxYear].regularTableFromDollars;
  const dollars = Math.floor(taxableCents / 100);
  if (shift === undefined || taxableCents <= 0 || dollars > 100_000) return bigArBracketTax(taxableCents, taxYear);
  const rowStart = dollars < shift ? dollars - (dollars % 100) : dollars - ((dollars - 1) % 100);
  const rowTax = bigArBracketTax((rowStart + 50) * 100, taxYear);
  return Math.floor((rowTax + 50) / 100) * 100;
}

function bigArBracketTax(taxableCents: number, taxYear: TaxYear): number {
  const sched = AR_SCHEDULES[taxYear];
  if (taxableCents > sched.lowerLimit) return bigArUpperTax(taxableCents, sched);
  return Math.min(
    bigPerBracket(taxableCents, sched.lowerEdges, sched.lowerRates, "cents"),
    bigArUpperTax(sched.lowerLimit + 1, sched),
  );
}

function bigRiPhaseOut(amountCents: number, agiCents: number, startCents: number, incCents: number, mode: RoundingMode): number {
  if (amountCents <= 0 || agiCents <= startCents) return Math.max(0, amountCents);
  const steps = bigCeilDiv(agiCents - startCents, incCents);
  const fifths = Math.max(0, 5 - steps);
  if (fifths === 0) return 0;
  return bigRational(amountCents, BigInt(fifths), 5n, mode);
}

function bigRiTariffTax(taxableCents: number, taxYear: TaxYear, mode: RoundingMode): number {
  if (taxableCents < 5_000) return 0;
  const edges = RI_TOPS[taxYear];
  if (taxableCents >= 10_000_000) {
    return bigBrackets(taxableCents, edges, RI_RATES, mode);
  }
  const midpoint = taxableCents - (taxableCents % 5_000) + 2_500;
  return bigBrackets(midpoint, edges, RI_RATES, "wholeDollar");
}

function expectedFormName(state: PlainsMountainState, residency: "part_year" | "nonresident"): string {
  switch (state) {
    case "AR": return "Form AR1000NR";
    case "DE": return "Form 200-02";
    case "IA": return "IA 1040 (IA 126)";
    case "KS": return "Kansas K-40 (Schedule S Part B)";
    case "LA": return "Form IT-540B";
    case "MO": return "Form MO-1040 (Form MO-NRI)";
    case "MT": return "Montana Form 2 (Nonresident/Part-Year Ratio)";
    case "NC": return `NC D-400 (${residency === "part_year" ? "Part-Year" : "Nonresident"} / Schedule PN)`;
    case "ND": return "Form ND-1 (Schedule ND-1NR)";
    case "NE": return "Form 1040N (Schedule III)";
    case "NM": return "Form PIT-1 (Schedule PIT-B)";
    case "OK": return "Form 511-NR";
    case "RI": return "Form RI-1040NR";
    case "UT": return "Form TC-40 (Schedule TC-40B)";
    case "VT": return "Form IN-111 (Schedule IN-113)";
    case "WV": return "Form IT-140 (Schedule A)";
  }
}

interface OracleRatio {
  num: bigint;
  den: bigint;
}

function resolveOracleRatio(params: {
  state: PlainsMountainState;
  worldwideCents: number;
  explicitRatio?: number;
  sourceCents?: number;
}): OracleRatio {
  const { state, worldwideCents, explicitRatio, sourceCents } = params;
  const scale: bigint | undefined = state === "NC" || state === "DE" ? 10_000n : undefined;
  const allowAboveOne = state === "NC";
  if (explicitRatio !== undefined) {
    if (scale !== undefined) return { num: bigDecimalRatio(explicitRatio, scale, allowAboveOne), den: scale };
    const str = String(explicitRatio);
    const dot = str.indexOf(".");
    const num = dot === -1 ? BigInt(str) : BigInt(str.slice(0, dot) + str.slice(dot + 1));
    const den = dot === -1 ? 1n : 10n ** BigInt(str.length - dot - 1);
    if (num <= 0n) return { num: 0n, den: 1n };
    if (!allowAboveOne && num >= den) return { num: 1n, den: 1n };
    return { num, den };
  }
  const src = sourceCents ?? 0;
  if (worldwideCents <= 0 && src > 0) {
    return scale !== undefined ? { num: scale, den: scale } : { num: 1n, den: 1n };
  }
  if (src <= 0) return scale !== undefined ? { num: 0n, den: scale } : { num: 0n, den: 1n };
  if (scale !== undefined) return { num: bigRoundRatio(BigInt(src), BigInt(worldwideCents), scale, allowAboveOne), den: scale };
  if (!allowAboveOne && src >= worldwideCents) return { num: 1n, den: 1n };
  return { num: BigInt(src), den: BigInt(worldwideCents) };
}

export function computeResidentBaseline(params: {
  state: PlainsMountainState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse?: boolean;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  fedAgi: number;
  fedTaxable: number;
  fedDeduction: number;
  fedIncomeTaxAfterCredits: number;
  fedNiit: number;
  treasuryCents: number;
  ltcgCents: number;
  excessItemizedCents?: number;
}): { taxable: number; fullTax: number; worldwideCents: number } {
  const {
    state, taxYear, filingStatus, isJointSpouse = filingStatus === "mfj", mode, fedAgi, fedTaxable, fedDeduction,
    fedIncomeTaxAfterCredits, fedNiit, treasuryCents, ltcgCents,
  } = params;
  const lineTsy = bigLine(treasuryCents, mode);
  const lineLtcg = bigLine(ltcgCents, mode);
  const filers = isJointSpouse ? 2 : 1;
  const isQss = filingStatus === "mfj" && !isJointSpouse;

  if (state === "AR") {
    const halfLtcg = bigRational(Math.min(lineLtcg, 1_000_000_000), 1n, 2n, mode);
    const excessLtcg = Math.max(0, lineLtcg - 1_000_000_000);
    const netAgi = Math.max(0, fedAgi - lineTsy - halfLtcg - excessLtcg);
    const stdDed = AR_STD_DED_PER_FILER[taxYear] * filers;
    const taxable = bigLine(Math.max(0, netAgi - stdDed), mode);
    const grossTax = bigArTaxBeforeCredit(taxable, taxYear);
    const personalCredits = 2_900 * (filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1);
    const fullTax = bigLine(Math.max(0, grossTax - Math.min(grossTax, personalCredits)), mode);
    return { taxable, fullTax, worldwideCents: netAgi };
  }

  if (state === "DE") {
    const deAgi = Math.max(0, fedAgi - lineTsy);
    const taxable = bigLine(Math.max(0, deAgi - DE_STD[isQss ? "single" : filingStatus]), mode);
    const grossTax = bigBrackets(taxable, DE_TOPS, DE_RATES, mode);
    const personalCredit = Math.min(grossTax, 11_000 * filers);
    const fullTax = bigLine(grossTax - personalCredit, mode);
    return { taxable, fullTax, worldwideCents: deAgi };
  }

  if (state === "IA") {
    const useFedTaxable = taxYear >= 2023;
    const ded = useFedTaxable ? 0 : (filingStatus === "single" || filingStatus === "mfs" ? 221_000 : 545_000);
    const fedTaxDed = useFedTaxable ? 0 : Math.max(0, fedIncomeTaxAfterCredits + fedNiit);
    const sub = bigLine(lineTsy + ded + fedTaxDed, mode);
    const base = useFedTaxable ? fedTaxable : fedAgi;
    const taxable = bigLine(Math.max(0, base - sub), mode);
    const sched = IA_SCHEDULES[taxYear];
    const regTax = sched
      ? bigBrackets(taxable, filingStatus === "mfj" ? sched.joint : sched.other, sched.rates, mode)
      : bigRational(taxable, 38_000n, 1_000_000n, mode);
    const netInc = Math.max(0, fedAgi - lineTsy);
    let taxBefore = regTax;
    if (filingStatus !== "mfs") {
      const thresh = filingStatus === "single" ? 900_000 : 1_350_000;
      const excess = Math.max(0, netInc - thresh);
      if (excess === 0) taxBefore = 0;
      else if (filingStatus === "single") taxBefore = Math.min(regTax, excess);
      else taxBefore = Math.min(regTax, bigRational(excess, IA_ALT_RATE[taxYear], 1_000_000n, mode));
    }
    const exCredit = isQss || filingStatus === "single" || filingStatus === "mfs" ? 4_000 : 8_000;
    const fullTax = bigLine(Math.max(0, taxBefore - exCredit), mode);
    return { taxable, fullTax, worldwideCents: fedAgi };
  }

  if (state === "KS") {
    const ksStatus: FilingStatus = isQss ? "hoh" : filingStatus;
    const ded = KS_STD[taxYear][ksStatus];
    const ex = taxYear <= 2023
      ? 225_000 * (filers + (ksStatus === "hoh" ? 1 : 0))
      : KS_LATE_EX[ksStatus];
    const taxable = bigLine(Math.max(0, fedAgi - lineTsy - ded - ex), mode);
    const mult = ksStatus === "mfj" ? 2 : 1;
    const edges = taxYear <= 2023 ? [1_500_000 * mult, 3_000_000 * mult] : [2_300_000 * mult];
    const rates = taxYear <= 2023 ? [31_000, 52_500, 57_000] : [52_000, 55_800];
    const fullTax = bigLine(bigPerBracket(taxable, edges, rates, "cents"), mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy) };
  }

  if (state === "LA") {
    const mult = filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1;
    const stdDed = LA_SINGLE_DED[taxYear] * mult;
    const excessItemized = taxYear <= 2024 ? bigLine(Math.max(0, params.excessItemizedCents ?? 0), mode) : 0;
    const laAgi = Math.max(0, fedAgi - lineTsy);
    const taxable = bigLine(Math.max(0, laAgi - stdDed - excessItemized), mode);
    let fullTax: number;
    if (taxYear <= 2024) {
      const bMult = filingStatus === "mfj" ? 2 : 1;
      const edges = [1_250_000 * bMult, 5_000_000 * bMult];
      const rates = [18_500, 35_000, 42_500];
      fullTax = bigLine(Math.max(0, bigPerBracket(taxable + stdDed, edges, rates, "cents") - bigPerBracket(stdDed, edges, rates, "cents")), mode);
    } else {
      fullTax = bigLine(bigPerBracket(taxable, [], [30_000], "cents"), mode);
    }
    return { taxable, fullTax, worldwideCents: laAgi };
  }

  if (state === "MO") {
    const capGainDed = taxYear >= 2025 ? lineLtcg : 0;
    const moAgi = Math.max(0, fedAgi - lineTsy - capGainDed);
    const stdDed = fedDeduction + (filingStatus === "hoh" || isQss ? 140_000 : 0);
    const fedDedRate = moAgi <= 2_500_000 ? 350_000n
      : moAgi <= 5_000_000 ? 250_000n
        : moAgi <= 10_000_000 ? 150_000n
          : moAgi <= 12_500_000 ? 50_000n : 0n;
    const fedTaxDed = Math.min(500_000 * filers, bigRational(fedIncomeTaxAfterCredits, fedDedRate, 1_000_000n, mode));
    const taxable = bigLine(Math.max(0, moAgi - stdDed - fedTaxDed), mode);
    const rawTax = taxYear === 2022 && taxable < 11_200 ? 0 : bigScheduledTax(taxable, MO_BANDS[taxYear]);
    const fullTax = bigLine(rawTax, mode);
    return { taxable, fullTax, worldwideCents: moAgi };
  }

  if (state === "MT") {
    if (taxYear <= 2023) {
      const base = Math.max(0, fedAgi - lineTsy);
      const cfg = MT_EARLY_DED[taxYear];
      const [minD, maxD] = filingStatus === "mfj" || filingStatus === "hoh" ? cfg.joint : cfg.single;
      const stdDed = Math.min(maxD, Math.max(minD, bigRational(base, 20n, 100n, mode)));
      const ex = filers * cfg.ex;
      const taxable = bigLine(Math.max(0, base - stdDed - ex), mode);
      const bracketTax = bigLine(bigBrackets(taxable, MT_EARLY_EDGES[taxYear], MT_SEVEN_RATES, "cents"), mode);
      const cgCredit = Math.min(bracketTax, bigRational(lineLtcg, 20_000n, 1_000_000n, mode));
      const fullTax = bigLine(bracketTax - cgCredit, mode);
      return { taxable, fullTax, worldwideCents: fedAgi };
    }
    const base = Math.max(0, fedTaxable - lineTsy);
    const taxable = bigLine(base, mode);
    const cfg = MT_LATE_EDGE[taxYear];
    const edge = cfg.edges[filingStatus];
    const ltcgTaxable = Math.min(taxable, lineLtcg);
    const ordTaxable = taxable - ltcgTaxable;
    const ordTax = taxYear === 2026 && mode === "wholeDollar" ? oracleMtWholeDollarOrdinaryTax2026(ordTaxable, filingStatus) : bigBrackets(ordTaxable, [edge], [47_000, cfg.topRate], "cents");
    const lowerRoom = Math.max(0, edge - ordTaxable);
    const ltcgLow = Math.min(ltcgTaxable, lowerRoom);
    const ltcgHigh = ltcgTaxable - ltcgLow;
    const ltcgTax = bigRational(ltcgLow, 30_000n, 1_000_000n, "cents") + bigRational(ltcgHigh, 41_000n, 1_000_000n, "cents");
    const fullTax = bigLine(ordTax + ltcgTax, mode);
    return { taxable, fullTax, worldwideCents: fedAgi };
  }

  if (state === "NC") {
    const worldwide = fedAgi - lineTsy;
    const taxable = bigLine(Math.max(0, worldwide - NC_STD[filingStatus]), mode);
    const fullTax = bigRational(taxable, NC_RATES[taxYear], 1_000_000n, mode);
    return { taxable, fullTax, worldwideCents: worldwide };
  }

  if (state === "ND") {
    const ltcgEx = bigRational(lineLtcg, 2n, 5n, mode);
    const taxable = bigLine(Math.max(0, fedTaxable - lineTsy - ltcgEx), mode);
    const rates = taxYear === 2022 ? ND_FIVE_RATES : ND_THREE_RATES;
    const fullTax = bigLine(bigBrackets(taxable, ND_EDGES[taxYear][filingStatus], rates, "cents"), mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy - ltcgEx) };
  }

  if (state === "NE") {
    const neStatus: NeStatus = filingStatus === "mfs" ? "single" : filingStatus;
    const taxable = bigLine(Math.max(0, fedAgi - lineTsy - NE_STD[taxYear][neStatus]), mode);
    const grossTax = taxYear === 2026
      ? bigScheduledTax(taxable, NE_BANDS_2026[neStatus])
      : bigPerBracket(taxable, NE_EDGES[taxYear][neStatus], [24_600, 35_100, ...NE_UPPER_RATES[taxYear]], "cents");
    const exCredit = Math.min(grossTax, NE_EX_CREDIT[taxYear] * filers);
    const fullTax = bigLine(grossTax - exCredit, mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy) };
  }

  if (state === "NM") {
    const sepDiv = filingStatus === "mfs" ? 2n : 1n;
    const rawLtcgDed = lineLtcg <= 0 ? 0
      : taxYear <= 2024 ? Math.min(lineLtcg, Math.max(100_000, bigRational(lineLtcg, 40n, 100n, mode)))
        : Math.min(lineLtcg, 250_000);
    const ltcgDed = bigRational(rawLtcgDed, 1n, sepDiv, mode);
    let lmi = 0;
    if (fedAgi <= NM_LMI_CEIL[filingStatus]) {
      const base = NM_LMI_BASE[filingStatus];
      if (fedAgi <= base) lmi = filers * 250_000;
      else {
        const red = bigRational(fedAgi - base, NM_LMI_PCT[filingStatus], 100n, mode);
        lmi = filers * Math.max(0, 250_000 - red);
      }
    }
    const taxable = bigLine(Math.max(0, fedAgi - lineTsy - fedDeduction - lmi - ltcgDed), mode);
    const edges = taxYear <= 2024 ? NM_EDGES_EARLY[filingStatus] : NM_EDGES_LATE[filingStatus];
    const rates = taxYear <= 2024 ? NM_RATES_EARLY : NM_RATES_LATE;
    const fullTax = bigLine(bigBrackets(taxable, edges, rates, "cents"), mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy - ltcgDed) };
  }

  if (state === "OK") {
    const ded = OK_STD[filingStatus];
    const ex = 100_000 * filers;
    const taxable = bigLine(Math.max(0, fedAgi - lineTsy - ded - ex), mode);
    const useJoint = filingStatus === "mfj" || filingStatus === "hoh";
    const edges = taxYear === 2026
      ? (useJoint ? OK_JOINT_2026 : OK_SINGLE_2026)
      : (useJoint ? (taxYear >= 2024 ? OK_JOINT_2024_2025 : OK_JOINT_EARLY) : OK_SINGLE_EARLY);
    const rates = taxYear === 2026 ? OK_RATES_2026 : OK_RATES_EARLY;
    const fullTax = bigLine(bigPerBracket(taxable, edges, rates, "cents"), mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy) };
  }

  if (state === "RI") {
    const riAgi = Math.max(0, fedAgi - lineTsy);
    const [phaseStart, phaseInc] = RI_PHASEOUT[taxYear];
    const stdDed = bigRiPhaseOut(RI_STD[taxYear][filingStatus], riAgi, phaseStart, phaseInc, mode);
    const ex = bigRiPhaseOut(RI_EX[taxYear] * filers, riAgi, phaseStart, phaseInc, mode);
    const taxable = bigLine(Math.max(0, riAgi - stdDed - ex), mode);
    const fullTax = bigLine(bigRiTariffTax(taxable, taxYear, mode), mode);
    return { taxable, fullTax, worldwideCents: riAgi };
  }

  if (state === "UT") {
    const taxable = bigLine(Math.max(0, fedAgi - lineTsy), mode);
    const initialTax = bigRational(taxable, UT_RATE[taxYear], 1_000_000n, mode);
    const initialCredit = bigRational(bigLine(fedDeduction, mode), 60_000n, 1_000_000n, mode);
    const phaseout = bigRational(Math.max(0, taxable - UT_PHASEOUT[taxYear][filingStatus]), 13_000n, 1_000_000n, mode);
    const credit = Math.max(0, initialCredit - phaseout);
    const fullTax = bigLine(Math.max(0, initialTax - credit), mode);
    return { taxable, fullTax, worldwideCents: Math.max(0, fedAgi - lineTsy) };
  }

  if (state === "VT") {
    const vtAgi = Math.max(0, fedAgi - lineTsy);
    const ded = VT_STD[taxYear][filingStatus];
    const ex = VT_EX[taxYear] * filers;
    const ltcgCap = bigRational(Math.max(0, fedTaxable), 40n, 100n, mode);
    const ltcgEx = Math.min(lineLtcg, 500_000, ltcgCap);
    const taxable = bigLine(Math.max(0, vtAgi - ded - ex - ltcgEx), mode);
    let taxBefore = bigBrackets(taxable, VT_TOPS[taxYear][filingStatus], VT_RATES, mode);
    if (fedAgi > 15_000_000) {
      taxBefore = Math.max(taxBefore, bigRational(vtAgi, 30_000n, 1_000_000n, mode));
    }
    const fullTax = bigLine(taxBefore, mode);
    return { taxable, fullTax, worldwideCents: fedAgi };
  }

  const wvAgi = Math.max(0, fedAgi - lineTsy);
  const lowIncLimit = filingStatus === "mfs" ? 500_000 : 1_000_000;
  const lowIncEx = fedAgi <= lowIncLimit ? Math.min(Math.max(0, fedAgi), lowIncLimit) : 0;
  const ex = 200_000 * (filers + (isQss ? 1 : 0));
  const taxable = bigLine(Math.max(0, wvAgi - lowIncEx - ex), mode);
  const edges = filingStatus === "mfs" ? WV_MFS_EDGES : WV_FULL_EDGES;
  const fullTax = bigLine(bigBrackets(taxable, edges, WV_RATES[taxYear], "cents"), mode);
  return { taxable, fullTax, worldwideCents: Math.max(0, wvAgi - lowIncEx) };
}

function oraclePlainsMountain(params: {
  state: PlainsMountainState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  isJointSpouse?: boolean;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  resident: ReturnType<typeof calculateReturn>;
  treasuryCents: number;
  ltcgCents: number;
  explicitRatio?: number;
  sourceCents?: number;
}): { taxable: number; totalTax: number } {
  const { state, taxYear, filingStatus, isJointSpouse = filingStatus === "mfj", mode, residency, resident, treasuryCents, ltcgCents, explicitRatio, sourceCents } = params;
  const laExcessItemized =
    state === "LA" && taxYear <= 2024 && resident.federal.deductionUsed === "itemized"
      ? bigLine(Math.max(0, resident.federal.deductionCents - taxParamsFor(taxYear, filingStatus, filingStatus === "mfj" && !isJointSpouse).federal.standardDeductionCents), mode)
      : 0;
  const baseline = computeResidentBaseline({
    state, taxYear, filingStatus, isJointSpouse, mode, residency,
    fedAgi: resident.federal.agiCents, fedTaxable: resident.federal.taxableIncomeCents,
    fedDeduction: resident.federal.deductionCents, fedIncomeTaxAfterCredits: resident.federal.incomeTaxCents,
    fedNiit: resident.federal.niitCents, treasuryCents, ltcgCents, excessItemizedCents: laExcessItemized,
  });
  const { num: rNum, den: rDen } = resolveOracleRatio({
    state,
    worldwideCents: baseline.worldwideCents,
    explicitRatio,
    sourceCents,
  });
  if (state === "DE") {
    const filers = isJointSpouse ? 2 : 1;
    const isQss = filingStatus === "mfj" && !isJointSpouse;
    const income = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(baseline.worldwideCents, rNum, rDen, mode);
    const proratedDed = bigRational(DE_STD[isQss ? "single" : filingStatus], rNum, rDen, mode);
    const taxableRaw = Math.max(0, income - proratedDed);
    const taxable = bigLine(taxableRaw, mode);
    const fullIncomeTax = bigBrackets(baseline.taxable, DE_TOPS, DE_RATES, mode);
    const taxBeforeCredits = bigRational(fullIncomeTax, rNum, rDen, mode);
    const proratedPersonalCredit = Math.min(taxBeforeCredits, bigRational(11_000 * filers, rNum, rDen, mode));
    const totalTax = bigLine(Math.max(0, taxBeforeCredits - proratedPersonalCredit), mode);
    return { taxable, totalTax };
  }
  if (state === "LA") {
    const mult = filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1;
    const stdDed = LA_SINGLE_DED[taxYear] * mult;
    const income = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(baseline.worldwideCents, rNum, rDen, mode);
    const proratedStdDed = bigRational(stdDed, rNum, rDen, mode);
    const proratedTotalDed = proratedStdDed + bigRational(laExcessItemized, rNum, rDen, mode);
    const taxableRaw = Math.max(0, income - proratedTotalDed);
    const taxable = bigLine(taxableRaw, mode);
    let totalTax: number;
    if (taxYear <= 2024) {
      const bMult = filingStatus === "mfj" ? 2 : 1;
      const edges = [1_250_000 * bMult, 5_000_000 * bMult];
      const rates = [18_500, 35_000, 42_500];
      totalTax = bigLine(Math.max(0, bigPerBracket(taxableRaw + proratedStdDed, edges, rates, "cents") - bigPerBracket(proratedStdDed, edges, rates, "cents")), mode);
    } else {
      totalTax = bigLine(bigPerBracket(taxableRaw, [], [30_000], "cents"), mode);
    }
    return { taxable, totalTax };
  }
  const taxable = bigRational(baseline.taxable, rNum, rDen, mode);
  if (state === "NC") {
    return { taxable, totalTax: bigRational(taxable, NC_RATES[taxYear], 1_000_000n, mode) };
  }
  return { taxable, totalTax: bigRational(baseline.fullTax, rNum, rDen, mode) };
}

function requireFirstStateReturn(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.[0];
  if (row === undefined) throw new Error("Expected stateReturns[0] to be present");
  return row;
}

const STANDARD_SCENARIOS = [
  { wages: 4_800_000, interest: 150_000, treasury: 50_000, gain: 300_000 },
  { wages: 9_200_000, interest: 300_000, treasury: 250_000, gain: 1_200_000 },
  { wages: 26_000_000, interest: 500_000, treasury: 400_000, gain: 3_000_000 },
  { wages: 115_000_000, interest: 1_000_000, treasury: 500_000, gain: 5_000_000 },
] as const;

export function verifyPlainsMountainApportionmentOracleState(
  state: PlainsMountainState,
  startIdx = 0,
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  let idx = startIdx;

  for (const taxYear of TAX_YEARS) {
    for (const oracleStatus of ORACLE_FILING_STATUSES) {
      const filingStatus = oracleSchemaFilingStatus(oracleStatus);
      const isJointSpouse = isOracleJointSpouse(oracleStatus);
      for (const mode of modes) {
        const s = STANDARD_SCENARIOS[idx % STANDARD_SCENARIOS.length];
        if (s === undefined) throw new Error(`Missing scenario at index ${idx}`);
        const base: TaxReturnInputDraft = {
          taxYear,
          ...oracleFilingInput(oracleStatus),
          state,
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: s.wages, box2FedWithheldCents: 0, box17StateWithheldCents: 300_000 }],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: s.interest, box3UsTreasuryInterestCents: s.treasury }],
          capitalLots: [{ id: "g", source: "1099-b", broker: "B", description: "LT", term: "long", proceedsCents: s.gain, costBasisCents: 0 }],
        };
        const resident = calculateReturn(base);
        const worldIncome = computeResidentBaseline({
          state,
          taxYear,
          filingStatus,
          mode,
          residency: "part_year",
          fedAgi: resident.federal.agiCents,
          fedTaxable: resident.federal.taxableIncomeCents,
          fedDeduction: resident.federal.deductionCents,
          fedIncomeTaxAfterCredits: resident.federal.incomeTaxCents,
          fedNiit: resident.federal.niitCents,
          treasuryCents: s.treasury,
          ltcgCents: s.gain,
        }).worldwideCents;

        for (const residency of ["part_year", "nonresident"] as const) {
          let cellChecks = 0;
          const fracRatio = [0.3487, 0.5, 0.6513][idx % 3] ?? 0.5;
          for (const ratioVal of [0, fracRatio, 1]) {
            const row = requireFirstStateReturn(calculateReturn({
              ...base,
              partYearStates: [{ state, residency, apportionmentRatio: ratioVal }],
            }));
            assert.equal(row.formName, expectedFormName(state, residency), `formName ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
            const oracle = oraclePlainsMountain({
              state, taxYear, filingStatus, isJointSpouse, mode, residency, resident,
              treasuryCents: s.treasury, ltcgCents: s.gain, explicitRatio: ratioVal,
            });
            assert.equal(row.taxableIncomeCents, oracle.taxable, `ratio taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            assert.equal(row.totalTaxCents, oracle.totalTax, `ratio tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
            checks++;
            cellChecks++;
          }

          const srcVal = Number(BigInt(worldIncome) * 4123n / 10_000n);
          const srcRow = requireFirstStateReturn(calculateReturn({
            ...base,
            partYearStates: [{ state, residency, stateSourceIncomeCents: srcVal }],
          }));
          const srcOracle = oraclePlainsMountain({
            state, taxYear, filingStatus, isJointSpouse, mode, residency, resident,
            treasuryCents: s.treasury, ltcgCents: s.gain, sourceCents: srcVal,
          });
          assert.equal(srcRow.taxableIncomeCents, srcOracle.taxable, `source taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          assert.equal(srcRow.totalTaxCents, srcOracle.totalTax, `source tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
          checks++;
          cellChecks++;
          recordFormalCellPass(cellCollector, state, oracleStatus, residency, "formal/states/state-apportionment-plains-mountain-oracle.ts", cellChecks);
        }
        idx++;
      }
    }
  }
  return checks;
}

export function verifyPlainsMountainStateSpecificRules(): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

  for (const taxYear of TAX_YEARS) {
    for (const mode of modes) {
      const ncBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "NC",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 200_000, box3UsTreasuryInterestCents: 100_000 }],
      };
      const ncRes = calculateReturn(ncBase);
      const ncWorld = ncRes.federal.agiCents - bigLine(100_000, mode);
      const ncAboveSrc = Number(BigInt(ncWorld) * 12_500n / 10_000n);
      const ncAboveRow = requireFirstStateReturn(calculateReturn({
        ...ncBase,
        partYearStates: [{ state: "NC", residency: "nonresident", stateSourceIncomeCents: ncAboveSrc }],
      }));
      const ncAboveOracle = oraclePlainsMountain({
        state: "NC", taxYear, filingStatus: "single", mode, residency: "nonresident",
        resident: ncRes, treasuryCents: 100_000, ltcgCents: 0, sourceCents: ncAboveSrc,
      });
      assert.ok(ncAboveRow.apportionmentRatio > 1, `NC ratio > 1 ${taxYear}/${mode}`);
      assert.equal(ncAboveRow.taxableIncomeCents, ncAboveOracle.taxable, `NC >1 taxable ${taxYear}/${mode}`);
      assert.equal(ncAboveRow.totalTaxCents, ncAboveOracle.totalTax, `NC >1 tax ${taxYear}/${mode}`);
      checks++;

      if (taxYear >= 2024) {
        const mtBase: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          state: "MT",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "MT", box1WagesCents: 8_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
          capitalLots: [{ id: "g", source: "1099-b", broker: "B", description: "LT", term: "long", proceedsCents: 4_000_000, costBasisCents: 0 }],
        };
        const mtRes = calculateReturn(mtBase);
        const mtSingleRatioRow = requireFirstStateReturn(calculateReturn({
          ...mtBase,
          partYearStates: [{ state: "MT", residency: "nonresident", stateSourceIncomeCents: 6_000_000 }],
        }));
        assert.ok(mtSingleRatioRow.warnings.some((w) => w.code === "MT_PART_YEAR_LTCG_RATIO_REVIEW"), `MT LTCG warning ${taxYear}/${mode}`);

        const mtSourceTotal = 6_000_000;
        const mtSourceLtcg = 1_000_000;
        const mtDualRow = requireFirstStateReturn(calculateReturn({
          ...mtBase,
          partYearStates: [{
            state: "MT",
            residency: "nonresident",
            stateSourceIncomeCents: mtSourceTotal,
            stateSourceLongTermCapitalGainCents: mtSourceLtcg,
          }],
        }));
        assert.ok(!mtDualRow.warnings.some((w) => w.code === "MT_PART_YEAR_LTCG_RATIO_REVIEW"), `MT dual-ratio no LTCG warning ${taxYear}/${mode}`);
        const cfg = MT_LATE_EDGE[taxYear];
        const edge = cfg.edges.single;
        const mtTaxable = bigLine(mtRes.federal.taxableIncomeCents, mode);
        const ltcgTaxable = Math.min(mtTaxable, 4_000_000);
        const ordTaxable = mtTaxable - ltcgTaxable;
        const ordTax = taxYear === 2026 && mode === "wholeDollar" ? oracleMtWholeDollarOrdinaryTax2026(ordTaxable, "single") : bigBrackets(ordTaxable, [edge], [47_000, cfg.topRate], "cents");
        const lowerRoom = Math.max(0, edge - ordTaxable);
        const ltcgLow = Math.min(ltcgTaxable, lowerRoom);
        const ltcgHigh = ltcgTaxable - ltcgLow;
        const ltcgTax = bigRational(ltcgLow, 30_000n, 1_000_000n, "cents") + bigRational(ltcgHigh, 41_000n, 1_000_000n, "cents");
        const ordRatioNum = bigRoundRatio(BigInt(mtSourceTotal - mtSourceLtcg), BigInt(mtRes.federal.agiCents - 4_000_000), 1_000_000n);
        const ltcgRatioNum = bigRoundRatio(BigInt(mtSourceLtcg), 4_000_000n, 1_000_000n);
        const expDualTax = bigLine(
          bigRational(ordTax, ordRatioNum, 1_000_000n, mode) + bigRational(ltcgTax, ltcgRatioNum, 1_000_000n, mode),
          mode,
        );
        assert.equal(mtDualRow.totalTaxCents, expDualTax, `MT dual-ratio tax ${taxYear}/${mode}`);
        checks++;
      }

      const vtBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "VT",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "VT", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [{ id: "c1", age: 3, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
        },
      };
      const vtPyRow = requireFirstStateReturn(calculateReturn({
        ...vtBase,
        partYearStates: [{ state: "VT", residency: "part_year", apportionmentRatio: 0.6 }],
      }));
      const vtNrRow = requireFirstStateReturn(calculateReturn({
        ...vtBase,
        partYearStates: [{ state: "VT", residency: "nonresident", apportionmentRatio: 0.6 }],
      }));
      assert.ok(vtNrRow.totalTaxCents > vtPyRow.totalTaxCents, `VT NR suppresses CTC vs PY ${taxYear}/${mode}`);
      checks++;

      if (taxYear >= 2024) {
        const wvBase: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: "WV",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WV", box1WagesCents: 7_500_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
          dependentCareExpensesCents: 300_000,
          dependentCareQualifyingPersons: 1,
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [{ id: "c1", age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
          },
        };
        const wvRes = calculateReturn(wvBase);
        const cdccLine = wvRes.state.lines.find((l) => l.line === "9")?.amountCents ?? 0;
        assert.ok(cdccLine > 0, `expected positive WV CDCC ${taxYear}/${mode}`);
        const wvNrRow = requireFirstStateReturn(calculateReturn({
          ...wvBase,
          partYearStates: [{ state: "WV", residency: "nonresident", apportionmentRatio: 0.5 }],
        }));
        const taxBeforeCdcc = wvRes.state.totalTaxCents + cdccLine;
        const expectedWvNrTax = bigRational(taxBeforeCdcc, 1n, 2n, mode);
        assert.equal(wvNrRow.totalTaxCents, expectedWvNrTax, `WV nonresident excludes CDCC ${taxYear}/${mode}`);
        checks++;
      }

      const iaBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "IA",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "IA", box1WagesCents: 8_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      };
      const iaLossRow = requireFirstStateReturn(calculateReturn({
        ...iaBase,
        partYearStates: [{ state: "IA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
      }));
      assert.equal(iaLossRow.apportionmentRatio, 1, `IA out-of-state loss ratio ${taxYear}/${mode}`);
      assert.ok(iaLossRow.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"), `IA loss warning ${taxYear}/${mode}`);
      checks++;
    }
  }

  for (const mode of modes) {
    const ndBase: TaxReturnInputDraft = {
      taxYear: 2022,
      filingStatus: "single",
      state: "ND",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "ND", box1WagesCents: 9_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
    };
    const ndRes = calculateReturn(ndBase);
    const relief = ndRes.state.lines.find((l) => l.line === "20")?.amountCents ?? 0;
    assert.equal(relief, 35_000, `ND 2022 resident relief credit ${mode}`);
    for (const residency of ["part_year", "nonresident"] as const) {
      const ndRow = requireFirstStateReturn(calculateReturn({
        ...ndBase,
        partYearStates: [{ state: "ND", residency, apportionmentRatio: 1 }],
      }));
      assert.equal(ndRow.totalTaxCents, ndRes.state.totalTaxCents + relief, `ND 2022 ${residency} suppresses relief credit ${mode}`);
      checks++;
    }

    const laEitcW2 = {
      id: "w",
      owner: "primary" as const,
      employer: "Co",
      state: "LA",
      box1WagesCents: 2_000_000,
      box2FedWithheldCents: 0,
      box17StateWithheldCents: 0,
    };
    const laEitcBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "LA",
      roundingMode: mode,
      w2s: [laEitcW2],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ id: "c1", age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
    };
    const laNrRow = requireFirstStateReturn(calculateReturn({
      ...laEitcBase,
      partYearStates: [{ state: "LA", residency: "nonresident", apportionmentRatio: 0.5 }],
    }));
    const laPyRow = requireFirstStateReturn(calculateReturn({
      ...laEitcBase,
      partYearStates: [{ state: "LA", residency: "part_year", apportionmentRatio: 0.5 }],
    }));
    assert.equal(laNrRow.refundableCreditsCents ?? 0, 0, `LA nonresident EITC blocked ${mode}`);
    assert.ok((laPyRow.refundableCreditsCents ?? 0) > 0, `LA part-year EITC allowed ${mode}`);
    checks += 2;

    const miEitcBase: TaxReturnInputDraft = { ...laEitcBase, state: "MI", w2s: [{ ...laEitcW2, state: "MI" }] };
    const miNrRow = requireFirstStateReturn(calculateReturn({
      ...miEitcBase,
      partYearStates: [{ state: "MI", residency: "nonresident", apportionmentRatio: 0.5 }],
    }));
    const miPartYear = { state: "MI", residency: "part_year", apportionmentRatio: 0.5 } as const;
    const miPyRow = requireFirstStateReturn(calculateReturn({ ...miEitcBase, partYearStates: [miPartYear] }));
    const creditCents = (row: typeof miNrRow, line: string) => row.lines.find((l) => l.line === line)?.amountCents;
    assert.equal(creditCents(miNrRow, "28b"), creditCents(miPyRow, "28b"), `MI taxable nonresident gets the full EITC ${mode}`);
    assert.ok((miPyRow.refundableCreditsCents ?? 0) > 0, `MI part-year EITC allowed ${mode}`);
    checks += 2;

    const njCdccBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NJ",
      roundingMode: mode,
      w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NJ", box1WagesCents: 4_500_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ id: "c1", age: 7, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    };
    const njNrRow = requireFirstStateReturn(calculateReturn({
      ...njCdccBase,
      partYearStates: [{ state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 }],
    }));
    const njPyRow = requireFirstStateReturn(calculateReturn({
      ...njCdccBase,
      partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
    }));
    assert.equal(njNrRow.refundableCreditsCents ?? 0, 0, `NJ nonresident CDCC blocked ${mode}`);
    assert.ok((njPyRow.refundableCreditsCents ?? 0) > 0, `NJ part-year CDCC preserved ${mode}`);
    checks += 2;

    const paCreditsBase: TaxReturnInputDraft = {
      ...laEitcBase,
      state: "PA",
      w2s: [{ ...laEitcW2, state: "PA", box1WagesCents: 2_600_000 }],
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    };
    const paNrRow = requireFirstStateReturn(calculateReturn({
      ...paCreditsBase,
      partYearStates: [{ state: "PA", residency: "nonresident", apportionmentRatio: 0.5 }],
    }));
    const paPyRow = requireFirstStateReturn(calculateReturn({
      ...paCreditsBase,
      partYearStates: [{ state: "PA", residency: "part_year", apportionmentRatio: 0.5 }],
    }));
    assert.equal(creditCents(paNrRow, "DC"), undefined, `PA nonresident CDCC excluded ${mode}`);
    assert.equal(creditCents(paNrRow, "WPTC"), creditCents(paPyRow, "WPTC"), `PA taxable nonresident gets the WPTC ${mode}`);
    assert.ok((paPyRow.refundableCreditsCents ?? 0) > 0, `PA part-year CDCC/WPTC applied ${mode}`);
    checks += 2;
  }

  return checks;
}

export function verifyPlainsMountainApportionmentOracles(): number {
  let checks = 0;
  const perState = TAX_YEARS.length * ORACLE_FILING_STATUSES.length * 2;
  for (const [i, state] of PLAINS_MOUNTAIN_STATES.entries()) {
    checks += verifyPlainsMountainApportionmentOracleState(state, i * perState);
  }
  return checks + verifyPlainsMountainStateSpecificRules();
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyPlainsMountainApportionmentOracles();
  console.log(`Checked ${checks} plains and mountain statutory apportionment oracle cases`);
  console.log("RESULT ok");
}
