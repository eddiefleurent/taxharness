import { describe, expect, it } from "vitest";
import { TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const PUB_946_TABLE_A1_YR1_BPS: Record<5 | 7 | 15, number> = { 5: 2000, 7: 1429, 15: 500 };

const PUB_946_TABLE_A6_27_5YR_YR1_PER_100K: readonly number[] = [3485, 3182, 2879, 2576, 2273, 1970, 1667, 1364, 1061, 758, 455, 152];

const PUB_946_TABLE_A7A_39YR_YR1_PER_100K: readonly number[] = [2461, 2247, 2033, 1819, 1605, 1391, 1177, 963, 749, 535, 321, 107];

const STATUTORY_BONUS_PERCENT: Record<TaxYear, number> = { 2022: 100, 2023: 80, 2024: 60, 2025: 100, 2026: 100 };

function pub946TableA1Year1Cents(basisCents: number, recoveryYears: 5 | 7 | 15): number {
  const bps = BigInt(PUB_946_TABLE_A1_YR1_BPS[recoveryYears]);
  return Number((BigInt(basisCents) * bps + 5_000n) / 10_000n);
}

function pub946RealPropertyYear1Cents(basisCents: number, recoveryYears: 27.5 | 39, month: number): number {
  const table = recoveryYears === 27.5 ? PUB_946_TABLE_A6_27_5YR_YR1_PER_100K : PUB_946_TABLE_A7A_39YR_YR1_PER_100K;
  const ratePer100k = BigInt(table[month - 1] ?? 0);
  return Number((BigInt(basisCents) * ratePer100k + 50_000n) / 100_000n);
}

function tableRoundingToleranceCents(basisCents: number): number {
  return Math.ceil(basisCents * 0.00005) + 1;
}

function formatPlacedDate(taxYear: TaxYear, month: number, day = 15): string {
  return `${taxYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function baseReturn(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [],
    scheduleCNetProfitCents: d(400_000),
    ...overrides,
  };
}

describe("Form 4562 cost segregation GDS defaults vs IRS Publication 946 oracle (2022-2026)", () => {
  it("property: 5-, 7-, and 15-year cost seg parts use GDS HY declining balance across all months while retained building keeps MM SL", () => {
    runProperty({
      name: "cost-segregation-pub946-gds-defaults-all-months",
      runs: 60,
      baseSeed: 0x4562_0946,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const month = rng.int(1, 12);
        const buildingRecovery: 27.5 | 39 = rng.bool() ? 27.5 : 39;
        const fiveYearCents = rng.cents(20_000, 150_000, false);
        const sevenYearCents = rng.cents(10_000, 100_000, false);
        const fifteenYearCents = rng.cents(15_000, 120_000, false);
        const retainedBuildingCents = rng.cents(200_000, 800_000, false);
        const totalCostCents = fiveYearCents + sevenYearCents + fifteenYearCents + retainedBuildingCents;
        return { taxYear, month, buildingRecovery, fiveYearCents, sevenYearCents, fifteenYearCents, retainedBuildingCents, totalCostCents };
      },
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Commercial Property",
                  activity: "scheduleC",
                  costBasisCents: g.totalCostCents,
                  businessUsePercent: 100,
                  placedInServiceDate: formatPlacedDate(g.taxYear, g.month),
                  recoveryPeriodYears: g.buildingRecovery,
                  convention: "MM",
                  method: "SL",
                  bonusEligible: false,
                  costSegregation: {
                    fiveYearCents: g.fiveYearCents,
                    sevenYearCents: g.sevenYearCents,
                    fifteenYearCents: g.fifteenYearCents,
                    studyCompleted: true,
                  },
                },
              ],
            },
          }),
        );

        expect(res.invariants).toEqual([]);
        const assets = res.federal.form4562?.assets ?? [];
        const part5 = assets.find((a) => a.costSegComponent === "5yr");
        const part7 = assets.find((a) => a.costSegComponent === "7yr");
        const part15 = assets.find((a) => a.costSegComponent === "15yr");
        const building = assets.find((a) => a.costSegComponent === "building");

        expect(part5?.convention).toBe("HY");
        expect(part5?.method).toBe("200DB");
        expect(part5?.macrsDepreciationCents).toBe(pub946TableA1Year1Cents(g.fiveYearCents, 5));

        expect(part7?.convention).toBe("HY");
        expect(part7?.method).toBe("200DB");
        expect(Math.abs((part7?.macrsDepreciationCents ?? 0) - pub946TableA1Year1Cents(g.sevenYearCents, 7))).toBeLessThanOrEqual(
          tableRoundingToleranceCents(g.sevenYearCents),
        );

        expect(part15?.convention).toBe("HY");
        expect(part15?.method).toBe("150DB");
        expect(part15?.macrsDepreciationCents).toBe(pub946TableA1Year1Cents(g.fifteenYearCents, 15));

        expect(building?.convention).toBe("MM");
        expect(building?.method).toBe("SL");
        expect(
          Math.abs(
            (building?.macrsDepreciationCents ?? 0) - pub946RealPropertyYear1Cents(g.retainedBuildingCents, g.buildingRecovery, g.month),
          ),
        ).toBeLessThanOrEqual(tableRoundingToleranceCents(g.retainedBuildingCents));
      },
    });
  });

  it("property: December-placed 39-year building with $250k 5-year cost seg restores $50,000 Year 1 MACRS across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const res = calculateReturn(
        baseReturn(taxYear, {
          form4562: {
            assets: [
              {
                description: "Office Building",
                activity: "scheduleC",
                costBasisCents: d(1_000_000),
                businessUsePercent: 100,
                placedInServiceDate: formatPlacedDate(taxYear, 12, 15),
                recoveryPeriodYears: 39,
                convention: "MM",
                method: "SL",
                bonusEligible: false,
                costSegregation: { fiveYearCents: d(250_000), sevenYearCents: 0, fifteenYearCents: 0, studyCompleted: true },
              },
            ],
          },
        }),
      );

      expect(res.invariants).toEqual([]);
      const assets = res.federal.form4562?.assets ?? [];
      const part5 = assets.find((a) => a.costSegComponent === "5yr");
      const building = assets.find((a) => a.costSegComponent === "building");

      expect(part5?.convention).toBe("HY");
      expect(part5?.method).toBe("200DB");
      expect(part5?.macrsDepreciationCents).toBe(d(50_000));

      expect(building?.convention).toBe("MM");
      expect(building?.method).toBe("SL");
      expect(Math.abs((building?.macrsDepreciationCents ?? 0) - pub946RealPropertyYear1Cents(d(750_000), 39, 12))).toBeLessThanOrEqual(
        tableRoundingToleranceCents(d(750_000)),
      );
    }
  });

  it("property: short-life cost seg depreciation is invariant across placement months 1-12 while building decreases monotonically", () => {
    for (const taxYear of TAX_YEARS) {
      let prevBuildingMacrs = Number.POSITIVE_INFINITY;
      let expectedFiveMacrs: number | undefined;
      let expectedSevenMacrs: number | undefined;
      let expectedFifteenMacrs: number | undefined;

      for (let month = 1; month <= 12; month++) {
        const res = calculateReturn(
          baseReturn(taxYear, {
            form4562: {
              assets: [
                {
                  description: "Warehouse",
                  activity: "scheduleC",
                  costBasisCents: d(800_000),
                  businessUsePercent: 100,
                  placedInServiceDate: formatPlacedDate(taxYear, month),
                  recoveryPeriodYears: 39,
                  convention: "MM",
                  method: "SL",
                  bonusEligible: false,
                  costSegregation: {
                    fiveYearCents: d(100_000),
                    sevenYearCents: d(70_000),
                    fifteenYearCents: d(80_000),
                    studyCompleted: true,
                  },
                },
              ],
            },
          }),
        );

        const assets = res.federal.form4562?.assets ?? [];
        const fiveMacrs = assets.find((a) => a.costSegComponent === "5yr")?.macrsDepreciationCents ?? 0;
        const sevenMacrs = assets.find((a) => a.costSegComponent === "7yr")?.macrsDepreciationCents ?? 0;
        const fifteenMacrs = assets.find((a) => a.costSegComponent === "15yr")?.macrsDepreciationCents ?? 0;
        const buildingMacrs = assets.find((a) => a.costSegComponent === "building")?.macrsDepreciationCents ?? 0;

        if (expectedFiveMacrs === undefined) {
          expectedFiveMacrs = fiveMacrs;
          expectedSevenMacrs = sevenMacrs;
          expectedFifteenMacrs = fifteenMacrs;
        } else {
          expect(fiveMacrs).toBe(expectedFiveMacrs);
          expect(sevenMacrs).toBe(expectedSevenMacrs);
          expect(fifteenMacrs).toBe(expectedFifteenMacrs);
        }

        expect(buildingMacrs).toBeLessThan(prevBuildingMacrs);
        prevBuildingMacrs = buildingMacrs;
      }
    }
  });

  it("property: 100% short-life cost segregation emits no building component and applies GDS defaults to all parts", () => {
    runProperty({
      name: "cost-segregation-100pct-short-life-allocation",
      runs: 25,
      baseSeed: 0x4562_1000,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const month = rng.int(1, 12);
        const fiveYearCents = rng.cents(30_000, 120_000, false);
        const sevenYearCents = rng.cents(20_000, 90_000, false);
        const fifteenYearCents = rng.cents(25_000, 110_000, false);
        return {
          taxYear,
          month,
          fiveYearCents,
          sevenYearCents,
          fifteenYearCents,
          totalCostCents: fiveYearCents + sevenYearCents + fifteenYearCents,
        };
      },
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Fully Reclassified Structure",
                  activity: "scheduleC",
                  costBasisCents: g.totalCostCents,
                  businessUsePercent: 100,
                  placedInServiceDate: formatPlacedDate(g.taxYear, g.month),
                  recoveryPeriodYears: 39,
                  convention: "MM",
                  method: "SL",
                  bonusEligible: false,
                  costSegregation: {
                    fiveYearCents: g.fiveYearCents,
                    sevenYearCents: g.sevenYearCents,
                    fifteenYearCents: g.fifteenYearCents,
                    studyCompleted: true,
                  },
                },
              ],
            },
          }),
        );

        expect(res.invariants).toEqual([]);
        const assets = res.federal.form4562?.assets ?? [];
        expect(assets.find((a) => a.costSegComponent === "building")).toBeUndefined();
        expect(assets).toHaveLength(3);
        for (const component of assets) {
          expect(component.convention).toBe("HY");
          expect(component.method).toBe(component.recoveryPeriodYears === 15 ? "150DB" : "200DB");
        }
      },
    });
  });

  it("property: bonus-eligible cost segregation applies bonus first and GDS MACRS on remaining basis while building gets 0 bonus", () => {
    runProperty({
      name: "cost-segregation-bonus-then-gds-macrs",
      runs: 30,
      baseSeed: 0x4562_b045,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        month: rng.int(2, 12),
        fiveYearCents: rng.cents(50_000, 200_000, false),
        fifteenYearCents: rng.cents(40_000, 150_000, false),
        retainedBuildingCents: rng.cents(250_000, 600_000, false),
      }),
      check: (g) => {
        const totalCostCents = g.fiveYearCents + g.fifteenYearCents + g.retainedBuildingCents;
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Bonus Eligible Building",
                  activity: "scheduleC",
                  costBasisCents: totalCostCents,
                  businessUsePercent: 100,
                  placedInServiceDate: formatPlacedDate(g.taxYear, g.month),
                  recoveryPeriodYears: 39,
                  convention: "MM",
                  method: "SL",
                  bonusEligible: true,
                  costSegregation: {
                    fiveYearCents: g.fiveYearCents,
                    sevenYearCents: 0,
                    fifteenYearCents: g.fifteenYearCents,
                    studyCompleted: true,
                  },
                },
              ],
            },
          }),
        );

        expect(res.invariants).toEqual([]);
        const assets = res.federal.form4562?.assets ?? [];
        const bonusPct = BigInt(STATUTORY_BONUS_PERCENT[g.taxYear]);
        const part5 = assets.find((a) => a.costSegComponent === "5yr");
        const part15 = assets.find((a) => a.costSegComponent === "15yr");
        const building = assets.find((a) => a.costSegComponent === "building");

        const expectedBonus5 = Number((BigInt(g.fiveYearCents) * bonusPct + 50n) / 100n);
        const remainingBasis5 = g.fiveYearCents - expectedBonus5;
        expect(part5?.convention).toBe("HY");
        expect(part5?.method).toBe("200DB");
        expect(part5?.bonusDepreciationCents).toBe(expectedBonus5);
        expect(part5?.macrsDepreciationCents).toBe(pub946TableA1Year1Cents(remainingBasis5, 5));

        const expectedBonus15 = Number((BigInt(g.fifteenYearCents) * bonusPct + 50n) / 100n);
        const remainingBasis15 = g.fifteenYearCents - expectedBonus15;
        expect(part15?.convention).toBe("HY");
        expect(part15?.method).toBe("150DB");
        expect(part15?.bonusDepreciationCents).toBe(expectedBonus15);
        expect(part15?.macrsDepreciationCents).toBe(pub946TableA1Year1Cents(remainingBasis15, 15));

        expect(building?.convention).toBe("MM");
        expect(building?.method).toBe("SL");
        expect(building?.bonusDepreciationCents).toBe(0);
      },
    });
  });

  it("property: assets without cost segregation retain their explicit convention and method unchanged", () => {
    for (const taxYear of TAX_YEARS) {
      const res = calculateReturn(
        baseReturn(taxYear, {
          form4562: {
            assets: [
              {
                description: "Unsegregated Building",
                activity: "scheduleC",
                costBasisCents: d(500_000),
                businessUsePercent: 100,
                placedInServiceDate: formatPlacedDate(taxYear, 12, 15),
                recoveryPeriodYears: 39,
                convention: "MM",
                method: "SL",
                bonusEligible: false,
              },
            ],
          },
        }),
      );

      expect(res.invariants).toEqual([]);
      const asset = res.federal.form4562?.assets[0];
      expect(asset?.convention).toBe("MM");
      expect(asset?.method).toBe("SL");
      expect(Math.abs((asset?.macrsDepreciationCents ?? 0) - pub946RealPropertyYear1Cents(d(500_000), 39, 12))).toBeLessThanOrEqual(
        tableRoundingToleranceCents(d(500_000)),
      );
    }
  });
});
