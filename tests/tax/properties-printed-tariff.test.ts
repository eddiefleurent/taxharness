import { describe, expect, it } from "vitest";
import {
  computePrintedTariffTaxCents,
  type PrintedTariffAboveCeilingRounding,
  type PrintedTariffBracket,
  printedTaxTableCents,
  taxTableBandMidpointCents,
} from "../../src/tax/core/printed-tariff.js";
import { FILING_STATUSES, type RoundingMode, TAX_YEARS } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { computeBracketTaxCents } from "../../src/tax/states/brackets.js";
import { MN_STANDARD_DEDUCTION_CENTS } from "../../src/tax/states/mn-tables.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const ABOVE_ROUNDINGS: readonly PrintedTariffAboveCeilingRounding[] = ["wholeDollar", "cents", "perBracket"];
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function genBrackets(rng: SeededRng, minRateMillionths = 0): PrintedTariffBracket[] {
  const count = rng.int(1, 5);
  const brackets: PrintedTariffBracket[] = [];
  let cursor = 0;
  for (let i = 0; i < count - 1; i++) {
    cursor += rng.int(50_000, 5_000_000);
    brackets.push({ upToCents: cursor, rateMillionths: rng.int(minRateMillionths, 400_000) });
  }
  brackets.push({ upToCents: Number.POSITIVE_INFINITY, rateMillionths: rng.int(minRateMillionths, 400_000) });
  return brackets;
}

function maxRateMillionths(brackets: readonly PrintedTariffBracket[]): number {
  return brackets.reduce((max, b) => Math.max(max, b.rateMillionths), 0);
}

function deviationBoundCents(brackets: readonly PrintedTariffBracket[], bandWidthCents: number): number {
  const maxRate = BigInt(maxRateMillionths(brackets));
  const halfBand = BigInt(bandWidthCents / 2);
  return Number((maxRate * halfBand + 999_999n) / 1_000_000n) + 100;
}

describe("printed-tariff combinator: Z3-proved algebraic laws", () => {
  it("satisfies non-negativity, global monotonicity, whole-dollar table closure, and bounded deviation", () => {
    runProperty({
      name: "printed-tariff uniform band laws",
      runs: 400,
      baseSeed: 2026_0501,
      generate: (rng) => {
        const bandWidthCents = rng.pick([2_000, 2_500, 5_000, 10_000, 20_000]);
        const bandsCount = rng.int(1, 2_000);
        const tableCeilingCents = bandWidthCents * bandsCount;
        const zeroBelowCents = rng.bool(0.5) ? 0 : rng.int(0, Math.min(bandWidthCents / 2, tableCeilingCents));
        const brackets = genBrackets(rng, 0);
        const ti1 = rng.int(-50_000, tableCeilingCents + 5_000_000);
        const ti2 = ti1 + rng.int(0, 5_000_000);
        return { bandWidthCents, tableCeilingCents, zeroBelowCents, brackets, ti1, ti2 };
      },
      check: ({ bandWidthCents, tableCeilingCents, zeroBelowCents, brackets, ti1, ti2 }) => {
        const config = { bandWidthCents, tableCeilingCents, zeroBelowCents };
        const m1 = taxTableBandMidpointCents(ti1, config);
        const m2 = taxTableBandMidpointCents(ti2, config);
        expect(Number.isSafeInteger(m1)).toBe(true);
        expect(m1).toBeGreaterThanOrEqual(0);
        expect(m1).toBeLessThanOrEqual(m2);

        const t1 = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: ti1, brackets });
        const t2 = printedTaxTableCents({ ...config, taxableIncomeCents: ti2, brackets });
        expect(Number.isSafeInteger(t1)).toBe(true);
        expect(t1).toBeGreaterThanOrEqual(0);
        expect(t1).toBeLessThanOrEqual(t2);

        if (ti1 < tableCeilingCents) {
          expect(t1 % 100).toBe(0);
        }

        const bound = deviationBoundCents(brackets, bandWidthCents);
        const atBelow = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: tableCeilingCents - 1, brackets });
        const atCeil = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: tableCeilingCents, brackets });
        expect(atCeil - atBelow).toBeGreaterThanOrEqual(0);
        expect(atCeil - atBelow).toBeLessThanOrEqual(bound);

        if (ti1 >= 0) {
          const contWd = computeBracketTaxCents(ti1, brackets, "wholeDollar");
          const contCents = computeBracketTaxCents(ti1, brackets, "cents");
          expect(Math.abs(t1 - contWd)).toBeLessThanOrEqual(bound);
          expect(Math.abs(t1 - contCents)).toBeLessThanOrEqual(bound);
          if (ti1 >= tableCeilingCents) {
            expect(t1).toBe(contWd);
          }
        }
      },
    });
  });

  it("enforces exact within-band constancy and two-tier firstBandWidthCents monotonicity", () => {
    runProperty({
      name: "printed-tariff two-tier band constancy and monotonicity",
      runs: 300,
      baseSeed: 2026_0502,
      generate: (rng) => {
        const firstBandWidthCents = rng.pick([1_000, 2_500]);
        const bandWidthCents = firstBandWidthCents * rng.pick([2, 4]);
        const firstBandCeilingCents = bandWidthCents * rng.int(1, 30);
        const tableCeilingCents = firstBandCeilingCents + bandWidthCents * rng.int(1, 200);
        const zeroBelowCents = rng.int(0, firstBandWidthCents / 2);
        const brackets = genBrackets(rng, 0);
        const inFirstTier = rng.bool(0.5);
        const activeWidth = inFirstTier ? firstBandWidthCents : bandWidthCents;
        const minBandStart = inFirstTier ? Math.ceil(Math.max(1, zeroBelowCents) / activeWidth) * activeWidth : firstBandCeilingCents;
        const maxBandStart = (inFirstTier ? firstBandCeilingCents : tableCeilingCents) - activeWidth;
        const k =
          minBandStart <= maxBandStart
            ? minBandStart + rng.int(0, Math.floor((maxBandStart - minBandStart) / activeWidth)) * activeWidth
            : firstBandCeilingCents;
        const off1 = rng.int(0, activeWidth - 1);
        const off2 = rng.int(0, activeWidth - 1);
        return {
          firstBandWidthCents,
          bandWidthCents,
          firstBandCeilingCents,
          tableCeilingCents,
          zeroBelowCents,
          brackets,
          k,
          off1,
          off2,
          activeWidth,
        };
      },
      check: ({
        firstBandWidthCents,
        bandWidthCents,
        firstBandCeilingCents,
        tableCeilingCents,
        zeroBelowCents,
        brackets,
        k,
        off1,
        off2,
        activeWidth,
      }) => {
        const config = { bandWidthCents, tableCeilingCents, zeroBelowCents, firstBandWidthCents, firstBandCeilingCents };
        const a = k + off1;
        const b = k + off2;
        expect(taxTableBandMidpointCents(a, config)).toBe(k + activeWidth / 2);
        expect(taxTableBandMidpointCents(b, config)).toBe(k + activeWidth / 2);
        const ta = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: a, brackets });
        const tb = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: b, brackets });
        expect(ta).toBe(tb);

        const beforeTier = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: firstBandCeilingCents - 1, brackets });
        const atTier = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: firstBandCeilingCents, brackets });
        expect(atTier).toBeGreaterThanOrEqual(beforeTier);
      },
    });
  });

  it("satisfies band-width invariance, monotonicity, and rounding-mode bounds above tableCeilingCents", () => {
    runProperty({
      name: "printed-tariff above-ceiling algebraic laws",
      runs: 250,
      baseSeed: 2026_0503,
      generate: (rng) => {
        const tableCeilingCents = 10_000_000;
        const brackets = genBrackets(rng, 20_000);
        const ti = tableCeilingCents + rng.int(0, 40_000_000);
        const delta = rng.int(100, 5_000_000);
        return { tableCeilingCents, brackets, ti, delta };
      },
      check: ({ tableCeilingCents, brackets, ti, delta }) => {
        const atBand50 = computePrintedTariffTaxCents({
          taxableIncomeCents: ti,
          brackets,
          bandWidthCents: 5_000,
          tableCeilingCents,
          aboveCeilingRounding: "cents",
        });
        const atBand100 = computePrintedTariffTaxCents({
          taxableIncomeCents: ti,
          brackets,
          bandWidthCents: 10_000,
          tableCeilingCents,
          aboveCeilingRounding: "cents",
        });
        expect(atBand50).toBe(atBand100);

        const wd = computePrintedTariffTaxCents({
          taxableIncomeCents: ti,
          brackets,
          bandWidthCents: 10_000,
          tableCeilingCents,
          aboveCeilingRounding: "wholeDollar",
        });
        const perBracket = computePrintedTariffTaxCents({
          taxableIncomeCents: ti,
          brackets,
          bandWidthCents: 10_000,
          tableCeilingCents,
          aboveCeilingRounding: "perBracket",
        });
        expect(wd % 100).toBe(0);
        expect(Math.abs(wd - atBand100)).toBeLessThanOrEqual(50);
        expect(Math.abs(perBracket - atBand100)).toBeLessThanOrEqual(brackets.length);

        const higher = computePrintedTariffTaxCents({
          taxableIncomeCents: ti + delta,
          brackets,
          bandWidthCents: 10_000,
          tableCeilingCents,
          aboveCeilingRounding: "cents",
        });
        expect(higher).toBeGreaterThanOrEqual(atBand100);
        const lastFiniteEdge = brackets.length > 1 ? brackets[brackets.length - 2]!.upToCents : 0;
        if (ti >= lastFiniteEdge) {
          const topRate = brackets[brackets.length - 1]!.rateMillionths;
          const expectedDelta = (delta * topRate) / 1_000_000;
          expect(higher - atBand100).toBeGreaterThanOrEqual(Math.floor(expectedDelta) - 1);
          expect(higher - atBand100).toBeLessThanOrEqual(Math.ceil(expectedDelta) + 1);
        }
      },
    });
  });

  it("enforces global ceiling monotonicity or rejects non-monotonic schedules across all aboveCeilingRounding modes", () => {
    runProperty({
      name: "printed-tariff ceiling monotonicity guard with low and zero-rate brackets",
      runs: 300,
      baseSeed: 2026_0505,
      generate: (rng) => {
        const bandWidthCents = rng.pick([5_000, 10_000]);
        const tableCeilingCents = bandWidthCents * rng.int(5, 500);
        const lowEdge = rng.int(1_000, tableCeilingCents - bandWidthCents);
        const topRate = rng.pick([0, 2_000, 5_000, 10_000, 50_000, 100_000]);
        const brackets: PrintedTariffBracket[] = [
          { upToCents: lowEdge, rateMillionths: rng.int(10_000, 100_000) },
          { upToCents: tableCeilingCents + bandWidthCents, rateMillionths: topRate },
          { upToCents: Number.POSITIVE_INFINITY, rateMillionths: rng.int(50_000, 200_000) },
        ];
        const aboveCeilingRounding = rng.pick(ABOVE_ROUNDINGS);
        const ti1 = rng.int(0, tableCeilingCents - 1);
        const ti2 = rng.int(tableCeilingCents, tableCeilingCents + 500_000);
        return { bandWidthCents, tableCeilingCents, brackets, aboveCeilingRounding, ti1, ti2 };
      },
      check: ({ bandWidthCents, tableCeilingCents, brackets, aboveCeilingRounding, ti1, ti2 }) => {
        const config = { bandWidthCents, tableCeilingCents };
        const topMidpoint = taxTableBandMidpointCents(tableCeilingCents - 1, config);
        const topTableTax = computeBracketTaxCents(topMidpoint, brackets, "wholeDollar");
        const ceilingTax = computeBracketTaxCents(tableCeilingCents, brackets, aboveCeilingRounding);
        if (aboveCeilingRounding !== "wholeDollar" && ceilingTax < topTableTax) {
          expect(() => computePrintedTariffTaxCents({ ...config, taxableIncomeCents: ti1, brackets, aboveCeilingRounding })).toThrow(
            RangeError,
          );
          expect(() => computePrintedTariffTaxCents({ ...config, taxableIncomeCents: ti2, brackets, aboveCeilingRounding })).toThrow(
            RangeError,
          );
          return;
        }
        const t1 = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: ti1, brackets, aboveCeilingRounding });
        const t2 = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: ti2, brackets, aboveCeilingRounding });
        expect(t1).toBeLessThanOrEqual(t2);
        if (aboveCeilingRounding === "wholeDollar") {
          expect(t2 % 100).toBe(0);
        }
      },
    });
  });

  it("rejects known 0%-bracket ceiling-drop schedule under cents and perBracket while accepting wholeDollar", () => {
    const brackets: PrintedTariffBracket[] = [
      { upToCents: 1_000, rateMillionths: 50_000 },
      { upToCents: 10_000_000, rateMillionths: 0 },
      { upToCents: Number.POSITIVE_INFINITY, rateMillionths: 100_000 },
    ];
    const config = { bandWidthCents: 10_000, tableCeilingCents: 10_000_000 };
    for (const aboveCeilingRounding of ["cents", "perBracket"] as const) {
      expect(() => computePrintedTariffTaxCents({ ...config, taxableIncomeCents: 10_000_000, brackets, aboveCeilingRounding })).toThrow(
        RangeError,
      );
    }
    const below = computePrintedTariffTaxCents({ ...config, taxableIncomeCents: 9_999_999, brackets, aboveCeilingRounding: "wholeDollar" });
    const atCeil = computePrintedTariffTaxCents({
      ...config,
      taxableIncomeCents: 10_000_000,
      brackets,
      aboveCeilingRounding: "wholeDollar",
    });
    expect(below).toBe(100);
    expect(atCeil).toBe(100);
  });

  it("rejects invalid band configs and malformed bracket schedules", () => {
    const validBrackets: PrintedTariffBracket[] = [
      { upToCents: 1_000_000, rateMillionths: 50_000 },
      { upToCents: Number.POSITIVE_INFINITY, rateMillionths: 100_000 },
    ];
    expect(() => taxTableBandMidpointCents(50_000, { bandWidthCents: 0, tableCeilingCents: 10_000_000 })).toThrow(RangeError);
    expect(() => taxTableBandMidpointCents(50_000, { bandWidthCents: 101, tableCeilingCents: 10_100 })).toThrow(RangeError);
    expect(() => taxTableBandMidpointCents(50_000, { bandWidthCents: 10_000, tableCeilingCents: 10_500 })).toThrow(RangeError);
    expect(() => taxTableBandMidpointCents(50_000, { bandWidthCents: 10_000, tableCeilingCents: 10_000_000, zeroBelowCents: -1 })).toThrow(
      RangeError,
    );
    expect(() =>
      taxTableBandMidpointCents(50_000, { bandWidthCents: 10_000, tableCeilingCents: 10_000_000, firstBandWidthCents: 2_500 }),
    ).toThrow(RangeError);
    expect(() =>
      taxTableBandMidpointCents(50_000, {
        bandWidthCents: 10_000,
        tableCeilingCents: 10_000_000,
        firstBandWidthCents: 20_000,
        firstBandCeilingCents: 20_000,
      }),
    ).toThrow(RangeError);
    expect(() => taxTableBandMidpointCents(12.5, { bandWidthCents: 10_000, tableCeilingCents: 10_000_000 })).toThrow(RangeError);
    expect(() =>
      computePrintedTariffTaxCents({ taxableIncomeCents: 50_000, brackets: [], bandWidthCents: 10_000, tableCeilingCents: 10_000_000 }),
    ).toThrow(RangeError);
    expect(() =>
      computePrintedTariffTaxCents({
        taxableIncomeCents: 50_000,
        brackets: [{ upToCents: 1_000_000, rateMillionths: 50_000 }],
        bandWidthCents: 10_000,
        tableCeilingCents: 10_000_000,
      }),
    ).toThrow(RangeError);
    expect(() =>
      computePrintedTariffTaxCents({
        taxableIncomeCents: 50_000,
        brackets: [
          { upToCents: 2_000_000, rateMillionths: 50_000 },
          { upToCents: 1_000_000, rateMillionths: 60_000 },
          { upToCents: Number.POSITIVE_INFINITY, rateMillionths: 70_000 },
        ],
        bandWidthCents: 10_000,
        tableCeilingCents: 10_000_000,
      }),
    ).toThrow(RangeError);
    expect(
      computePrintedTariffTaxCents({
        taxableIncomeCents: 0,
        brackets: validBrackets,
        bandWidthCents: 10_000,
        tableCeilingCents: 10_000_000,
      }),
    ).toBe(0);
  });
});

describe("Minnesota Form M1 <$100,000 Tax Table integration", () => {
  it("computes $2,900 tax and $400 owed across the entire $49,700-$49,799 band in 2026", () => {
    for (const offset of [0, 1, 4_999, 5_000, 9_999]) {
      const result = calculateReturn({
        taxYear: 2026,
        filingStatus: "single",
        state: "MN",
        roundingMode: offset === 0 ? "wholeDollar" : "cents",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "North Star Co",
            box1WagesCents: 6_500_000 + offset,
            box2FedWithheldCents: 0,
            state: "MN",
            box16StateWagesCents: 6_500_000 + offset,
            box17StateWithheldCents: 250_000,
          },
        ],
      });
      expect(result.invariants).toEqual([]);
      expect(result.state.taxableIncomeCents).toBe(4_970_000 + offset);
      expect(result.state.totalTaxCents).toBe(290_000);
      expect(result.state.amountOwedCents).toBe(40_000);
    }
  });

  it("matches published MN tax table and $100,000 continuous schedule holdouts", () => {
    const runSingle = (taxYear: 2025 | 2026, taxableCents: number, roundingMode: RoundingMode) => {
      const stdDed = MN_STANDARD_DEDUCTION_CENTS[taxYear].single;
      return calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MN",
        roundingMode,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "MN Co",
            box1WagesCents: stdDed + taxableCents,
            box2FedWithheldCents: 0,
            state: "MN",
            box16StateWagesCents: stdDed + taxableCents,
            box17StateWithheldCents: 0,
          },
        ],
      });
    };

    expect(runSingle(2025, 5_000_000, "cents").state.totalTaxCents).toBe(293_100);
    expect(runSingle(2025, 5_009_999, "cents").state.totalTaxCents).toBe(293_100);
    expect(runSingle(2025, 10_000_000, "cents").state.totalTaxCents).toBe(632_774);
    expect(runSingle(2025, 10_000_000, "wholeDollar").state.totalTaxCents).toBe(632_800);
  });

  it("enforces $100-band constancy below the year's table ceiling, monotonicity across the ceiling, and continuous schedule at ceiling+", () => {
    runProperty({
      name: "MN printed-tariff integration across all years, statuses, and rounding modes",
      runs: 200,
      baseSeed: 2026_0504,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        bandIndex: rng.int(1, 897),
        off1: rng.int(0, 9_999),
        off2: rng.int(0, 9_999),
        aboveExcessCents: rng.int(0, 15_000_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, bandIndex, off1, off2, aboveExcessCents }) => {
        const stdDed = MN_STANDARD_DEDUCTION_CENTS[taxYear][filingStatus];
        const ceilingCents = taxYear === 2025 ? 8_680_000 : 9_000_000;
        const maxBandIndex = Math.min(ceilingCents / 10_000 - 3, filingStatus === "mfs" && taxYear <= 2023 ? 850 : 897);
        const safeBandIndex = Math.min(bandIndex, maxBandIndex);
        const bandStart = safeBandIndex * 10_000;
        const o1 = roundingMode === "wholeDollar" ? Math.floor(off1 / 100) * 100 : off1;
        const o2 = roundingMode === "wholeDollar" ? Math.floor(off2 / 100) * 100 : off2;
        const runAtWages = (wagesCents: number) =>
          calculateReturn({
            taxYear,
            filingStatus,
            state: "MN",
            roundingMode,
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "MN Co",
                box1WagesCents: wagesCents,
                box2FedWithheldCents: 0,
                state: "MN",
                box16StateWagesCents: wagesCents,
                box17StateWithheldCents: 0,
              },
            ],
          });

        const r1 = runAtWages(stdDed + bandStart + o1);
        const r2 = runAtWages(stdDed + bandStart + o2);
        const rNextBand = runAtWages(stdDed + bandStart + 10_000);
        const line10 = (res: ReturnType<typeof runAtWages>) => res.state.lines.find((l) => l.line === "10")!.amountCents;
        expect(line10(r1)).toBe(line10(r2));
        expect(line10(r1) % 100).toBe(0);
        expect(line10(rNextBand)).toBeGreaterThanOrEqual(line10(r1));
        expect(line10(r1)).toBeGreaterThanOrEqual(Math.floor(bandStart * 0.0535) - 100);
        expect(line10(r1)).toBeLessThanOrEqual(Math.ceil((bandStart + 10_000) * 0.0985) + 100);

        const aboveOffset = roundingMode === "wholeDollar" ? Math.floor(aboveExcessCents / 100) * 100 : aboveExcessCents;
        const rAtCeil = runAtWages(stdDed + ceilingCents);
        const rAbove = runAtWages(stdDed + ceilingCents + aboveOffset);
        const rAbovePlus1k = runAtWages(stdDed + ceilingCents + aboveOffset + 100_000);
        expect(line10(rAtCeil)).toBeGreaterThanOrEqual(line10(r1));
        expect(line10(rAbove)).toBeGreaterThanOrEqual(line10(rAtCeil));
        const tiDelta = rAbovePlus1k.state.taxableIncomeCents - rAbove.state.taxableIncomeCents;
        expect(line10(rAbovePlus1k) - line10(rAbove)).toBeGreaterThanOrEqual(Math.floor(tiDelta * 0.0535) - 100);
        expect(line10(rAbovePlus1k) - line10(rAbove)).toBeLessThanOrEqual(Math.ceil(tiDelta * 0.0985) + 100);
        if (roundingMode === "wholeDollar") {
          expect(line10(rAbove) % 100).toBe(0);
        }
      },
    });
  });
});
