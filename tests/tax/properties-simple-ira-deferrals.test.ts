import { describe, expect, it } from "vitest";
import { sanitizeDiagnostics } from "../../src/mcp/core/sanitize.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const IRS_402G_LIMITS: Record<TaxYear, { base: number; catchUp50: number; super60To63: number }> = {
  2022: { base: 20_500_00, catchUp50: 6_500_00, super60To63: 6_500_00 },
  2023: { base: 22_500_00, catchUp50: 7_500_00, super60To63: 7_500_00 },
  2024: { base: 23_000_00, catchUp50: 7_500_00, super60To63: 7_500_00 },
  2025: { base: 23_500_00, catchUp50: 7_500_00, super60To63: 11_250_00 },
  2026: { base: 24_500_00, catchUp50: 8_000_00, super60To63: 11_250_00 },
};
const IRS_SIMPLE_LIMITS: Record<TaxYear, { base: number; catchUp50: number; super60To63: number }> = {
  2022: { base: 14_000_00, catchUp50: 3_000_00, super60To63: 3_000_00 },
  2023: { base: 15_500_00, catchUp50: 3_500_00, super60To63: 3_500_00 },
  2024: { base: 16_000_00, catchUp50: 3_500_00, super60To63: 3_500_00 },
  2025: { base: 16_500_00, catchUp50: 3_500_00, super60To63: 5_250_00 },
  2026: { base: 17_000_00, catchUp50: 4_000_00, super60To63: 5_250_00 },
};
const IRS_SIMPLE_APPLICABLE_LIMITS: Record<TaxYear, { base: number; catchUp50: number; super60To63: number }> = {
  2022: { base: 0, catchUp50: 0, super60To63: 0 },
  2023: { base: 0, catchUp50: 0, super60To63: 0 },
  2024: { base: 17_600_00, catchUp50: 3_850_00, super60To63: 0 },
  2025: { base: 17_600_00, catchUp50: 3_850_00, super60To63: 5_250_00 },
  2026: { base: 18_100_00, catchUp50: 3_850_00, super60To63: 5_250_00 },
};

function ceiling(table: Record<TaxYear, { base: number; catchUp50: number; super60To63: number }>, taxYear: TaxYear, age: number): number {
  const row = table[taxYear];
  if (row.base === 0) return 0;
  if (age < 50) return row.base;
  if (age >= 60 && age <= 63 && row.super60To63 > 0) return row.base + row.super60To63;
  return row.base + row.catchUp50;
}

function mkW2(
  id: string,
  employer: string,
  amountCents: number,
  code = "S",
  owner: "primary" | "spouse" = "primary",
  ownerUncertain?: boolean,
) {
  return {
    id,
    owner,
    employer,
    box1WagesCents: 80_000_00,
    box2FedWithheldCents: 10_000_00,
    ...(ownerUncertain ? { ownerUncertain } : {}),
    box12: [{ code, amountCents }],
  };
}

function run(taxYear: TaxYear, w2s: ReturnType<typeof mkW2>[], primaryAge?: number, filingStatus: FilingStatus = "single") {
  return calculateReturn({ taxYear, filingStatus, state: "none", ...(primaryAge !== undefined ? { primaryAge } : {}), w2s });
}

describe("properties: SIMPLE IRA per-plan limits, audit trail, MCP wording, and SECURE 2.0 thresholds", () => {
  it("does not add back separate unrelated SIMPLE plans under each plan cap and the combined limit, but aggregates W-2s from one employer", () => {
    const separate = run(2025, [mkW2("s1", "Employer One", 10_000_00), mkW2("s2", "Employer Two", 10_000_00)], 40);
    expect(separate.invariants).toEqual([]);
    expect(separate.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(0);
    expect(separate.warnings.map((w) => w.code)).not.toContain("EXCESS_SIMPLE_IRA_CROSS_EMPLOYER");
    expect(separate.warnings.map((w) => w.code)).not.toContain("EXCESS_402G_CROSS_EMPLOYER");

    const sameEmployer = run(2025, [mkW2("s1", "Employer One", 10_000_00), mkW2("s2", " employer  one ", 10_000_00)], 40);
    expect(sameEmployer.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(3_500_00);
    expect(sameEmployer.warnings.map((w) => w.code)).toContain("EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
  });

  it("property: per-plan SIMPLE excess applies independently while the combined 402(g) limit applies across plans", () => {
    runProperty({
      name: "simple-ira-per-plan-and-combined-limits",
      runs: 140,
      baseSeed: 408203,
      generate: (rng) => ({
        taxYear: rng.pick(ALL_YEARS),
        primaryAge: rng.pick([32, 49, 50, 58, 60, 61, 63, 65]),
        first: rng.cents(4_000, 22_000, false),
        second: rng.cents(4_000, 22_000, false),
      }),
      check: ({ taxYear, primaryAge, first, second }) => {
        const res = run(taxYear, [mkW2("s1", "Employer One", first), mkW2("s2", "Employer Two", second)], primaryAge);
        const simpleLimit = ceiling(IRS_SIMPLE_LIMITS, taxYear, primaryAge);
        const combinedLimit = ceiling(IRS_402G_LIMITS, taxYear, primaryAge);
        const planExcess = Math.max(0, first - simpleLimit, second - simpleLimit);
        const combinedExcess = Math.max(0, first + second - combinedLimit);
        const expectedExcess = Math.max(planExcess, combinedExcess);
        expect(res.invariants).toEqual([]);
        expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
        expect(res.federal.wagesCents).toBe(160_000_00 + expectedExcess);
        const codes = res.warnings.map((w) => w.code);
        if (expectedExcess === 0) {
          expect(codes).not.toContain("EXCESS_SIMPLE_IRA_CROSS_EMPLOYER");
          expect(codes).not.toContain("EXCESS_402G_CROSS_EMPLOYER");
        } else if (planExcess > 0 && planExcess >= combinedExcess) {
          expect(codes).toContain("EXCESS_SIMPLE_IRA_CROSS_EMPLOYER");
          expect(codes).not.toContain("EXCESS_402G_CROSS_EMPLOYER");
        } else {
          expect(codes).toContain("EXCESS_402G_CROSS_EMPLOYER");
          expect(codes).not.toContain("EXCESS_SIMPLE_IRA_CROSS_EMPLOYER");
        }
      },
    });
  });

  it("cites the SIMPLE plan limit rather than the combined 402(g) limit in line 1h provenance", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 40,
      w2s: [mkW2("s1", "SmallCo", 20_000_00)],
    };
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    expect(result.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(3_500_00);
    expect(result.federal.electiveDeferrals?.primary?.simpleLimitCents).toBe(16_500_00);
    expect(result.federal.electiveDeferrals?.primary?.combinedLimitCents).toBe(23_500_00);
    expect(result.federal.electiveDeferrals?.primary?.simpleExcessCents).toBe(3_500_00);
    expect(result.federal.electiveDeferrals?.primary?.combinedExcessCents).toBe(0);
    const warning = result.warnings.find((w) => w.code === "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
    expect(warning?.message).toContain("$16,500");
    expect(warning?.message).not.toContain("$23,500");
    const provenance = buildReturnProvenance(TaxReturnInputSchema.parse(draft), result);
    const line1z = provenance.federal.find((line) => line.line === "1z");
    const step = line1z?.steps.find((entry) => entry.ruleId === "1040.1h.excess-402g");
    expect(step?.citation).toContain("408(p)(2)(E)");
    expect(step?.citation).not.toContain("402(g)");
    expect(step?.statement).toContain("408(p)(2)(E)");
    expect(step?.statement).not.toContain("402(g)");
    const limitFacts = line1z?.given.filter((fact) => fact.id.endsWith("deferral-limit-primary")) ?? [];
    expect(limitFacts).toHaveLength(1);
    expect(limitFacts[0]?.amountCents).toBe(16_500_00);
    expect(limitFacts[0]?.label).toContain("SIMPLE");
    expect(limitFacts[0]?.source).toContain("simpleLimitCents");
  });

  it("property: MCP sanitization preserves the engine's conditional SECURE 2.0 advisory and SIMPLE limit wording", () => {
    runProperty({
      name: "simple-ira-mcp-conditional-advisory",
      runs: 120,
      baseSeed: 408204,
      generate: (rng) => ({
        taxYear: rng.pick(ALL_YEARS),
        primaryAge: rng.pick([32, 49, 50, 58, 60, 61, 63, 65]),
        simpleCents: rng.cents(14_000, 26_000, false),
      }),
      check: ({ taxYear, primaryAge, simpleCents }) => {
        const result = run(taxYear, [mkW2("s1", "SmallCo", simpleCents)], primaryAge);
        const simpleLimit = ceiling(IRS_SIMPLE_LIMITS, taxYear, primaryAge);
        const applicableLimit = ceiling(IRS_SIMPLE_APPLICABLE_LIMITS, taxYear, primaryAge);
        const expectedExcess = Math.max(0, simpleCents - simpleLimit);
        expect(result.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
        if (expectedExcess === 0) return;
        const engineWarning = result.warnings.find((w) => w.code === "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
        expect(engineWarning?.code).toBe("EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
        const sanitized = sanitizeDiagnostics(result.warnings, (message) => message);
        const warning = sanitized.find((w) => w.code === "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
        expect(warning?.message).toBe(engineWarning?.message);
        expect(warning?.message).toContain("408(p)(2)(E)");
        expect(warning?.message).not.toContain("exceed the IRC section 402(g) limit");
        const advisoryExpected = taxYear >= 2024 && applicableLimit > 0 && simpleCents <= applicableLimit;
        expect(warning?.message.includes("SECURE 2.0 §117")).toBe(advisoryExpected);
      },
    });
    const y2022 = run(2022, [mkW2("s1", "SmallCo", 20_000_00)], 40);
    const y2022Sanitized = sanitizeDiagnostics(y2022.warnings, (message) => message);
    const y2022Warning = y2022Sanitized.find((w) => w.code === "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
    expect(y2022Warning?.message).toContain("$14,000");
    expect(y2022Warning?.message).not.toContain("SECURE 2.0");
    const crossResult = run(2025, [mkW2("s1", "Employer One", 18_000_00), mkW2("s2", "Employer Two", 4_000_00)], 40);
    expect(crossResult.warnings.map((w) => w.code)).toContain("EXCESS_SIMPLE_IRA_CROSS_EMPLOYER");
    const crossSanitized = sanitizeDiagnostics(crossResult.warnings, (message) => message);
    expect(crossSanitized.find((w) => w.code === "EXCESS_SIMPLE_IRA_CROSS_EMPLOYER")?.message).toContain("408(p)(2)(E)");
  });

  it("uses IRS Notice 2025-67 2026 applicable SIMPLE limits and thresholds for the SECURE 2.0 section 117 advisory", () => {
    const cases: ReadonlyArray<{ age: number; simpleCents: number; expectedExcess: number; advisory: boolean; cited: string }> = [
      { age: 40, simpleCents: 18_000_00, expectedExcess: 1_000_00, advisory: true, cited: "$18,100" },
      { age: 40, simpleCents: 18_500_00, expectedExcess: 1_500_00, advisory: false, cited: "" },
      { age: 50, simpleCents: 21_900_00, expectedExcess: 900_00, advisory: true, cited: "$21,950" },
      { age: 50, simpleCents: 22_000_00, expectedExcess: 1_000_00, advisory: false, cited: "" },
      { age: 60, simpleCents: 23_000_00, expectedExcess: 750_00, advisory: true, cited: "$23,350" },
      { age: 60, simpleCents: 23_400_00, expectedExcess: 1_150_00, advisory: false, cited: "" },
    ];
    for (const { age, simpleCents, expectedExcess, advisory, cited } of cases) {
      const res = run(2026, [mkW2("s1", "SmallCo", simpleCents)], age);
      expect(res.invariants).toEqual([]);
      expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
      const warning = res.warnings.find((w) => w.code === "EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
      expect(warning?.code).toBe("EXCESS_SIMPLE_IRA_SINGLE_EMPLOYER");
      expect(warning?.message.includes("SECURE 2.0 §117")).toBe(advisory);
      if (advisory) {
        expect(warning?.message).toContain(cited);
        expect(warning?.message).not.toContain("$18,700");
        expect(warning?.message).not.toContain("$23,100");
      }
    }
    runProperty({
      name: "simple-ira-secure2-applicable-thresholds",
      runs: 150,
      baseSeed: 408205,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        primaryAge: rng.pick([32, 49, 50, 58, 60, 61, 63, 65]),
        simpleCents: rng.cents(15_000, 25_500, false),
      }),
      check: ({ taxYear, primaryAge, simpleCents }) => {
        const res = run(taxYear, [mkW2("s1", "SmallCo", simpleCents)], primaryAge);
        const simpleLimit = ceiling(IRS_SIMPLE_LIMITS, taxYear, primaryAge);
        const expectedExcess = Math.max(0, simpleCents - simpleLimit);
        expect(res.federal.electiveDeferrals?.totalTaxableExcessAddBackCents).toBe(expectedExcess);
        const hasAdvisory = res.warnings.some((w) => w.message.includes("SECURE 2.0 §117"));
        const applicableThreshold = ceiling(IRS_SIMPLE_APPLICABLE_LIMITS, taxYear, primaryAge);
        expect(hasAdvisory).toBe(expectedExcess > 0 && simpleCents <= applicableThreshold);
      },
    });
  });
});
