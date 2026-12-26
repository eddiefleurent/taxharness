import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { extractCarryforwardDraft, mergeCarryforwardFields, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyPriorReturnSummaryToInput, type PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

type Form2210Partial = Partial<NonNullable<TaxReturnInputDraft["form2210"]>>;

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

function maybeQuarterTuple(rng: SeededRng, prob: number): [number, number, number, number] | undefined {
  if (!rng.bool(prob)) return undefined;
  return [
    rng.bool(0.3) ? 0 : rng.int(0, 500_000),
    rng.bool(0.3) ? 0 : rng.int(0, 500_000),
    rng.bool(0.3) ? 0 : rng.int(0, 500_000),
    rng.bool(0.3) ? 0 : rng.int(0, 500_000),
  ];
}

function generatePartialForm2210(rng: SeededRng): Form2210Partial | undefined {
  if (!rng.bool(0.85)) return undefined;
  const out: Form2210Partial = {};
  if (rng.bool(0.55)) out.priorYearTaxCents = rng.bool(0.3) ? 0 : rng.int(1, 5_000_000);
  if (rng.bool(0.55)) out.priorYearAgiCents = rng.bool(0.3) ? 0 : rng.int(-500_000, 50_000_000);
  if (rng.bool(0.45)) out.priorYearFilingStatus = rng.pick(FILING_STATUSES);
  if (rng.bool(0.3)) out.priorYearJointTaxAllocationRatio = rng.bool(0.3) ? 0 : rng.int(1, 100) / 100;
  if (rng.bool(0.3)) out.priorYearSpouseSeparateTaxCents = rng.bool(0.3) ? 0 : rng.int(1, 2_000_000);
  const qEst = maybeQuarterTuple(rng, 0.5);
  if (qEst) out.quarterlyEstimatedPaymentsCents = qEst;
  const qWh = maybeQuarterTuple(rng, 0.35);
  if (qWh) out.quarterlyWithholdingCents = qWh;
  const annTax = maybeQuarterTuple(rng, 0.3);
  if (annTax) out.annualizedTaxCents = annTax;
  const qAnnInc = maybeQuarterTuple(rng, 0.3);
  if (qAnnInc) out.quarterlyAnnualizedIncomeCents = qAnnInc;
  if (rng.bool(0.4)) out.letIrsCalculatePenalty = rng.bool(0.5);
  if (rng.bool(0.3)) {
    out.penaltyTiming = {
      estimatedPayments: [{ date: "2025-04-15", amountCents: rng.bool(0.3) ? 0 : rng.int(1, 500_000) }],
      asOfDate: "2026-04-15",
    };
  }
  return out;
}

function expectedForm2210Merge(existing: Form2210Partial | undefined, incoming: Form2210Partial | undefined): Form2210Partial | undefined {
  if (!incoming) return existing;
  const incomingEntries = Object.entries(incoming).filter(([, value]) => value !== undefined);
  if (incomingEntries.length === 0) return existing;
  if (!existing) return structuredClone(Object.fromEntries(incomingEntries));
  const merged: Record<string, unknown> = structuredClone(existing);
  for (const [key, value] of incomingEntries) {
    if (merged[key] === undefined) merged[key] = structuredClone(value);
  }
  return merged;
}

describe("mergeCarryforwardFields form2210 subfield merge parity", () => {
  it("matches applyPriorReturnSummaryToInput across all present/absent/zero form2210 subfield combinations", () => {
    runProperty({
      name: "mergeCarryforwardFields form2210 parity with applyPriorReturnSummaryToInput",
      runs: 250,
      baseSeed: 0x2210_cafe,
      generate: (rng) => {
        const hasExistingForm = rng.bool(0.75);
        const hasExistingTax = hasExistingForm && rng.bool(0.7);
        const hasExistingAgi = hasExistingForm && rng.bool(0.5);
        const hasExistingStatus = hasExistingForm && rng.bool(0.5);
        const existingTax = hasExistingTax ? (rng.bool(0.3) ? 0 : rng.int(1, 5_000_000)) : undefined;
        const existingAgi = hasExistingAgi ? (rng.bool(0.3) ? 0 : rng.int(1, 50_000_000)) : undefined;
        const existingStatus = hasExistingStatus ? rng.pick(FILING_STATUSES) : undefined;

        const incomingTax = rng.bool(0.8) ? (rng.bool(0.3) ? 0 : rng.int(1, 5_000_000)) : undefined;
        const incomingAgi = rng.bool(0.8) ? (rng.bool(0.3) ? 0 : rng.int(1, 50_000_000)) : undefined;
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

  it("merges all 11 Form2210Input fields without clobbering 0/false, double-counting tuples, or mutating inputs", () => {
    runProperty({
      name: "mergeCarryforwardFields full 11-field form2210 non-clobbering and idempotency",
      runs: 300,
      baseSeed: 0x2210_f11d,
      generate: (rng) => ({ existingForm: generatePartialForm2210(rng), incomingForm: generatePartialForm2210(rng) }),
      check: ({ existingForm, incomingForm }) => {
        const existingSnap = JSON.stringify(existingForm);
        const incomingSnap = JSON.stringify(incomingForm);
        const existing = existingForm !== undefined ? { form2210: existingForm } : {};
        const incoming = incomingForm !== undefined ? { form2210: incomingForm } : {};

        const update = mergeCarryforwardFields(existing, incoming);
        const merged = { ...existing, ...update };
        const expected = expectedForm2210Merge(existingForm, incomingForm);

        expect(merged.form2210).toEqual(expected);
        expect(JSON.stringify(existingForm)).toBe(existingSnap);
        expect(JSON.stringify(incomingForm)).toBe(incomingSnap);
        expect(mergeCarryforwardFields(merged, incoming)).toEqual({});

        if (update.form2210?.quarterlyEstimatedPaymentsCents && incomingForm?.quarterlyEstimatedPaymentsCents) {
          expect(update.form2210.quarterlyEstimatedPaymentsCents).not.toBe(incomingForm.quarterlyEstimatedPaymentsCents);
        }
      },
    });
  });

  it("extractCarryforwardDraft preserves partial form2210 without fabricating 0 for omitted fields and keeps explicit 0", () => {
    const onlyTax = extractCarryforwardDraft({ form2210: { priorYearTaxCents: 120_000 } });
    expect(onlyTax.form2210).toEqual({ priorYearTaxCents: 120_000 });
    expect(onlyTax.form2210?.priorYearAgiCents).toBeUndefined();

    const zeroTax = extractCarryforwardDraft({ form2210: { priorYearTaxCents: 0, priorYearAgiCents: 0 } });
    expect(zeroTax.form2210).toEqual({ priorYearTaxCents: 0, priorYearAgiCents: 0 });
    const zeroTaxMerged = mergeCarryforwardFields(zeroTax, {
      form2210: { priorYearTaxCents: 999_999, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" },
    });
    expect(zeroTaxMerged.form2210).toEqual({ priorYearTaxCents: 0, priorYearAgiCents: 0, priorYearFilingStatus: "mfj" });

    const onlyQuarterly = extractCarryforwardDraft({ form2210: { quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000] } });
    expect(onlyQuarterly.form2210).toEqual({ quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000] });
    expect(onlyQuarterly.form2210?.priorYearTaxCents).toBeUndefined();
    expect(onlyQuarterly.form2210?.priorYearAgiCents).toBeUndefined();

    const completed = mergeCarryforwardFields(onlyQuarterly, {
      form2210: { priorYearTaxCents: 120_000, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" },
    });
    expect(completed.form2210).toEqual({
      quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000],
      priorYearTaxCents: 120_000,
      priorYearAgiCents: 18_500_000,
      priorYearFilingStatus: "mfj",
    });

    expect(extractCarryforwardDraft({ form2210: {} }).form2210).toBeUndefined();
    expect(extractCarryforwardDraft({ form2210: null }).form2210).toBeUndefined();
    expect(extractCarryforwardDraft({ form2210: [] }).form2210).toBeUndefined();
  });

  it("preserves partial form2210 across mergeDraftBatch, mergeIngestBatch, and mergeStructuredIngest into calculateReturn", () => {
    const batchATaxInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "NC",
      form2210: { priorYearTaxCents: 120_000 },
    };
    const batchBTaxInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "NC",
      form2210: {
        priorYearTaxCents: 999_999,
        priorYearAgiCents: 18_500_000,
        priorYearFilingStatus: "mfj",
        quarterlyEstimatedPaymentsCents: [35_000, 35_000, 35_000, 35_000],
      },
    };
    const expectedForm2210 = {
      priorYearTaxCents: 120_000,
      priorYearAgiCents: 18_500_000,
      priorYearFilingStatus: "mfj",
      quarterlyEstimatedPaymentsCents: [35_000, 35_000, 35_000, 35_000],
    };

    const draftMerged = mergeDraftBatch(
      { taxInput: batchATaxInput, audit: [], fileKeys: ["a.json:1"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchBTaxInput, audit: [], fileKeys: ["b.json:2"], importWarnings: [], totalCostUsd: 0 },
    );
    expect(draftMerged.taxInput.form2210).toEqual(expectedForm2210);
    expect(draftMerged.carryforwardChanged).toBe(true);

    const uiFirst = mergeIngestBatch(
      { taxInput: { taxYear: 2025, filingStatus: "mfj", state: "NC" }, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchATaxInput, files: [new File(["a"], "a.json", { lastModified: 1 })] },
    );
    const uiMerged = mergeIngestBatch(uiFirst, { taxInput: batchBTaxInput, files: [new File(["b"], "b.json", { lastModified: 2 })] });
    expect(uiMerged.taxInput.form2210).toEqual(expectedForm2210);

    const sink = createStructuredIngestSink({
      taxYear: 2025,
      importWarnings: [],
      sources: new WeakMap(),
      pdfSources: new WeakMap(),
      lifecycles: new WeakMap(),
      accountIds: new WeakMap(),
    });
    sink.carryforwardTaxInput.form2210 = { priorYearTaxCents: 120_000, priorYearAgiCents: 18_500_000 };
    const mcpMerged = mergeStructuredIngest(
      {
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "NC",
        form2210: { quarterlyEstimatedPaymentsCents: [35_000, 35_000, 35_000, 35_000] },
      },
      sink,
      [],
      { taxYear: 2025, filingStatus: "mfj", state: "NC" },
    );
    const parsedMcp = TaxReturnInputSchema.parse(mcpMerged.merged);
    expect(parsedMcp.form2210).toEqual({
      priorYearTaxCents: 120_000,
      priorYearAgiCents: 18_500_000,
      quarterlyEstimatedPaymentsCents: [35_000, 35_000, 35_000, 35_000],
    });
    const evaluated = calculateReturn(parsedMcp);
    expect(evaluated.invariants).toEqual([]);
    expect(evaluated.federal.estimatedPaymentsCents).toBe(140_000);
  });
});
