import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { FORM_8959_FIELDS, form8959Triggered, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function draft(wages: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    w2s: [
      { id: "w", employer: "Employer", owner: "primary", box1WagesCents: wages, box2FedWithheldCents: 0, box5MedicareWagesCents: wages },
    ],
  };
}

describe("tax instruction edge cases", () => {
  it("does not treat federal education expenses as New York tuition", () => {
    const student = { id: "s", creditType: "aotc" as const, qualifiedExpensesCents: 1_000_000 };
    const input = { ...draft(8_000_000), state: "NY" as const, form8863: { students: [student] } };
    const missing = calculateReturn(input);
    expect(missing.state.lines.find((line) => line.line === "68")).toBeUndefined();
    expect(missing.state.warnings.some((w) => w.code === "NY_TUITION_BILLS_REQUIRED")).toBe(true);
    const verified = calculateReturn({ ...input, form8863: { students: [{ ...student, nyQualifiedTuitionCents: 1_000_000 }] } });
    expect(verified.state.lines.find((line) => line.line === "68")?.amountCents).toBe(40_000);
  });

  it("rounds each Virginia spouse's half separately in whole-dollar mode", () => {
    const base = { ...draft(9_144_900), state: "VA" as const, filingStatus: "mfj" as const, primaryAge: 70, spouseAge: 70 };
    const cents = calculateReturn({ ...base, roundingMode: "cents" });
    const dollars = calculateReturn({ ...base, roundingMode: "wholeDollar" });
    expect(cents.state.taxableIncomeCents - dollars.state.taxableIncomeCents).toBe(100);
  });

  it("keeps the Virginia whole-dollar two-senior age deduction even, bounded, and monotone in AGI (odd $7,551 combined rounds per spouse to $7,552)", () => {
    const ageDeductionAt = (wagesCents: number): number => {
      const result = calculateReturn({
        ...draft(wagesCents),
        state: "VA" as const,
        filingStatus: "mfj" as const,
        primaryAge: 70,
        spouseAge: 70,
        roundingMode: "wholeDollar" as const,
      });
      const young = calculateReturn({
        ...draft(wagesCents),
        state: "VA" as const,
        filingStatus: "mfj" as const,
        primaryAge: 40,
        spouseAge: 40,
        roundingMode: "wholeDollar" as const,
      });
      const line = (r: typeof result, n: string) => r.state.lines.find((l) => l.line === n)?.amountCents ?? 0;
      expect(result.state.taxableIncomeCents).toBeGreaterThan(0);
      return line(young, "9") - line(result, "9");
    };
    runProperty({
      name: "VA_WHOLE_DOLLAR_TWO_SENIOR_AGE_DEDUCTION",
      runs: 40,
      baseSeed: 0x5641_2025,
      generate: (rng) => {
        const lowWagesCents = rng.int(50_000, 100_000) * 100;
        return { lowWagesCents, highWagesCents: lowWagesCents + rng.int(0, 20_000) * 100 };
      },
      check: ({ lowWagesCents, highWagesCents }) => {
        const low = ageDeductionAt(lowWagesCents);
        const high = ageDeductionAt(highWagesCents);
        for (const deduction of [low, high]) {
          expect(deduction % 200).toBe(0);
          expect(deduction).toBeGreaterThanOrEqual(0);
          expect(deduction).toBeLessThanOrEqual(2_400_000);
        }
        expect(high).toBeLessThanOrEqual(low);
      },
    });
    expect(ageDeductionAt(9_144_900)).toBe(755_200);
  });

  it("reports additional Medicare withholding and requires Form 8959 for a high wage W-2", () => {
    const base = draft(42_000_000);
    const input = TaxReturnInputSchema.parse({ ...base, w2s: [{ ...base.w2s![0], box6MedicareWithheldCents: 807_000 }] });
    const result = calculateReturn(input);
    expect(result.federal.additionalMedicareWithheldCents).toBe(198_000);
    const fields = mapForm1040Fields(input, result).text;
    expect(fields[FORM_1040_FIELDS.line25cOtherWithholding]).toBe("1,980.00");
    expect(fields[FORM_1040_FIELDS.line25dTotalWithholding]).toBe("1,980.00");
    const joint = TaxReturnInputSchema.parse({ ...draft(21_000_000), filingStatus: "mfj" });
    const jointResult = calculateReturn(joint);
    expect(jointResult.federal.additionalMedicareTaxCents).toBe(0);
    expect(form8959Triggered(joint, jointResult)).toBe(true);
    const jointFields = mapForm8959Fields(joint, jointResult);
    expect(jointFields.text[FORM_8959_FIELDS.line1MedicareWages]).toBe("210,000.00");
    expect(jointFields.text[FORM_8959_FIELDS.line5Threshold]).toBe("250,000.00");
    expect(jointFields.text[FORM_8959_FIELDS.line6Excess]).toBe("0.00");
    expect(jointFields.text[FORM_8959_FIELDS.line7WageTax]).toBe("0.00");
    expect(jointFields.divergence).toBeUndefined();
    const { box5MedicareWagesCents: _box5, ...w2WithoutBox5 } = draft(21_500_000).w2s![0]!;
    const fallback = TaxReturnInputSchema.parse({ ...draft(21_500_000), filingStatus: "mfj", w2s: [w2WithoutBox5] });
    const fallbackResult = calculateReturn(fallback);
    expect(fallback.w2s[0]!.box5MedicareWagesCents).toBeUndefined();
    expect(fallbackResult.federal.additionalMedicareTaxCents).toBe(0);
    expect(form8959Triggered(fallback, fallbackResult)).toBe(true);
    const fallbackFields = mapForm8959Fields(fallback, fallbackResult);
    expect(fallbackFields.text[FORM_8959_FIELDS.line1MedicareWages]).toBe("215,000.00");
    expect(fallbackFields.text[FORM_8959_FIELDS.line4TotalWages]).toBe("215,000.00");
    expect(fallbackFields.divergence).toBeUndefined();
  });
});
