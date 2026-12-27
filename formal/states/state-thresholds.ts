import { readFileSync } from "node:fs";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { MT_PARAMS } from "../../src/tax/states/jurisdictions/mt.js";
import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";
import type { FilingStateCode, StateReturnResult } from "../../src/tax/states/types.js";
export interface StateCase {
  state: FilingStateCode;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
}

interface Cliff {
  basis: "agi" | "taxable";
  threshold: number;
  expectedIncrease: number | ((previous: StateReturnResult) => number);
  tolerance: number;
  authority: string;
}

const sequence = (start: number, step: number, count: number) =>
  Array.from({ length: count }, (_, index) => start + step * index);

const sources = {
  AL: "Alabama Form 40 standard deduction chart: https://www.revenue.alabama.gov/wp-content/uploads/2026/01/25f40bk.pdf",
  AR22: "Arkansas 2022 indexed brackets & AR1000TC: https://www.dfa.arkansas.gov/wp-content/uploads/TaxBrackets_2022.pdf",
  AR23: "Arkansas 2023 indexed brackets & AR1000TC: https://www.dfa.arkansas.gov/wp-content/uploads/TaxBrackets_2023.pdf",
  AR24: "Arkansas 2024 regular tax table: https://www.dfa.arkansas.gov/wp-content/uploads/2024_AR1000F_and_AR1000NR_Instructions.pdf#page=34",
  AR25: "Arkansas 2025 Regular Income Tax Table ($100 rows, x01 from $75,001): https://www.dfa.arkansas.gov/wp-content/uploads/2025_AR1000F_and_AR1000NR_Instructions.pdf",
  AR26: "Arkansas 2026 AR1000ES special adjustment table: https://www.dfa.arkansas.gov/wp-content/uploads/2026_Final_AR1000ES_2.pdf#page=3",
  CA: "California Form 540 exemption credit worksheet: https://www.ftb.ca.gov/forms/2025/2025-540-booklet.html",
  CT: "Conn. Gen. Stat. §§ 12-700, 12-702, 12-703: https://cga.ct.gov/current/PUB/chap_229.htm",
  GA: "O.C.G.A. § 48-7-20 (Georgia Low-Income Credit): https://dor.georgia.gov/it-511-individual-income-tax-instruction-booklet",
  HI: "Hawaii Rev. Stat. § 235-55.85 (Refundable Food/Excise Tax Credit): https://tax.hawaii.gov/forms/",
  IL: "35 ILCS 5/204(g): https://my.ilga.gov/legislation/ilcs/fulltext?DocName=003500050K204",
  MD: "Md. Code, Tax–General § 10-211: https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gtg&section=10-211",
  MDGain: "Maryland Technical Bulletin 58: https://www.marylandcomptroller.gov/legal-library/tb-58-dec-29-2025.html",
  ME: "36 M.R.S. § 5213-A (Maine Sales Tax Fairness Credit): https://www.maine.gov/revenue/taxes/income-estate-tax/individual-income-tax",
  MN: "Minnesota Form M1 Instructions Tax Table (< $100,000): https://www.revenue.state.mn.us/minnesota-income-tax-rates-and-brackets",
  MO: "Missouri MO-1040 Tax Chart: https://dor.mo.gov/faq/taxation/individual/general.html",
  MO22: "Missouri 2022 MO-1040 Tax Chart: https://dor.mo.gov/forms/MO-1040%20Instructions_2022.pdf#page=26",
  MOLine13: "Missouri MO-1040 Line 13 Federal Income Tax Deduction Chart: https://dor.mo.gov/forms/MO-1040%20Instructions_2024.pdf#page=10",
  NJ: "New Jersey Division of Taxation filing minimums: https://www.nj.gov/treasury/taxation/git_over.shtml",
  NM: "NMSA 1978 § 7-2-14 (New Mexico Low-Income Comprehensive Tax Rebate): https://www.tax.newmexico.gov/individuals/personal-income-tax/",
  NY: "N.Y. Tax Law § 601(d-1) and Form IT-201 Worksheet 1–16: https://www.tax.ny.gov/forms/html-instructions/2025/it/it201i-2025.htm",
  OH: "Ohio Rev. Code §§ 5747.02, 5747.025: https://tax.ohio.gov/individual/file-now/annual-tax-rates",
  OK: "68 O.S. § 5011 (Oklahoma Sales Tax Relief Credit): https://oklahoma.gov/tax/individuals/income-tax.html",
  OR: "Oregon Form OR-40 instructions, Table 4 and line 25: https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_2025.pdf",
  ORTable: "Oregon Form OR-40 tax tables and rate charts (2026: withholding formulas 150-206-436 and OR-ESTIMATE charts): https://www.oregon.gov/dor/forms/FormsPubs/withholding-tax-formulas_206-436_2026.pdf",
  RI: "Rhode Island Form RI-1040 deduction and exemption worksheets: https://tax.ri.gov/sites/g/files/xkgbur541/files/2025-10/2025%20Tax%20Rate%20and%20Worksheets_d.pdf",
  SC: "South Carolina 2026 income-adjusted deduction worksheet: https://dor.sc.gov/sites/dor/files/policies/IL26-20.pdf",
  SCTable: "South Carolina SC1040TT, with 2026 bands projected: https://www.dor.sc.gov/find-a-form?search_api_fulltext=sc1040tt",
  CATable: "California Form 540 Tax Table (taxable income $100,000 or less): https://www.ftb.ca.gov/forms/2024/2024-540-booklet.pdf",
  NYTable: "New York State Tax Table for Form IT-201 (taxable income less than $65,000): https://www.tax.ny.gov/pit/file/tax-tables/it201i-2024.htm",
  NJTable: "New Jersey Tax Table for Form NJ-1040 (taxable income less than $100,000): https://www.nj.gov/treasury/taxation/pdf/other_forms/tgi-ee/2024/1040i.pdf",
  MDTable: "Maryland Tax Table in the Form 502 Resident Booklet (taxable income less than $100,000): https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/instructions/2024/Resident-Booklet.pdf",
  RITable: "Rhode Island Tax Table (taxable income less than $100,000): https://tax.ri.gov/sites/g/files/xkgbur541/files/2024-10/2024%20RI%20Tax%20Tables_Complete_d.pdf",
  VT: "32 V.S.A. § 5822(a)(6): https://legislature.vermont.gov/statutes/section/32/151/05822",
  VA: "Va. Code § 58.1-321 and Virginia Form 760 Tax Table: https://www.tax.virginia.gov/forms",
} as const;

const scSchedules = {
  2022: [3_200, 16_040, 650, 658],
  2023: [3_330, 16_680, 640, 670],
  2024: [3_460, 17_330, 620, 659],
  2025: [3_560, 17_830, 600, 642],
  2026: [0, 30_000, 521, 966],
} as const;

function scBand(taxableCents: number): number {
  if (taxableCents >= 10_000_000) return 10_000_000;
  const width = taxableCents < 700_000 ? 5_000 : 10_000;
  return taxableCents - taxableCents % width;
}

export function scPublishedTaxCents(taxYear: TaxYear, taxableCents: number): number {
  const [zero, top, rate, subtraction] = scSchedules[taxYear];
  const band = scBand(taxableCents);
  if (band === 10_000_000) return Math.floor((taxableCents * rate + 5_000) / 10_000) - subtraction * 100;
  const dollars = band / 100 + (band < 700_000 ? 25 : 50);
  const taxTenThousandths = dollars > top
    ? dollars * rate - subtraction * 10_000
    : Math.max(0, dollars - zero) * (taxYear === 2026 ? 199 : 300);
  const dollarsRoundedDown = Math.floor(taxTenThousandths / 10_000);
  const roundingOffset = taxYear === 2024 && dollarsRoundedDown % 2 === 0 ? 4_999 : 5_000;
  return Math.floor((taxTenThousandths + roundingOffset) / 10_000) * 100;
}

export function ar2025PublishedTaxCents(taxableCents: number): number {
  const dollars = Math.floor(taxableCents / 100);
  if (taxableCents <= 0) return 0;
  if (dollars > 100_000) return 380_900 + Math.floor(((taxableCents - 10_000_000) * 39 + 500) / 1_000);
  const rowStart = dollars < 75_001 ? dollars - (dollars % 100) : dollars - ((dollars - 1) % 100);
  const midpoint = rowStart + 50;
  const lowerMills = [[5_599, 0], [11_199, 20], [15_999, 30], [26_399, 34], [Infinity, 39]].reduce(
    (state, [top = 0, perMille = 0]) => ({
      floor: top,
      mills: state.mills + Math.max(0, Math.min(midpoint, top) - state.floor) * perMille,
    }),
    { floor: 0, mills: 0 },
  ).mills;
  const adjustmentBands = Math.ceil((midpoint - 94_700) / 100);
  const upperMills = midpoint * 39 - 89_300 - Math.max(0, 310 - (adjustmentBands - 1) * 10) * 1_000;
  const mills = midpoint > 94_700 ? Math.min(upperMills, 3_809_000) : Math.min(lowerMills, 94_700 * 39 - 89_300 - 310_000);
  return Math.floor((mills + 500) / 1_000) * 100;
}

const orSingleEdges: Record<TaxYear, readonly number[]> = {
  2022: [375_000, 945_000, 12_500_000],
  2023: [405_000, 1_020_000, 12_500_000],
  2024: [430_000, 1_075_000, 12_500_000],
  2025: [440_000, 1_110_000, 12_500_000],
  2026: [455_000, 1_140_000, 12_500_000],
};
const orRates = [47_500, 67_500, 87_500, 99_000] as const;

export function orBandMidpointCents(taxableCents: number): number {
  if (taxableCents < 2_000) return 0;
  if (taxableCents < 5_000) return 3_500;
  if (taxableCents < 10_000) return 7_500;
  if (taxableCents >= 5_000_000) return taxableCents;
  return Math.floor(taxableCents / 10_000) * 10_000 + 5_000;
}

export function orPublishedTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  const income = orBandMidpointCents(Math.max(0, taxableCents));
  if (income === 0) return 0;
  const joint = filingStatus === "mfj" || filingStatus === "hoh";
  const edges = orSingleEdges[taxYear].map((edge) => joint ? edge * 2 : edge);
  let lower = 0n;
  let total = 0n;
  for (const [index, rate] of orRates.entries()) {
    const edge = edges[index];
    const upper = edge !== undefined ? BigInt(Math.min(income, edge)) : BigInt(income);
    const slice = upper - lower;
    if (slice > 0n) total += ((slice * BigInt(rate) + 50_000_000n) / 100_000_000n) * 100n;
    lower = upper;
    if (upper === BigInt(income)) break;
  }
  return Number(total);
}

function progressiveMillionths(taxableCents: number, boundsCents: readonly number[], rates: readonly number[]): number {
  let lowerCents = 0;
  let sum = 0;
  for (const [index, rate] of rates.entries()) {
    const upperCents = boundsCents[index] ?? Number.POSITIVE_INFINITY;
    const topCents = Math.min(taxableCents, upperCents);
    if (topCents > lowerCents) sum += (topCents - lowerCents) * rate;
    if (taxableCents <= upperCents) break;
    lowerCents = upperCents;
  }
  return sum;
}

function wholeDollarTax(millionths: number): number {
  return Math.floor((millionths + 50_000_000) / 100_000_000) * 100;
}

function centsTax(millionths: number): number {
  return Math.floor((millionths + 500_000) / 1_000_000);
}

function fiftyBandMidpointCents(taxableCents: number): number {
  return taxableCents - (taxableCents % 5_000) + 2_500;
}

const CA_PUBLISHED_RATES = [10_000, 20_000, 40_000, 60_000, 80_000, 93_000, 103_000, 113_000, 123_000];
const CA_PUBLISHED_SCHEDULE: Record<FilingStatus, "single" | "mfj" | "hoh"> = {
  single: "single", mfs: "single", mfj: "mfj", hoh: "hoh",
};
const CA_PUBLISHED_BOUNDS: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: {
    single: [1_009_900, 2_394_200, 3_778_800, 5_245_500, 6_629_500, 33_863_900, 40_636_400, 67_727_500],
    mfj: [2_019_800, 4_788_400, 7_557_600, 10_491_000, 13_259_000, 67_727_800, 81_272_800, 135_455_000],
    hoh: [2_021_200, 4_788_700, 6_173_000, 7_639_700, 9_024_000, 46_054_700, 55_265_800, 92_109_500],
  },
  2023: {
    single: [1_041_200, 2_468_400, 3_895_900, 5_408_100, 6_835_000, 34_913_700, 41_896_100, 69_827_100],
    mfj: [2_082_400, 4_936_800, 7_791_800, 10_816_200, 13_670_000, 69_827_400, 83_792_200, 139_654_200],
    hoh: [2_083_900, 4_937_100, 6_364_400, 7_876_500, 9_303_700, 47_482_400, 56_979_000, 94_964_900],
  },
  2024: {
    single: [1_075_600, 2_549_900, 4_024_500, 5_586_600, 7_060_600, 36_065_900, 43_278_700, 72_131_400],
    mfj: [2_151_200, 5_099_800, 8_049_000, 11_173_200, 14_121_200, 72_131_800, 86_557_400, 144_262_800],
    hoh: [2_152_700, 5_100_000, 6_574_400, 8_136_400, 9_610_700, 49_049_300, 58_859_300, 98_098_700],
  },
  2025: {
    single: [1_107_900, 2_626_400, 4_145_200, 5_754_200, 7_272_400, 37_147_900, 44_577_100, 74_295_300],
    mfj: [2_215_800, 5_252_800, 8_290_400, 11_508_400, 14_544_800, 74_295_800, 89_154_200, 148_590_600],
    hoh: [2_217_300, 5_253_000, 6_771_600, 8_380_500, 9_899_000, 50_520_800, 60_625_100, 101_041_700],
  },
  2026: {
    single: [1_145_600, 2_715_700, 4_286_100, 5_949_800, 7_519_700, 38_410_900, 46_092_700, 76_821_300],
    mfj: [2_291_200, 5_431_400, 8_572_200, 11_899_600, 15_039_400, 76_821_800, 92_185_400, 153_642_600],
    hoh: [2_292_700, 5_431_600, 7_001_800, 8_665_400, 10_235_600, 52_238_500, 62_686_400, 104_477_100],
  },
};

export function caBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents > 10_000_000) return taxableCents;
  if (taxableCents < 5_100) return 0;
  if (taxableCents >= 9_995_100) return 9_995_100;
  return 5_100 + (taxableCents - 5_100) - ((taxableCents - 5_100) % 10_000);
}

function caMidpointCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents > 10_000_000) return taxableCents;
  if (taxableCents < 5_100) return 2_500;
  if (taxableCents >= 9_995_100) return 9_997_500;
  return caBandStartCents(taxableCents) + 4_900;
}

export function caPublishedTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  const bounds = CA_PUBLISHED_BOUNDS[taxYear][CA_PUBLISHED_SCHEDULE[filingStatus]];
  const millionths = progressiveMillionths(caMidpointCents(taxableCents), bounds, CA_PUBLISHED_RATES);
  return taxableCents <= 10_000_000 ? wholeDollarTax(millionths) : centsTax(millionths);
}

const NY_PUBLISHED_SCHEDULE: Record<FilingStatus, "single" | "mfj" | "hoh"> = {
  single: "single", mfs: "single", mfj: "mfj", hoh: "hoh",
};
const NY_PUBLISHED_BOUNDS: Record<"single" | "mfj" | "hoh", readonly number[]> = {
  single: [850_000, 1_170_000, 1_390_000, 8_065_000, 21_540_000, 107_755_000, 500_000_000, 2_500_000_000],
  mfj: [1_715_000, 2_360_000, 2_790_000, 16_155_000, 32_320_000, 215_535_000, 500_000_000, 2_500_000_000],
  hoh: [1_280_000, 1_765_000, 2_090_000, 10_765_000, 26_930_000, 161_645_000, 500_000_000, 2_500_000_000],
};
const NY_PUBLISHED_RATES: Record<TaxYear, readonly number[]> = {
  2022: [40_000, 45_000, 52_500, 58_500, 62_500, 68_500, 96_500, 103_000, 109_000],
  2023: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2024: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2025: [40_000, 45_000, 52_500, 55_000, 60_000, 68_500, 96_500, 103_000, 109_000],
  2026: [39_000, 44_000, 51_500, 54_000, 59_000, 68_500, 96_500, 103_000, 109_000],
};
const NY_PUBLISHED_BASES: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2023: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2024: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2025: { single: [0, 34_000, 48_400, 60_000], mfj: [0, 68_600, 97_625, 120_200], hoh: [0, 51_200, 73_000, 90_100] },
  2026: { single: [0, 33_200, 47_200, 58_600], mfj: [0, 66_900, 95_265, 117_400], hoh: [0, 49_900, 71_300, 88_000] },
};

export function nyBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents >= 6_500_000) return taxableCents;
  if (taxableCents < 1_300) return 0;
  if (taxableCents < 2_500) return 1_300;
  if (taxableCents < 5_000) return 2_500;
  return taxableCents - (taxableCents % 5_000);
}

function nyMidpointCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents < 1_300) return 650;
  if (taxableCents < 2_500) return 1_900;
  if (taxableCents < 5_000) return 3_750;
  return fiftyBandMidpointCents(taxableCents);
}

export function nyPublishedTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  const schedule = NY_PUBLISHED_SCHEDULE[filingStatus];
  const bounds = NY_PUBLISHED_BOUNDS[schedule];
  const rates = NY_PUBLISHED_RATES[taxYear];
  if (taxableCents >= 6_500_000) return centsTax(progressiveMillionths(taxableCents, bounds, rates));
  const midpointCents = nyMidpointCents(taxableCents);
  const lowersCents = [0, ...bounds.slice(0, 3)];
  let segment = 0;
  for (const [index, lowerCents] of lowersCents.entries()) {
    if (midpointCents >= lowerCents) segment = index;
  }
  const baseCents = NY_PUBLISHED_BASES[taxYear][schedule][segment];
  const lowerCents = lowersCents[segment];
  const rate = rates[segment];
  if (baseCents === undefined || lowerCents === undefined || rate === undefined) {
    throw new Error(`Missing NY published tax segment ${segment}`);
  }
  const millionths = baseCents * 1_000_000 + (midpointCents - lowerCents) * rate;
  return wholeDollarTax(millionths);
}

const NJ_PUBLISHED: Record<"single" | "joint", { bounds: readonly number[]; rates: readonly number[] }> = {
  single: {
    bounds: [2_000_000, 3_500_000, 4_000_000, 7_500_000, 50_000_000, 100_000_000],
    rates: [14_000, 17_500, 35_000, 55_250, 63_700, 89_700, 107_500],
  },
  joint: {
    bounds: [2_000_000, 5_000_000, 7_000_000, 8_000_000, 15_000_000, 50_000_000, 100_000_000],
    rates: [14_000, 17_500, 24_500, 35_000, 55_250, 63_700, 89_700, 107_500],
  },
};
const NJ_PUBLISHED_SCHEDULE: Record<FilingStatus, "single" | "joint"> = {
  single: "single", mfs: "single", mfj: "joint", hoh: "joint",
};

export function njBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents >= 10_000_000) return taxableCents;
  return taxableCents - (taxableCents % 5_000);
}

export function njPublishedTaxCents(_taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  const { bounds, rates } = NJ_PUBLISHED[NJ_PUBLISHED_SCHEDULE[filingStatus]];
  if (taxableCents >= 10_000_000) return centsTax(progressiveMillionths(taxableCents, bounds, rates));
  if (taxableCents <= 0) return 0;
  return wholeDollarTax(progressiveMillionths(fiftyBandMidpointCents(taxableCents), bounds, rates));
}

export function mdBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents >= 10_000_000) return taxableCents;
  if (taxableCents < 5_000) return 0;
  if (taxableCents < 7_500) return 5_000;
  if (taxableCents < 10_000) return 7_500;
  return taxableCents - (taxableCents % 5_000);
}

function mdMidpointCents(taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents < 5_000) return 0;
  if (taxableCents < 7_500) return 6_250;
  if (taxableCents < 10_000) return 8_750;
  return fiftyBandMidpointCents(taxableCents);
}

const MD_PUBLISHED_BOUNDS = [100_000, 200_000, 300_000];
const MD_PUBLISHED_RATES = [20_000, 30_000, 40_000, 47_500];

export function mdPublishedTaxCents(_taxYear: TaxYear, _filingStatus: FilingStatus, taxableCents: number): number {
  if (taxableCents >= 10_000_000) return centsTax(progressiveMillionths(taxableCents, MD_PUBLISHED_BOUNDS, MD_PUBLISHED_RATES));
  if (taxableCents <= 0) return 0;
  return wholeDollarTax(progressiveMillionths(mdMidpointCents(taxableCents), MD_PUBLISHED_BOUNDS, MD_PUBLISHED_RATES));
}

const RI_PUBLISHED_TOPS: Record<TaxYear, readonly number[]> = {
  2022: [6_820_000, 15_505_000],
  2023: [7_345_000, 16_695_000],
  2024: [7_745_000, 17_605_000],
  2025: [7_990_000, 18_165_000],
  2026: [8_205_000, 18_645_000],
};
const RI_PUBLISHED_RATES = [37_500, 47_500, 59_900];

const CT_PUBLISHED_TOPS: Record<FilingStatus, readonly number[]> = {
  single: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  mfs: [1_000_000, 5_000_000, 10_000_000, 20_000_000, 25_000_000, 50_000_000],
  hoh: [1_600_000, 8_000_000, 16_000_000, 32_000_000, 40_000_000, 80_000_000],
  mfj: [2_000_000, 10_000_000, 20_000_000, 40_000_000, 50_000_000, 100_000_000],
};

export function ctBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0) return -1;
  if (taxableCents >= 10_200_000) return taxableCents;
  return taxableCents - (taxableCents % 5_000);
}

export function ctPublishedInitialTaxCents(taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  const bounds = CT_PUBLISHED_TOPS[filingStatus];
  const rates = taxYear >= 2024
    ? [20_000, 45_000, 55_000, 60_000, 65_000, 69_000, 69_900]
    : [30_000, 50_000, 55_000, 60_000, 65_000, 69_000, 69_900];
  if (taxableCents >= 10_200_000) return centsTax(progressiveMillionths(taxableCents, bounds, rates));
  return wholeDollarTax(progressiveMillionths(fiftyBandMidpointCents(taxableCents), bounds, rates));
}

export function riBandStartCents(taxableCents: number): number {
  if (taxableCents <= 0 || taxableCents >= 10_000_000) return taxableCents;
  return taxableCents - (taxableCents % 5_000);
}

export function riPublishedTaxCents(taxYear: TaxYear, _filingStatus: FilingStatus, taxableCents: number): number {
  const bounds = RI_PUBLISHED_TOPS[taxYear];
  if (taxableCents >= 10_000_000) return centsTax(progressiveMillionths(taxableCents, bounds, RI_PUBLISHED_RATES));
  if (taxableCents < 5_000) return 0;
  return wholeDollarTax(progressiveMillionths(fiftyBandMidpointCents(taxableCents), bounds, RI_PUBLISHED_RATES));
}

function vaRoundHalfUpDiv(num: number, den: number): number {
  return Math.floor((2 * num + den) / (2 * den));
}

function vaZoneDBoundDollars(k: number): number {
  if (k === 2_338) return 98_321;
  if (k === 2_339) return 98_356;
  return 17_000 + vaRoundHalfUpDiv(800 * k, 23);
}

export function vaPublishedTaxCents(_taxYear: TaxYear, _filingStatus: FilingStatus, taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  const dollars = Math.floor(taxableCents / 100);
  if (dollars >= 98_356) {
    return centsTax(progressiveMillionths(taxableCents, [300_000, 500_000, 1_700_000], [20_000, 30_000, 50_000, 57_500]));
  }
  let taxDollars: number;
  if (dollars < 3_025) {
    taxDollars = dollars < 25 ? 0 : Math.floor((dollars + 25) / 50);
  } else if (dollars < 4_983) {
    taxDollars = 61;
    for (let j = 0; j < 59; j++) {
      const bound = 3_000 + vaRoundHalfUpDiv((2 * j + 3) * 50, 3);
      if (dollars >= bound) taxDollars += 1;
      else break;
    }
  } else if (dollars < 5_017) {
    taxDollars = 120;
  } else if (dollars < 5_040) {
    taxDollars = 121;
  } else if (dollars < 17_000) {
    taxDollars = 121 + 2 * (1 + Math.floor((dollars - 5_040) / 40));
  } else {
    let k = Math.floor(((dollars - 17_000) * 23) / 800);
    while (vaZoneDBoundDollars(k + 1) <= dollars) k += 1;
    while (vaZoneDBoundDollars(k) > dollars) k -= 1;
    taxDollars = 721 + 2 * k;
  }
  return taxDollars * 100;
}

export function vaTaxTableBandTargetsCents(): readonly number[] {
  const targets: number[] = [];
  for (let dollars = 25; dollars < 3_025; dollars += 50) targets.push(dollars * 100);
  for (let j = 0; j < 59; j++) targets.push((3_000 + vaRoundHalfUpDiv((2 * j + 3) * 50, 3)) * 100);
  targets.push(3_025 * 100);
  targets.push(5_017 * 100);
  for (let dollars = 5_040; dollars < 17_000; dollars += 40) targets.push(dollars * 100);
  for (let k = 0; vaZoneDBoundDollars(k) < 98_356; k++) targets.push(vaZoneDBoundDollars(k) * 100);
  targets.push(98_356 * 100);
  return targets;
}

export function vaZeroTaxThresholdCents(filingStatus: FilingStatus): number {
  return (filingStatus === "mfj" ? 23_900 : 11_950) * 100;
}

const VA_FPL_PARAMS: Record<TaxYear, readonly [number, number]> = {
  2022: [13_590, 4_720],
  2023: [14_580, 5_140],
  2024: [15_060, 5_380],
  2025: [15_650, 5_500],
  2026: [15_960, 5_680],
};

export function vaExpectedZeroTaxStep(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  nextTaxableCents: number,
  nextVagiCents: number,
  exemptionCents: number,
): number {
  const gross = vaPublishedTaxCents(taxYear, filingStatus, nextTaxableCents);
  const exemptions = Math.max(1, Math.round(exemptionCents / 93_000));
  const [fplBase, fplStep] = VA_FPL_PARAMS[taxYear];
  const fplThresholdCents = (fplBase + fplStep * (exemptions - 1)) * 100;
  if (nextVagiCents > fplThresholdCents) return gross;
  return gross - Math.min(gross, 30_000 * exemptions);
}

type PublishedTableState = {
  bandStart: (taxableCents: number) => number;
  published: (taxYear: TaxYear, filingStatus: FilingStatus, taxableCents: number) => number;
  authority: string;
};

const PUBLISHED_TABLE_STATES: Partial<Record<Exclude<FilingStateCode, "none">, PublishedTableState>> = {
  CA: { bandStart: caBandStartCents, published: caPublishedTaxCents, authority: sources.CATable },
  NY: { bandStart: nyBandStartCents, published: nyPublishedTaxCents, authority: sources.NYTable },
  NJ: { bandStart: njBandStartCents, published: njPublishedTaxCents, authority: sources.NJTable },
  MD: { bandStart: mdBandStartCents, published: mdPublishedTaxCents, authority: sources.MDTable },
  RI: { bandStart: riBandStartCents, published: riPublishedTaxCents, authority: sources.RITable },
  VA: {
    bandStart: (taxableCents: number) => vaPublishedTaxCents(2025, "single", taxableCents),
    published: vaPublishedTaxCents,
    authority: sources.VA,
  },
};

export const arkansas2026AdjustmentBandTaxes = [
  3_136, 3_150, 3_163, 3_177, 3_191, 3_204, 3_218, 3_232, 3_245, 3_259,
  3_273, 3_287, 3_300, 3_314, 3_328, 3_341, 3_355, 3_369, 3_382, 3_396,
  3_410, 3_424, 3_437, 3_451, 3_465, 3_478, 3_492, 3_506, 3_519,
].map((tax, index) => ({ taxableCents: (94_750 + index * 100) * 100, publishedTaxCents: tax * 100 }));

const ctCreditBoundaries = {
  single: [18_800, 19_300, 19_800, 20_300, 20_800, 21_300, 21_800, 22_300, 25_000, 25_500, 26_000, 26_500, 31_300, 31_800, 32_300, 32_800, 33_300, 60_000, 60_500, 61_000, 61_500, 62_000, 62_500, 63_000, 63_500, 64_000, 64_500],
  mfj: [30_000, 30_500, 31_000, 31_500, 32_000, 32_500, 33_000, 33_500, 40_000, 40_500, 41_000, 41_500, 50_000, 50_500, 51_000, 51_500, 52_000, 96_000, 96_500, 97_000, 97_500, 98_000, 98_500, 99_000, 99_500, 100_000, 100_500],
  mfs: [15_000, 15_500, 16_000, 16_500, 17_000, 17_500, 18_000, 18_500, 20_000, 20_500, 21_000, 21_500, 25_000, 25_500, 26_000, 26_500, 27_000, 48_000, 48_500, 49_000, 49_500, 50_000, 50_500, 51_000, 51_500, 52_000, 52_500],
  hoh: [24_000, 24_500, 25_000, 25_500, 26_000, 26_500, 27_000, 27_500, 34_000, 34_500, 35_000, 35_500, 44_000, 44_500, 45_000, 45_500, 46_000, 74_000, 74_500, 75_000, 75_500, 76_000, 76_500, 77_000, 77_500, 78_000, 78_500],
};

function connecticutStep(
  taxYear: TaxYear, status: FilingStatus, threshold: number, previous: StateReturnResult,
): number {
  const [exemptionStart, exemptionBands, addStart, addWidth, addStep, recaptureFactor] = ({
    single: [30_000, 15, 56_500, 5_000, 25, 1],
    mfj: [48_000, 24, 100_500, 5_000, 50, 2],
    hoh: [38_000, 19, 78_500, 4_000, 40, 1.6],
    mfs: [24_000, 12, 50_250, 2_500, 25, 1],
  } as const)[status];
  const matches = (start: number, width: number, count: number) =>
    threshold >= start && threshold < start + width * count && (threshold - start) % width === 0;
  const exemptionDrop = matches(exemptionStart, 1_000, exemptionBands) ? 100_000 : 0;
  const isLate = taxYear >= 2024;
  const rateStep =
    ctPublishedInitialTaxCents(taxYear, status, previous.taxableIncomeCents + exemptionDrop + 1)
    - ctPublishedInitialTaxCents(taxYear, status, previous.taxableIncomeCents);
  const factor = recaptureFactor;
  const addBack = matches(addStart, addWidth, 10) ? (isLate ? addStep : addStep * 4 / 5) * 100 : 0;
  const recapture =
    (matches(200_000 * factor, 5_000 * factor, 30) ? (status === "hoh" ? 140 : 90 * factor) : 0) +
    (matches(500_000 * factor, 5_000 * factor, 9) ? 50 * factor : 0) +
    (isLate && matches(105_000 * factor, 5_000 * factor, 10) ? 25 * factor : 0);
  const creditBand = ctCreditBoundaries[status].findIndex((edge) => threshold < edge);
  const creditPercent = creditBand < 0 ? 0 : creditBand < 13 ? 75 - creditBand * 5 : 27 - creditBand;
  const line8 = previous.lines.find(({ line }) => line === "8");
  if (line8 === undefined) throw new Error("Missing CT line 8");
  const beforeCredit = previous.totalTaxCents + line8.amountCents;
  const nextTax = beforeCredit + rateStep + addBack + recapture * 100;
  return nextTax - Math.round(nextTax * creditPercent / 100) - previous.totalTaxCents;
}

export function statutoryCliffs({ state, taxYear, filingStatus }: StateCase, gain: number): Cliff[] {
  const joint = filingStatus === "mfj";
  const larger = joint || filingStatus === "hoh";
  const cliffs: Cliff[] = [];
  function add(
    source: keyof typeof sources, amounts: readonly number[], expectedIncrease: Cliff["expectedIncrease"],
    basis: Cliff["basis"] = "agi", offset = 1, tolerance = 1,
  ) {
    for (const threshold of amounts) cliffs.push({
      basis, threshold: threshold * 100 + offset, expectedIncrease, tolerance, authority: sources[source],
    });
  }
  switch (state) {
    case "AL": {
      const separate = filingStatus === "mfs";
      const thresholds = sequence(separate ? 13_000 : 26_000, separate ? 250 : 500, 20);
      const deductionDrop = { single: 25, mfj: 175, hoh: 135, mfs: 88 }[filingStatus];
      thresholds.forEach((threshold, index) => {
        const drop = separate && index === 19 ? 78 : deductionDrop;
        add("AL", [threshold], (previous) => {
          const dedLine = previous.lines.find(({ line }) => line === "3");
          if (dedLine?.label === "Alabama Schedule A itemized deductions") return 0;
          const fica = Math.round(threshold * 7.65);
          const actualDrop = Math.max(0, (dedLine?.amountCents ?? 0) - Math.max((dedLine?.amountCents ?? 0) - drop * 100, fica));
          return Math.round((actualDrop * 5) / 100);
        }, "agi", 0, 2);
      });
      break;
    }
    case "AR": {
      const [start, count, wide] = ({
        2022: [87_000, 49, [87_500, 91_000]], 2023: [89_600, 46, [90_100, 91_000, 93_700]],
        2024: [92_300, 32, [94_400]], 2025: [94_700, 31, []], 2026: [94_700, 30, []],
      } as const)[taxYear];
      const source = ({ 2022: "AR22", 2023: "AR23", 2024: "AR24", 2025: "AR25", 2026: "AR26" } as const)[taxYear];
      const entryIncrease = { 2022: 105, 2023: 1_365, 2024: 1_246, 2025: 2_500, 2026: 0 }[taxYear];
      const publishedTable = taxYear === 2025;
      const tableOffset = publishedTable ? 100 : 1;
      const tableTolerance = publishedTable ? 100 : 1;
      add(source, [start], entryIncrease, "taxable", tableOffset, tableTolerance);
      const wideEdges = new Set<number>(wide);
      const interior = sequence(start + 100, 100, count - 1).filter((threshold) => !wideEdges.has(threshold));
      add(source, interior, publishedTable ? 1_400 : 1_000, "taxable", tableOffset, tableTolerance);
      add(source, wide, 0, "taxable");
      const arAdditionalFull = { 2022: 24_300, 2023: 25_000, 2024: 25_800, 2025: 26_500, 2026: 26_500 }[taxYear];
      add(source, sequence(arAdditionalFull, 100, 12), joint ? 1_000 : 500, "taxable");
      break;
    }
    case "CA": {
      const indexed = ({
        2022: [229_908, 459_821, 344_867, 140], 2023: [237_035, 474_075, 355_558, 144],
        2024: [244_857, 489_719, 367_291, 149], 2025: [252_203, 504_411, 378_310, 153],
        2026: [260_778, 521_561, 391_173, 158],
      } as const)[taxYear];
      const start = indexed[joint ? 1 : filingStatus === "hoh" ? 2 : 0];
      const creditDollars = indexed[3];
      const thresholds = sequence(start, filingStatus === "mfs" ? 1_250 : 2_500, Math.ceil(creditDollars / 6));
      thresholds.forEach((threshold, index) => {
        const lostCredit = Math.min(6, creditDollars - index * 6) * (joint ? 200 : 100);
        add("CA", [threshold], lostCredit, "agi", 1, 2);
      });
      if (taxYear !== 2026 && filingStatus !== "mfs") {
        add("CA", [{ 2022: 30_000, 2023: 30_950, 2024: 31_950, 2025: 32_900 }[taxYear]], (previous) => ((previous.refundableCreditsCents ?? 0) > 0 ? 0 : 100), "agi", 1, 2);
      }
      break;
    }
    case "CT": {
      const [start, count, addStart, addStep] = ({
        single: [30_000, 15, 56_500, 5_000], mfj: [48_000, 24, 100_500, 5_000],
        hoh: [38_000, 19, 78_500, 4_000], mfs: [24_000, 12, 50_250, 2_500],
      } as const)[filingStatus];
      const multiplier = joint ? 2 : filingStatus === "hoh" ? 1.6 : 1;
      const thresholds = new Set([
        ...ctCreditBoundaries[filingStatus], ...sequence(start, 1_000, count), ...sequence(addStart, addStep, 10),
        ...sequence(200_000 * multiplier, 5_000 * multiplier, 30), ...sequence(500_000 * multiplier, 5_000 * multiplier, 9),
      ]);
      if (taxYear >= 2024) for (const edge of sequence(105_000 * multiplier, 5_000 * multiplier, 10)) thresholds.add(edge);
      for (const threshold of thresholds) add("CT", [threshold],
        (previous) => connecticutStep(taxYear, filingStatus, threshold, previous), "agi", 1, 2);
      break;
    }
    case "GA": {
      const filers = joint ? 2 : 1;
      const tiers: readonly [number, number][] = [[6_000, 600], [8_000, 600], [10_000, 600], [15_000, 300], [20_000, 500]];
      for (const [threshold, drop] of tiers) {
        add("GA", [threshold], (previous) => previous.totalTaxCents > 0 ? drop * filers : 0, "agi", 0, 2);
      }
      break;
    }
    case "HI": {
      const filers = joint ? 2 : 1;
      const hiStep = (dropDollars: number) => (previous: StateReturnResult) => {
        const dropCents = (taxYear >= 2023 ? dropDollars : dropDollars / 2) * 100 * filers;
        return previous.totalTaxCents > 0
          ? dropCents
          : Math.max(0, dropCents - (previous.refundableCreditsCents ?? 0));
      };
      add("HI", [15_000], hiStep(20), "agi", 0);
      add("HI", [20_000, 25_000, 30_000], hiStep(30), "agi", 0);
      if (filingStatus === "single") {
        add("HI", [40_000], hiStep(110), "agi", 0);
      } else {
        add("HI", [40_000, 50_000], hiStep(20), "agi", 0);
        add("HI", [60_000], hiStep(70), "agi", 0);
      }
      break;
    }
    case "IL":
      {
        const exemption = { 2022: 2_425, 2023: 2_425, 2024: 2_775, 2025: 2_850, 2026: 2_925 }[taxYear];
        add("IL", [joint ? 500_000 : 250_000], Math.round(exemption * (joint ? 2 : 1) * 4.95));
      }
      break;
    case "MD":
      const start = larger ? 150_000 : 100_000;
      [7_600, 4_000, 4_200].forEach((increase, index) =>
        add("MD", [start + 25_000 * index], increase * (joint ? 2 : 1)));
      if (taxYear >= 2025) add("MDGain", [350_000], Math.round(gain / 50));
      break;
    case "ME": {
      if (filingStatus !== "mfs") {
        const base = ({ 2022: [125, 175], 2023: [135, 190], 2024: [150, 210], 2025: [155, 215], 2026: [170, 225] } as const)[taxYear][joint ? 1 : 0];
        const start = {
          2022: { single: 21_850, hoh: 32_750, mfj: 43_700 },
          2023: { single: 23_300, hoh: 34_950, mfj: 46_600 },
          2024: { single: 24_750, hoh: 37_100, mfj: 49_500 },
          2025: { single: 25_450, hoh: 38_200, mfj: 50_950 },
          2026: { single: 26_150, hoh: 39_250, mfj: 52_300 },
        }[taxYear][filingStatus];
        const [interval, stepDrop] =
          filingStatus === "single" ? [500, 10] : filingStatus === "hoh" ? [750, 15] : [1_000, 20];
        const steps = Math.ceil(base / stepDrop);
        sequence(start, interval, steps).forEach((threshold, index) => {
          const drop = Math.min(stepDrop, base - index * stepDrop) * 100;
          add("ME", [threshold], (previous) => previous.totalTaxCents > 0 ? drop : 0, "agi", 1, 2);
        });
      }
      break;
    }
    case "MN": {
      add(
        "MN",
        [0],
        (previous) => previous.totalTaxCents > 0 ? 300 : Math.max(0, 300 - (previous.refundableCreditsCents ?? 0)),
        "taxable",
        1,
        0,
      );
      break;
    }
    case "MO": {
      const step = { 2022: 1_121, 2023: 1_207, 2024: 1_273, 2025: 1_313, 2026: 1_348 }[taxYear];
      const increases = {
        2022: [18, 0, 0, 37, 0, 16, 0, 0], 2023: [0, 0, 0, 0, 0, 0, 0], 2024: [0, 0, 17, 0, 44, 8, 0],
        2025: [0, 0, 17, 0, 4, 48, 0], 2026: [0, 4, 30, 0, 0, 8, 34],
      }[taxYear];
      increases.forEach((increase, index) =>
        add(taxYear === 2022 ? "MO22" : "MO", [step * (index + 1)], increase, "taxable"));
      if (taxYear === 2022) add("MO22", [112], 168, "taxable", 0);
      const topRate = { 2022: 53_000, 2023: 49_500, 2024: 48_000, 2025: 47_000, 2026: 47_000 }[taxYear];
      const edges = Array.from({ length: taxYear === 2022 ? 8 : 7 }, (_, index) => step * (index + 1));
      const rates = taxYear === 2022
        ? [15_000, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000, 50_000, topRate]
        : [0, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000, topRate];
      const line13Rates: readonly [number, number, number][] = [
        [25_000, 35, 25],
        [50_000, 25, 15],
        [100_000, 15, 5],
        [125_000, 5, 0],
      ];
      for (const [threshold, prevPct, nextPct] of line13Rates) {
        add("MOLine13", [threshold], (previous) => {
          const prevFedDed = previous.lines.find(({ line }) => line === "13")?.amountCents ?? 0;
          const nextFedDed = nextPct === 0 ? 0 : Math.round(prevFedDed * nextPct / prevPct);
          const deductionDrop = prevFedDed - nextFedDed;
          if (taxYear === 2022 && previous.taxableIncomeCents + deductionDrop + 1 < 11_200) return 0;
          return marginalStep(previous.taxableIncomeCents, deductionDrop + 1, edges, rates);
        }, "agi", 1, 2);
      }
      break;
    }
    case "NM": {
      const div = filingStatus === "mfs" ? 2 : 1;
      const uppers = [1_000, 1_500, 2_500, 7_500, 8_000, 9_000, 10_000, 11_500, 13_000, 14_500, 16_500, 18_000, 19_500, 21_000, 23_000, 24_500, 26_000, 27_500, 29_500, 31_000, 32_500, 34_000, 36_000];
      const amountsByYear = {
        2022: [[195, 220, 220, 220, 205, 185, 170, 145, 130, 115, 105, 100, 90, 80, 80, 75, 65, 55, 50, 40, 35, 25, 15], [260, 315, 315, 315, 310, 285, 250, 210, 185, 170, 155, 130, 115, 105, 105, 100, 90, 80, 75, 55, 50, 40, 35]],
        2023: [[211, 238, 238, 238, 222, 200, 184, 157, 141, 124, 114, 108, 97, 87, 87, 81, 70, 60, 54, 43, 38, 27, 16], [281, 341, 341, 341, 335, 308, 271, 227, 200, 184, 168, 141, 124, 114, 114, 108, 97, 87, 81, 60, 54, 43, 38]],
        2024: [[218, 246, 246, 246, 230, 207, 190, 162, 145, 129, 117, 112, 100, 89, 89, 84, 72, 61, 56, 44, 39, 28, 16], [291, 353, 353, 353, 347, 319, 280, 235, 207, 190, 173, 145, 129, 117, 117, 112, 100, 89, 84, 61, 56, 44, 39]],
        2025: [[224, 252, 252, 252, 235, 212, 195, 166, 149, 132, 120, 114, 103, 91, 91, 86, 74, 63, 57, 45, 40, 28, 17], [298, 362, 362, 362, 356, 327, 287, 241, 212, 195, 178, 149, 132, 120, 120, 114, 103, 91, 86, 63, 57, 45, 40]],
        2026: [[230, 260, 260, 260, 242, 219, 201, 171, 153, 136, 124, 118, 106, 94, 94, 88, 76, 65, 59, 47, 41, 29, 17], [307, 372, 372, 372, 367, 337, 296, 248, 219, 201, 183, 153, 136, 124, 124, 118, 106, 94, 88, 65, 59, 47, 41]],
      }[taxYear];
      const amounts = amountsByYear[joint ? 1 : 0] ?? [];
      uppers.forEach((threshold, index) => {
        const next = amounts[index + 1] ?? 0;
        const current = amounts[index] ?? 0;
        const drop = Math.round(((current - next) * 100) / div);
        add("NM", [threshold], (previous) => previous.totalTaxCents > 0 ? drop : Math.max(0, drop - (previous.refundableCreditsCents ?? 0)), "agi", 1, 2);
      });
      break;
    }
    case "OH": {
      const filers = joint ? 2 : 1;
      const baseStep = taxYear === 2026 ? 33_200 : taxYear === 2025 ? 34_200 : 36_069;
      add("OH", [26_050], baseStep - 2_000 * filers, "taxable");
      add("OH", [30_000], 2_000 * filers, "taxable", 0);
      if (taxYear === 2025) add("OH", [100_000], 1_869, "taxable");
      add("OH", [40_000], Math.round(250 * filers * (taxYear === 2022 ? 2.765 : 2.75)));
      add("OH", [80_000], Math.round(250 * filers * (taxYear === 2022 ? 3.226 : 2.75)));
      if (taxYear >= 2025) add("OH", [taxYear === 2025 ? 750_000 : 500_000],
        Math.round(1_900 * filers * (taxYear === 2025 ? 3.125 : 2.75)), "agi", 0);
      break;
    }
    case "OK": {
      const filers = joint ? 2 : 1;
      add("OK", [20_000], (previous) => previous.totalTaxCents > 0 ? 4_000 * filers : Math.max(0, 4_000 * filers - (previous.refundableCreditsCents ?? 0)));
      break;
    }
    case "NJ":
      add("NJ", [larger ? 20_000 : 10_000], joint ? 25_200 : larger ? 26_600 : 12_600);
      break;
    case "NY": {
      const edges = joint ? [161_550, 323_200, 2_155_350, 5_000_000]
        : filingStatus === "hoh" ? [269_300, 1_616_450, 5_000_000] : [215_400, 1_077_550, 5_000_000];
      const period = taxYear === 2022 ? 2022 : taxYear === 2026 ? 2026 : 2023;
      const worksheetSteps = {
        2022: { single: [20_663, 482_736, 520_000, 14_995_205], mfj: [20_722, 62_274, 1_937_203, 1_043_250, 14_990_405], hoh: [36_161, 1_013_846, 728_000, 14_993_257] },
        2023: { single: [29_271, 482_752, 520_000, 14_995_155], mfj: [25_955, 88_179, 1_937_235, 1_043_250, 14_990_395], hoh: [51_287, 1_013_846, 728_000, 14_993_232] },
        2026: { single: [32_627, 482_752, 520_000, 14_995_195], mfj: [25_955, 98_579, 1_937_235, 1_043_250, 14_990_315], hoh: [57_335, 1_013_824, 728_000, 14_993_262] },
      }[period][filingStatus === "mfs" ? "single" : filingStatus];
      for (const [index, edge] of edges.entries()) {
        const step = worksheetSteps[index];
        if (step === undefined) throw new Error(`Missing NY worksheet step ${index}`);
        add("NY", [edge], step, "taxable");
      }
      const topStep = worksheetSteps[edges.length];
      if (topStep === undefined) throw new Error(`Missing NY worksheet top step ${edges.length}`);
      add("NY", [25_000_000], topStep);
      if (filingStatus === "single") {
        add("NY", [20_000], 500);
        add("NY", [25_000, 28_000], 2_000);
      } else if (joint) {
        for (const [edge, step] of [[20_000, 500], [22_000, 1_000], [25_000, 1_500], [28_000, 2_000], [32_000, 2_500]] as const) {
          add("NY", [edge], step);
        }
      } else if (filingStatus === "hoh") {
        add("NY", [22_000, 25_000], 1_000);
        add("NY", [28_000, 32_000], 2_000);
      }
      break;
    }
    case "OR": {
      const [credit, fullCap] = ({
        2022: [219, 7_250], 2023: [236, 7_800], 2024: [249, 8_250], 2025: [256, 8_500], 2026: [263, 8_750],
      } as const)[taxYear];
      add("OR", [larger ? 200_000 : 100_000], credit * (joint ? 200 : 100));
      const edge = larger ? 250_000 : 125_000;
      const cap = fullCap * (filingStatus === "mfs" ? 50 : 100);
      const deductionDrop = Math.floor(cap / 5);
      add("OR", sequence(edge, larger ? 10_000 : 5_000, 5),
        (previous) => marginalStep(previous.taxableIncomeCents, deductionDrop + 1, [edge], [87_500, 99_000]), "agi", 0, 300);
      break;
    }
    case "RI": {
      const [head, step, exempt, single, mfj, hoh, mfs] = ({
        2022: [217_050, 6_200, 4_350, 9_300, 18_600, 13_950, 9_300],
        2023: [233_750, 6_700, 4_700, 10_000, 20_050, 15_050, 10_025],
        2024: [246_450, 7_050, 4_950, 10_550, 21_150, 15_850, 10_575],
        2025: [254_250, 7_250, 5_100, 10_900, 21_800, 16_350, 10_900],
        2026: [261_000, 7_450, 5_250, 11_200, 22_400, 16_800, 11_200],
      } as const)[taxYear];
      const deduction = { single, mfj, hoh, mfs }[filingStatus];
      add("RI", sequence(head, step, 5), Math.round((deduction + exempt * (joint ? 2 : 1)) * 1.198));
      break;
    }
    case "SC":
      if (taxYear === 2026) {
        const start = joint ? 80_000 : larger ? 60_000 : 40_000;
        const steps = joint ? 3_000 : larger ? 2_250 : 1_500;
        for (let step = 1; step <= steps; step++) {
          const threshold = start * 100 + Math.floor((11_000 * step + 2) / 3);
          cliffs.push({
            basis: "agi", threshold, tolerance: 1, authority: sources.SC,
            expectedIncrease: (previous) => scPublishedTaxCents(taxYear, previous.taxableIncomeCents + 1_001)
              - scPublishedTaxCents(taxYear, previous.taxableIncomeCents),
          });
        }
      }
      break;
    case "VA": {
      add(
        "VA",
        [joint ? 23_900 : 11_950],
        (previous) =>
          vaExpectedZeroTaxStep(
            taxYear,
            filingStatus,
            previous.taxableIncomeCents + 1,
            (previous.lines.find(({ line }) => line === "9")?.amountCents ?? 0) + 1,
            previous.lines.find(({ line }) => line === "12")?.amountCents ?? 93_000,
          ) - previous.totalTaxCents,
        "agi",
        0,
        100,
      );
      const filers = joint ? 2 : 1;
      const [fplBase, fplStep] = VA_FPL_PARAMS[taxYear];
      add(
        "VA",
        [fplBase + fplStep * (filers - 1)],
        (previous) => (previous.lines.find(({ line }) => line === "18")?.amountCents ?? 0) - previous.totalTaxCents,
        "agi",
        1,
        100,
      );
      break;
    }
    case "VT":
      add("VT", [150_000], (previous) => {
        const line1 = previous.lines.find(({ line }) => line === "1");
        if (line1 === undefined) throw new Error("Missing VT line 1");
        return Math.max(0, Math.round(line1.amountCents * 0.03) - previous.totalTaxCents);
      });
      break;
  }
  return cliffs;
}

const literals = new Map<FilingStateCode, number[]>();
const statesWithSeparateThresholds: ReadonlySet<FilingStateCode> = new Set(["CA", "MA", "MD", "ME", "NM", "NY", "UT", "WI"]);

const wiDeduction = {
  2022: [[11_790, 16_990], [21_820, 24_520], [15_230, 16_990], [10_370, 11_640]],
  2023: [[12_760, 18_400], [23_620, 26_550], [16_480, 18_400], [11_220, 12_600]],
  2024: [[13_230, 19_070], [24_490, 27_520], [17_090, 19_070], [11_630, 13_020]],
  2025: [[13_560, 19_550], [25_110, 28_210], [17_520, 19_550], [11_940, 13_360]],
  2026: [[13_960, 20_120], [25_840, 29_040], [18_030, 20_120], [12_280, 13_780]],
} as const;

export function candidateAmounts({ state, taxYear, filingStatus }: StateCase): number[] {
  if (statesWithSeparateThresholds.has(state) && !literals.has(state)) {
    const source = readFileSync(new URL(`../../src/tax/states/jurisdictions/${state.toLowerCase()}.ts`, import.meta.url), "utf8");
    const numbers = [...source.matchAll(/(?<![\w.])[0-9][0-9_]*(?:\.[0-9_]+)?(?![\w.])/g)]
      .map(([raw]) => Number(raw.replaceAll("_", "")))
      .filter((value) => value >= 100);
    literals.set(state, [...new Set(numbers.flatMap((value) => [value, value * 100]).filter(Number.isSafeInteger))]);
  }
  const candidates = [...(literals.get(state) ?? [])];
  const statusIndex = ({ single: 0, mfj: 1, hoh: 2, mfs: 3 } as const)[filingStatus];
  if (state === "NY") candidates.push(15_765_000, 21_155_000, 26_540_000, 31_930_000, 37_320_000, 112_755_000, 166_645_000, 220_535_000, 505_000_000);
  if (state === "AR") candidates.push(taxYear === 2022 ? 9_400_000 : 10_000_000);
  if (state === "VA") {
    candidates.push(vaZeroTaxThresholdCents(filingStatus));
    const [fplBase, fplStep] = VA_FPL_PARAMS[taxYear];
    candidates.push((fplBase + fplStep * (filingStatus === "mfj" ? 1 : 0)) * 100);
  }
  if (state === "SC") candidates.push(10_000_000);
  if (state === "MD" && (taxYear === 2022 || taxYear === 2023 || taxYear === 2024)) {
    const bounds = ({
      2022: [[1_600, 2_400], [3_200, 4_850]], 2023: [[1_700, 2_550], [3_450, 5_150]],
      2024: [[1_800, 2_700], [3_650, 5_450]],
    } as const)[taxYear][filingStatus === "mfj" || filingStatus === "hoh" ? 1 : 0];
    candidates.push(...bounds.map((bound) => Math.ceil(bound * 2_000 / 3)));
  }
  if (state === "MT") {
    const deduction = MT_PARAMS[taxYear].standardDeduction?.[filingStatus === "single" || filingStatus === "mfs" ? "single" : "joint"];
    if (deduction) candidates.push(deduction.minimumCents * 5, deduction.maximumCents * 5);
  }
  if (state === "WI") {
    const options = filingStatus === "hoh" ? [0, statusIndex] : [statusIndex];
    const rates = [120_000, 197_780, 225_150, 197_780] as const;
    for (const index of options) {
      const entry = wiDeduction[taxYear][index];
      const rate = rates[index];
      if (entry === undefined || rate === undefined) throw new Error(`Missing WI deduction for index ${index}`);
      const [deduction, start] = entry;
      candidates.push(start * 100, start * 100 + Math.ceil(deduction * 100_000_000 / rate));
    }
    if (filingStatus === "hoh") {
      const [single, start] = wiDeduction[taxYear][0];
      const [household] = wiDeduction[taxYear][2];
      candidates.push(start * 100 + Math.ceil((household - single) * 100_000_000 / (rates[2] - rates[0])));
    }
  }
  if (state === "UT") {
    const phaseStart = ({
      2022: [15_548, 31_096, 23_322, 15_548], 2023: [16_803, 33_606, 25_205, 16_803],
      2024: [17_652, 35_304, 26_478, 17_652], 2025: [18_213, 36_426, 27_320, 18_213],
      2026: [18_696, 37_392, 28_045, 18_696],
    } as const)[taxYear][statusIndex];
    const deduction = taxParamsFor(taxYear, filingStatus).federal.standardDeductionCents;
    candidates.push(phaseStart * 100 + Math.ceil(deduction * 6 / 1.3));
  }
  if (state === "ME") {
    const width = { single: 7_500_000, mfs: 7_500_000, hoh: 11_250_000, mfj: 15_000_000 }[filingStatus];
    const base = ({ 2022: [8_585_000, 17_170_000, 12_875_000], 2023: [9_150_000, 18_305_000, 13_730_000],
      2024: [9_715_000, 19_430_000, 14_575_000], 2025: [10_000_000, 20_005_000, 15_000_000],
      2026: [10_225_000, 20_455_000, 15_340_000] } as const)[taxYear];
    candidates.push(base[filingStatus === "mfj" ? 1 : filingStatus === "hoh" ? 2 : 0] + width);
  }
  return candidates;
}

export function cliffAt(
  cliffs: readonly Cliff[], income: number, current: StateReturnResult, next: StateReturnResult,
  taxYear: TaxYear, filingStatus: FilingStatus,
): Cliff | undefined {
  if (current.code === "SC" && scBand(current.taxableIncomeCents) !== scBand(next.taxableIncomeCents)) {
    return {
      basis: "taxable",
      threshold: scBand(next.taxableIncomeCents),
      expectedIncrease: scPublishedTaxCents(taxYear, next.taxableIncomeCents)
        - scPublishedTaxCents(taxYear, current.taxableIncomeCents),
      tolerance: 0,
      authority: sources.SCTable,
    };
  }
  if (current.code === "VA") {
    const threshold = vaZeroTaxThresholdCents(filingStatus);
    const currentVagi = current.lines.find(({ line }) => line === "9")?.amountCents;
    const nextVagi = next.lines.find(({ line }) => line === "9")?.amountCents;
    if (currentVagi !== undefined && nextVagi !== undefined && currentVagi < threshold && nextVagi >= threshold) {
      return {
        basis: "agi",
        threshold,
        expectedIncrease:
          vaExpectedZeroTaxStep(
            taxYear,
            filingStatus,
            next.taxableIncomeCents,
            nextVagi,
            next.lines.find(({ line }) => line === "12")?.amountCents ?? 93_000,
          ) - current.totalTaxCents,
        tolerance: 100,
        authority: sources.VA,
      };
    }
  }
  const listed = cliffs.find((cliff) =>
    cliff.basis === "agi"
      ? income === cliff.threshold
      : current.taxableIncomeCents < cliff.threshold && next.taxableIncomeCents >= cliff.threshold);
  if (listed) return listed;
  if (current.code === "CT" && ctBandStartCents(current.taxableIncomeCents) !== ctBandStartCents(next.taxableIncomeCents)) {
    const rawDelta =
      ctPublishedInitialTaxCents(taxYear, filingStatus, next.taxableIncomeCents)
      - ctPublishedInitialTaxCents(taxYear, filingStatus, current.taxableIncomeCents);
    const creditBand = ctCreditBoundaries[filingStatus].findIndex((edge) => income <= edge * 100);
    const creditPercent = creditBand < 0 ? 0 : creditBand < 13 ? 75 - creditBand * 5 : 27 - creditBand;
    return {
      basis: "taxable",
      threshold: ctBandStartCents(next.taxableIncomeCents),
      expectedIncrease: rawDelta - Math.round((rawDelta * creditPercent) / 100),
      tolerance: 2,
      authority: sources.CT,
    };
  }
  const tableState = current.code === "none" ? undefined : PUBLISHED_TABLE_STATES[current.code];
  if (tableState && tableState.bandStart(current.taxableIncomeCents) !== tableState.bandStart(next.taxableIncomeCents)) {
    const zeroTax = current.totalTaxCents === 0 && next.totalTaxCents === 0;
    return {
      basis: "taxable",
      threshold: tableState.bandStart(next.taxableIncomeCents),
      expectedIncrease: zeroTax
        ? 0
        : tableState.published(taxYear, filingStatus, next.taxableIncomeCents)
          - tableState.published(taxYear, filingStatus, current.taxableIncomeCents),
      tolerance: zeroTax ? 0 : 100,
      authority: tableState.authority,
    };
  }
  if (current.code === "MN" && current.taxableIncomeCents < 10_000_000 && next.taxableIncomeCents >= 10_000_000) {
    return {
      basis: "taxable",
      threshold: 10_000_000,
      expectedIncrease: 365,
      tolerance: 100,
      authority: sources.MN,
    };
  }
  if (
    current.code === "MN"
    && next.taxableIncomeCents > 0
    && next.taxableIncomeCents < 10_000_000
    && Math.floor(current.taxableIncomeCents / 10_000) < Math.floor(next.taxableIncomeCents / 10_000)
  ) {
    return {
      basis: "taxable",
      threshold: Math.floor(next.taxableIncomeCents / 10_000) * 10_000,
      expectedIncrease: (previous) => {
        const offset = previous.totalTaxCents > 0 ? 0 : (previous.refundableCreditsCents ?? 0);
        const lo = Math.max(0, 500 - offset);
        const hi = Math.max(0, 800 - offset);
        return Math.round((lo + hi) / 2);
      },
      tolerance: 150,
      authority: sources.MN,
    };
  }
  if (current.code === "OR") {
    const exemption = current.lines.find(({ label }) => label === "Oregon exemption credit")?.amountCents ?? 0;
    const net = (taxableCents: number) =>
      Math.max(0, orPublishedTaxCents(taxYear, filingStatus, taxableCents) - exemption);
    const expected = net(next.taxableIncomeCents) - net(current.taxableIncomeCents);
    if (expected > 1) {
      return {
        basis: "taxable",
        threshold: next.taxableIncomeCents,
        expectedIncrease: expected,
        tolerance: 1,
        authority: sources.ORTable,
      };
    }
  }
  return undefined;
}

function marginalStep(before: number, increase: number, edges: readonly number[], rates: readonly number[]): number {
  const after = before + increase;
  let lower = before;
  let tax = 0;
  for (const [index, rate] of rates.entries()) {
    const upper = Math.min(after, (edges[index] ?? Infinity) * 100);
    if (upper <= lower) continue;
    tax += (upper - lower) * rate;
    lower = upper;
  }
  return Math.round(tax / 1_000_000);
}
