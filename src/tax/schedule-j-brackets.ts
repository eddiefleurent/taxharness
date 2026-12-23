import type { TaxBracket } from "./core/params.js";
import type { FilingStatus } from "./core/schemas.js";

export type HistoricalScheduleJYear = 2019 | 2020 | 2021;

export interface ScheduleJBracketPair {
  ordinaryBrackets: TaxBracket[];
  ltcgBrackets: TaxBracket[];
}

const d = (dollars: number): number => dollars * 100;
const RATES = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37] as const;

const ordinaryBrackets = (edgesDollars: readonly number[]): TaxBracket[] =>
  RATES.map((rate, i) => {
    const edge = edgesDollars[i];
    return { upToCents: edge === undefined ? Number.POSITIVE_INFINITY : d(edge), rate };
  });

const ltcgBrackets = (zeroTop: number, fifteenTop: number): TaxBracket[] => [
  { upToCents: d(zeroTop), rate: 0.0 },
  { upToCents: d(fifteenTop), rate: 0.15 },
  { upToCents: Number.POSITIVE_INFINITY, rate: 0.2 },
];

const pair = (ordinaryEdgesDollars: readonly number[], [zeroTop, fifteenTop]: readonly [number, number]): ScheduleJBracketPair => ({
  ordinaryBrackets: ordinaryBrackets(ordinaryEdgesDollars),
  ltcgBrackets: ltcgBrackets(zeroTop, fifteenTop),
});

export const SCHEDULE_J_HISTORICAL_BRACKETS: Record<HistoricalScheduleJYear, Record<FilingStatus, ScheduleJBracketPair>> = {
  2019: {
    mfj: pair([19_400, 78_950, 168_400, 321_450, 408_200, 612_350], [78_750, 488_850]),
    single: pair([9_700, 39_475, 84_200, 160_725, 204_100, 510_300], [39_375, 434_550]),
    hoh: pair([13_850, 52_850, 84_200, 160_700, 204_100, 510_300], [52_750, 461_700]),
    mfs: pair([9_700, 39_475, 84_200, 160_725, 204_100, 306_175], [39_375, 244_425]),
  },
  2020: {
    mfj: pair([19_750, 80_250, 171_050, 326_600, 414_700, 622_050], [80_000, 496_600]),
    single: pair([9_875, 40_125, 85_525, 163_300, 207_350, 518_400], [40_000, 441_450]),
    hoh: pair([14_100, 53_700, 85_500, 163_300, 207_350, 518_400], [53_600, 469_050]),
    mfs: pair([9_875, 40_125, 85_525, 163_300, 207_350, 311_025], [40_000, 248_300]),
  },
  2021: {
    mfj: pair([19_900, 81_050, 172_750, 329_850, 418_850, 628_300], [80_800, 501_600]),
    single: pair([9_950, 40_525, 86_375, 164_925, 209_425, 523_600], [40_400, 445_850]),
    hoh: pair([14_200, 54_200, 86_350, 164_900, 209_400, 523_600], [54_100, 473_750]),
    mfs: pair([9_950, 40_525, 86_375, 164_925, 209_425, 314_150], [40_400, 250_800]),
  },
};
