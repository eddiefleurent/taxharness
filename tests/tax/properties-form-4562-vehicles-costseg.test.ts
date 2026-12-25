import { describe, expect, it } from "vitest";
import { TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const ORACLE_HEAVY_SUV_179_CAP_CENTS: Record<TaxYear, number> = {
  2022: d(27_000),
  2023: d(28_900),
  2024: d(30_500),
  2025: d(31_300),
  2026: d(32_000),
};

const ORACLE_PASSENGER_AUTO_YR1_WITH_BONUS_CENTS: Record<TaxYear, number> = {
  2022: d(19_200),
  2023: d(20_200),
  2024: d(20_400),
  2025: d(20_200),
  2026: d(20_300),
};

const ORACLE_PASSENGER_AUTO_YR1_NO_BONUS_CENTS: Record<TaxYear, number> = {
  2022: d(11_200),
  2023: d(12_200),
  2024: d(12_400),
  2025: d(12_200),
  2026: d(12_300),
};

const ORACLE_PASSENGER_AUTO_LATER_YEAR_CENTS: Record<number, { year2: number; year3: number }> = {
  2022: { year2: d(18_000), year3: d(10_800) },
  2023: { year2: d(19_500), year3: d(11_700) },
  2024: { year2: d(19_800), year3: d(11_900) },
  2025: { year2: d(19_600), year3: d(11_800) },
};

function baseReturn(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [],
    scheduleCNetProfitCents: d(250_000),
    ...overrides,
  };
}

describe("Form 4562 IRC 280F vehicles and cost segregation properties (2022-2026)", () => {
  it("property: heavy SUV Section 179 caps match IRS Revenue Procedures across 2022-2026", () => {
    runProperty({
      name: "form-4562-heavy-suv-179-cap-oracle",
      runs: 35,
      baseSeed: 0x280f_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        costCents: rng.cents(65_000, 120_000, false),
        businessUsePercent: rng.int(60, 100),
        gvwrLbs: rng.int(6_001, 14_000),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Heavy Business SUV",
                  activity: "scheduleC",
                  costBasisCents: g.costCents,
                  businessUsePercent: g.businessUsePercent,
                  placedInServiceYear: g.taxYear,
                  recoveryPeriodYears: 5,
                  section179ElectedCents: g.costCents,
                  bonusEligible: false,
                  gvwrLbs: g.gvwrLbs,
                },
              ],
            },
          }),
        );
        const asset = res.federal.form4562?.assets[0];
        const expectedCap = ORACLE_HEAVY_SUV_179_CAP_CENTS[g.taxYear];
        expect(res.invariants).toEqual([]);
        expect(asset?.vehicleCategory).toBe("heavy_suv");
        expect(asset?.section179AllowedCents).toBe(expectedCap);
        expect(res.warnings.some((w) => w.code === "FORM_4562_HEAVY_SUV_179_CAPPED")).toBe(true);
      },
    });
  });

  it("property: passenger auto caps match IRS Revenue Procedures prorated by business use across 2022-2026", () => {
    runProperty({
      name: "form-4562-passenger-auto-280f-oracle",
      runs: 40,
      baseSeed: 0x280e_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        costCents: rng.cents(50_000, 95_000, false),
        businessUsePercent: rng.int(55, 100),
        bonusEligible: rng.bool(),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Passenger Sedan",
                  activity: "scheduleC",
                  costBasisCents: g.costCents,
                  businessUsePercent: g.businessUsePercent,
                  placedInServiceYear: g.taxYear,
                  recoveryPeriodYears: 5,
                  section179ElectedCents: g.costCents,
                  bonusEligible: g.bonusEligible,
                  vehicleCategory: "passenger_auto",
                  gvwrLbs: 4_500,
                },
              ],
            },
          }),
        );
        const asset = res.federal.form4562?.assets[0];
        const fullCap = g.bonusEligible
          ? ORACLE_PASSENGER_AUTO_YR1_WITH_BONUS_CENTS[g.taxYear]
          : ORACLE_PASSENGER_AUTO_YR1_NO_BONUS_CENTS[g.taxYear];
        const expectedCap = Number((BigInt(fullCap) * BigInt(g.businessUsePercent) * 2n + 100n) / 200n);
        expect(res.invariants).toEqual([]);
        expect(asset?.totalDepreciationCents).toBeLessThanOrEqual(expectedCap);
        expect(asset?.totalDepreciationCents).toBe(expectedCap);
        expect(res.warnings.some((w) => w.code === "FORM_4562_PASSENGER_AUTO_280F_CAPPED")).toBe(true);
      },
    });
  });

  it("property: vehicles with <= 50% business use disallow Section 179 and bonus depreciation and force SL method", () => {
    runProperty({
      name: "form-4562-vehicle-50-pct-rule",
      runs: 30,
      baseSeed: 0x280d_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        costCents: rng.cents(40_000, 90_000, false),
        businessUsePercent: rng.int(10, 50),
        vehicleCategory: rng.pick(["passenger_auto", "heavy_suv", "heavy_non_suv"] as const),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            form4562: {
              assets: [
                {
                  description: "Mixed-Use Vehicle",
                  activity: "scheduleC",
                  costBasisCents: g.costCents,
                  businessUsePercent: g.businessUsePercent,
                  placedInServiceYear: g.taxYear,
                  recoveryPeriodYears: 5,
                  section179ElectedCents: g.costCents,
                  bonusEligible: true,
                  vehicleCategory: g.vehicleCategory,
                },
              ],
            },
          }),
        );
        const asset = res.federal.form4562?.assets[0];
        expect(res.invariants).toEqual([]);
        expect(asset?.section179AllowedCents).toBe(0);
        expect(asset?.bonusDepreciationCents).toBe(0);
        expect(asset?.method).toBe("SL");
        expect(res.warnings.some((w) => w.code === "FORM_4562_VEHICLE_BUSINESS_USE_50_OR_LESS")).toBe(true);
      },
    });
  });

  it("property: cost segregation conserves exact building cost and depreciable basis across components and accelerates Year 1 depreciation", () => {
    runProperty({
      name: "form-4562-cost-segregation-basis-conservation",
      runs: 40,
      baseSeed: 0x168c_2026,
      generate: (rng) => {
        const buildingCostCents = rng.cents(200_000, 900_000, false);
        const fiveYearCents = rng.cents(10_000, 80_000, false);
        const sevenYearCents = rng.cents(0, 30_000, false);
        const fifteenYearCents = rng.cents(10_000, 60_000, false);
        return {
          taxYear: rng.pick(TAX_YEARS),
          buildingCostCents,
          fiveYearCents,
          sevenYearCents,
          fifteenYearCents,
          businessUsePercent: rng.pick([75, 80, 90, 100]),
        };
      },
      check: (g) => {
        const unsegregated = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleEProperties: [{ address: "Rental", rentsReceivedCents: d(40_000) }],
            form4562: {
              assets: [
                {
                  description: "Rental Building",
                  activity: "scheduleE",
                  activityIndex: 0,
                  costBasisCents: g.buildingCostCents,
                  businessUsePercent: g.businessUsePercent,
                  placedInServiceDate: `${g.taxYear}-03-15`,
                  recoveryPeriodYears: 27.5,
                  bonusEligible: true,
                },
              ],
            },
          }),
        );
        const segregated = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleEProperties: [{ address: "Rental", rentsReceivedCents: d(40_000) }],
            form4562: {
              assets: [
                {
                  description: "Rental Building",
                  activity: "scheduleE",
                  activityIndex: 0,
                  costBasisCents: g.buildingCostCents,
                  businessUsePercent: g.businessUsePercent,
                  placedInServiceDate: `${g.taxYear}-03-15`,
                  recoveryPeriodYears: 27.5,
                  bonusEligible: true,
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
        const assets = segregated.federal.form4562?.assets ?? [];
        const sumCost = assets.reduce((acc, a) => acc + a.costBasisCents, 0);
        const sumDepBasis = assets.reduce((acc, a) => acc + a.depreciableBasisCents, 0);
        const parentDepBasis = unsegregated.federal.form4562?.assets[0]?.depreciableBasisCents ?? 0;
        expect(segregated.invariants).toEqual([]);
        expect(sumCost).toBe(g.buildingCostCents);
        expect(sumDepBasis).toBe(parentDepBasis);
        expect(segregated.federal.form4562?.scheduleEDepreciationCents ?? 0).toBeGreaterThan(
          unsegregated.federal.form4562?.scheduleEDepreciationCents ?? 0,
        );
        expect(segregated.warnings.some((w) => w.code === "FORM_4562_COST_SEGREGATION_STUDY")).toBe(true);
      },
    });
  });

  it("property: passenger auto caps after year 1 come from the placed-in-service year's Revenue Procedure table", () => {
    runProperty({
      name: "form-4562-passenger-auto-280f-placed-year-table",
      runs: 30,
      baseSeed: 0x280d_2026,
      generate: (rng) => {
        const placedYear = rng.pick([2022, 2023, 2024, 2025]);
        const recoveryYear = placedYear === 2025 ? 2 : rng.pick([2, 3]);
        return { placedYear, recoveryYear, costCents: rng.cents(180_000, 260_000, false) };
      },
      check: (g) => {
        const taxYear = TAX_YEARS.find((year) => year === g.placedYear + g.recoveryYear - 1) ?? 2026;
        const table = ORACLE_PASSENGER_AUTO_LATER_YEAR_CENTS[g.placedYear];
        const expectedCap = g.recoveryYear === 2 ? table?.year2 : table?.year3;
        const res = calculateReturn(
          baseReturn(taxYear, {
            form4562: {
              assets: [
                {
                  description: "Passenger Sedan",
                  activity: "scheduleC",
                  costBasisCents: g.costCents,
                  businessUsePercent: 100,
                  placedInServiceYear: g.placedYear,
                  recoveryPeriodYears: 5,
                  bonusEligible: false,
                  vehicleCategory: "passenger_auto",
                  priorDepreciationCents: d(30_000),
                },
              ],
            },
          }),
        );
        expect(res.invariants).toEqual([]);
        expect(res.federal.form4562?.assets[0]?.totalDepreciationCents).toBe(expectedCap);
      },
    });
  });

  it("property: cost segregation splits prior expensing across components so MACRS basis drops by exactly the parent's prior expensing", () => {
    runProperty({
      name: "form-4562-cost-segregation-prior-expensing",
      runs: 30,
      baseSeed: 0x168d_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS.filter((year) => year > 2022)),
        buildingCostCents: rng.cents(400_000, 900_000, false),
        fiveYearCents: rng.cents(20_000, 80_000, false),
        fifteenYearCents: rng.cents(20_000, 60_000, false),
        priorExpensingCents: rng.cents(5_000, 30_000, false),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleEProperties: [{ address: "Rental", rentsReceivedCents: d(40_000) }],
            form4562: {
              assets: [
                {
                  description: "Rental Building",
                  activity: "scheduleE",
                  activityIndex: 0,
                  costBasisCents: g.buildingCostCents,
                  businessUsePercent: 100,
                  placedInServiceDate: `${g.taxYear - 1}-03-15`,
                  recoveryPeriodYears: 27.5,
                  bonusEligible: true,
                  priorDepreciationCents: g.priorExpensingCents * 2,
                  priorExpensingCents: g.priorExpensingCents,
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
        const assets = res.federal.form4562?.assets ?? [];
        const sumMacrsBasis = assets.reduce((acc, a) => acc + a.macrsBasisCents, 0);
        expect(res.invariants).toEqual([]);
        expect(sumMacrsBasis).toBe(g.buildingCostCents - g.priorExpensingCents);
      },
    });
  });

  it("property: uncompleted cost segregation study keeps full basis in parent recovery period, increases tax, and emits readiness warning", () => {
    runProperty({
      name: "form-4562-cost-segregation-study-incomplete",
      runs: 25,
      baseSeed: 0x168d_2027,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        buildingCostCents: rng.cents(300_000, 900_000, false),
        fiveYearCents: rng.cents(20_000, 100_000, false),
        fifteenYearCents: rng.cents(20_000, 80_000, false),
      }),
      check: (g) => {
        const makeDraft = (studyCompleted: boolean): TaxReturnInputDraft =>
          baseReturn(g.taxYear, {
            scheduleCNetProfitCents: d(250_000),
            form4562: {
              assets: [
                {
                  description: "Commercial Office",
                  activity: "scheduleC",
                  costBasisCents: g.buildingCostCents,
                  businessUsePercent: 100,
                  placedInServiceDate: `${g.taxYear}-03-15`,
                  acquisitionDate: `${g.taxYear}-03-15`,
                  recoveryPeriodYears: 39,
                  bonusEligible: true,
                  costSegregation: {
                    fiveYearCents: g.fiveYearCents,
                    sevenYearCents: 0,
                    fifteenYearCents: g.fifteenYearCents,
                    studyCompleted,
                  },
                },
              ],
            },
          });
        const incomplete = calculateReturn(makeDraft(false));
        const completed = calculateReturn(makeDraft(true));
        expect(incomplete.invariants).toEqual([]);
        expect(completed.invariants).toEqual([]);
        expect(incomplete.federal.form4562?.assets).toHaveLength(1);
        expect(incomplete.federal.form4562?.assets[0]?.recoveryPeriodYears).toBe(39);
        expect(incomplete.federal.form4562?.assets[0]?.costBasisCents).toBe(g.buildingCostCents);
        expect(incomplete.federal.form4562?.scheduleCDepreciationCents ?? 0).toBeLessThan(
          completed.federal.form4562?.scheduleCDepreciationCents ?? 0,
        );
        expect(incomplete.federal.totalTaxCents).toBeGreaterThan(completed.federal.totalTaxCents);
        expect(incomplete.warnings.some((w) => w.code === "FORM_4562_COST_SEG_STUDY_INCOMPLETE")).toBe(true);
        expect(incomplete.warnings.some((w) => w.code === "FORM_4562_COST_SEGREGATION_STUDY")).toBe(false);
        expect(completed.warnings.some((w) => w.code === "FORM_4562_COST_SEGREGATION_STUDY")).toBe(true);
        expect(completed.warnings.some((w) => w.code === "FORM_4562_COST_SEG_STUDY_INCOMPLETE")).toBe(false);
      },
    });
  });
});
