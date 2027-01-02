import { describe, expect, it } from "vitest";
import { mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const HSA_LIMITS = {
  2025: { self: 430_000, family: 855_000, catchUp: 100_000 },
  2026: { self: 440_000, family: 875_000, catchUp: 100_000 },
} as const;

function roundLine(cents: number, mode: "cents" | "wholeDollar"): number {
  if (mode === "cents") return cents;
  return Math.round(cents / 100) * 100;
}

function prorate(amount: number, months: number, mode: "cents" | "wholeDollar"): number {
  const num = BigInt(amount) * BigInt(months);
  if (mode === "cents") {
    return Number((num + 6n) / 12n);
  }
  return Number((num + 600n) / 1200n) * 100;
}

function percent6(amount: number, mode: "cents" | "wholeDollar"): number {
  const num = BigInt(amount) * 3n;
  if (mode === "cents") {
    return Number((num + 25n) / 50n);
  }
  return Number((num + 2500n) / 5000n) * 100;
}

function percent10(amount: number, mode: "cents" | "wholeDollar"): number {
  const num = BigInt(amount);
  if (mode === "cents") {
    return Number((num + 5n) / 10n);
  }
  return Number((num + 500n) / 1000n) * 100;
}

describe("Form 8889 optional primary coverage properties", () => {
  it("Property: omitted primary coverage yields zero primary months/limit while preserving carryover, Part III, and unsplit spouse limits", () => {
    runProperty({
      name: "form-8889-optional-primary-coverage-oracle",
      runs: 60,
      baseSeed: 0x8889_0010,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        priorExcessCents: rng.int(0, 200_000),
        yearEndValueCents: rng.int(0, 250_000),
        lastMonthFailureCents: rng.int(0, 150_000),
        qhfdFailureCents: rng.int(0, 150_000),
        spouseCoverage: rng.pick(["self", "family", undefined] as const),
        spouseMonths: rng.int(1, 12),
        spouseAge55: rng.bool(),
        spouseDirectCents: rng.int(0, 900_000),
      }),
      check: ({
        taxYear,
        filingStatus,
        roundingMode,
        priorExcessCents,
        yearEndValueCents,
        lastMonthFailureCents,
        qhfdFailureCents,
        spouseCoverage,
        spouseMonths,
        spouseAge55,
        spouseDirectCents,
      }) => {
        const joint = filingStatus === "mfj";
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "none",
          roundingMode,
          primaryAge: 60,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
          hsa: {
            age55OrOlder: true,
            eligibleMonths: 12,
            lastMonthRule: true,
            priorYearExcessHsaCents: priorExcessCents,
            yearEndAccountValueCents: yearEndValueCents,
            lastMonthRuleFailureCents: lastMonthFailureCents,
            qhfdFailureCents,
            ...(joint && spouseCoverage
              ? {
                  spouseCoverage,
                  spouseEligibleMonths: spouseMonths,
                  spouseAge55OrOlder: spouseAge55,
                  spouseDirectContributionsCents: spouseDirectCents,
                }
              : {}),
          },
        };
        const parsed = TaxReturnInputSchema.parse(input);
        const result = calculateReturn(parsed);
        const hsa = result.federal.hsa;
        if (!hsa) throw new Error("expected federal.hsa result");
        expect(hsa.primary.effectiveEligibleMonths).toBe(0);
        expect(hsa.primary.annualLimitCents).toBe(0);
        expect(hsa.primary.deductionCents).toBe(0);

        const expectedPriorExcess = roundLine(priorExcessCents, roundingMode);
        const expectedValue = roundLine(yearEndValueCents, roundingMode);
        const expectedExcise = percent6(Math.min(expectedPriorExcess, expectedValue), roundingMode);
        const expectedPart3Income = roundLine(lastMonthFailureCents, roundingMode) + roundLine(qhfdFailureCents, roundingMode);
        const expectedPart3Tax = percent10(expectedPart3Income, roundingMode);

        expect(hsa.primary.excessContributionCents).toBe(expectedPriorExcess);
        expect(hsa.primary.excessContributionExciseCents).toBe(expectedExcise);
        expect(hsa.primary.part3TotalIncomeCents).toBe(expectedPart3Income);
        expect(hsa.primary.part3AdditionalTaxCents).toBe(expectedPart3Tax);

        if (joint && spouseCoverage) {
          const limits = HSA_LIMITS[taxYear];
          const expectedSpouseBase = prorate(limits[spouseCoverage], spouseMonths, roundingMode);
          const expectedSpouseCatchUp = spouseAge55 ? prorate(limits.catchUp, spouseMonths, roundingMode) : 0;
          const expectedSpouseLimit = expectedSpouseBase + expectedSpouseCatchUp;
          const expectedSpouseDirect = roundLine(spouseDirectCents, roundingMode);
          expect(hsa.spouse?.effectiveEligibleMonths).toBe(spouseMonths);
          expect(hsa.spouse?.annualLimitCents).toBe(expectedSpouseLimit);
          expect(hsa.spouse?.deductionCents).toBe(Math.min(expectedSpouseDirect, expectedSpouseLimit));
        }

        const provenance = buildReturnProvenance(parsed, result);
        const form8889Lines = provenance.federal.filter((line) => line.form === "Form 8889");
        const lineValue = (lineNumber: string) => form8889Lines.find((line) => line.line === lineNumber)?.amountCents ?? 0;
        expect(lineValue("13")).toBe(hsa.deductionCents);
        expect(lineValue("20")).toBe(hsa.part3TotalIncomeCents);
        expect(lineValue("21")).toBe(hsa.part3AdditionalTaxCents);

        const exported = mapForm8889Fields(parsed, result);
        expect(exported.warnings.some((warning) => warning.includes("FORM_8889_LIMIT_MISMATCH"))).toBe(false);
      },
    });
  });
});
