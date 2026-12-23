import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function wages(
  state: "none" | "MS" | "MD" | "MO" | "LA",
  year: TaxYear,
  status: FilingStatus,
  primary: number,
  spouse = 0,
): TaxReturnInputDraft {
  return {
    state,
    taxYear: year,
    filingStatus: status,
    roundingMode: "cents",
    w2s: [
      { id: "p", owner: "primary", employer: "A", box1WagesCents: primary, box2FedWithheldCents: 0 },
      { id: "s", owner: "spouse", employer: "B", box1WagesCents: spouse, box2FedWithheldCents: 0 },
    ],
  };
}
const line = (r: ReturnType<typeof calculateReturn>, id: string) => r.state.lines.find((x) => x.line === id)?.amountCents;

describe("charity and state adjustments", () => {
  it("applies the standard deduction charity fallback monotonically in 2026 only", () => {
    runProperty({
      name: "charity fallback",
      runs: 80,
      baseSeed: 134,
      generate: (r) => ({ amount: r.int(0, 400_000), status: r.pick(["single", "mfj", "hoh", "mfs"] as const) }),
      check: ({ amount, status }) => {
        const input = wages("none", 2026, status, 5_000_000);
        const calculate = (cash: number, year: TaxYear = 2026) =>
          calculateReturn({ ...input, taxYear: year, scheduleA: { charitableCashCents: cash } }).federal.obbbDeductions
            ?.nonItemizerCharitableDeductionCents ?? 0;
        expect(calculate(amount)).toBe(Math.min(amount, status === "mfj" ? 200_000 : 100_000));
        expect(calculate(amount + 1)).toBeGreaterThanOrEqual(calculate(amount));
        expect(calculate(amount, 2025)).toBe(0);
        const itemized = calculateReturn({
          ...input,
          itemizedDeductionsCents: 20_000_000,
          scheduleA: { charitableCashCents: amount, otherItemizedCents: 20_000_000 },
        });
        expect(itemized.federal.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0).toBe(0);
      },
    });
  });
  it("limits Mississippi spouse brackets and reduces taxable income per dependent", () => {
    runProperty({
      name: "MS dependent and second earner",
      runs: 70,
      baseSeed: 135,
      generate: (r) => r.int(1_000_000, 5_000_000),
      check: (total) => {
        const single = calculateReturn(wages("MS", 2024, "mfj", total));
        const dual = calculateReturn(wages("MS", 2024, "mfj", total - 500_000, 500_000));
        expect(dual.state.totalTaxCents).toBeLessThanOrEqual(single.state.totalTaxCents);
        const dep = calculateReturn({ ...wages("MS", 2024, "mfj", total), federalDependentCredits: { dependents: [{}] } });
        expect(dep.state.taxableIncomeCents).toBe(Math.max(0, single.state.taxableIncomeCents - 150_000));
      },
    });
  });
  it("Louisiana applies the exemption against the lowest bracket and retains the flat tax", () => {
    for (const year of [2022, 2023, 2024] as const) {
      expect(calculateReturn(wages("LA", year, "single", 3_449_500)).state.totalTaxCents).toBe(91_783);
    }
    runProperty({
      name: "LA flat rate",
      runs: 50,
      baseSeed: 136,
      generate: (r) => r.int(2_000_000, 10_000_000),
      check: (income) => {
        const r = calculateReturn(wages("LA", 2025, "single", income));
        expect(r.state.totalTaxCents).toBe(Math.round(Math.max(0, income - 1_250_000) * 0.03));
      },
    });
  });
  it("Maryland limits the two-income subtraction to the lower wage and $1,200", () => {
    runProperty({
      name: "MD dual income",
      runs: 70,
      baseSeed: 137,
      generate: (r) => r.int(0, 300_000),
      check: (second) => {
        expect(line(calculateReturn(wages("MD", 2024, "mfj", 5_000_000, second)), "14")).toBe(Math.min(120_000, second));
        expect(line(calculateReturn(wages("MD", 2024, "single", 5_000_000, second)), "14")).toBe(0);
      },
    });
  });
  it("Missouri applies each federal-tax percentage tier", () => {
    runProperty({
      name: "MO federal deduction tiers",
      runs: 100,
      baseSeed: 138,
      generate: (rng) => rng.int(0, 15_000_000),
      check: (income) => {
        const r = calculateReturn(wages("MO", 2024, "single", income));
        const rate = income <= 2_500_000 ? 35 : income <= 5_000_000 ? 25 : income <= 10_000_000 ? 15 : income <= 12_500_000 ? 5 : 0;
        expect(line(r, "13")).toBe(Math.min(500_000, Math.round((r.federal.totalTaxCents * rate) / 100)));
      },
    });
  });
});
