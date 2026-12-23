import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const CODE = "FORM_1099DIV_NONDIVIDEND_DISTRIBUTION";
const YEARS = [2022, 2023, 2024, 2025, 2026] as const;

function slip(id: string, box3NondividendDistributionsCents?: number, owner?: "primary" | "spouse") {
  return {
    id,
    payer: `Fund ${id}`,
    box1aOrdinaryDividendsCents: 10_000,
    ...(owner && { owner }),
    ...(box3NondividendDistributionsCents !== undefined && { box3NondividendDistributionsCents }),
  };
}

function box3Warnings(result: ReturnType<typeof calculateReturn>) {
  return result.warnings.filter((warning) => warning.code === CODE);
}

describe("Form 1099-DIV Box 3 nondividend distribution warning", () => {
  it.each(YEARS)("flags each slip with a positive Box 3 without blocking the %i return", (taxYear) => {
    for (const cents of [1, 250_00, 1_234_567_89]) {
      const result = calculateReturn({ taxYear, form1099Divs: [slip("a"), slip("b", cents)] });
      const found = box3Warnings(result);
      expect(found).toHaveLength(1);
      expect(found[0]?.target).toEqual({ group: "form1099Divs", index: 1, field: "box3NondividendDistributionsCents" });
      expect(found[0]?.message).toContain("Fund b");
      expect(found[0]?.message).toMatch(/cost basis.*excess over basis.*Form 8949.*Schedule D/);
      expect(result.invariants).toEqual([]);
    }
  });

  it.each(YEARS)("stays silent for zero or omitted Box 3 in %i", (taxYear) => {
    const result = calculateReturn({ taxYear, form1099Divs: [slip("a"), slip("b", 0)] });
    expect(box3Warnings(result)).toEqual([]);
  });

  it.each(YEARS)("leaves %i tax unchanged by Box 3", (taxYear) => {
    const without = calculateReturn({ taxYear, form1099Divs: [slip("a")] });
    const withBox3 = calculateReturn({ taxYear, form1099Divs: [slip("a", 5_000_00)] });
    expect(without.federal.totalTaxCents).toBeGreaterThanOrEqual(0);
    expect(withBox3.federal.totalTaxCents).toBe(without.federal.totalTaxCents);
  });

  it("ignores a spouse slip that is excluded from a non-joint return", () => {
    const form1099Divs = [slip("s", 500_00, "spouse")];
    expect(box3Warnings(calculateReturn({ taxYear: 2025, filingStatus: "mfs", form1099Divs }))).toEqual([]);
    expect(box3Warnings(calculateReturn({ taxYear: 2025, filingStatus: "mfj", form1099Divs }))).toHaveLength(1);
  });
});
