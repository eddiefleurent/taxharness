import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { businessInvestorParamsFor } from "../../src/tax/core/business-investor-params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function oracleCents(miles: number, tenthsPerMile: number): number {
  if (miles <= 0) return 0;
  return Math.floor((miles * tenthsPerMile + 5) / 10);
}

function calc(draft: Partial<TaxReturnInputDraft>) {
  return calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Reserve", box1WagesCents: 100_000_00, box2FedWithheldCents: 12_000_00 }],
      ...draft,
    }),
  );
}

function form2106Vehicle(totalMiles: number, businessMiles: number, secondHalfMiles?: number) {
  return {
    category: "reservist" as const,
    occupation: "Army Reserve Officer",
    reservistMilesFromHome: 150,
    vehicleExpenses: {
      availableForPersonalUseOffDuty: true,
      anotherVehicleAvailableForPersonalUse: true,
      hasEvidenceToSupportDeduction: true,
      evidenceIsWritten: true,
      vehicles: [
        {
          datePlacedInService: "2024-03-01",
          method: "standard_mileage" as const,
          totalMiles,
          businessMiles,
          ...(secondHalfMiles !== undefined ? { businessMilesSecondHalf2022: secondHalfMiles } : {}),
          averageDailyCommutingMiles: 0,
          commutingMiles: 0,
        },
      ],
    },
  };
}

describe("2026 mid-year business mileage rate (72.5c H1 / 76.0c H2)", () => {
  it("exposes Notice 2026-10 / Ann. 2026-11 H1 and H2 rates", () => {
    const params = businessInvestorParamsFor(2026).mileage;
    expect(params.centsPerMileTenths).toBe(725);
    expect(params.secondHalfCentsPerMileTenths).toBe(760);
    expect(params.source).toBe("Notice 2026-10 / Ann. 2026-11");
  });

  it("matches exact independent oracle on Schedule C for 2026 H1, H2, and mixed miles", async () => {
    const h1Only = calc({
      taxYear: 2026,
      scheduleCBusinesses: [{ businessName: "H1", grossReceiptsCents: 50_000_00, vehicleMethod: "standard_mileage", businessMiles: 1_000 }],
    });
    expect(h1Only.invariants).toEqual([]);
    expect(h1Only.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(725_00);

    const h2Only = calc({
      taxYear: 2026,
      scheduleCBusinesses: [
        { businessName: "H2", grossReceiptsCents: 50_000_00, vehicleMethod: "standard_mileage", businessMilesSecondHalf2022: 1_000 },
      ],
    });
    expect(h2Only.invariants).toEqual([]);
    expect(h2Only.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(760_00);

    await fc.assert(
      fc.property(fc.integer({ min: 0, max: 40_000 }), fc.integer({ min: 0, max: 40_000 }), (h1Miles, h2Miles) => {
        const totalBusinessMiles = h1Miles + h2Miles;
        const expected = oracleCents(h1Miles, 725) + oracleCents(h2Miles, 760);
        const res = calc({
          taxYear: 2026,
          scheduleCBusinesses: [
            {
              businessName: "Mixed",
              grossReceiptsCents: 100_000_00,
              vehicleMethod: "standard_mileage",
              businessMiles: totalBusinessMiles,
              businessMilesSecondHalf2022: h2Miles,
            },
          ],
        });
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(expected);
        expect(res.federal.scheduleCBreaks?.businesses[0]?.businessMiles).toBe(totalBusinessMiles);
        expect(res.federal.scheduleCNetProfitCents).toBe(100_000_00 - expected);
        expect(res.warnings.map((w) => w.code)).not.toContain("SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL");
      }),
      { numRuns: 40 },
    );
    const clamped = calc({
      taxYear: 2026,
      scheduleCBusinesses: [
        {
          businessName: "Clamp",
          grossReceiptsCents: 100_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 1_000,
          businessMilesSecondHalf2022: 9_000,
        },
      ],
    });
    expect(clamped.invariants).toEqual([]);
    expect(clamped.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(oracleCents(1_000, 760));
    expect(clamped.federal.scheduleCBreaks?.businesses[0]?.businessMiles).toBe(1_000);
    expect(clamped.warnings.map((w) => w.code)).toContain("SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL");
  });

  it("matches exact independent oracle on Form 2106 for 2026 H1, H2, and mixed miles", () => {
    const h1Only = calc({ taxYear: 2026, form2106: form2106Vehicle(2_000, 1_000) });
    expect(h1Only.invariants).toEqual([]);
    expect(h1Only.federal.form2106?.partII?.line22StandardMileageCents).toBe(725_00);

    const h2Only = calc({ taxYear: 2026, form2106: form2106Vehicle(2_000, 1_000, 1_000) });
    expect(h2Only.invariants).toEqual([]);
    expect(h2Only.federal.form2106?.partII?.line22StandardMileageCents).toBe(760_00);

    fc.assert(
      fc.property(fc.integer({ min: 0, max: 30_000 }), fc.integer({ min: 0, max: 30_000 }), (h1Miles, h2Miles) => {
        const totalBusiness = h1Miles + h2Miles;
        const totalMiles = Math.max(1, totalBusiness + 1_000);
        const expected = oracleCents(h1Miles, 725) + oracleCents(h2Miles, 760);
        const res = calc({ taxYear: 2026, form2106: form2106Vehicle(totalMiles, totalBusiness, h2Miles) });
        expect(res.invariants).toEqual([]);
        if (expected === 0) {
          expect(res.federal.form2106).toBeUndefined();
        } else {
          expect(res.federal.form2106?.line1VehicleCents).toBe(expected);
          expect(res.federal.form2106?.partII?.line22StandardMileageCents).toBe(expected);
        }
      }),
      { numRuns: 40 },
    );
  });

  it("infers standard mileage from second-half miles alone only in split-rate years", () => {
    const years: ReadonlyArray<readonly [TaxYear, number]> = [
      [2022, 625],
      [2026, 760],
      [2025, 0],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...years), fc.integer({ min: 1, max: 40_000 }), ([taxYear, rateTenths], miles) => {
        const res = calc({
          taxYear,
          scheduleCBusinesses: [{ businessName: "H2 inferred", grossReceiptsCents: 100_000_00, businessMilesSecondHalf2022: miles }],
        });
        const expected = oracleCents(miles, rateTenths);
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleCNetProfitCents).toBe(100_000_00 - expected);
      }),
      { numRuns: 30 },
    );
  });

  it("preserves exact 2022 split-year rates and ignores second-half miles in 2023, 2024, and 2025", () => {
    const schedC2022 = calc({
      taxYear: 2022,
      scheduleCBusinesses: [
        {
          businessName: "2022 Split",
          grossReceiptsCents: 60_000_00,
          vehicleMethod: "standard_mileage",
          businessMiles: 3_580,
          businessMilesSecondHalf2022: 2_345,
        },
      ],
    });
    expect(schedC2022.invariants).toEqual([]);
    expect(schedC2022.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(oracleCents(1_235, 585) + oracleCents(2_345, 625));
    expect(schedC2022.federal.scheduleCBreaks?.businesses[0]?.businessMiles).toBe(3_580);

    const f2106_2022 = calc({ taxYear: 2022, form2106: form2106Vehicle(5_000, 3_580, 2_345) });
    expect(f2106_2022.invariants).toEqual([]);
    expect(f2106_2022.federal.form2106?.partII?.line22StandardMileageCents).toBe(oracleCents(1_235, 585) + oracleCents(2_345, 625));

    const singleRateYears: ReadonlyArray<readonly [TaxYear, number]> = [
      [2023, 655],
      [2024, 670],
      [2025, 700],
    ];
    for (const [taxYear, rateTenths] of singleRateYears) {
      const schedC = calc({
        taxYear,
        scheduleCBusinesses: [
          {
            businessName: "Single Rate",
            grossReceiptsCents: 60_000_00,
            vehicleMethod: "standard_mileage",
            businessMiles: 1_500,
            businessMilesSecondHalf2022: 800,
          },
        ],
      });
      expect(schedC.invariants).toEqual([]);
      expect(schedC.federal.scheduleCBreaks?.totalMileageDeductionCents).toBe(oracleCents(1_500, rateTenths));
      expect(schedC.federal.scheduleCBreaks?.businesses[0]?.businessMiles).toBe(1_500);

      const f2106 = calc({ taxYear, form2106: form2106Vehicle(4_000, 2_300, 800) });
      expect(f2106.invariants).toEqual([]);
      expect(f2106.federal.form2106?.partII?.line22StandardMileageCents).toBe(oracleCents(2_300, rateTenths));
    }
  });
});
