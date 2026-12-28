import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

type PreRepealYear = 2022 | 2023 | 2024;
type RepealYear = 2025 | 2026;

const FED_STD_CENTS: Record<PreRepealYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
};

const LA_STD_CENTS: Record<FilingStatus, number> = { single: 450_000, mfs: 450_000, hoh: 900_000, mfj: 900_000 };

function roundHalfUp(num: bigint, den: bigint): number {
  return Number((num * 2n + den) / (2n * den));
}

function oracleLa2022To2024BracketTax(incomeCents: number, filingStatus: FilingStatus): number {
  if (incomeCents <= 0) return 0;
  const edge1 = filingStatus === "mfj" ? 2_500_000 : 1_250_000;
  const edge2 = filingStatus === "mfj" ? 10_000_000 : 5_000_000;
  const slice1 = Math.min(incomeCents, edge1);
  const slice2 = Math.max(0, Math.min(incomeCents, edge2) - edge1);
  const slice3 = Math.max(0, incomeCents - edge2);
  return (
    roundHalfUp(BigInt(slice1) * 185n, 10_000n) + roundHalfUp(BigInt(slice2) * 350n, 10_000n) + roundHalfUp(BigInt(slice3) * 425n, 10_000n)
  );
}

function oracleLaPreRepealTax(taxableCents: number, offsetCents: number, filingStatus: FilingStatus): number {
  if (taxableCents <= 0) return 0;
  return Math.max(
    0,
    oracleLa2022To2024BracketTax(taxableCents + offsetCents, filingStatus) - oracleLa2022To2024BracketTax(offsetCents, filingStatus),
  );
}

function makeItemizerInput(params: {
  taxYear: PreRepealYear | RepealYear;
  filingStatus: FilingStatus;
  wagesCents: number;
  mortgageInterestCents: number;
  charitableCashCents?: number;
  spouseItemizes?: boolean;
  partYearRatio?: number;
  stateSourceIncomeCents?: number;
}): TaxReturnInputDraft {
  return {
    taxYear: params.taxYear,
    filingStatus: params.filingStatus,
    state: "LA",
    roundingMode: "cents",
    ...(params.spouseItemizes ? { spouseItemizes: true } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Bayou Co",
        box1WagesCents: params.wagesCents,
        box2FedWithheldCents: 0,
        state: "LA",
        box16StateWagesCents: params.wagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    scheduleA: {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: params.mortgageInterestCents,
      charitableCashCents: params.charitableCashCents ?? 0,
    },
    ...(params.partYearRatio !== undefined || params.stateSourceIncomeCents !== undefined
      ? {
          partYearStates: [
            {
              state: "LA",
              residency: "part_year",
              ...(params.partYearRatio !== undefined ? { apportionmentRatio: params.partYearRatio } : {}),
              ...(params.stateSourceIncomeCents !== undefined ? { stateSourceIncomeCents: params.stateSourceIncomeCents } : {}),
            },
          ],
        }
      : {}),
  };
}

describe("Louisiana Form IT-540 Line 10B excess federal itemized deductions", () => {
  it("matches independent statutory oracle across 2022-2024 filing statuses", () => {
    const years: readonly PreRepealYear[] = [2022, 2023, 2024];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    runProperty({
      name: "LA_LINE_10B_FULL_YEAR",
      runs: 40,
      baseSeed: 0x4c41_3130,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(years);
        const filingStatus = rng.pick(statuses);
        const spouseItemizes = filingStatus === "mfs" && rng.bool(0.5);
        const wagesCents = rng.int(40_000, 260_000) * 100;
        const mortgageInterestCents = rng.int(15_000, 55_000) * 100;
        const charitableCashCents = rng.int(0, 15_000) * 100;
        return { taxYear, filingStatus, spouseItemizes, wagesCents, mortgageInterestCents, charitableCashCents };
      },
      check: ({ taxYear, filingStatus, spouseItemizes, wagesCents, mortgageInterestCents, charitableCashCents }) => {
        const res = calculateReturn(
          makeItemizerInput({ taxYear, filingStatus, spouseItemizes, wagesCents, mortgageInterestCents, charitableCashCents }),
        );
        const itemizedTotal = mortgageInterestCents + charitableCashCents;
        const fedStd = spouseItemizes ? 0 : FED_STD_CENTS[taxYear][filingStatus];
        const expectedExcess = spouseItemizes || itemizedTotal > fedStd ? Math.max(0, itemizedTotal - fedStd) : 0;
        const laStd = LA_STD_CENTS[filingStatus];
        const expectedTaxable = Math.max(0, wagesCents - laStd - expectedExcess);
        const expectedTax = oracleLaPreRepealTax(expectedTaxable, laStd, filingStatus);

        expect(res.state.taxableIncomeCents).toBe(expectedTaxable);
        expect(res.state.totalTaxCents).toBe(expectedTax);
        const line10b = res.state.lines.find((line) => line.line === "10B");
        if (expectedExcess > 0) {
          expect(line10b?.amountCents).toBe(expectedExcess);
        } else {
          expect(line10b).toBeUndefined();
        }
      },
    });
  });

  it("matches independent statutory oracle for 2022-2024 part-year Form IT-540B returns", () => {
    const years: readonly PreRepealYear[] = [2022, 2023, 2024];
    const statuses: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    runProperty({
      name: "LA_LINE_10B_PART_YEAR",
      runs: 30,
      baseSeed: 0x4c41_3534,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(years);
        const filingStatus = rng.pick(statuses);
        const wagesCents = rng.int(80_000, 240_000) * 100;
        const mortgageInterestCents = rng.int(35_000, 65_000) * 100;
        const ratioPct = rng.int(20, 80);
        return { taxYear, filingStatus, wagesCents, mortgageInterestCents, ratioPct };
      },
      check: ({ taxYear, filingStatus, wagesCents, mortgageInterestCents, ratioPct }) => {
        const res = calculateReturn(
          makeItemizerInput({ taxYear, filingStatus, wagesCents, mortgageInterestCents, partYearRatio: ratioPct / 100 }),
        );
        const row = res.stateReturns?.[0];
        expect(res.stateReturns).toHaveLength(1);
        expect(row?.formName).toBe("Form IT-540B");
        const fedStd = FED_STD_CENTS[taxYear][filingStatus];
        const excess = Math.max(0, mortgageInterestCents - fedStd);
        const laStd = LA_STD_CENTS[filingStatus];
        const laSource = roundHalfUp(BigInt(wagesCents) * BigInt(ratioPct), 100n);
        const proratedStdDed = roundHalfUp(BigInt(laStd) * BigInt(ratioPct), 100n);
        const proratedExcess = roundHalfUp(BigInt(excess) * BigInt(ratioPct), 100n);
        const expectedTaxable = Math.max(0, laSource - proratedStdDed - proratedExcess);
        const expectedTax = oracleLaPreRepealTax(expectedTaxable, proratedStdDed, filingStatus);

        expect(row?.taxableIncomeCents).toBe(expectedTaxable);
        expect(row?.totalTaxCents).toBe(expectedTax);
        expect(row?.lines.find((line) => line.line === "3")?.amountCents).toBe(proratedStdDed);
        if (excess > 0) {
          expect(row?.lines.find((line) => line.line === "10D")?.amountCents).toBe(excess);
          expect(row?.lines.find((line) => line.line === "10E")?.amountCents).toBe(proratedExcess);
        } else {
          expect(row?.lines.find((line) => line.line === "10D")).toBeUndefined();
          expect(row?.lines.find((line) => line.line === "10E")).toBeUndefined();
        }
      },
    });
  });

  it("reduces 2022-2024 tax by exact top-bracket marginal savings for documented itemizer vectors", () => {
    const cases: ReadonlyArray<{
      taxYear: PreRepealYear;
      filingStatus: FilingStatus;
      wagesCents: number;
      itemizedCents: number;
      expectedSavingsCents: number;
      partYearRatio?: number;
    }> = [
      { taxYear: 2022, filingStatus: "mfj", wagesCents: 20_000_000, itemizedCents: 6_000_000, expectedSavingsCents: 144_925 },
      { taxYear: 2023, filingStatus: "mfj", wagesCents: 20_000_000, itemizedCents: 6_000_000, expectedSavingsCents: 137_275 },
      { taxYear: 2024, filingStatus: "mfj", wagesCents: 20_000_000, itemizedCents: 6_000_000, expectedSavingsCents: 130_900 },
      { taxYear: 2024, filingStatus: "single", wagesCents: 12_000_000, itemizedCents: 4_500_000, expectedSavingsCents: 129_200 },
      {
        taxYear: 2024,
        filingStatus: "mfj",
        wagesCents: 15_000_000,
        itemizedCents: 6_000_000,
        partYearRatio: 0.5,
        expectedSavingsCents: 53_900,
      },
    ];
    for (const c of cases) {
      const itemized = calculateReturn(
        makeItemizerInput({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          wagesCents: c.wagesCents,
          mortgageInterestCents: c.itemizedCents,
          partYearRatio: c.partYearRatio,
        }),
      );
      const standard = calculateReturn(
        makeItemizerInput({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          wagesCents: c.wagesCents,
          mortgageInterestCents: 0,
          partYearRatio: c.partYearRatio,
        }),
      );
      const itemTax = c.partYearRatio !== undefined ? (itemized.stateReturns?.[0]?.totalTaxCents ?? -1) : itemized.state.totalTaxCents;
      const stdTax = c.partYearRatio !== undefined ? (standard.stateReturns?.[0]?.totalTaxCents ?? -1) : standard.state.totalTaxCents;
      expect(stdTax - itemTax).toBe(c.expectedSavingsCents);
    }
  });

  it("clamps taxable income and tax at zero when deductions exceed Louisiana AGI", () => {
    const res = calculateReturn(
      makeItemizerInput({ taxYear: 2024, filingStatus: "single", wagesCents: 3_000_000, mortgageInterestCents: 5_000_000 }),
    );
    expect(res.state.taxableIncomeCents).toBe(0);
    expect(res.state.totalTaxCents).toBe(0);
    expect(res.state.lines.find((line) => line.line === "10B")?.amountCents).toBe(3_540_000);
  });

  it("leaves 2025-2026 returns unchanged after Act 11 repeal of Line 10B", () => {
    for (const taxYear of [2025, 2026] as const) {
      const itemized = calculateReturn(
        makeItemizerInput({ taxYear, filingStatus: "mfj", wagesCents: 20_000_000, mortgageInterestCents: 6_000_000 }),
      );
      const standard = calculateReturn(
        makeItemizerInput({ taxYear, filingStatus: "mfj", wagesCents: 20_000_000, mortgageInterestCents: 0 }),
      );
      expect(itemized.federal.deductionUsed).toBe("itemized");
      expect(itemized.state.taxableIncomeCents).toBe(standard.state.taxableIncomeCents);
      expect(itemized.state.totalTaxCents).toBe(standard.state.totalTaxCents);
      expect(itemized.state.lines.find((line) => line.line === "10B")).toBeUndefined();
    }
  });
});
