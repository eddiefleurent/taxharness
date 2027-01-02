import { describe, expect, it } from "vitest";
import { FORM_8889_FIELDS, form8889Triggered, mapForm8889Fields } from "../../src/export/federal/f8889-fields.js";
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

  it("Property: uncovered primary or spouse direct contributions incur 6% excise tax and populate Form 8889 Part I without checking Line 1", () => {
    runProperty({
      name: "form-8889-uncovered-direct-contributions-oracle",
      runs: 60,
      baseSeed: 0x8889_0020,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryDirect: rng.pick([0, rng.int(100, 300_000)]),
        primaryValue: rng.int(100, 350_000),
        spouseDirect: rng.int(100, 300_000),
        spouseValue: rng.int(100, 350_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, primaryDirect, primaryValue, spouseDirect, spouseValue }) => {
        const joint = filingStatus === "mfj";
        const effectivePrimaryDirect = joint ? primaryDirect : Math.max(100, primaryDirect);
        const parsed = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus,
          state: "none",
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
          hsa: {
            directContributionsCents: effectivePrimaryDirect,
            yearEndAccountValueCents: primaryValue,
            ...(joint ? { spouseDirectContributionsCents: spouseDirect, spouseYearEndAccountValueCents: spouseValue } : {}),
          },
        });
        const result = calculateReturn(parsed);
        const hsa = result.federal.hsa;
        if (!hsa) throw new Error("expected federal.hsa result");

        const expPrimaryDirect = roundLine(effectivePrimaryDirect, roundingMode);
        const expPrimaryVal = roundLine(primaryValue, roundingMode);
        expect(hsa.primary.annualLimitCents).toBe(0);
        expect(hsa.primary.deductionCents).toBe(0);
        expect(hsa.primary.excessContributionCents).toBe(expPrimaryDirect);
        expect(hsa.primary.excessContributionExciseCents).toBe(percent6(Math.min(expPrimaryDirect, expPrimaryVal), roundingMode));

        const expSpouseDirect = joint ? roundLine(spouseDirect, roundingMode) : 0;
        const expSpouseVal = joint ? roundLine(spouseValue, roundingMode) : 0;
        if (joint) {
          if (!hsa.spouse) throw new Error("expected federal.hsa.spouse result for uncovered spouse direct contribution");
          expect(hsa.spouse.effectiveEligibleMonths).toBe(0);
          expect(hsa.spouse.annualLimitCents).toBe(0);
          expect(hsa.spouse.deductionCents).toBe(0);
          expect(hsa.spouse.excessContributionCents).toBe(expSpouseDirect);
          expect(hsa.spouse.excessContributionExciseCents).toBe(percent6(Math.min(expSpouseDirect, expSpouseVal), roundingMode));
        }

        expect(form8889Triggered(parsed, result)).toBe(true);
        const exported = mapForm8889Fields(parsed, result);
        expect(exported.divergence).toBeUndefined();
        const F = FORM_8889_FIELDS;
        const toCents = (raw: string | undefined) => (raw === undefined ? undefined : Math.round(Number(raw.replaceAll(",", "")) * 100));

        if (expPrimaryDirect > 0) {
          expect(exported.checkboxes[F.line1SelfOnly]).toBe(false);
          expect(exported.checkboxes[F.line1Family]).toBe(false);
          expect(toCents(exported.text[F.line2Contributions])).toBe(expPrimaryDirect);
          expect(toCents(exported.text[F.line8TotalLimit])).toBe(0);
          expect(toCents(exported.text[F.line13Deduction])).toBe(0);
          if (joint && expSpouseDirect > 0) {
            const spouseCopy = exported.extraCopies?.[0]?.values;
            expect(spouseCopy?.checkboxes[F.line1SelfOnly]).toBe(false);
            expect(spouseCopy?.checkboxes[F.line1Family]).toBe(false);
            expect(toCents(spouseCopy?.text[F.line2Contributions])).toBe(expSpouseDirect);
            expect(toCents(spouseCopy?.text[F.line8TotalLimit])).toBe(0);
            expect(toCents(spouseCopy?.text[F.line13Deduction])).toBe(0);
          }
        } else if (joint && expSpouseDirect > 0) {
          expect(exported.checkboxes[F.line1SelfOnly]).toBe(false);
          expect(exported.checkboxes[F.line1Family]).toBe(false);
          expect(toCents(exported.text[F.line2Contributions])).toBe(expSpouseDirect);
          expect(toCents(exported.text[F.line8TotalLimit])).toBe(0);
          expect(toCents(exported.text[F.line13Deduction])).toBe(0);
        }
      },
    });
  });

  it("Property: explicit spouseCoverage none blocks family inheritance, preserves unsplit primary limit, and taxes spouse excess", () => {
    runProperty({
      name: "form-8889-explicit-spouse-none-oracle",
      runs: 60,
      baseSeed: 0x8889_0030,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryMonths: rng.int(1, 12),
        primaryDirect: rng.pick([0, rng.int(100, 300_000)]),
        spouseDirect: rng.int(0, 200_000),
        spousePriorExcess: rng.int(100, 200_000),
        spouseValue: rng.int(100, 400_000),
        agreedShare: rng.int(100_000, 500_000),
      }),
      check: ({ taxYear, roundingMode, primaryMonths, primaryDirect, spouseDirect, spousePriorExcess, spouseValue, agreedShare }) => {
        const parsed = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "mfj",
          state: "none",
          roundingMode,
          w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_000_000 }],
          hsa: {
            coverage: "family",
            eligibleMonths: primaryMonths,
            directContributionsCents: primaryDirect,
            primaryFamilyLimitCents: agreedShare,
            spouseCoverage: "none",
            spouseDirectContributionsCents: spouseDirect,
            spousePriorYearExcessHsaCents: spousePriorExcess,
            spouseYearEndAccountValueCents: spouseValue,
          },
        });
        const result = calculateReturn(parsed);
        const hsa = result.federal.hsa;
        if (!hsa?.spouse) throw new Error("expected primary and spouse HSA results");

        const expectedPrimaryLimit = prorate(HSA_LIMITS[taxYear].family, primaryMonths, roundingMode);
        expect(hsa.primary.annualLimitCents).toBe(expectedPrimaryLimit);
        expect(hsa.spouse.effectiveEligibleMonths).toBe(0);
        expect(hsa.spouse.annualLimitCents).toBe(0);
        expect(hsa.spouse.deductionCents).toBe(0);

        const expSpouseExcess = roundLine(spouseDirect, roundingMode) + roundLine(spousePriorExcess, roundingMode);
        const expSpouseVal = roundLine(spouseValue, roundingMode);
        expect(hsa.spouse.excessContributionCents).toBe(expSpouseExcess);
        expect(hsa.spouse.excessContributionExciseCents).toBe(percent6(Math.min(expSpouseExcess, expSpouseVal), roundingMode));

        const exported = mapForm8889Fields(parsed, result);
        expect(exported.divergence).toBeUndefined();
        const expPrimaryDirect = roundLine(primaryDirect, roundingMode);
        const expSpouseDirect = roundLine(spouseDirect, roundingMode);
        const spouseForm = expPrimaryDirect > 0 ? exported.extraCopies?.[0]?.values : exported;
        if (expPrimaryDirect > 0) {
          expect(exported.checkboxes[FORM_8889_FIELDS.line1Family]).toBe(true);
          expect(exported.checkboxes[FORM_8889_FIELDS.line1SelfOnly]).toBe(false);
        }
        if (expSpouseDirect > 0) {
          expect(spouseForm?.checkboxes[FORM_8889_FIELDS.line1SelfOnly]).toBe(false);
          expect(spouseForm?.checkboxes[FORM_8889_FIELDS.line1Family]).toBe(false);
        }
      },
    });
  });
});
