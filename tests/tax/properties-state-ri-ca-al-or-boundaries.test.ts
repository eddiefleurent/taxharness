import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import {
  type FilingStatus,
  type RoundingMode,
  type StateCode,
  type TaxReturnInput,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const RECENT_YEARS: readonly TaxYear[] = [2025, 2026];
const ALL_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];
const MODES: readonly RoundingMode[] = ["wholeDollar", "cents"];

function makeReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  roundingMode: RoundingMode,
  extra: Record<string, unknown> = {},
): TaxReturnInput {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus,
    state,
    roundingMode,
    w2s: [{ id: "w1", owner: "primary", employer: "Boundary Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  });
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

function solveForTaxableCents(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  targetTaxableCents: number,
  roundingMode: RoundingMode,
  extra: Record<string, unknown> = {},
): ReturnType<typeof calculateReturn> {
  const step = roundingMode === "wholeDollar" ? 100 : 1;
  let lo = 0;
  let hi = targetTaxableCents + d(90_000);
  while (calculateReturn(makeReturn(state, taxYear, filingStatus, hi, roundingMode, extra)).state.taxableIncomeCents < targetTaxableCents) {
    hi += d(90_000);
  }
  while (lo <= hi) {
    const midSteps = Math.floor((lo / step + hi / step) / 2);
    const mid = midSteps * step;
    const res = calculateReturn(makeReturn(state, taxYear, filingStatus, mid, roundingMode, extra));
    const ti = res.state.taxableIncomeCents;
    if (ti === targetTaxableCents) return res;
    if (ti < targetTaxableCents) lo = mid + step;
    else hi = mid - step;
  }
  throw new Error(`Unable to reach taxableIncomeCents=${targetTaxableCents} for ${state}/${taxYear}/${filingStatus}/${roundingMode}`);
}

function roundRationalBig(num: bigint, den: bigint, mode: RoundingMode): number {
  if (num <= 0n) return 0;
  const unit = mode === "wholeDollar" ? 100n : 1n;
  const scaledDen = den * unit;
  return Number(((num + scaledDen / 2n) / scaledDen) * unit);
}

function progressiveBigTaxCents(
  incomeCents: number,
  edgesDollars: readonly number[],
  ratesMillionths: readonly number[],
  mode: RoundingMode,
): number {
  if (incomeCents <= 0) return 0;
  const inc = BigInt(incomeCents);
  let lower = 0n;
  let taxMillionths = 0n;
  for (let i = 0; i < ratesMillionths.length; i++) {
    const edge = edgesDollars[i];
    const upper = edge === undefined ? inc : inc < BigInt(edge) * 100n ? inc : BigInt(edge) * 100n;
    if (upper > lower) {
      taxMillionths += (upper - lower) * BigInt(ratesMillionths[i] ?? 0);
    }
    if (upper === inc) break;
    lower = upper;
  }
  return roundRationalBig(taxMillionths, 1_000_000n, mode);
}

const CA_RATES = [10_000, 20_000, 40_000, 60_000, 80_000, 93_000, 103_000, 113_000, 123_000] as const;
const CA_EDGES: Record<TaxYear, Record<"single" | "mfj" | "hoh", readonly number[]>> = {
  2022: {
    single: [10_099, 23_942, 37_788, 52_455, 66_295, 338_639, 406_364, 677_275],
    mfj: [20_198, 47_884, 75_576, 104_910, 132_590, 677_278, 812_728, 1_354_550],
    hoh: [20_212, 47_887, 61_730, 76_397, 90_240, 460_547, 552_658, 921_095],
  },
  2023: {
    single: [10_412, 24_684, 38_959, 54_081, 68_350, 349_137, 418_961, 698_271],
    mfj: [20_824, 49_368, 77_918, 108_162, 136_700, 698_274, 837_922, 1_396_542],
    hoh: [20_839, 49_371, 63_644, 78_765, 93_037, 474_824, 569_790, 949_649],
  },
  2024: {
    single: [10_756, 25_499, 40_245, 55_866, 70_606, 360_659, 432_787, 721_314],
    mfj: [21_512, 50_998, 80_490, 111_732, 141_212, 721_318, 865_574, 1_442_628],
    hoh: [21_527, 51_000, 65_744, 81_364, 96_107, 490_493, 588_593, 980_987],
  },
  2025: {
    single: [11_079, 26_264, 41_452, 57_542, 72_724, 371_479, 445_771, 742_953],
    mfj: [22_158, 52_528, 82_904, 115_084, 145_448, 742_958, 891_542, 1_485_906],
    hoh: [22_173, 52_530, 67_716, 83_805, 98_990, 505_208, 606_251, 1_010_417],
  },
  2026: {
    single: [11_456, 27_157, 42_861, 59_498, 75_197, 384_109, 460_927, 768_213],
    mfj: [22_912, 54_314, 85_722, 118_996, 150_394, 768_218, 921_854, 1_536_426],
    hoh: [22_927, 54_316, 70_018, 86_654, 102_356, 522_385, 626_864, 1_044_771],
  },
};

function oracleCaBracketTaxCents(year: TaxYear, status: FilingStatus, taxableCents: number, mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  const sched = status === "mfs" ? "single" : status;
  const edges = CA_EDGES[year][sched];
  if (taxableCents > 10_000_000) {
    return progressiveBigTaxCents(taxableCents, edges, CA_RATES, mode);
  }
  let midpoint: number;
  if (taxableCents < 5_100) midpoint = 2_500;
  else if (taxableCents >= 9_995_100) midpoint = 9_997_500;
  else midpoint = 5_100 + Math.floor((taxableCents - 5_100) / 10_000) * 10_000 + 4_900;
  return progressiveBigTaxCents(midpoint, edges, CA_RATES, "wholeDollar");
}

const RI_RATES = [37_500, 47_500, 59_900] as const;
const RI_EDGES: Record<TaxYear, readonly [number, number]> = {
  2022: [68_200, 155_050],
  2023: [73_450, 166_950],
  2024: [77_450, 176_050],
  2025: [79_900, 181_650],
  2026: [82_050, 186_450],
};

function oracleRiTaxCents(year: TaxYear, taxableCents: number, mode: RoundingMode): number {
  if (taxableCents <= 0) return 0;
  if (taxableCents >= 10_000_000) {
    return progressiveBigTaxCents(taxableCents, RI_EDGES[year], RI_RATES, mode);
  }
  if (taxableCents < 5_000) return 0;
  const midpoint = Math.floor(taxableCents / 5_000) * 5_000 + 2_500;
  return progressiveBigTaxCents(midpoint, RI_EDGES[year], RI_RATES, "wholeDollar");
}

const OR_RATES = [47_500, 67_500, 87_500, 99_000] as const;
const OR_SINGLE_EDGES: Record<TaxYear, readonly number[]> = {
  2022: [3_750, 9_450, 125_000],
  2023: [4_050, 10_200, 125_000],
  2024: [4_300, 10_750, 125_000],
  2025: [4_400, 11_100, 125_000],
  2026: [4_550, 11_400, 125_000],
};

function oracleOrTaxCents(year: TaxYear, status: FilingStatus, taxableCents: number): number {
  if (taxableCents < 2_000) return 0;
  let effectiveCents: number;
  if (taxableCents < 5_000) effectiveCents = 3_500;
  else if (taxableCents < 10_000) effectiveCents = 7_500;
  else if (taxableCents >= 5_000_000) effectiveCents = taxableCents;
  else effectiveCents = Math.floor(taxableCents / 10_000) * 10_000 + 5_000;
  const joint = status === "mfj" || status === "hoh";
  const edges = OR_SINGLE_EDGES[year].map((edge) => (joint ? edge * 2 : edge));
  const inc = BigInt(effectiveCents);
  let lower = 0n;
  let totalCents = 0;
  for (let i = 0; i < OR_RATES.length; i++) {
    const edge = edges[i];
    const upper = edge === undefined ? inc : inc < BigInt(edge) * 100n ? inc : BigInt(edge) * 100n;
    if (upper > lower) {
      totalCents += roundRationalBig((upper - lower) * BigInt(OR_RATES[i] ?? 0), 1_000_000n, "wholeDollar");
    }
    if (upper === inc) break;
    lower = upper;
  }
  return totalCents;
}

function oracleOrLocalCents(
  status: FilingStatus,
  taxableCents: number,
  metro: boolean,
  pfa: boolean,
  mode: RoundingMode,
): { metroShsCents: number; multnomahPfaCents: number; totalCents: number } {
  const high = status === "mfj" || status === "hoh";
  const lower = high ? 20_000_000n : 12_500_000n;
  const upper = high ? 40_000_000n : 25_000_000n;
  const ti = BigInt(Math.max(0, taxableCents));
  const overLower = ti > lower ? ti - lower : 0n;
  const overUpper = ti > upper ? ti - upper : 0n;
  const band = overLower < upper - lower ? overLower : upper - lower;
  const metroShsCents = metro ? roundRationalBig(overLower, 100n, mode) : 0;
  const multnomahPfaCents = pfa ? roundRationalBig(band * 15n, 1_000n, mode) + roundRationalBig(overUpper * 30n, 1_000n, mode) : 0;
  return { metroShsCents, multnomahPfaCents, totalCents: metroShsCents + multnomahPfaCents };
}

function oracleAlTaxCents(status: FilingStatus, taxableCents: number, mode: RoundingMode, qss = false): number {
  const joint = status === "mfj" && !qss;
  const edges = joint ? [1_000, 6_000] : [500, 3_000];
  return progressiveBigTaxCents(taxableCents, edges, [20_000, 40_000, 50_000], mode);
}

describe("California Form 540 tax-table and $100,000 schedule switchover boundaries (2022–2026)", () => {
  it("matches FTB Form 540 $1–$50, $51–$150, $99,951–$100,000 rows and $100,001 switchover across 2022–2026", () => {
    for (const year of TAX_YEARS) {
      for (const status of ALL_STATUSES) {
        const wholeTargets = [0, d(1), d(50), d(51), d(150), d(151), d(99_950), d(99_951), d(100_000), d(100_001), d(100_100)];
        let prevWhole = -1;
        for (const ti of wholeTargets) {
          const st = solveForTaxableCents("CA", year, status, ti, "wholeDollar").state;
          const actual = lineCents(st.lines, "31");
          const expected = oracleCaBracketTaxCents(year, status, ti, "wholeDollar");
          expect(actual).toBe(expected);
          expect(actual % 100).toBe(0);
          expect(actual).toBeGreaterThanOrEqual(prevWhole);
          prevWhole = actual;
        }

        const centsTargets = [
          0, 1, 5_000, 5_099, 5_100, 15_000, 15_099, 15_100, 9_995_000, 9_995_099, 9_995_100, 9_999_999, 10_000_000, 10_000_001, 10_000_100,
        ];
        let prevCents = -1;
        for (const ti of centsTargets) {
          const st = solveForTaxableCents("CA", year, status, ti, "cents").state;
          const actual = lineCents(st.lines, "31");
          const expected = oracleCaBracketTaxCents(year, status, ti, "cents");
          expect(actual).toBe(expected);
          if (ti <= 10_000_000) expect(actual % 100).toBe(0);
          expect(actual).toBeGreaterThanOrEqual(prevCents);
          prevCents = actual;
        }
      }
    }
  });

  it("matches published FTB 2025–2026 top table row ($99,951–$100,000) and randomized bands in both modes", () => {
    const publishedTopRow: Record<2025 | 2026, Record<"single" | "mfj" | "hoh", number>> = {
      2025: { single: d(5_736), mfj: d(3_068), hoh: d(3_708) },
      2026: { single: d(5_615), mfj: d(2_969), hoh: d(3_549) },
    };
    for (const year of [2025, 2026] as const) {
      for (const status of ["single", "mfj", "hoh"] as const) {
        for (const mode of MODES) {
          const atLow = solveForTaxableCents("CA", year, status, d(99_951), mode).state;
          const atHigh = solveForTaxableCents("CA", year, status, d(100_000), mode).state;
          expect(lineCents(atLow.lines, "31")).toBe(publishedTopRow[year][status]);
          expect(lineCents(atHigh.lines, "31")).toBe(publishedTopRow[year][status]);
        }
      }
    }
    runProperty({
      name: "CA 2025-2026 exact BigInt table and schedule parity",
      runs: 60,
      baseSeed: 0xca_2026,
      generate: (rng) => ({
        year: rng.pick(RECENT_YEARS),
        status: rng.pick(ALL_STATUSES),
        mode: rng.pick(MODES),
        above: rng.bool(),
        band: rng.int(0, 998),
        offsetDollars: rng.int(0, 99),
        offsetCents: rng.int(0, 99),
        excessDollars: rng.int(1, 50_000),
      }),
      check: ({ year, status, mode, above, band, offsetDollars, offsetCents, excessDollars }) => {
        const ti = above
          ? d(100_000 + excessDollars) + (mode === "cents" ? offsetCents : 0)
          : d(51 + band * 100 + offsetDollars) + (mode === "cents" ? offsetCents : 0);
        const st = solveForTaxableCents("CA", year, status, ti, mode).state;
        expect(lineCents(st.lines, "31")).toBe(oracleCaBracketTaxCents(year, status, ti, mode));
      },
    });
  });
});

describe("Rhode Island Form RI-1040 $50-band tax table and $100,000 switchover boundaries (2025–2026)", () => {
  it("enforces $0–$49 zero tax, $50–$99 opening row, $99,950–$99,999 top row, and $100,000 schedule switchover", () => {
    const publishedLastRow: Record<2025 | 2026, number> = { 2025: d(3_950), 2026: d(3_928) };
    for (const year of [2025, 2026] as const) {
      for (const status of ALL_STATUSES) {
        const wholeTargets = [0, d(49), d(50), d(99), d(100), d(149), d(150), d(99_950), d(99_999), d(100_000), d(100_001)];
        let prevWhole = -1;
        for (const ti of wholeTargets) {
          const st = solveForTaxableCents("RI", year, status, ti, "wholeDollar").state;
          const expected = oracleRiTaxCents(year, ti, "wholeDollar");
          expect(st.totalTaxCents).toBe(expected);
          expect(st.totalTaxCents % 100).toBe(0);
          expect(st.totalTaxCents).toBeGreaterThanOrEqual(prevWhole);
          prevWhole = st.totalTaxCents;
        }

        const centsTargets = [0, 4_999, 5_000, 9_999, 10_000, 9_995_000, 9_999_999, 10_000_000, 10_000_001, 10_000_100];
        let prevCents = -1;
        for (const ti of centsTargets) {
          const st = solveForTaxableCents("RI", year, status, ti, "cents").state;
          const expected = oracleRiTaxCents(year, ti, "cents");
          expect(st.totalTaxCents).toBe(expected);
          if (ti < 10_000_000) expect(st.totalTaxCents % 100).toBe(0);
          expect(st.totalTaxCents).toBeGreaterThanOrEqual(prevCents);
          prevCents = st.totalTaxCents;
        }

        expect(solveForTaxableCents("RI", year, status, d(49), "wholeDollar").state.totalTaxCents).toBe(0);
        expect(solveForTaxableCents("RI", year, status, d(50), "wholeDollar").state.totalTaxCents).toBe(d(3));
        expect(solveForTaxableCents("RI", year, status, d(99), "wholeDollar").state.totalTaxCents).toBe(d(3));
        expect(solveForTaxableCents("RI", year, status, d(99_950), "wholeDollar").state.totalTaxCents).toBe(publishedLastRow[year]);
        expect(solveForTaxableCents("RI", year, status, d(99_999), "wholeDollar").state.totalTaxCents).toBe(publishedLastRow[year]);
      }
    }
    expect(solveForTaxableCents("RI", 2026, "single", d(100_000), "cents").state.totalTaxCents).toBe(392_950);
    expect(solveForTaxableCents("RI", 2026, "single", d(100_000), "wholeDollar").state.totalTaxCents).toBe(d(3_930));
  });

  it("matches exact BigInt RI tax oracle on randomized $50 bands and above-$100k incomes across 2025–2026", () => {
    runProperty({
      name: "RI 2025-2026 exact BigInt table and worksheet parity",
      runs: 60,
      baseSeed: 0x91_2026,
      generate: (rng) => ({
        year: rng.pick(RECENT_YEARS),
        status: rng.pick(ALL_STATUSES),
        mode: rng.pick(MODES),
        above: rng.bool(),
        band: rng.int(0, 1_999),
        offsetDollars: rng.int(0, 49),
        offsetCents: rng.int(0, 99),
        excessDollars: rng.int(0, 120_000),
      }),
      check: ({ year, status, mode, above, band, offsetDollars, offsetCents, excessDollars }) => {
        const ti = above
          ? d(100_000 + excessDollars) + (mode === "cents" ? offsetCents : 0)
          : d(band * 50 + offsetDollars) + (mode === "cents" ? offsetCents : 0);
        const st = solveForTaxableCents("RI", year, status, ti, mode).state;
        expect(st.totalTaxCents).toBe(oracleRiTaxCents(year, ti, mode));
      },
    });
  });
});

describe("Alabama Form 40 bracket rounding, phaseout, and whole-dollar overtime boundaries (2025–2026)", () => {
  it("matches Ala. Code § 40-18-5 exact BigInt progressive tax across bracket edges in wholeDollar and cents modes", () => {
    for (const year of RECENT_YEARS) {
      for (const status of ALL_STATUSES) {
        for (const mode of MODES) {
          const targets =
            mode === "wholeDollar"
              ? [0, d(49), d(50), d(100), d(500), d(1_000), d(3_000), d(6_000), d(48_835), d(99_950), d(100_000), d(100_001)]
              : [0, 4_999, 5_000, 50_000, 50_001, 100_000, 300_000, 600_000, 9_999_999, 10_000_000, 10_000_001];
          let prevTax = -1;
          for (const ti of targets) {
            const st = solveForTaxableCents("AL", year, status, ti, mode).state;
            const expected = oracleAlTaxCents(status, ti, mode);
            expect(st.totalTaxCents).toBe(expected);
            if (mode === "wholeDollar") expect(st.totalTaxCents % 100).toBe(0);
            expect(st.totalTaxCents).toBeGreaterThanOrEqual(prevTax);
            prevTax = st.totalTaxCents;
          }
        }
      }
    }
  });

  it("rounds 2026 AL overtime deduction to whole dollars in wholeDollar mode so AGI line 10 and deduction phaseout stay aligned", () => {
    const res = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      state: "AL",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Gulf Coast Co",
          box1WagesCents: d(26_500),
          box2FedWithheldCents: 0,
          qualifiedOvertimeCents: 50_049,
        },
      ],
    }).state;
    expect(lineCents(res.lines, "10")).toBe(d(26_000));
    expect(lineCents(res.lines, "3")).toBe(d(2_975));
    expect(res.totalTaxCents).toBe(oracleAlTaxCents("single", res.taxableIncomeCents, "wholeDollar"));

    const mfjRes = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "AL",
      roundingMode: "wholeDollar",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Gulf Coast Co",
          box1WagesCents: d(15_500),
          box2FedWithheldCents: 0,
          qualifiedOvertimeCents: 50_049,
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "Mobile Tech",
          box1WagesCents: d(11_500),
          box2FedWithheldCents: 0,
          qualifiedOvertimeCents: 50_049,
        },
      ],
    }).state;
    expect(lineCents(mfjRes.lines, "10")).toBe(d(26_000));
    expect(lineCents(mfjRes.lines, "3")).toBe(d(8_325));
    expect(mfjRes.totalTaxCents).toBe(oracleAlTaxCents("mfj", mfjRes.taxableIncomeCents, "wholeDollar"));
  });

  it("preserves wholeDollar vs cents parity and exact BigInt tax on randomized AL resident and nonresident returns", () => {
    runProperty({
      name: "AL 2025-2026 resident and nonresident BigInt parity",
      runs: 60,
      baseSeed: 0xa1_2026,
      generate: (rng) => ({
        year: rng.pick(RECENT_YEARS),
        status: rng.pick(ALL_STATUSES),
        wagesDollars: rng.int(10_000, 160_000),
        mode: rng.pick(MODES),
        centsTail: rng.int(0, 99),
      }),
      check: ({ year, status, wagesDollars, mode, centsTail }) => {
        const res = calculateReturn(makeReturn("AL", year, status, d(wagesDollars) + (mode === "cents" ? centsTail : 0), mode)).state;
        expect(res.totalTaxCents).toBe(oracleAlTaxCents(status, res.taxableIncomeCents, mode));
        if (mode === "wholeDollar") {
          const centsRes = calculateReturn(makeReturn("AL", year, status, d(wagesDollars), "cents")).state;
          expect(Math.abs(res.totalTaxCents - centsRes.totalTaxCents)).toBeLessThanOrEqual(100);
        }
        const nrRes = calculateReturn(
          makeReturn("AL", year, status, d(wagesDollars), mode, {
            partYearStates: [{ state: "AL", residency: "nonresident", apportionmentRatio: 0.5 }],
          }),
        );
        const alNr = nrRes.stateReturns?.find((row) => row.code === "AL");
        if (!alNr) throw new Error("Expected AL nonresident row");
        expect(alNr.totalTaxCents).toBe(oracleAlTaxCents(status, alNr.taxableIncomeCents, mode));
      },
    });
  });
});

describe("Oregon Form OR-40 tax-table, $50,000 switchover, and Metro SHS / Multnomah PFA boundaries (2025–2026)", () => {
  it("enforces $0–$19, $20–$49, $50–$99, $100–$199, $49,900–$49,999 rows and $50,000 chart switchover in 2025–2026", () => {
    const publishedChartAt50k: Record<2025 | 2026, { single: number; mfj: number }> = {
      2025: { single: d(4_065), mfj: d(3_756) },
      2026: { single: d(4_056), mfj: d(3_737) },
    };
    for (const year of [2025, 2026] as const) {
      for (const status of ALL_STATUSES) {
        const expected50k = status === "mfj" || status === "hoh" ? publishedChartAt50k[year].mfj : publishedChartAt50k[year].single;
        for (const mode of MODES) {
          const targets =
            mode === "wholeDollar"
              ? [0, d(19), d(20), d(49), d(50), d(99), d(100), d(199), d(200), d(49_900), d(49_999), d(50_000), d(50_001)]
              : [0, 1_999, 2_000, 4_999, 5_000, 9_999, 10_000, 4_990_000, 4_999_999, 5_000_000, 5_000_001, 5_000_100];
          let prev = -1;
          for (const ti of targets) {
            const st = solveForTaxableCents("OR", year, status, ti, mode).state;
            const taxBeforeExemption = lineCents(st.lines, "20");
            const expected = oracleOrTaxCents(year, status, ti);
            expect(taxBeforeExemption).toBe(expected);
            expect(taxBeforeExemption % 100).toBe(0);
            expect(taxBeforeExemption).toBeGreaterThanOrEqual(prev);
            prev = taxBeforeExemption;
          }
          expect(lineCents(solveForTaxableCents("OR", year, status, d(19), mode).state.lines, "20")).toBe(0);
          expect(lineCents(solveForTaxableCents("OR", year, status, d(20), mode).state.lines, "20")).toBe(d(2));
          expect(lineCents(solveForTaxableCents("OR", year, status, d(49), mode).state.lines, "20")).toBe(d(2));
          expect(lineCents(solveForTaxableCents("OR", year, status, d(50), mode).state.lines, "20")).toBe(d(4));
          expect(lineCents(solveForTaxableCents("OR", year, status, d(99), mode).state.lines, "20")).toBe(d(4));
          expect(lineCents(solveForTaxableCents("OR", year, status, d(50_000), mode).state.lines, "20")).toBe(expected50k);
        }
      }
    }
    expect(lineCents(solveForTaxableCents("OR", 2025, "single", d(125_000), "wholeDollar").state.lines, "20")).toBe(d(10_627));
    expect(lineCents(solveForTaxableCents("OR", 2025, "mfj", d(250_000), "wholeDollar").state.lines, "20")).toBe(d(21_256));
  });

  it("enforces exact Multnomah PFA ($125k/$200k/$250k/$400k) and Metro SHS ($125k/$200k) boundaries in both modes across 2025–2026", () => {
    const residency = { orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } };
    const statusBounds: readonly { status: FilingStatus; lower: number; upper: number; extra?: Record<string, unknown> }[] = [
      { status: "single", lower: 125_000, upper: 250_000 },
      { status: "mfs", lower: 125_000, upper: 250_000 },
      { status: "mfj", lower: 200_000, upper: 400_000 },
      { status: "hoh", lower: 200_000, upper: 400_000 },
      { status: "mfj", lower: 200_000, upper: 400_000, extra: { qualifyingSurvivingSpouse: true } },
    ];
    for (const year of RECENT_YEARS) {
      for (const { status, lower, upper, extra } of statusBounds) {
        const merged = { ...extra, ...residency };
        for (const mode of MODES) {
          const probeDollars = [
            lower - 1,
            lower,
            lower + 1,
            lower + 33,
            lower + 34,
            lower + 49,
            lower + 50,
            upper - 1,
            upper,
            upper + 16,
            upper + 17,
            upper + 100,
          ];
          for (const targetDollars of probeDollars) {
            const st = solveForTaxableCents("OR", year, status, d(targetDollars), mode, merged).state;
            const exp = oracleOrLocalCents(status, d(targetDollars), true, true, mode);
            expect(lineCents(st.lines, "or-metro-shs")).toBe(exp.metroShsCents);
            expect(lineCents(st.lines, "or-multnomah-pfa")).toBe(exp.multnomahPfaCents);
            expect(lineCents(st.lines, "or-local-total")).toBe(exp.totalCents);
            expect(st.localTaxCents).toBe(exp.totalCents);
            expect(st.warnings.some((w) => w.code === "OR_LOCAL_TAX_SEPARATE_RETURN")).toBe(exp.totalCents > 0);
            expect(st.warnings.some((w) => w.code === "OR_LOCAL_TAX_NOT_INCLUDED")).toBe(false);
          }
          const omittedAt = solveForTaxableCents("OR", year, status, d(lower), mode, extra ?? {}).state;
          const omittedOver = solveForTaxableCents("OR", year, status, d(lower + 1), mode, extra ?? {}).state;
          expect(omittedAt.warnings.some((w) => w.code === "OR_LOCAL_TAX_NOT_INCLUDED")).toBe(false);
          expect(omittedOver.warnings.some((w) => w.code === "OR_LOCAL_TAX_NOT_INCLUDED")).toBe(true);
        }
      }
    }
  });

  it("matches exact BigInt OR state and local tax oracles on randomized 2025–2026 inputs", () => {
    runProperty({
      name: "OR 2025-2026 state table/chart and local SHS/PFA BigInt parity",
      runs: 60,
      baseSeed: 0x09_2026,
      generate: (rng) => ({
        year: rng.pick(RECENT_YEARS),
        status: rng.pick(ALL_STATUSES),
        mode: rng.pick(MODES),
        metro: rng.bool(),
        pfa: rng.bool(),
        wagesDollars: rng.int(10_000, 480_000),
        centsTail: rng.int(0, 99),
      }),
      check: ({ year, status, mode, metro, pfa, wagesDollars, centsTail }) => {
        const res = calculateReturn(
          makeReturn("OR", year, status, d(wagesDollars) + (mode === "cents" ? centsTail : 0), mode, {
            orLocalResidency: { metroShsResident: metro, multnomahPfaResident: pfa },
          }),
        ).state;
        expect(lineCents(res.lines, "20")).toBe(oracleOrTaxCents(year, status, res.taxableIncomeCents));
        const expLocal = oracleOrLocalCents(status, res.taxableIncomeCents, metro, pfa, mode);
        expect(res.localTaxCents).toBe(expLocal.totalCents);
        if (metro) expect(lineCents(res.lines, "or-metro-shs")).toBe(expLocal.metroShsCents);
        if (pfa) expect(lineCents(res.lines, "or-multnomah-pfa")).toBe(expLocal.multnomahPfaCents);
      },
    });
  });
});
