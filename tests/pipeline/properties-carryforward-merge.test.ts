import { describe, expect, it } from "vitest";
import { extractCarryforwardDraft, mergeCarryforwardFields } from "../../src/pipeline/return-merge.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { runProperty } from "../helpers/property-harness.js";

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

function makeSummary(overrides: Partial<PriorYearReturnSummary>): PriorYearReturnSummary {
  return {
    source: "carryforward_json",
    shortTermLossCarryforwardCents: 0,
    longTermLossCarryforwardCents: 0,
    qbiLossCarryforwardCents: 0,
    charitableCarryoverCents: 0,
    detectedPayers: [],
    hadBrokerage: false,
    hadBankInterest: false,
    hadSideGig: false,
    hadRetirement: false,
    ...overrides,
  };
}

describe("mergeCarryforwardFields form2210 subfield merge parity", () => {
  it("matches applyPriorReturnSummaryToInput across all present/absent form2210 subfield combinations", () => {
    runProperty({
      name: "mergeCarryforwardFields form2210 parity with applyPriorReturnSummaryToInput",
      runs: 200,
      baseSeed: 0x2210_cafe,
      generate: (rng) => {
        const hasExistingForm = rng.bool(0.75);
        const hasExistingTax = hasExistingForm && rng.bool(0.7);
        const hasExistingAgi = hasExistingForm && rng.bool(0.5);
        const hasExistingStatus = hasExistingForm && rng.bool(0.5);
        const existingTax = hasExistingTax ? rng.int(0, 5_000_000) : undefined;
        const existingAgi = hasExistingAgi ? rng.int(0, 50_000_000) : undefined;
        const existingStatus = hasExistingStatus ? rng.pick(FILING_STATUSES) : undefined;

        const incomingTax = rng.bool(0.8) ? rng.int(0, 5_000_000) : undefined;
        const incomingAgi = rng.bool(0.8) ? rng.int(0, 50_000_000) : undefined;
        const incomingStatus = rng.bool(0.8) ? rng.pick(FILING_STATUSES) : undefined;

        const existingForm2210 =
          hasExistingForm && existingTax !== undefined
            ? {
                priorYearTaxCents: existingTax,
                ...(existingAgi !== undefined ? { priorYearAgiCents: existingAgi } : {}),
                ...(existingStatus !== undefined ? { priorYearFilingStatus: existingStatus } : {}),
              }
            : undefined;
        const incomingForm2210 =
          incomingTax !== undefined
            ? {
                priorYearTaxCents: incomingTax,
                ...(incomingAgi !== undefined ? { priorYearAgiCents: incomingAgi } : {}),
                ...(incomingStatus !== undefined ? { priorYearFilingStatus: incomingStatus } : {}),
              }
            : undefined;
        return { existingForm2210, incomingForm2210, incomingTax, incomingAgi, incomingStatus };
      },
      check: ({ existingForm2210, incomingForm2210, incomingTax, incomingAgi, incomingStatus }) => {
        const existing: TaxReturnInputDraft = { taxYear: 2025, ...(existingForm2210 ? { form2210: existingForm2210 } : {}) };
        const incoming: Partial<TaxReturnInputDraft> = incomingForm2210 ? { form2210: incomingForm2210 } : {};
        const merged = { ...existing, ...mergeCarryforwardFields(existing, incoming) };
        const summary = makeSummary({
          ...(incomingTax !== undefined ? { totalTaxCents: incomingTax } : {}),
          ...(incomingAgi !== undefined ? { agiCents: incomingAgi } : {}),
          ...(incomingStatus !== undefined ? { filingStatus: incomingStatus } : {}),
        });
        const applied = applyPriorReturnSummaryToInput(existing, summary);

        if (incomingForm2210) {
          expect(merged.form2210).toEqual(applied.form2210);
          const secondMerge = mergeCarryforwardFields(merged, incoming);
          expect(secondMerge).toEqual({});
        } else {
          expect(merged.form2210).toEqual(existingForm2210);
        }
      },
    });
  });

  it("extractCarryforwardDraft preserves partial form2210 without materializing default priorYearAgiCents", () => {
    const extracted = extractCarryforwardDraft({ form2210: { priorYearTaxCents: 120_000 } });
    expect(extracted.form2210).toEqual({ priorYearTaxCents: 120_000 });
    expect(extracted.form2210?.priorYearAgiCents).toBeUndefined();

    const merged = mergeCarryforwardFields(extracted, {
      form2210: { priorYearTaxCents: 999_999, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" },
    });
    expect(merged.form2210).toEqual({ priorYearTaxCents: 120_000, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" });
  });
});
