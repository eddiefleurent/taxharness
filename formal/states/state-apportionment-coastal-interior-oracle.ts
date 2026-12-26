import assert from "node:assert/strict";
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
import { scPublishedTaxCents, vaPublishedTaxCents, vaZeroTaxThresholdCents } from "./state-thresholds.js";
import { requireFirstStateReturn } from "./state-oracle-rows.js";

export type CoastalInteriorState = "AL" | "CA" | "DC" | "HI" | "ID" | "KY" | "MS" | "NJ" | "NY" | "SC" | "VA" | "WI";

export const COASTAL_INTERIOR_STATES: readonly CoastalInteriorState[] = [
  "AL", "CA", "DC", "HI", "ID", "KY", "MS", "NJ", "NY", "SC", "VA", "WI",
];

const DC_TOPS = [1_000_000, 4_000_000, 6_000_000, 25_000_000, 50_000_000, 100_000_000];
const DC_RATES = [40_000, 60_000, 65_000, 85_000, 92_500, 97_500, 107_500];
const DC_STD_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
  2025: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
  2026: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
};

const KY_RATES: Record<TaxYear, bigint> = { 2022: 50_000n, 2023: 45_000n, 2024: 40_000n, 2025: 40_000n, 2026: 35_000n };
const KY_STD_DED: Record<TaxYear, number> = { 2022: 277_000, 2023: 298_000, 2024: 316_000, 2025: 327_000, 2026: 336_000 };

const VA_TOPS = [300_000, 500_000, 1_700_000];
const VA_RATES = [20_000, 30_000, 50_000, 57_500];
const VA_STD_DED_SINGLE: Record<TaxYear, number> = { 2022: 800_000, 2023: 800_000, 2024: 850_000, 2025: 875_000, 2026: 875_000 };

const NJ_SINGLE_TOPS = [2_000_000, 3_500_000, 4_000_000, 7_500_000, 50_000_000, 100_000_000];
const NJ_SINGLE_RATES = [14_000, 17_500, 35_000, 55_250, 63_700, 89_700, 107_500];
const NJ_JOINT_TOPS = [2_000_000, 5_000_000, 7_000_000, 8_000_000, 15_000_000, 50_000_000, 100_000_000];
const NJ_JOINT_RATES = [14_000, 17_500, 24_500, 35_000, 55_250, 63_700, 89_700, 107_500];

const MS_SCHEDULES: Record<TaxYear, { edges: readonly number[]; rates: readonly number[] }> = {
  2022: { edges: [500_000, 1_000_000], rates: [0, 40_000, 50_000] },
  2023: { edges: [1_000_000], rates: [0, 50_000] },
  2024: { edges: [1_000_000], rates: [0, 47_000] },
  2025: { edges: [1_000_000], rates: [0, 44_000] },
  2026: { edges: [1_000_000], rates: [0, 40_000] },
};
const MS_STD_DED: Record<FilingStatus, number> = { single: 230_000, mfj: 460_000, hoh: 340_000, mfs: 230_000 };
const MS_EXEMPTION: Record<FilingStatus, number> = { single: 600_000, mfj: 1_200_000, hoh: 800_000, mfs: 600_000 };

const HI_RATES = [14_000, 32_000, 55_000, 64_000, 68_000, 72_000, 76_000, 79_000, 82_500, 90_000, 100_000, 110_000];
const HI_NARROW_TOPS = [240_000, 480_000, 960_000, 1_440_000, 1_920_000, 2_400_000, 3_600_000, 4_800_000, 15_000_000, 17_500_000, 20_000_000];
const HI_WIDE_TOPS = [960_000, 1_440_000, 1_920_000, 2_400_000, 3_600_000, 4_800_000, 12_500_000, 17_500_000, 22_500_000, 27_500_000, 32_500_000];
const HI_STD_DED: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 220_000, mfj: 440_000, hoh: 321_200, mfs: 220_000 },
  2023: { single: 220_000, mfj: 440_000, hoh: 321_200, mfs: 220_000 },
  2024: { single: 440_000, mfj: 880_000, hoh: 642_400, mfs: 440_000 },
  2025: { single: 440_000, mfj: 880_000, hoh: 642_400, mfs: 440_000 },
  2026: { single: 800_000, mfj: 1_600_000, hoh: 1_200_000, mfs: 800_000 },
};
const HI_FOOD_EXCISE_TIERS: readonly (readonly [number, number])[] = [
  [1_500_000, 22_000], [2_000_000, 20_000], [2_500_000, 17_000], [3_000_000, 14_000],
  [4_000_000, 11_000], [5_000_000, 9_000], [6_000_000, 7_000],
];

const WI_EDGES: Record<TaxYear, Record<Exclude<FilingStatus, "hoh">, readonly number[]>> = {
  2022: { single: [1_276_000, 2_552_000, 28_095_000], mfj: [1_701_000, 3_403_000, 37_460_000], mfs: [851_000, 1_701_000, 18_730_000] },
  2023: { single: [1_381_000, 2_763_000, 30_417_000], mfj: [1_842_000, 3_684_000, 40_555_000], mfs: [921_000, 1_842_000, 20_278_000] },
  2024: { single: [1_432_000, 2_864_000, 31_531_000], mfj: [1_909_000, 3_819_000, 42_042_000], mfs: [955_000, 1_909_000, 21_021_000] },
  2025: { single: [1_468_000, 5_048_000, 32_329_000], mfj: [1_958_000, 6_730_000, 43_106_000], mfs: [979_000, 3_365_000, 21_553_000] },
  2026: { single: [1_511_000, 5_195_000, 33_272_000], mfj: [2_015_000, 6_926_000, 44_363_000], mfs: [1_008_000, 3_463_000, 22_182_000] },
};
const WI_RATES_2022 = [35_400, 46_500, 53_000, 76_500];
const WI_RATES_AFTER_2022 = [35_000, 44_000, 53_000, 76_500];
const WI_DED: Record<TaxYear, Record<FilingStatus, readonly [number, number]>> = {
  2022: { single: [1_179_000, 1_699_000], mfj: [2_182_000, 2_452_000], hoh: [1_523_000, 1_699_000], mfs: [1_037_000, 1_164_000] },
  2023: { single: [1_276_000, 1_840_000], mfj: [2_362_000, 2_655_000], hoh: [1_648_000, 1_840_000], mfs: [1_122_000, 1_260_000] },
  2024: { single: [1_323_000, 1_907_000], mfj: [2_449_000, 2_752_000], hoh: [1_709_000, 1_907_000], mfs: [1_163_000, 1_306_000] },
  2025: { single: [1_356_000, 1_955_000], mfj: [2_511_000, 2_821_000], hoh: [1_752_000, 1_955_000], mfs: [1_193_000, 1_339_000] },
  2026: { single: [1_396_000, 2_012_000], mfj: [2_584_000, 2_904_000], hoh: [1_803_000, 2_012_000], mfs: [1_228_000, 1_378_000] },
};
const WI_PHASEOUT_RATES: Record<FilingStatus, bigint> = { single: 120_000n, mfj: 197_780n, hoh: 225_150n, mfs: 197_780n };

function bigWiPhasedDed(agiCents: number, status: FilingStatus, year: TaxYear): number {
  const [maxCents, startCents] = WI_DED[year][status];
  if (agiCents <= startCents) return maxCents;
  const red = bigRational(agiCents - startCents, WI_PHASEOUT_RATES[status], 1_000_000n, "cents");
  return Math.max(0, maxCents - red);
}

function bigWiNprBase(
  line33IncomeCents: number,
  line31IncomeCents: number,
  year: TaxYear,
  status: FilingStatus,
  mode: RoundingMode,
  isJointSpouse = status === "mfj",
): { taxable: number; grossTax: number } {
  const filers = isJointSpouse ? 2 : 1;
  const wiStatus: FilingStatus = status === "mfj" && !isJointSpouse ? "hoh" : status;
  const rawDed = bigWiPhasedDed(line31IncomeCents, wiStatus, year);
  const stdDed = bigLine(wiStatus === "hoh" ? Math.max(rawDed, bigWiPhasedDed(line31IncomeCents, "single", year)) : rawDed, mode);
  const ex = 70_000 * filers;
  const taxable = Math.max(0, line33IncomeCents - stdDed - ex);
  const edges = WI_EDGES[year][wiStatus === "hoh" ? "single" : wiStatus];
  const rates = year === 2022 ? WI_RATES_2022 : WI_RATES_AFTER_2022;
  const grossTax = bigPerBracket(taxable, edges, rates, mode);
  return { taxable, grossTax };
}

function requireLine(lines: ReturnType<typeof calculateReturn>["state"]["lines"], lineId: string, context: string) {
  const found = lines.find((l) => l.line === lineId);
  if (found === undefined) throw new Error(`Missing line ${lineId} in ${context}`);
  return found;
}

function expectedFormName(state: CoastalInteriorState, residency: "part_year" | "nonresident"): string {
  switch (state) {
    case "AL": return residency === "part_year" ? "Form 40 (Part-Year)" : "Form 40NR";
    case "CA": return "Form 540NR";
    case "DC": return residency === "part_year" ? "Form D-40 (Part-Year)" : "Form D-40B (Nonresident Refund Request)";
    case "HI": return "Form N-15";
    case "ID": return "Form 43";
    case "KY": return "Form 740-NP";
    case "MS": return "Mississippi Form 80-205";
    case "NJ": return residency === "part_year" ? "Form NJ-1040 (Part-Year)" : "Form NJ-1040NR";
    case "NY": return "Form IT-203";
    case "SC": return "SC1040 (Schedule NR)";
    case "VA": return residency === "part_year" ? "Form 760PY" : "Form 763";
    case "WI": return "Wisconsin Form 1NPR";
  }
}

interface OracleRatio {
  num: bigint;
  den: bigint;
}

function resolveOracleRatio(params: {
  state: CoastalInteriorState;
  worldwideCents: number;
  explicitRatio?: number;
  sourceForRatioCents?: number;
}): OracleRatio {
  const { state, worldwideCents, explicitRatio, sourceForRatioCents } = params;
  const scale: bigint | undefined =
    state === "CA" || state === "ID" || state === "NJ" || state === "NY"
      ? 10_000n
      : state === "VA"
        ? 1_000n
        : state === "HI" || state === "SC"
          ? 100n
          : undefined;
  const allowAboveOne = state === "NY";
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
  const src = sourceForRatioCents ?? 0;
  if (worldwideCents <= 0 && src > 0) {
    if (state === "NY") return { num: 0n, den: 1n };
    return scale !== undefined ? { num: scale, den: scale } : { num: 1n, den: 1n };
  }
  if (src <= 0) return scale !== undefined ? { num: 0n, den: scale } : { num: 0n, den: 1n };
  if (scale !== undefined) return { num: bigRoundRatio(BigInt(src), BigInt(worldwideCents), scale, allowAboveOne), den: scale };
  if (!allowAboveOne && src >= worldwideCents) return { num: 1n, den: 1n };
  return { num: BigInt(src), den: BigInt(worldwideCents) };
}

function oracleCoastalInterior(params: {
  state: CoastalInteriorState;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  mode: RoundingMode;
  residency: "part_year" | "nonresident";
  resident: ReturnType<typeof calculateReturn>;
  wagesCents: number;
  treasuryCents: number;
  explicitRatio?: number;
  isJointSpouse?: boolean;
  sourceCents?: number;
  sourceFedAgiCents?: number;
  residentDays?: number;
  residentMonths?: number;
}): { taxable: number; totalTax: number } {
  const {
    state, taxYear, filingStatus, isJointSpouse = filingStatus === "mfj", mode, residency, resident, wagesCents, treasuryCents,
    explicitRatio, sourceCents, sourceFedAgiCents, residentDays, residentMonths,
  } = params;
  const fedAgi = resident.federal.agiCents;
  const lineTsy = bigLine(treasuryCents, mode);
  const worldAfterTsy = Math.max(0, fedAgi - lineTsy);
  const resTaxable = resident.state.taxableIncomeCents;
  const resTax = resident.state.totalTaxCents;
  const filers = isJointSpouse ? 2 : 1;

  const worldwideCents =
    state === "ID" || state === "SC" || state === "VA" || state === "WI" ? fedAgi : worldAfterTsy;
  const sourceForRatioCents = state === "VA" && residency === "part_year" ? (sourceFedAgiCents ?? sourceCents) : sourceCents;
  const { num: rNum, den: rDen } = resolveOracleRatio({ state, worldwideCents, explicitRatio, sourceForRatioCents });

  if (state === "NY") {
    return { taxable: resTaxable, totalTax: bigRational(resTax, rNum, rDen, mode) };
  }

  if (state === "WI") {
    const wiIncomeCents = explicitRatio === undefined ? sourceCents : undefined;
    const wiExceedsFed = wiIncomeCents !== undefined && wiIncomeCents > 0 && wiIncomeCents > fedAgi;
    const line33 = wiExceedsFed ? wiIncomeCents : fedAgi;
    const base = bigWiNprBase(line33, fedAgi, taxYear, filingStatus, mode, isJointSpouse);
    const effNum = wiExceedsFed ? 1n : rNum;
    const effDen = wiExceedsFed ? 1n : rDen;
    return {
      taxable: bigRational(base.taxable, effNum, effDen, mode),
      totalTax: bigLine(bigRational(base.grossTax, effNum, effDen, mode), mode),
    };
  }

  if (state === "ID") {
    const expTaxable = bigRational(resTaxable, rNum, rDen, mode);
    const pbf = expTaxable > 0 ? 1_000 : 0;
    const groceryPerPerson = taxYear >= 2025 ? 15_500 : taxYear >= 2023 ? 12_000 : 10_000;
    const grocery = groceryPerPerson * filers;
    const resTaxBefore = requireLine(resident.state.lines, "4", "ID").amountCents;
    const appTaxBefore = bigRational(resTaxBefore, rNum, rDen, mode);
    const appGrocery = residency === "part_year" ? bigRational(grocery, rNum, rDen, mode) : 0;
    return { taxable: expTaxable, totalTax: Math.max(0, appTaxBefore + pbf - appGrocery) };
  }

  if (state === "NJ") {
    if (residency === "nonresident") {
      return { taxable: resTaxable, totalTax: bigRational(resTax, rNum, rDen, mode) };
    }
    const sourcedGross = sourceCents !== undefined ? bigLine(sourceCents, mode) : bigRational(worldAfterTsy, rNum, rDen, mode);
    const ex = 100_000 * filers;
    const proratedEx = residentMonths !== undefined
      ? bigRational(ex, BigInt(residentMonths), 12n, mode)
      : bigRational(ex, rNum, rDen, mode);
    const taxable = Math.max(0, sourcedGross - proratedEx);
    const useJoint = filingStatus === "mfj" || filingStatus === "hoh";
    const njInput = taxable <= 0
      ? 0
      : taxable >= 10_000_000
        ? taxable
        : taxable < 5_000
          ? 0
          : taxable < 7_500
            ? 6_250
            : taxable < 10_000
              ? 8_750
              : taxable - (taxable % 5_000) + 2_500;
    const totalTax = worldAfterTsy <= (useJoint ? 2_000_000 : 1_000_000)
      ? 0
      : bigBrackets(
          njInput,
          useJoint ? NJ_JOINT_TOPS : NJ_SINGLE_TOPS,
          useJoint ? NJ_JOINT_RATES : NJ_SINGLE_RATES,
          taxable < 10_000_000 ? "wholeDollar" : mode,
        );
    return { taxable, totalTax };
  }

  if (state === "DC") {
    if (residency === "nonresident") return { taxable: 0, totalTax: 0 };
    const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, rNum, rDen, mode);
    const allDays = taxYear % 4 === 0 ? 366n : 365n;
    const dNum = residentDays !== undefined ? BigInt(Math.min(Number(allDays), residentDays)) : rNum;
    const dDen = residentDays !== undefined ? allDays : rDen;
    const proratedDed = bigRational(DC_STD_DED[taxYear][filingStatus], dNum, dDen, mode);
    const taxable = bigLine(Math.max(0, sourcedInc - proratedDed), mode);
    const totalTax = bigLine(bigBrackets(taxable, DC_TOPS, DC_RATES, mode), mode);
    return { taxable, totalTax };
  }

  if (state === "KY") {
    const singleDed = KY_STD_DED[taxYear];
    let kyDed = singleDed;
    if (filers === 2) {
      const unearned = worldAfterTsy - wagesCents;
      const primaryIncome = unearned >= 0 ? wagesCents + Math.floor(unearned / 2) : Math.max(0, worldAfterTsy);
      const spouseIncome = Math.max(0, worldAfterTsy - primaryIncome);
      kyDed = Math.max(singleDed, Math.min(primaryIncome, singleDed) + Math.min(spouseIncome, singleDed));
    }
    const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, rNum, rDen, mode);
    const taxable = bigLine(Math.max(0, sourcedInc - kyDed), mode);
    const totalTax = bigRational(taxable, KY_RATES[taxYear], 1_000_000n, mode);
    return { taxable, totalTax };
  }

  if (state === "VA") {
    const vaTaxFor = (taxable: number, belowZeroTax: boolean) => {
      if (belowZeroTax) return 0;
      if (Math.floor(taxable / 100) >= 98_356) return bigBrackets(taxable, VA_TOPS, VA_RATES, mode);
      return bigLine(vaPublishedTaxCents(taxYear, filingStatus, taxable), mode);
    };
    const vaZeroStatus: FilingStatus = isJointSpouse ? filingStatus : filingStatus === "mfj" ? "single" : filingStatus;
    const residentVagi = resident.state.lines.find((l) => l.line === "9")?.amountCents;
    const belowZeroTax = residentVagi !== undefined && residentVagi < vaZeroTaxThresholdCents(vaZeroStatus);
    if (residency === "nonresident") {
      const taxable = bigRational(resTaxable, rNum, rDen, mode);
      return { taxable, totalTax: vaTaxFor(taxable, belowZeroTax) };
    }
    const allDays = taxYear % 4 === 0 ? 366 : 365;
    const resRatioNum = residentDays !== undefined
      ? bigRoundRatio(BigInt(Math.min(allDays, residentDays)), BigInt(allDays), 1_000n)
      : rNum;
    const sourcedAgi = sourceCents !== undefined ? bigLine(sourceCents, mode) : bigRational(worldAfterTsy, rNum, rDen, mode);
    const stdDed = VA_STD_DED_SINGLE[taxYear] * filers;
    const ex = 93_000 * filers;
    const taxable = Math.max(
      0,
      sourcedAgi - bigRational(stdDed, rNum, rDen, mode) - bigRational(ex, resRatioNum, 1_000n, mode),
    );
    return { taxable, totalTax: vaTaxFor(taxable, belowZeroTax) };
  }

  if (state === "CA") {
    const sourcedAgi = sourceCents !== undefined ? bigLine(sourceCents, mode) : bigRational(worldAfterTsy, rNum, rDen, mode);
    const caDed = requireLine(resident.state.lines, "18", "CA").amountCents;
    const sourcedDed = bigRational(caDed, rNum, rDen, mode);
    const caTaxable = Math.min(resTaxable, Math.max(0, sourcedAgi - sourcedDed));
    const resBracketTax = requireLine(resident.state.lines, "31", "CA").amountCents;
    const resExCredit = requireLine(resident.state.lines, "32", "CA").amountCents;
    const effRate = bigRoundRatio(BigInt(resBracketTax), BigInt(resTaxable || 1), 10_000n);
    const appBracket = bigRational(caTaxable, effRate, 10_000n, mode);
    const exRatio = resTaxable > 0 ? bigRoundRatio(BigInt(caTaxable), BigInt(resTaxable), 10_000n) : 0n;
    const appEx = bigRational(resExCredit, exRatio, 10_000n, mode);
    const regularTax = Math.max(0, appBracket - appEx);
    const bhst = bigRational(Math.max(0, caTaxable - 100_000_000), 10_000n, 1_000_000n, mode);
    return { taxable: caTaxable, totalTax: regularTax + bhst };
  }

  if (state === "AL") {
    const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, rNum, rDen, mode);
    const dedLine = requireLine(resident.state.lines, "3", "AL");
    const exLine = requireLine(resident.state.lines, "4", "AL");
    const dedEx = dedLine.amountCents + exLine.amountCents;
    const fedTaxDed = requireLine(resident.state.lines, "5", "AL").amountCents;
    const usesItemized = dedLine.label.toLowerCase().includes("itemized");
    const totalDed = residency === "part_year"
      ? usesItemized
        ? exLine.amountCents
          + bigRational(dedLine.amountCents + fedTaxDed, rNum, rDen, mode)
        : dedEx + bigRational(fedTaxDed, rNum, rDen, mode)
      : bigRational(dedEx + fedTaxDed, rNum, rDen, mode);
    const taxable = bigLine(Math.max(0, sourcedInc - totalDed), mode);
    const totalTax = bigPerBracket(taxable, filers === 2 ? [100_000, 600_000] : [50_000, 300_000], [20_000, 40_000, 50_000], mode);
    return { taxable, totalTax };
  }

  if (state === "MS") {
    const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, rNum, rDen, mode);
    const msStatus: FilingStatus = filingStatus === "mfj" && !isJointSpouse ? "hoh" : filingStatus;
    const msDedEx = MS_STD_DED[msStatus] + MS_EXEMPTION[msStatus];
    const taxable = bigLine(Math.max(0, sourcedInc - bigRational(msDedEx, rNum, rDen, mode)), mode);
    const totalTax = bigPerBracket(taxable, MS_SCHEDULES[taxYear].edges, MS_SCHEDULES[taxYear].rates, mode);
    return { taxable, totalTax };
  }

  if (state === "HI") {
    const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
      ? Math.max(0, bigLine(sourceCents, mode))
      : bigRational(worldAfterTsy, rNum, rDen, mode);
    const hiDedEx = HI_STD_DED[taxYear][filingStatus] + 114_400 * filers;
    const taxable = bigLine(Math.max(0, sourcedInc - bigRational(hiDedEx, rNum, rDen, mode)), mode);
    const baseTops = taxYear >= 2025 ? HI_WIDE_TOPS : HI_NARROW_TOPS;
    const edges = filingStatus === "mfj"
      ? baseTops.map((x) => x * 2)
      : filingStatus === "hoh"
        ? baseTops.map((x) => Math.round((x * 3) / 2))
        : baseTops;
    const grossTax = bigLine(bigBrackets(taxable, edges, HI_RATES, "cents"), mode);
    const foodCeiling = filingStatus === "single" ? 4_000_000 : 6_000_000;
    const allDays = taxYear % 4 === 0 ? 366 : 365;
    const foodEligible = residency === "part_year" && residentDays !== undefined && residentDays * 4 > allDays * 3;
    let foodCredit = 0;
    if (foodEligible && fedAgi < foodCeiling) {
      const tier = HI_FOOD_EXCISE_TIERS.find(([below]) => fedAgi < below);
      if (tier) foodCredit = (taxYear >= 2023 ? tier[1] : tier[1] / 2) * filers;
    }
    return { taxable, totalTax: Math.max(0, grossTax - foodCredit) };
  }

  const sourcedInc = explicitRatio === undefined && sourceCents !== undefined
    ? Math.max(0, bigLine(sourceCents, mode))
    : bigRational(fedAgi, rNum, rDen, mode);
  const scTotalDed = fedAgi - resTaxable;
  const taxable = bigLine(Math.max(0, sourcedInc - bigRational(scTotalDed, rNum, rDen, mode)), mode);
  return { taxable, totalTax: bigLine(scPublishedTaxCents(taxYear, taxable), mode) };
}

function verifyStateSpecificInputs(): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];

  for (const taxYear of TAX_YEARS) {
    const allDays = taxYear % 4 === 0 ? 366 : 365;
    for (const mode of modes) {
      const vaBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "mfj",
        state: "VA",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "VA", box1WagesCents: 12_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 400_000, box3UsTreasuryInterestCents: 600_000 }],
      };
      const vaRes = calculateReturn(vaBase);
      const vaDays = Math.floor(allDays * 0.6);
      const vaFedSrc = 8_000_000;
      const vaStateSrc = 7_400_000;
      const vaBoth = requireFirstStateReturn(calculateReturn({
        ...vaBase,
        partYearStates: [{
          state: "VA",
          residency: "part_year",
          residentDays: vaDays,
          stateSourceFederalAgiCents: vaFedSrc,
          stateSourceIncomeCents: vaStateSrc,
        }],
      }));
      const vaBothOracle = oracleCoastalInterior({
        state: "VA", taxYear, filingStatus: "mfj", mode, residency: "part_year",
        resident: vaRes, wagesCents: 12_000_000, treasuryCents: 600_000,
        sourceCents: vaStateSrc, sourceFedAgiCents: vaFedSrc, residentDays: vaDays,
      });
      assert.equal(vaBoth.taxableIncomeCents, vaBothOracle.taxable, `VA fedSrc+stateSrc taxable ${taxYear}/${mode}`);
      assert.equal(vaBoth.totalTaxCents, vaBothOracle.totalTax, `VA fedSrc+stateSrc tax ${taxYear}/${mode}`);
      assert.ok(!vaBoth.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED"));

      const vaFedOnly = requireFirstStateReturn(calculateReturn({
        ...vaBase,
        partYearStates: [{ state: "VA", residency: "part_year", stateSourceFederalAgiCents: vaFedSrc }],
      }));
      const vaFedOnlyOracle = oracleCoastalInterior({
        state: "VA", taxYear, filingStatus: "mfj", mode, residency: "part_year",
        resident: vaRes, wagesCents: 12_000_000, treasuryCents: 600_000, sourceFedAgiCents: vaFedSrc,
      });
      assert.equal(vaFedOnly.taxableIncomeCents, vaFedOnlyOracle.taxable, `VA fedSrcOnly taxable ${taxYear}/${mode}`);
      assert.equal(vaFedOnly.totalTaxCents, vaFedOnlyOracle.totalTax, `VA fedSrcOnly tax ${taxYear}/${mode}`);
      assert.ok(vaFedOnly.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED"));

      const njBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "NJ",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NJ", box1WagesCents: 15_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 300_000, box3UsTreasuryInterestCents: 200_000 }],
      };
      const njRes = calculateReturn(njBase);
      const njWithMonths = requireFirstStateReturn(calculateReturn({
        ...njBase,
        partYearStates: [{ state: "NJ", residency: "part_year", stateSourceIncomeCents: 9_000_000, residentMonths: 7 }],
      }));
      const njWithMonthsOracle = oracleCoastalInterior({
        state: "NJ", taxYear, filingStatus: "single", mode, residency: "part_year",
        resident: njRes, wagesCents: 15_000_000, treasuryCents: 200_000, sourceCents: 9_000_000, residentMonths: 7,
      });
      assert.equal(njWithMonths.taxableIncomeCents, njWithMonthsOracle.taxable, `NJ months taxable ${taxYear}/${mode}`);
      assert.equal(njWithMonths.totalTaxCents, njWithMonthsOracle.totalTax, `NJ months tax ${taxYear}/${mode}`);
      assert.ok(!njWithMonths.warnings.some((w) => w.code === "NJ_RESIDENCY_MONTHS_REQUIRED"));

      const njNoMonths = requireFirstStateReturn(calculateReturn({
        ...njBase,
        partYearStates: [{ state: "NJ", residency: "part_year", stateSourceIncomeCents: 9_000_000 }],
      }));
      assert.ok(njNoMonths.warnings.some((w) => w.code === "NJ_RESIDENCY_MONTHS_REQUIRED"));

      const wiBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "WI",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "WI", box1WagesCents: 9_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Tsy", box1InterestCents: 200_000, box3UsTreasuryInterestCents: 300_000 }],
      };
      const wiRes = calculateReturn(wiBase);
      const wiExcessSrc = wiRes.federal.agiCents + 5_000_000;
      const wiExcess = requireFirstStateReturn(calculateReturn({
        ...wiBase,
        partYearStates: [{ state: "WI", residency: "nonresident", stateSourceIncomeCents: wiExcessSrc }],
      }));
      const wiExcessOracle = oracleCoastalInterior({
        state: "WI", taxYear, filingStatus: "single", mode, residency: "nonresident",
        resident: wiRes, wagesCents: 9_000_000, treasuryCents: 300_000, sourceCents: wiExcessSrc,
      });
      assert.equal(wiExcess.apportionmentRatio, 1, `WI excess ratio ${taxYear}/${mode}`);
      assert.equal(wiExcess.taxableIncomeCents, wiExcessOracle.taxable, `WI excess taxable ${taxYear}/${mode}`);
      assert.equal(wiExcess.totalTaxCents, wiExcessOracle.totalTax, `WI excess tax ${taxYear}/${mode}`);
      assert.ok(wiExcess.totalTaxCents > wiRes.state.totalTaxCents, `WI excess tax > resident ${taxYear}/${mode}`);
      assert.ok(wiExcess.warnings.some((w) => w.code === "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW"));

      const caBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "CA",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "CA", box1WagesCents: 180_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 1_000_000, box3UsTreasuryInterestCents: 500_000 }],
      };
      const caRes = calculateReturn(caBase);
      const caBhstRow = requireFirstStateReturn(calculateReturn({
        ...caBase,
        partYearStates: [{ state: "CA", residency: "nonresident", stateSourceIncomeCents: 140_000_000 }],
      }));
      const caBhstOracle = oracleCoastalInterior({
        state: "CA", taxYear, filingStatus: "single", mode, residency: "nonresident",
        resident: caRes, wagesCents: 180_000_000, treasuryCents: 500_000, sourceCents: 140_000_000,
      });
      const caLine72 = requireLine(caBhstRow.lines, "72", "CA 540NR").amountCents;
      assert.ok(caLine72 > 0, `expected positive CA BHST on 540NR ${taxYear}/${mode}`);
      assert.equal(caBhstRow.taxableIncomeCents, caBhstOracle.taxable, `CA BHST taxable ${taxYear}/${mode}`);
      assert.equal(caBhstRow.totalTaxCents, caBhstOracle.totalTax, `CA BHST tax ${taxYear}/${mode}`);

      const nyBase: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "single",
        state: "NY",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 400_000, box3UsTreasuryInterestCents: 200_000 }],
      };
      const nyRes = calculateReturn(nyBase);
      const nyWorld = nyRes.federal.agiCents - bigLine(200_000, mode);
      const nyAboveSrc = Math.floor((nyWorld * 12_500) / 10_000);
      const nyAboveRow = requireFirstStateReturn(calculateReturn({
        ...nyBase,
        partYearStates: [{ state: "NY", residency: "nonresident", stateSourceIncomeCents: nyAboveSrc }],
      }));
      const nyAboveOracle = oracleCoastalInterior({
        state: "NY", taxYear, filingStatus: "single", mode, residency: "nonresident",
        resident: nyRes, wagesCents: 10_000_000, treasuryCents: 200_000, sourceCents: nyAboveSrc,
      });
      assert.ok(nyAboveRow.apportionmentRatio > 1, `expected NY ratio > 1 ${taxYear}/${mode}`);
      assert.equal(nyAboveRow.taxableIncomeCents, nyAboveOracle.taxable, `NY >1 source taxable ${taxYear}/${mode}`);
      assert.equal(nyAboveRow.totalTaxCents, nyAboveOracle.totalTax, `NY >1 source tax ${taxYear}/${mode}`);
      assert.ok(nyAboveRow.totalTaxCents > nyRes.state.totalTaxCents, `NY >1 tax > resident ${taxYear}/${mode}`);

      const nyExplicitAbove = requireFirstStateReturn(calculateReturn({
        ...nyBase,
        partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 1.35 }],
      }));
      const nyExplicitOracle = oracleCoastalInterior({
        state: "NY", taxYear, filingStatus: "single", mode, residency: "part_year",
        resident: nyRes, wagesCents: 10_000_000, treasuryCents: 200_000, explicitRatio: 1.35,
      });
      assert.equal(nyExplicitAbove.apportionmentRatio, 1.35, `NY explicit >1 ratio ${taxYear}/${mode}`);
      assert.equal(nyExplicitAbove.totalTaxCents, nyExplicitOracle.totalTax, `NY explicit >1 tax ${taxYear}/${mode}`);
      checks += 8;
    }
  }
  return checks;
}

export function verifyCoastalInteriorApportionmentOracles(
  cellCollector?: Map<string, FormalCellExecutionRecord>,
): number {
  let checks = 0;
  const modes: readonly RoundingMode[] = ["cents", "wholeDollar"];
  const scenarios = [
    { wages: 4_500_000, interest: 150_000, treasury: 50_000, gain: 300_000 },
    { wages: 8_500_000, interest: 300_000, treasury: 250_000, gain: 1_200_000 },
    { wages: 28_000_000, interest: 500_000, treasury: 400_000, gain: 3_000_000 },
    { wages: 120_000_000, interest: 1_000_000, treasury: 500_000, gain: 5_000_000 },
  ];
  let idx = 0;
  for (const state of COASTAL_INTERIOR_STATES) {
    for (const taxYear of TAX_YEARS) {
      const allDays = taxYear % 4 === 0 ? 366 : 365;
      for (const oracleStatus of ORACLE_FILING_STATUSES) {
        const filingStatus = oracleSchemaFilingStatus(oracleStatus);
        const isJointSpouse = isOracleJointSpouse(oracleStatus);
        for (const mode of modes) {
          const s = scenarios[idx % scenarios.length];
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
          const fedAgi = resident.federal.agiCents;
          const worldIncome = state === "ID" || state === "SC" || state === "VA" || state === "WI"
            ? fedAgi
            : Math.max(0, fedAgi - bigLine(s.treasury, mode));

          for (const residency of ["part_year", "nonresident"] as const) {
            let cellChecks = 0;
            const fracRatio = [0.3487, 0.5, 0.6513][idx % 3] ?? 0.5;
            const residentDays = (state === "VA" || state === "DC") && residency === "part_year"
              ? Math.max(1, Math.floor(allDays * fracRatio))
              : undefined;
            const residentMonths = state === "NJ" && residency === "part_year"
              ? Math.max(1, Math.min(11, Math.round(12 * fracRatio)))
              : undefined;

            for (const ratioVal of [0, fracRatio, 1]) {
              const effDays = residentDays !== undefined ? (ratioVal === 0 ? 0 : ratioVal === 1 ? allDays : residentDays) : undefined;
              const effMonths = residentMonths !== undefined ? (ratioVal === 0 ? 0 : ratioVal === 1 ? 12 : residentMonths) : undefined;
              const row = requireFirstStateReturn(calculateReturn({
                ...base,
                partYearStates: [{
                  state,
                  residency,
                  apportionmentRatio: ratioVal,
                  ...(effDays !== undefined ? { residentDays: effDays } : {}),
                  ...(effMonths !== undefined ? { residentMonths: effMonths } : {}),
                }],
              }));
              assert.equal(row.formName, expectedFormName(state, residency));
              const oracle = oracleCoastalInterior({
                state, taxYear, filingStatus, isJointSpouse, mode, residency, resident,
                wagesCents: s.wages, treasuryCents: s.treasury, explicitRatio: ratioVal,
                residentDays: effDays, residentMonths: effMonths,
              });
              assert.equal(row.taxableIncomeCents, oracle.taxable, `ratio taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              assert.equal(row.totalTaxCents, oracle.totalTax, `ratio tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}/${ratioVal}`);
              checks++;
              cellChecks++;
            }

            const srcVal = Math.floor((worldIncome * 4123) / 10_000);
            const srcRow = requireFirstStateReturn(calculateReturn({
              ...base,
              partYearStates: [{
                state,
                residency,
                stateSourceIncomeCents: srcVal,
                ...(residentDays !== undefined ? { residentDays } : {}),
                ...(residentMonths !== undefined ? { residentMonths } : {}),
              }],
            }));
            const srcOracle = oracleCoastalInterior({
              state, taxYear, filingStatus, isJointSpouse, mode, residency, resident,
              wagesCents: s.wages, treasuryCents: s.treasury, sourceCents: srcVal,
              residentDays, residentMonths,
            });
            assert.equal(srcRow.taxableIncomeCents, srcOracle.taxable, `source taxable ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
            assert.equal(srcRow.totalTaxCents, srcOracle.totalTax, `source tax ${state}/${taxYear}/${oracleStatus}/${residency}/${mode}`);
            checks++;
            cellChecks++;
            recordFormalCellPass(cellCollector, state, oracleStatus, residency, "formal/states/state-apportionment-coastal-interior-oracle.ts", cellChecks);
          }
          idx++;
        }
      }
    }
  }
  return checks + verifyStateSpecificInputs();
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyCoastalInteriorApportionmentOracles();
  console.log(`Checked ${checks} coastal and interior statutory apportionment oracle cases`);
  console.log("RESULT ok");
}
