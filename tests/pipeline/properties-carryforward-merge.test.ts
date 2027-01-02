import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { extractCarryforwardDraft, mergeCarryforwardFields, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { type FilingStatus, Form8606InputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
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

type Form8606Partial = Partial<NonNullable<TaxReturnInputDraft["form8606"]>>;

const FORM_8606_TEST_FIELDS = [
  "nondeductibleBasisCents",
  "priorBasisCents",
  "yearEndTraditionalIraValueCents",
  "traditionalIraDistributionsCents",
  "rothConversionCents",
] as const;

function generateForm8606Candidate(rng: SeededRng): Form8606Partial | undefined {
  const mode = rng.int(0, 9);
  if (mode === 0) return undefined;
  const out: Form8606Partial = {};
  for (const field of FORM_8606_TEST_FIELDS) {
    if (rng.bool(0.6)) out[field] = rng.bool(0.35) ? 0 : rng.int(1, 2_000_000);
  }
  return mode >= 7 ? Form8606InputSchema.parse(out) : out;
}

function expectedForm8606Merge(existing: Form8606Partial | undefined, incoming: Form8606Partial | undefined): Form8606Partial | undefined {
  if (!incoming) return existing;
  if (existing === undefined) {
    const next: Form8606Partial = {};
    for (const field of FORM_8606_TEST_FIELDS) {
      const incomingVal = incoming[field];
      if (typeof incomingVal === "number" && Number.isSafeInteger(incomingVal) && incomingVal >= 0) next[field] = incomingVal;
    }
    return next;
  }
  const next: Form8606Partial = { ...existing };
  let changed = false;
  for (const field of FORM_8606_TEST_FIELDS) {
    const incomingVal = incoming[field] ?? 0;
    const existingVal = existing[field] ?? 0;
    if (existingVal === 0 && incomingVal > 0) {
      next[field] = incomingVal;
      changed = true;
    }
  }
  return changed ? next : existing;
}

describe("mergeCarryforwardFields form8606 five-field exhaustive merge", () => {
  it("merges all five Form8606Input fields for primary and spouse without clobbering, mutating, aliasing, or breaking idempotency", () => {
    runProperty({
      name: "mergeCarryforwardFields five-field form8606 and spouseForm8606 oracle",
      runs: 300,
      baseSeed: 0x8606_f11d,
      generate: (rng) => ({
        key: rng.bool(0.5) ? ("form8606" as const) : ("spouseForm8606" as const),
        existingForm: generateForm8606Candidate(rng),
        incomingForm: generateForm8606Candidate(rng),
      }),
      check: ({ key, existingForm, incomingForm }) => {
        const existingSnap = JSON.stringify(existingForm);
        const incomingSnap = JSON.stringify(incomingForm);
        const existing = existingForm !== undefined ? { [key]: existingForm } : {};
        const incoming = incomingForm !== undefined ? { [key]: incomingForm } : {};

        const update = mergeCarryforwardFields(existing, incoming);
        const merged = { ...existing, ...update };
        const expected = expectedForm8606Merge(existingForm, incomingForm);

        expect(merged[key]).toEqual(expected);
        expect(JSON.stringify(existingForm)).toBe(existingSnap);
        expect(JSON.stringify(incomingForm)).toBe(incomingSnap);
        expect(mergeCarryforwardFields(merged, incoming)).toEqual({});

        if (update[key] !== undefined) {
          expect(update[key]).not.toBe(existingForm);
          expect(update[key]).not.toBe(incomingForm);
        }
      },
    });
  });

  it("extractCarryforwardDraft preserves valid Form 8606 fields on partial and partially malformed inputs", () => {
    for (const key of ["form8606", "spouseForm8606"] as const) {
      const partial = extractCarryforwardDraft({ [key]: { nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 } });
      expect(partial[key]).toEqual({ nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 });
      expect(partial[key]?.priorBasisCents).toBeUndefined();

      const explicitZero = extractCarryforwardDraft({ [key]: { priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 } });
      expect(explicitZero[key]).toEqual({ priorBasisCents: 0, yearEndTraditionalIraValueCents: 0 });

      const allFive = extractCarryforwardDraft({
        [key]: {
          nondeductibleBasisCents: 700_000,
          priorBasisCents: 200_000,
          yearEndTraditionalIraValueCents: 100_000,
          traditionalIraDistributionsCents: 50_000,
          rothConversionCents: 900_000,
        },
      });
      expect(allFive[key]).toEqual({
        nondeductibleBasisCents: 700_000,
        priorBasisCents: 200_000,
        yearEndTraditionalIraValueCents: 100_000,
        traditionalIraDistributionsCents: 50_000,
        rothConversionCents: 900_000,
      });

      const malformed = extractCarryforwardDraft({
        [key]: {
          nondeductibleBasisCents: 700_000,
          priorBasisCents: -100,
          yearEndTraditionalIraValueCents: 12.5,
          traditionalIraDistributionsCents: "bad",
          rothConversionCents: 900_000,
        },
      });
      expect(malformed[key]).toEqual({ nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 });

      expect(extractCarryforwardDraft({ [key]: {} })[key]).toBeUndefined();
      expect(extractCarryforwardDraft({ [key]: null })[key]).toBeUndefined();
      expect(extractCarryforwardDraft({ [key]: [] })[key]).toBeUndefined();
    }
  });

  it("preserves TY2025 Backdoor Roth primary and spouse Form 8606 fields across forward and reverse merges into calculateReturn", () => {
    const baseWages = [
      {
        id: "w2-primary",
        employer: "Acme Corp",
        owner: "primary" as const,
        box1WagesCents: 20_000_000,
        box2FedWithheldCents: 3_000_000,
        box3SsWagesCents: 17_610_000,
        box4SsTaxWithheldCents: 1_091_820,
        box5MedicareWagesCents: 20_000_000,
        box6MedicareTaxWithheldCents: 290_000,
      },
    ];
    const carryforwardBatch: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "TX",
      w2s: baseWages,
      form8606: Form8606InputSchema.parse({ priorBasisCents: 200_000 }),
      spouseForm8606: Form8606InputSchema.parse({ priorBasisCents: 100_000 }),
    };
    const currentYearBatch: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "TX",
      form8606: { nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 },
      spouseForm8606: { nondeductibleBasisCents: 700_000, rothConversionCents: 800_000 },
      form1099Rs: [
        {
          id: "1099r-primary",
          payer: "Vanguard Primary",
          owner: "primary",
          box1GrossDistributionCents: 900_000,
          box2aTaxableAmountCents: 900_000,
          box7DistributionCode: "2",
          iraSepSimple: true,
          isRothConversion: true,
        },
        {
          id: "1099r-spouse",
          payer: "Vanguard Spouse",
          owner: "spouse",
          box1GrossDistributionCents: 800_000,
          box2aTaxableAmountCents: 800_000,
          box7DistributionCode: "2",
          iraSepSimple: true,
          isRothConversion: true,
        },
      ],
    };

    const directExpected = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "TX",
        w2s: baseWages,
        form8606: { priorBasisCents: 200_000, nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 },
        spouseForm8606: { priorBasisCents: 100_000, nondeductibleBasisCents: 700_000, rothConversionCents: 800_000 },
        form1099Rs: currentYearBatch.form1099Rs,
      }),
    );

    const forwardDraft = mergeDraftBatch(
      { taxInput: carryforwardBatch, audit: [], fileKeys: ["prior.json:1"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: currentYearBatch, audit: [], fileKeys: ["current.json:2"], importWarnings: [], totalCostUsd: 0 },
    );
    const reverseDraft = mergeDraftBatch(
      { taxInput: currentYearBatch, audit: [], fileKeys: ["current.json:2"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: carryforwardBatch, audit: [], fileKeys: ["prior.json:1"], importWarnings: [], totalCostUsd: 0 },
    );

    const forwardCalc = calculateReturn(TaxReturnInputSchema.parse(forwardDraft.taxInput));
    const reverseCalc = calculateReturn(TaxReturnInputSchema.parse(reverseDraft.taxInput));
    expect(forwardCalc.invariants).toEqual([]);
    expect(reverseCalc.invariants).toEqual([]);
    expect(forwardCalc.federal.totalTaxCents).toBe(directExpected.federal.totalTaxCents);
    expect(reverseCalc.federal.totalTaxCents).toBe(directExpected.federal.totalTaxCents);
    expect(forwardCalc.federal.form8606?.taxableConversionCents).toBe(0);
    expect(forwardCalc.federal.spouseForm8606?.taxableConversionCents).toBe(0);
    expect(reverseCalc.federal.form8606?.taxableConversionCents).toBe(0);
    expect(reverseCalc.federal.spouseForm8606?.taxableConversionCents).toBe(0);

    const uiFirst = mergeIngestBatch(
      {
        taxInput: { taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "TX" },
        audit: [],
        importWarnings: [],
        totalCostUsd: 0,
      },
      { taxInput: carryforwardBatch, files: [new File(["p"], "prior.json", { lastModified: 1 })] },
    );
    const uiMerged = mergeIngestBatch(uiFirst, {
      taxInput: currentYearBatch,
      files: [new File(["c"], "current.json", { lastModified: 2 })],
    });
    const uiRepeated = mergeIngestBatch(uiMerged, {
      taxInput: currentYearBatch,
      files: [new File(["c"], "current.json", { lastModified: 2 })],
    });
    expect(uiRepeated.stats.changed).toBe(false);
    expect(calculateReturn(TaxReturnInputSchema.parse(uiMerged.taxInput)).federal.totalTaxCents).toBe(directExpected.federal.totalTaxCents);

    const sink = createStructuredIngestSink({
      taxYear: 2025,
      importWarnings: [],
      sources: new WeakMap(),
      pdfSources: new WeakMap(),
      lifecycles: new WeakMap(),
      accountIds: new WeakMap(),
    });
    sink.carryforwardTaxInput.form8606 = { nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 };
    sink.carryforwardTaxInput.spouseForm8606 = { nondeductibleBasisCents: 700_000, rothConversionCents: 800_000 };

    const mcpMfj = mergeStructuredIngest(carryforwardBatch as Record<string, unknown>, sink, [], {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
    });
    const parsedMcpMfj = TaxReturnInputSchema.parse({ ...mcpMfj.merged, form1099Rs: currentYearBatch.form1099Rs });
    expect(parsedMcpMfj.form8606).toEqual({
      priorBasisCents: 200_000,
      nondeductibleBasisCents: 700_000,
      yearEndTraditionalIraValueCents: 0,
      traditionalIraDistributionsCents: 0,
      rothConversionCents: 900_000,
    });
    expect(parsedMcpMfj.spouseForm8606).toEqual({
      priorBasisCents: 100_000,
      nondeductibleBasisCents: 700_000,
      yearEndTraditionalIraValueCents: 0,
      traditionalIraDistributionsCents: 0,
      rothConversionCents: 800_000,
    });
    expect(calculateReturn(parsedMcpMfj).federal.totalTaxCents).toBe(directExpected.federal.totalTaxCents);

    const mcpSingle = mergeStructuredIngest(
      { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "TX", form8606: { priorBasisCents: 200_000 } },
      sink,
      [],
      { taxYear: 2025, filingStatus: "single", state: "TX" },
    );
    expect(mcpSingle.merged.form8606).toEqual({ priorBasisCents: 200_000, nondeductibleBasisCents: 700_000, rothConversionCents: 900_000 });
    expect(mcpSingle.merged.spouseForm8606).toBeUndefined();
  });
});
