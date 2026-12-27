import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;

function ohioReturn(taxYear: TaxYear, wages: number, scheduleA?: TaxReturnInputDraft["scheduleA"]) {
  const result = calculateReturn({
    taxYear,
    filingStatus: "single",
    state: "OH",
    roundingMode: "cents",
    primaryAge: 62,
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", state: "OH", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
    ...(scheduleA ? { scheduleA } : {}),
  });
  expect(result.invariants).toEqual([]);
  return result.state;
}

describe("Ohio Schedule of Adjustments medical deduction (R.C. 5747.01(A)(10))", () => {
  it("deducts $6,000 of $12,000 in medical bills on $80,000 of wages without itemizing", () => {
    const plain = ohioReturn(2025, 80_000);
    const medical = ohioReturn(2025, 80_000, { medicalExpensesCents: 1_200_000 });
    expect(plain.totalTaxCents).toBe(176_650);
    expect(medical.taxableIncomeCents).toBe(7_185_000);
    expect(medical.totalTaxCents).toBe(160_150);
    expect(medical.warnings.some((warning) => warning.code === "OH_HEALTH_PREMIUMS_REVIEW")).toBe(true);
    expect(plain.warnings.some((warning) => warning.code === "OH_HEALTH_PREMIUMS_REVIEW")).toBe(false);
  });

  it("property: long-term care premiums are deducted in full and other care above 7.5% of federal AGI", () => {
    runProperty({
      name: "OH_MEDICAL_AND_LTC_DEDUCTION",
      runs: 40,
      baseSeed: 0x4f48_0801,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        wages: rng.int(100_000, 250_000),
        medical: rng.int(0, 40_000),
        premiums: rng.int(0, 9_000),
        qualified: rng.bool(),
      }),
      check: ({ year, wages, medical, premiums, qualified }) => {
        const row = ohioReturn(year, wages, {
          medicalExpensesCents: medical * 100,
          longTermCarePremiums: [{ premiumsPaidCents: premiums * 100, insuredAge: 62, qualifiedContract: qualified }],
        });
        const care = Math.max(0, medical * 100 - Math.round((wages * 100 * 75) / 1_000));
        const deduction = (qualified ? premiums * 100 : 0) + care;
        const adjusted = wages * 100 - deduction;
        const exemption = adjusted <= 8_000_000 ? 215_000 : 190_000;
        expect(row.taxableIncomeCents).toBe(adjusted - exemption);
      },
    });
  });
});
