import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

type TableState = "CA" | "NY" | "NJ" | "MD" | "RI";

const BRACKET_LINE: Partial<Record<TableState, string>> = { CA: "31", NY: "39", MD: "21" };

function stateAt(state: TableState, taxYear: TaxYear, filingStatus: FilingStatus, roundingMode: RoundingMode, wagesCents: number) {
  const input: TaxReturnInputDraft = {
    taxYear,
    state,
    filingStatus,
    roundingMode,
    w2s: [{ id: "w", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
  return calculateReturn(input).state;
}

function bracketTaxCents(state: TableState, result: ReturnType<typeof stateAt>): number {
  const line = BRACKET_LINE[state];
  if (!line) return result.totalTaxCents;
  return result.lines?.find((entry) => entry.line === line)?.amountCents ?? result.totalTaxCents;
}

function makeTaxAt(state: TableState, taxYear: TaxYear, filingStatus: FilingStatus, roundingMode: RoundingMode = "cents") {
  const anchorWagesCents = 5_000_000;
  const anchorOffsetCents = anchorWagesCents - stateAt(state, taxYear, filingStatus, roundingMode, anchorWagesCents).taxableIncomeCents;
  return (targetCents: number) => {
    let wagesCents = Math.max(0, targetCents + anchorOffsetCents);
    for (let iteration = 0; iteration < 20; iteration++) {
      const result = stateAt(state, taxYear, filingStatus, roundingMode, wagesCents);
      if (result.taxableIncomeCents === targetCents) return bracketTaxCents(state, result);
      wagesCents = Math.max(0, wagesCents + targetCents - result.taxableIncomeCents);
    }
    throw new Error(`could not reach taxable income ${targetCents} for ${state} ${taxYear}`);
  };
}

type PublishedRow = readonly [TaxYear, FilingStatus, number, number, number, number];

function expectRow(state: TableState, row: PublishedRow): void {
  const [year, status, lowerCents, midpointCents, lastCents, taxCents] = row;
  const taxAt = makeTaxAt(state, year, status);
  expect(taxAt(lowerCents)).toBe(taxCents);
  expect(taxAt(midpointCents)).toBe(taxCents);
  expect(taxAt(lastCents)).toBe(taxCents);
  expect(makeTaxAt(state, year, status, "wholeDollar")(midpointCents - (midpointCents % 100))).toBe(taxCents);
}

const caRows: readonly PublishedRow[] = [
  [2024, "single", 5_100, 10_050, 15_099, 100],
  [2024, "single", 7_565_100, 7_570_000, 7_575_000, 358_200],
  [2024, "single", 8_695_100, 8_700_050, 8_704_999, 463_300],
  [2024, "single", 9_965_100, 9_970_000, 9_974_999, 581_400],
  [2024, "single", 9_995_100, 9_997_550, 9_999_999, 584_000],
  [2024, "mfj", 9_995_100, 9_997_550, 9_999_999, 315_400],
  [2024, "hoh", 9_995_100, 9_997_550, 9_999_999, 387_100],
  [2022, "single", 9_995_100, 9_997_550, 9_999_999, 605_100],
  [2022, "mfj", 9_995_100, 9_997_550, 9_999_999, 332_700],
  [2022, "hoh", 9_995_100, 9_997_550, 9_999_999, 420_200],
  [2025, "single", 9_995_100, 9_997_550, 9_999_999, 573_600],
  [2025, "mfj", 9_995_100, 9_997_550, 9_999_999, 306_800],
  [2025, "hoh", 9_995_100, 9_997_550, 9_999_999, 370_800],
];

const nyRows: readonly PublishedRow[] = [
  [2024, "single", 0, 650, 1_299, 0],
  [2024, "single", 1_300, 1_900, 2_499, 100],
  [2024, "single", 2_500, 3_750, 4_999, 200],
  [2024, "single", 5_000, 7_500, 9_999, 300],
  [2024, "single", 1_400_000, 1_402_500, 1_404_999, 60_700],
  [2024, "mfj", 2_360_000, 2_362_500, 2_364_999, 97_800],
  [2024, "hoh", 1_765_000, 1_767_500, 1_769_999, 73_100],
  [2024, "mfj", 3_825_000, 3_827_500, 3_829_999, 177_300],
  [2024, "single", 6_495_000, 6_497_500, 6_499_999, 340_900],
  [2024, "mfj", 6_495_000, 6_497_500, 6_499_999, 324_100],
  [2024, "hoh", 6_495_000, 6_497_500, 6_499_999, 332_500],
  [2022, "single", 6_495_000, 6_497_500, 6_499_999, 358_800],
  [2022, "mfj", 6_495_000, 6_497_500, 6_499_999, 337_100],
  [2022, "hoh", 6_495_000, 6_497_500, 6_499_999, 347_900],
  [2026, "single", 6_495_000, 6_497_500, 6_499_999, 334_400],
  [2026, "mfj", 6_495_000, 6_497_500, 6_499_999, 317_600],
  [2026, "hoh", 6_495_000, 6_497_500, 6_499_999, 326_000],
];

const njRows: readonly PublishedRow[] = [
  [2024, "mfj", 3_985_000, 3_987_500, 3_989_999, 62_800],
  [2024, "single", 3_985_000, 3_987_500, 3_989_999, 71_300],
  [2022, "single", 1_000_000, 1_002_500, 1_004_999, 14_000],
  [2024, "single", 9_995_000, 9_997_500, 9_999_999, 424_200],
  [2024, "mfj", 9_995_000, 9_997_500, 9_999_999, 274_900],
];

const mdRows: readonly PublishedRow[] = [
  [2024, "single", 0, 2_500, 4_999, 0],
  [2024, "single", 5_000, 6_250, 7_499, 100],
  [2024, "single", 7_500, 8_750, 9_999, 200],
  [2024, "single", 10_000, 12_500, 14_999, 300],
  [2024, "single", 300_000, 302_500, 304_999, 9_100],
  [2024, "single", 1_200_000, 1_202_500, 1_204_999, 51_900],
  [2024, "single", 9_995_000, 9_997_500, 9_999_999, 469_600],
  [2022, "mfj", 300_000, 302_500, 304_999, 9_100],
  [2022, "mfj", 9_995_000, 9_997_500, 9_999_999, 469_600],
];

const riRows: readonly PublishedRow[] = [
  [2024, "single", 0, 2_500, 4_999, 0],
  [2024, "single", 5_000, 7_500, 9_999, 300],
  [2024, "single", 2_520_000, 2_522_500, 2_524_999, 94_600],
  [2024, "single", 8_600_000, 8_602_500, 8_604_999, 331_200],
  [2024, "single", 9_995_000, 9_997_500, 9_999_999, 397_400],
  [2025, "single", 2_520_000, 2_522_500, 2_524_999, 94_600],
];

const riLastRow: Record<TaxYear, number> = { 2022: 406_700, 2023: 401_400, 2024: 397_400, 2025: 395_000, 2026: 392_800 };

describe("published state income tax tables", () => {
  for (const row of caRows) it(`CA matches published row ${row.join("/")}`, () => expectRow("CA", row));
  for (const row of nyRows) it(`NY matches published row ${row.join("/")}`, () => expectRow("NY", row));
  for (const row of njRows) it(`NJ matches published row ${row.join("/")}`, () => expectRow("NJ", row));
  for (const row of mdRows) it(`MD matches published row ${row.join("/")}`, () => expectRow("MD", row));
  for (const row of riRows) it(`RI matches published row ${row.join("/")}`, () => expectRow("RI", row));

  it.each(TAX_YEARS)("CA uses one whole-dollar amount per 100-dollar band in %i", (year) => {
    const taxAt = makeTaxAt("CA", year, "single");
    const wholeDollar = makeTaxAt("CA", year, "single", "wholeDollar");
    runProperty({
      name: `CA ${year} table row constancy`,
      runs: 40,
      baseSeed: 0xca_5400,
      generate: (rng) => ({ lower: rng.pick([rng.int(0, 0) * 5_100, 5_100 + rng.int(0, 998) * 10_000]), offset: rng.int(0, 9_999) }),
      check: ({ lower, offset }) => {
        const width = lower < 5_100 ? 5_100 : 10_000;
        const midpointCents = lower < 5_100 ? 2_550 : lower + 4_950;
        const midpointTax = taxAt(midpointCents);
        expect(midpointTax % 100).toBe(0);
        expect(taxAt(Math.min(lower + offset, lower + width - 1))).toBe(midpointTax);
        expect(taxAt(lower + width - 1)).toBe(midpointTax);
        expect(wholeDollar(midpointCents - (midpointCents % 100))).toBe(midpointTax);
      },
    });
  });

  it.each(TAX_YEARS)("NJ uses one whole-dollar amount per 50-dollar band in %i", (year) => {
    const taxAt = makeTaxAt("NJ", year, "single");
    const wholeDollar = makeTaxAt("NJ", year, "single", "wholeDollar");
    runProperty({
      name: `NJ ${year} table row constancy`,
      runs: 40,
      baseSeed: 0x9_1040,
      generate: (rng) => ({ lower: rng.int(200, 1_999) * 5_000, offset: rng.int(0, 4_999) }),
      check: ({ lower, offset }) => {
        const midpointTax = taxAt(lower + 2_500);
        expect(midpointTax % 100).toBe(0);
        expect(taxAt(lower + offset)).toBe(midpointTax);
        expect(taxAt(lower + 4_999)).toBe(midpointTax);
        expect(wholeDollar(lower + 2_500)).toBe(midpointTax);
      },
    });
  });

  it.each(TAX_YEARS)("MD uses one whole-dollar amount per band in %i", (year) => {
    const taxAt = makeTaxAt("MD", year, "single");
    const wholeDollar = makeTaxAt("MD", year, "mfj", "wholeDollar");
    runProperty({
      name: `MD ${year} table row constancy`,
      runs: 40,
      baseSeed: 0x502_000,
      generate: (rng) => {
        const kind = rng.int(0, 3);
        if (kind === 0) return { lower: 0, width: 5_000, midpoint: 2_500 };
        if (kind === 1) return { lower: 5_000, width: 2_500, midpoint: 6_250 };
        if (kind === 2) return { lower: 7_500, width: 2_500, midpoint: 8_750 };
        const lower = rng.int(200, 1_860) * 5_000;
        return { lower, width: 5_000, midpoint: lower + 2_500 };
      },
      check: ({ lower, width, midpoint }) => {
        const midpointTax = taxAt(midpoint);
        expect(midpointTax % 100).toBe(0);
        expect(taxAt(lower)).toBe(midpointTax);
        expect(taxAt(lower + width - 1)).toBe(midpointTax);
        expect(wholeDollar(midpoint - (midpoint % 100))).toBe(midpointTax);
      },
    });
  });

  it.each(TAX_YEARS)("RI uses one whole-dollar amount per 50-dollar band in %i", (year) => {
    const taxAt = makeTaxAt("RI", year, "single");
    const wholeDollar = makeTaxAt("RI", year, "mfj", "wholeDollar");
    runProperty({
      name: `RI ${year} table row constancy`,
      runs: 40,
      baseSeed: 0x91040,
      generate: (rng) => ({ lower: rng.int(0, 1_999) * 5_000, offset: rng.int(0, 4_999) }),
      check: ({ lower, offset }) => {
        const midpointTax = taxAt(lower + 2_500);
        expect(midpointTax % 100).toBe(0);
        expect(taxAt(lower + offset)).toBe(midpointTax);
        expect(taxAt(lower + 4_999)).toBe(midpointTax);
        expect(wholeDollar(lower + 2_500)).toBe(midpointTax);
      },
    });
  });

  it.each(TAX_YEARS)("NY uses one whole-dollar amount per 50-dollar band in %i", (year) => {
    const taxAt = makeTaxAt("NY", year, "single");
    const wholeDollar = makeTaxAt("NY", year, "single", "wholeDollar");
    runProperty({
      name: `NY ${year} table row constancy`,
      runs: 40,
      baseSeed: 0x17_201,
      generate: (rng) => ({ lower: rng.int(100, 1_299) * 5_000, offset: rng.int(0, 4_999) }),
      check: ({ lower, offset }) => {
        const midpointTax = taxAt(lower + 2_500);
        expect(midpointTax % 100).toBe(0);
        expect(taxAt(lower + offset)).toBe(midpointTax);
        expect(taxAt(lower + 4_999)).toBe(midpointTax);
        expect(wholeDollar(lower + 2_500)).toBe(midpointTax);
      },
    });
  });

  it.each([
    ["CA", "single", 10_000_000] as const,
    ["NJ", "single", 10_000_000] as const,
    ["MD", "single", 10_000_000] as const,
    ["RI", "single", 10_000_000] as const,
    ["NY", "single", 6_500_000] as const,
  ])("hands off from tax table to rate schedule at the ceiling for %s %s", (state, status, ceilingCents) => {
    for (const year of TAX_YEARS) {
      const taxAt = makeTaxAt(state, year, status);
      const below = taxAt(ceilingCents - 1);
      const at = taxAt(ceilingCents);
      expect(below % 100).toBe(0);
      expect(at).toBeGreaterThanOrEqual(below);
      expect(at - below).toBeLessThanOrEqual(1_000);
      if (state === "RI") expect(taxAt(9_997_500)).toBe(riLastRow[year]);
      runProperty({
        name: `${state} ${year} ceiling continuity`,
        runs: 10,
        baseSeed: 0xce_11,
        generate: (rng) => rng.int(0, 5_000_000),
        check: (excessCents) => {
          expect(taxAt(ceilingCents + excessCents)).toBeGreaterThanOrEqual(at);
        },
      });
    }
  });

  it("CA keeps the inclusive $100,000 table row below the schedule", () => {
    const taxAt = makeTaxAt("CA", 2024, "single");
    expect(taxAt(10_000_000)).toBe(584_000);
    expect(taxAt(10_000_001)).toBeGreaterThan(584_000);
    expect(taxAt(10_000_001)).toBeLessThanOrEqual(584_000 + 1_000);
  });

  it("NJ keeps zero tax at and below the gross-income filing threshold", () => {
    const single = makeTaxAt("NJ", 2024, "single");
    expect(single(500_000)).toBe(0);
    expect(single(900_000)).toBe(0);
    const joint = makeTaxAt("NJ", 2024, "mfj");
    expect(joint(1_800_000)).toBe(0);
  });
});
