import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function ilReturn(
  status: "single" | "mfj",
  wagesDollars: number,
  expensesDollars: number,
  taxYear: 2022 | 2023 | 2024 | 2025 | 2026 = 2025,
): TaxReturnInputDraft {
  const cents = wagesDollars * 100;
  return {
    taxYear,
    filingStatus: status,
    state: "IL",
    roundingMode: "cents",
    ilEducationExpensesCents: expensesDollars * 100,
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents,
        box2FedWithheldCents: 0,
        state: "IL",
        box16StateWagesCents: cents,
        box17StateWithheldCents: 0,
      },
    ],
  };
}

function credit(status: "single" | "mfj", wages: number, expenses: number, taxYear: 2022 | 2023 | 2024 | 2025 | 2026 = 2025): number {
  return calculateReturn(ilReturn(status, wages, expenses, taxYear)).state.lines.find((row) => row.line === "18")?.amountCents ?? 0;
}

describe("Illinois K-12 education expense credit (35 ILCS 5/201(m))", () => {
  it("never exceeds the $750 cap, is zero at or below the $250 floor, is monotone in expenses, and never exceeds income tax", () => {
    runProperty({
      name: "IL_EDUCATION_CREDIT_INVARIANTS",
      runs: 60,
      baseSeed: 0x11_ed_2025,
      generate: (rng) => ({ expenses: rng.int(0, 8_000), wages: rng.int(60_000, 200_000), extra: rng.int(0, 2_000) }),
      check: ({ expenses, wages, extra }) => {
        const result = calculateReturn(ilReturn("single", wages, expenses));
        const tax = result.state.lines.find((row) => row.line === "14")?.amountCents ?? 0;
        const value = credit("single", wages, expenses);
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(75_000);
        expect(value).toBeLessThanOrEqual(tax);
        if (expenses <= 250) expect(value).toBe(0);
        expect(credit("single", wages, expenses + extra)).toBeGreaterThanOrEqual(value);
      },
    });
  });

  it("applies in every supported year, not only 2025", () => {
    for (const taxYear of [2022, 2023, 2024, 2025, 2026] as const) {
      expect(credit("single", 90_000, 270, taxYear)).toBe(500);
      expect(credit("single", 90_000, 5_000, taxYear)).toBe(75_000);
    }
  });

  it("pins the published values for $270, $5,000 and $1,785 of expenses", () => {
    expect(credit("single", 90_000, 270)).toBe(500);
    expect(credit("single", 90_000, 5_000)).toBe(75_000);
    expect(credit("single", 90_000, 1_785)).toBe(38_375);
  });

  it("is limited by the tax owed on a low-income return", () => {
    const result = calculateReturn(ilReturn("single", 14_000, 5_000));
    const tax = result.state.lines.find((row) => row.line === "14")?.amountCents ?? 0;
    expect(result.state.lines.find((row) => row.line === "18")?.amountCents).toBe(Math.min(tax, 75_000));
  });

  it("denies the credit above the $250,000 single and $500,000 joint income limits", () => {
    expect(credit("single", 260_000, 5_000)).toBe(0);
    expect(credit("mfj", 520_000, 5_000)).toBe(0);
    expect(credit("mfj", 400_000, 5_000)).toBe(75_000);
  });
});
