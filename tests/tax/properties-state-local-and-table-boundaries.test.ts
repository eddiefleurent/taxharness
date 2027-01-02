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

function makeReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  roundingMode: RoundingMode = "wholeDollar",
  extra: Record<string, unknown> = {},
): TaxReturnInput {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus,
    state,
    roundingMode,
    w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    ...extra,
  });
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

function solveWagesForTaxableCents(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  targetTaxableCents: number,
  roundingMode: RoundingMode = "wholeDollar",
  extra: Record<string, unknown> = {},
): { wagesCents: number; result: ReturnType<typeof calculateReturn> } {
  let lo = targetTaxableCents;
  let hi = targetTaxableCents + d(80_000);
  while (calculateReturn(makeReturn(state, taxYear, filingStatus, hi, roundingMode, extra)).state.taxableIncomeCents < targetTaxableCents) {
    hi += d(80_000);
  }
  let bestWages = hi;
  let bestResult = calculateReturn(makeReturn(state, taxYear, filingStatus, hi, roundingMode, extra));
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const res = calculateReturn(makeReturn(state, taxYear, filingStatus, mid, roundingMode, extra));
    const ti = res.state.taxableIncomeCents;
    if (ti === targetTaxableCents) {
      return { wagesCents: mid, result: res };
    }
    if (Math.abs(ti - targetTaxableCents) < Math.abs(bestResult.state.taxableIncomeCents - targetTaxableCents)) {
      bestWages = mid;
      bestResult = res;
    }
    if (ti < targetTaxableCents) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return { wagesCents: bestWages, result: bestResult };
}

function independentProgressiveTaxCents(
  incomeCents: number,
  edgesDollars: readonly number[],
  ratesMillionths: readonly number[],
  mode: "wholeDollar" | "cents" | "perBracket",
): number {
  if (incomeCents <= 0) return 0;
  let lower = 0;
  let totalMillionths = 0n;
  let perBracketCents = 0;
  for (let i = 0; i < ratesMillionths.length; i++) {
    const upper = i < edgesDollars.length ? Math.min(incomeCents, d(edgesDollars[i] ?? 0)) : incomeCents;
    if (upper > lower) {
      const slice = BigInt(upper - lower) * BigInt(ratesMillionths[i] ?? 0);
      if (mode === "perBracket") {
        perBracketCents += Number((slice + 500_000n) / 1_000_000n);
      } else {
        totalMillionths += slice;
      }
    }
    if (upper === incomeCents) break;
    lower = upper;
  }
  if (mode === "perBracket") return perBracketCents;
  if (mode === "wholeDollar") {
    return Number((totalMillionths + 50_000_000n) / 100_000_000n) * 100;
  }
  return Number((totalMillionths + 500_000n) / 1_000_000n);
}

describe("Minnesota TY2025-TY2026 tax-table ceiling and opening-row boundaries", () => {
  const MN_2025_EDGES: Record<FilingStatus, readonly number[]> = {
    single: [32_570, 106_990, 198_630],
    mfj: [47_620, 189_180, 330_410],
    mfs: [23_810, 94_590, 165_205],
    hoh: [40_100, 161_130, 264_050],
  };
  const MN_2026_EDGES: Record<FilingStatus, readonly number[]> = {
    single: [33_310, 109_430, 203_150],
    mfj: [48_700, 193_480, 337_930],
    mfs: [24_350, 96_740, 168_965],
    hoh: [41_010, 164_800, 270_060],
  };
  const MN_RATES = [53_500, 68_000, 78_500, 98_500] as const;

  it("enforces $0 tax below $20 and $3 for $20-$99 in TY2025 and TY2026", () => {
    for (const year of [2025, 2026] as const) {
      for (const status of ["single", "mfj", "mfs", "hoh"] as const) {
        const below = solveWagesForTaxableCents("MN", year, status, d(19)).result.state;
        const at20 = solveWagesForTaxableCents("MN", year, status, d(20)).result.state;
        const at99 = solveWagesForTaxableCents("MN", year, status, d(99)).result.state;
        const at100 = solveWagesForTaxableCents("MN", year, status, d(100)).result.state;
        expect(below.taxableIncomeCents).toBe(d(19));
        expect(lineCents(below.lines, "10")).toBe(0);
        expect(at20.taxableIncomeCents).toBe(d(20));
        expect(lineCents(at20.lines, "10")).toBe(d(3));
        expect(at99.taxableIncomeCents).toBe(d(99));
        expect(lineCents(at99.lines, "10")).toBe(d(3));
        expect(at100.taxableIncomeCents).toBe(d(100));
        expect(lineCents(at100.lines, "10")).toBe(d(8));
      }
    }
  });

  it("matches official TY2025 Form M1 Tax Table at $86,700-$86,799 and switches to Tax Rate Schedules at $86,800", () => {
    const officialTopRowDollars: Record<FilingStatus, number> = { single: 5_427, mfj: 5_209, mfs: 5_554, hoh: 5_318 };
    for (const status of ["single", "mfj", "mfs", "hoh"] as const) {
      const topTable = solveWagesForTaxableCents("MN", 2025, status, d(86_799)).result.state;
      const atCeilingWhole = solveWagesForTaxableCents("MN", 2025, status, d(86_800), "wholeDollar").result.state;
      const atCeilingCents = solveWagesForTaxableCents("MN", 2025, status, d(86_800), "cents").result.state;
      const expectedScheduleWhole = independentProgressiveTaxCents(d(86_800), MN_2025_EDGES[status], MN_RATES, "wholeDollar");
      const expectedScheduleCents = independentProgressiveTaxCents(d(86_800), MN_2025_EDGES[status], MN_RATES, "perBracket");
      expect(topTable.taxableIncomeCents).toBe(d(86_799));
      expect(lineCents(topTable.lines, "10")).toBe(d(officialTopRowDollars[status]));
      expect(atCeilingWhole.taxableIncomeCents).toBe(d(86_800));
      expect(lineCents(atCeilingWhole.lines, "10")).toBe(expectedScheduleWhole);
      expect(atCeilingCents.taxableIncomeCents).toBe(d(86_800));
      expect(lineCents(atCeilingCents.lines, "10")).toBe(expectedScheduleCents);
      expect(lineCents(atCeilingWhole.lines, "10")).toBeGreaterThanOrEqual(lineCents(topTable.lines, "10"));
      expect(lineCents(atCeilingCents.lines, "10")).toBeGreaterThanOrEqual(lineCents(topTable.lines, "10"));
    }
  });

  it("switches TY2026 MN Form M1 from $100-band tax table to Tax Rate Schedules at $90,000", () => {
    for (const status of ["single", "mfj", "mfs", "hoh"] as const) {
      const below = solveWagesForTaxableCents("MN", 2026, status, d(89_999), "wholeDollar").result.state;
      const atCeiling = solveWagesForTaxableCents("MN", 2026, status, d(90_000), "wholeDollar").result.state;
      const atCeilingCents = solveWagesForTaxableCents("MN", 2026, status, d(90_000), "cents").result.state;
      const expectedTopTable = independentProgressiveTaxCents(d(89_950), MN_2026_EDGES[status], MN_RATES, "wholeDollar");
      const expectedScheduleWhole = independentProgressiveTaxCents(d(90_000), MN_2026_EDGES[status], MN_RATES, "wholeDollar");
      const expectedScheduleCents = independentProgressiveTaxCents(d(90_000), MN_2026_EDGES[status], MN_RATES, "perBracket");
      expect(lineCents(below.lines, "10")).toBe(expectedTopTable);
      expect(lineCents(atCeiling.lines, "10")).toBe(expectedScheduleWhole);
      expect(lineCents(atCeilingCents.lines, "10")).toBe(expectedScheduleCents);
      expect(lineCents(atCeiling.lines, "10")).toBeGreaterThanOrEqual(lineCents(below.lines, "10"));
      expect(lineCents(atCeilingCents.lines, "10")).toBeGreaterThanOrEqual(lineCents(below.lines, "10"));
    }
  });

  it("switches TY2022-TY2024 MN Form M1 from $100-band tax table to Tax Rate Schedules at $90,000", () => {
    const priorEdges: Record<2022 | 2023 | 2024, Record<FilingStatus, readonly number[]>> = {
      2022: {
        single: [28_080, 92_230, 171_220],
        mfj: [41_050, 163_060, 284_810],
        hoh: [34_570, 138_890, 227_600],
        mfs: [20_525, 81_530, 142_405],
      },
      2023: {
        single: [30_070, 98_760, 183_340],
        mfj: [43_950, 174_610, 304_970],
        hoh: [37_010, 148_730, 243_720],
        mfs: [21_975, 87_305, 152_485],
      },
      2024: {
        single: [31_690, 104_090, 193_240],
        mfj: [46_330, 184_040, 321_450],
        hoh: [39_010, 156_760, 256_880],
        mfs: [23_165, 92_020, 160_725],
      },
    };
    for (const year of [2022, 2023, 2024] as const) {
      for (const status of ["single", "mfj", "mfs", "hoh"] as const) {
        const below = solveWagesForTaxableCents("MN", year, status, d(89_999), "wholeDollar").result.state;
        const atCeiling = solveWagesForTaxableCents("MN", year, status, d(90_000), "wholeDollar").result.state;
        const atCeilingCents = solveWagesForTaxableCents("MN", year, status, d(90_000), "cents").result.state;
        const expectedTopTable = independentProgressiveTaxCents(d(89_950), priorEdges[year][status], MN_RATES, "wholeDollar");
        const expectedScheduleWhole = independentProgressiveTaxCents(d(90_000), priorEdges[year][status], MN_RATES, "wholeDollar");
        const expectedScheduleCents = independentProgressiveTaxCents(d(90_000), priorEdges[year][status], MN_RATES, "perBracket");
        expect(lineCents(below.lines, "10")).toBe(expectedTopTable);
        expect(lineCents(atCeiling.lines, "10")).toBe(expectedScheduleWhole);
        expect(lineCents(atCeilingCents.lines, "10")).toBe(expectedScheduleCents);
        expect(lineCents(atCeiling.lines, "10")).toBeGreaterThanOrEqual(lineCents(below.lines, "10"));
        expect(lineCents(atCeilingCents.lines, "10")).toBeGreaterThanOrEqual(lineCents(below.lines, "10"));
      }
    }
  });

  it("uses published TY2025-TY2026 MN Tax Rate Schedule base amounts at whole-dollar rounding boundaries", () => {
    const mfs2025Whole = solveWagesForTaxableCents("MN", 2025, "mfs", d(96_547), "wholeDollar").result.state;
    const mfs2025Cents = solveWagesForTaxableCents("MN", 2025, "mfs", d(96_547), "cents").result.state;
    expect(mfs2025Whole.taxableIncomeCents).toBe(d(96_547));
    expect(lineCents(mfs2025Whole.lines, "10")).toBe(d(6_241));
    expect(lineCents(mfs2025Cents.lines, "10")).toBe(624_050);

    const single2026Cases = [
      { taxableDollars: 90_066, wholeDollarCents: d(5_641), centsModeCents: 564_150 },
      { taxableDollars: 90_169, wholeDollarCents: d(5_649), centsModeCents: 564_850 },
    ];
    for (const { taxableDollars, wholeDollarCents, centsModeCents } of single2026Cases) {
      const wd = solveWagesForTaxableCents("MN", 2026, "single", d(taxableDollars), "wholeDollar").result.state;
      const cents = solveWagesForTaxableCents("MN", 2026, "single", d(taxableDollars), "cents").result.state;
      expect(wd.taxableIncomeCents).toBe(d(taxableDollars));
      expect(lineCents(wd.lines, "10")).toBe(wholeDollarCents);
      expect(lineCents(cents.lines, "10")).toBe(centsModeCents);
    }
  });
});

describe("State $50/$100 tax-table band midpoint monotonicity and ceiling switchovers", () => {
  const TABLE_STATES: readonly { code: StateCode; bandDollars: number; ceilingDollars: number; extra?: Record<string, unknown> }[] = [
    { code: "OR", bandDollars: 100, ceilingDollars: 50_000 },
    { code: "WI", bandDollars: 100, ceilingDollars: 100_000 },
    { code: "NY", bandDollars: 50, ceilingDollars: 65_000 },
    { code: "MD", bandDollars: 50, ceilingDollars: 100_000, extra: { mdCounty: "Montgomery" } },
    { code: "NJ", bandDollars: 50, ceilingDollars: 100_000 },
    { code: "RI", bandDollars: 50, ceilingDollars: 100_000 },
    { code: "CT", bandDollars: 50, ceilingDollars: 102_000 },
    { code: "SC", bandDollars: 100, ceilingDollars: 100_000 },
  ];

  it("maintains monotonicity, non-negativity, and whole-dollar multiples across band and ceiling edges", () => {
    for (const { code, bandDollars, ceilingDollars, extra } of TABLE_STATES) {
      for (const mode of ["wholeDollar", "cents"] as const) {
        const probePoints = [
          d(49_900),
          d(49_950),
          d(49_999),
          d(50_000),
          d(50_001),
          d(ceilingDollars - bandDollars),
          d(ceilingDollars - 1),
          d(ceilingDollars),
          d(ceilingDollars + 1),
        ];
        const uniqueSorted = [...new Set(probePoints)].sort((a, b) => a - b);
        let prevTax = -1;
        let prevTi = -1;
        for (const targetCents of uniqueSorted) {
          const { result } = solveWagesForTaxableCents(code, 2025, "single", targetCents, mode, extra);
          const { taxableIncomeCents, totalTaxCents } = result.state;
          expect(totalTaxCents).toBeGreaterThanOrEqual(0);
          if (mode === "wholeDollar") {
            expect(totalTaxCents % 100).toBe(0);
          }
          if (taxableIncomeCents > prevTi) {
            expect(totalTaxCents).toBeGreaterThanOrEqual(prevTax);
            prevTax = totalTaxCents;
            prevTi = taxableIncomeCents;
          }
        }
      }
    }
  });

  it("holds constant within a $50/$100 printed table band and steps cleanly at the next band edge", () => {
    const orStart = solveWagesForTaxableCents("OR", 2025, "single", d(49_900), "wholeDollar").result.state;
    const orEnd = solveWagesForTaxableCents("OR", 2025, "single", d(49_999), "wholeDollar").result.state;
    const orCeiling = solveWagesForTaxableCents("OR", 2025, "single", d(50_000), "wholeDollar").result.state;
    expect(orStart.totalTaxCents).toBe(orEnd.totalTaxCents);
    expect(orCeiling.totalTaxCents).toBeGreaterThan(orEnd.totalTaxCents);

    const caBandLow = solveWagesForTaxableCents("CA", 2025, "single", d(99_951), "wholeDollar").result.state;
    const caBandHigh = solveWagesForTaxableCents("CA", 2025, "single", d(100_000), "wholeDollar").result.state;
    const caOverCeiling = solveWagesForTaxableCents("CA", 2025, "single", d(100_001), "wholeDollar").result.state;
    expect(caBandLow.totalTaxCents).toBe(caBandHigh.totalTaxCents);
    expect(caOverCeiling.totalTaxCents).toBeGreaterThanOrEqual(caBandHigh.totalTaxCents);

    const vaBelow = solveWagesForTaxableCents("VA", 2025, "single", d(98_355), "cents").result.state;
    const vaAtCutoff = solveWagesForTaxableCents("VA", 2025, "single", d(98_356), "cents").result.state;
    const vaAbove = solveWagesForTaxableCents("VA", 2025, "single", d(98_357), "cents").result.state;
    expect(vaAtCutoff.totalTaxCents).toBeGreaterThanOrEqual(vaBelow.totalTaxCents);
    expect(vaAbove.totalTaxCents).toBeGreaterThanOrEqual(vaAtCutoff.totalTaxCents);
  });

  it("preserves monotonicity across Maryland Form 505 nonresident $50,000 tax-table ceiling", () => {
    for (const mode of ["wholeDollar", "cents"] as const) {
      const points = [d(52_900), d(53_100), d(53_300), d(53_350), d(53_400), d(53_600)];
      let prevTax = -1;
      let prevTi = -1;
      for (const wagesCents of points) {
        const res = calculateReturn(
          makeReturn("MD", 2025, "single", wagesCents, mode, {
            partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: 1 }],
          }),
        ).state;
        expect(res.totalTaxCents).toBeGreaterThanOrEqual(0);
        if (res.taxableIncomeCents > prevTi) {
          expect(res.totalTaxCents).toBeGreaterThanOrEqual(prevTax);
          prevTax = res.totalTaxCents;
          prevTi = res.taxableIncomeCents;
        }
      }
    }
  });
});

describe("State local tax exact threshold transitions", () => {
  it("enforces NYC IT-201 $65,000 table switchover, $250k/$500k school credit cliffs, and Yonkers 16.75% surcharge", () => {
    const nycBelow = solveWagesForTaxableCents("NY", 2025, "single", d(64_999), "wholeDollar", {
      nyLocalResidency: { nycFullYearResident: true },
    }).result.state;
    const nycAt = solveWagesForTaxableCents("NY", 2025, "single", d(65_000), "wholeDollar", {
      nyLocalResidency: { nycFullYearResident: true },
    }).result.state;
    const nycAbove = solveWagesForTaxableCents("NY", 2025, "single", d(65_001), "wholeDollar", {
      nyLocalResidency: { nycFullYearResident: true },
    }).result.state;
    expect(lineCents(nycAt.lines, "47a")).toBeGreaterThanOrEqual(lineCents(nycBelow.lines, "47a"));
    expect(lineCents(nycAbove.lines, "47a")).toBeGreaterThanOrEqual(lineCents(nycAt.lines, "47a"));
    expect(lineCents(nycAt.lines, "47a")).toBe(d(1_813) + Math.round((d(15_000) * 38_760) / 1_000_000 / 100) * 100);

    const schoolAt250k = calculateReturn(
      makeReturn("NY", 2025, "single", d(250_000), "wholeDollar", { nyLocalResidency: { nycFullYearResident: true } }),
    ).state;
    const schoolOver250k = calculateReturn(
      makeReturn("NY", 2025, "single", d(250_001), "wholeDollar", { nyLocalResidency: { nycFullYearResident: true } }),
    ).state;
    expect(lineCents(schoolAt250k.lines, "69")).toBe(d(63));
    expect(lineCents(schoolOver250k.lines, "69")).toBe(0);

    const schoolAt500k = calculateReturn(
      makeReturn("NY", 2025, "single", d(500_000), "wholeDollar", { nyLocalResidency: { nycFullYearResident: true } }),
    ).state;
    const schoolOver500k = calculateReturn(
      makeReturn("NY", 2025, "single", d(500_001), "wholeDollar", { nyLocalResidency: { nycFullYearResident: true } }),
    ).state;
    expect(lineCents(schoolAt500k.lines, "69a")).toBeGreaterThan(0);
    expect(lineCents(schoolOver500k.lines, "69a")).toBe(0);

    const yonkers = calculateReturn(
      makeReturn("NY", 2025, "single", d(100_000), "cents", { nyLocalResidency: { yonkersFullYearResident: true } }),
    ).state;
    const nysNetTax = lineCents(yonkers.lines, "46");
    const expectedYonkers = Math.round((nysNetTax * 1_675) / 10_000);
    expect(lineCents(yonkers.lines, "55")).toBe(expectedYonkers);
    expect(yonkers.localTaxCents).toBe(expectedYonkers);

    const nyUnspecified = calculateReturn(makeReturn("NY", 2025, "single", d(100_000))).state;
    expect(nyUnspecified.warnings.some((w) => w.code === "NY_LOCAL_INCOME_TAX_NOT_INCLUDED")).toBe(true);
  });

  it("verifies Maryland 2025-2026 county rates, 3.30% cap, Frederick cliffs, and Anne Arundel graduated brackets", () => {
    const allegany2025 = solveWagesForTaxableCents("MD", 2025, "single", d(100_000), "cents", { mdCounty: "Allegany" }).result.state;
    const allegany2026 = solveWagesForTaxableCents("MD", 2026, "single", d(100_000), "cents", { mdCounty: "Allegany" }).result.state;
    expect(allegany2025.localTaxCents).toBe(d(3_030));
    expect(allegany2026.localTaxCents).toBe(d(3_200));

    const kent2025 = solveWagesForTaxableCents("MD", 2025, "single", d(100_000), "cents", { mdCounty: "Kent" }).result.state;
    const kent2026 = solveWagesForTaxableCents("MD", 2026, "single", d(100_000), "cents", { mdCounty: "Kent" }).result.state;
    const dorchester2026 = solveWagesForTaxableCents("MD", 2026, "single", d(100_000), "cents", { mdCounty: "Dorchester" }).result.state;
    expect(kent2025.localTaxCents).toBe(d(3_200));
    expect(kent2026.localTaxCents).toBe(d(3_300));
    expect(dorchester2026.localTaxCents).toBe(d(3_300));

    const fredAt50k = solveWagesForTaxableCents("MD", 2025, "single", d(50_000), "cents", { mdCounty: "Frederick" }).result.state;
    const fredOver50k = solveWagesForTaxableCents("MD", 2025, "single", d(50_001), "cents", { mdCounty: "Frederick" }).result.state;
    expect(fredAt50k.localTaxCents).toBe(Math.round((d(50_000) * 27_500) / 1_000_000));
    expect(fredOver50k.localTaxCents).toBe(Math.round((d(50_001) * 29_600) / 1_000_000));

    const aaAt50k = solveWagesForTaxableCents("MD", 2025, "single", d(50_000), "cents", { mdCounty: "Anne Arundel" }).result.state;
    const aaOver50k = solveWagesForTaxableCents("MD", 2025, "single", d(50_001), "cents", { mdCounty: "Anne Arundel" }).result.state;
    expect(aaAt50k.localTaxCents).toBe(d(1_350));
    expect(aaOver50k.localTaxCents).toBe(d(1_350) + 3);
  });

  it("verifies Indiana county flat tax 2025-2026 overrides and advisory warning when omitted", () => {
    const shelby2025 = solveWagesForTaxableCents("IN", 2025, "single", d(80_000), "cents", { inCounty: "Shelby" }).result.state;
    const shelby2026 = solveWagesForTaxableCents("IN", 2026, "single", d(80_000), "cents", { inCounty: "Shelby" }).result.state;
    expect(shelby2025.localTaxCents).toBe(d(1_280));
    expect(shelby2026.localTaxCents).toBe(d(1_360));

    const union2025 = solveWagesForTaxableCents("IN", 2025, "single", d(80_000), "cents", { inCounty: "Union" }).result.state;
    const union2026 = solveWagesForTaxableCents("IN", 2026, "single", d(80_000), "cents", { inCounty: "Union" }).result.state;
    expect(union2025.localTaxCents).toBe(d(1_600));
    expect(union2026.localTaxCents).toBe(d(2_200));

    const omitted = calculateReturn(makeReturn("IN", 2025, "single", d(80_000))).state;
    expect(omitted.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(true);
  });

  it("verifies Ohio local-tax advisory note and exact personal-exemption MAGI cliffs in 2025 and 2026", () => {
    const ohAt40k = calculateReturn(makeReturn("OH", 2025, "single", d(40_000))).state;
    const ohOver40k = calculateReturn(makeReturn("OH", 2025, "single", d(40_001))).state;
    expect(lineCents(ohAt40k.lines, "4")).toBe(d(2_400));
    expect(lineCents(ohOver40k.lines, "4")).toBe(d(2_150));
    expect(ohAt40k.warnings.some((w) => w.code === "OH_LOCAL_INCOME_TAX")).toBe(true);

    const oh2025Below750k = calculateReturn(makeReturn("OH", 2025, "single", d(749_999))).state;
    const oh2025At750k = calculateReturn(makeReturn("OH", 2025, "single", d(750_000))).state;
    expect(lineCents(oh2025Below750k.lines, "4")).toBe(d(1_900));
    expect(lineCents(oh2025At750k.lines, "4")).toBe(0);

    const oh2026Below500k = calculateReturn(makeReturn("OH", 2026, "single", d(499_999))).state;
    const oh2026At500k = calculateReturn(makeReturn("OH", 2026, "single", d(500_000))).state;
    expect(lineCents(oh2026Below500k.lines, "4")).toBe(d(1_900));
    expect(lineCents(oh2026At500k.lines, "4")).toBe(0);
  });

  it("enforces exact Oregon Metro SHS and Multnomah PFA threshold transitions for single ($125k/$250k) and MFJ ($200k/$400k)", () => {
    const cases: readonly { status: FilingStatus; lower: number; upper: number }[] = [
      { status: "single", lower: 125_000, upper: 250_000 },
      { status: "mfs", lower: 125_000, upper: 250_000 },
      { status: "mfj", lower: 200_000, upper: 400_000 },
      { status: "hoh", lower: 200_000, upper: 400_000 },
    ];
    for (const { status, lower, upper } of cases) {
      const residency = { orLocalResidency: { metroShsResident: true, multnomahPfaResident: true } };
      const belowLower = solveWagesForTaxableCents("OR", 2025, status, d(lower - 1), "cents", residency).result.state;
      const atLower = solveWagesForTaxableCents("OR", 2025, status, d(lower), "cents", residency).result.state;
      const overLower = solveWagesForTaxableCents("OR", 2025, status, d(lower + 1), "cents", residency).result.state;
      expect(belowLower.localTaxCents).toBe(0);
      expect(atLower.localTaxCents).toBe(0);
      expect(lineCents(overLower.lines, "or-metro-shs")).toBe(1);
      expect(lineCents(overLower.lines, "or-multnomah-pfa")).toBe(2);
      expect(overLower.localTaxCents).toBe(3);

      const atUpper = solveWagesForTaxableCents("OR", 2025, status, d(upper), "cents", residency).result.state;
      const overUpper = solveWagesForTaxableCents("OR", 2025, status, d(upper + 100), "cents", residency).result.state;
      const expectedAtUpperPfa = Math.round((d(upper - lower) * 15) / 1_000);
      expect(lineCents(atUpper.lines, "or-multnomah-pfa")).toBe(expectedAtUpperPfa);
      expect(lineCents(overUpper.lines, "or-multnomah-pfa")).toBe(expectedAtUpperPfa + d(3));

      const omittedAt = solveWagesForTaxableCents("OR", 2025, status, d(lower), "cents").result.state;
      const omittedOver = solveWagesForTaxableCents("OR", 2025, status, d(lower + 1), "cents").result.state;
      expect(omittedAt.warnings.some((w) => w.code === "OR_LOCAL_TAX_NOT_INCLUDED")).toBe(false);
      expect(omittedOver.warnings.some((w) => w.code === "OR_LOCAL_TAX_NOT_INCLUDED")).toBe(true);
    }
  });
});
