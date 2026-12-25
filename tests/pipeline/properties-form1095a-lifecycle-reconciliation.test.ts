import { describe, expect, it } from "vitest";
import { toPersistedForm1095As } from "../../src/pipeline/dedupe-form1095a.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assembleEducationHealth, mapNativeEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerEducationHealthMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { Native1095A } from "../../src/pipeline/types.js";
import { Form1095ASchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { setMarketplaceAnnual, setMarketplaceCoverage, setMarketplaceField } from "../../src/ui/review/advanced-edits.js";
import { applyOperations, parseOperations } from "../../src/workspace/patch.js";
import { runProperty } from "../helpers/property-harness.js";

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 4_500_000, box2FedWithheldCents: 400_000 }],
    ...overrides,
  };
}

function makeNativeMonthly(
  marketplaceIdentifier: string,
  policyNumber: string,
  months: Array<{ month: number; enrollmentPremiumsCents: number; slcspCents: number; aptcCents: number }>,
  extra: Partial<Native1095A> = {},
): Native1095A {
  return { marketplaceIdentifier, policyNumber, recipientName: "Alex Rivera", months, ...extra };
}

function singleBatchDraft(records: readonly Native1095A[], overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const meta = createNativeAssemblyMeta();
  const edu = { form1098Ts: [], form1095As: [...records] };
  registerEducationHealthMeta(meta, edu);
  const assembled = assemblePostExtractionRecords({ sinks: createNativeRecordSinks(), capitalLots: [], educationHealth: [edu], meta });
  const health = assembleEducationHealth([{ form1098Ts: [], form1095As: assembled.reconciled.form1095As }], "single", "none");
  return baseDraft({
    form1095As: toPersistedForm1095As(assembled.reconciled.form1095As, meta.lifecycles),
    form8962: health.form8962,
    ...overrides,
  });
}

function fullYearMonths(premiumCents: number, slcspCents: number, aptcCents: number) {
  return Array.from({ length: 12 }, (_, i) => ({ month: i + 1, enrollmentPremiumsCents: premiumCents, slcspCents, aptcCents }));
}

describe("Form 1095-A cross-batch lifecycle reconciliation and Form 8962 re-derivation", () => {
  it("matches single-batch Form 8962, PTC, and excess APTC totals for cross-batch corrected monthly Form 1095-A", () => {
    runProperty({
      name: "cross-batch corrected monthly 1095-A matches single-batch tax and refund",
      runs: 40,
      baseSeed: 1095_01,
      generate: (rng) => ({
        wages: rng.int(2_500_000, 7_500_000),
        origPrem: rng.int(35_000, 90_000),
        origSlcsp: rng.int(40_000, 95_000),
        origAptc: rng.int(10_000, 60_000),
        corrPrem: rng.int(30_000, 85_000),
        corrSlcsp: rng.int(40_000, 95_000),
        corrAptc: rng.int(5_000, 50_000),
      }),
      check: ({ wages, origPrem, origSlcsp, origAptc, corrPrem, corrSlcsp, corrAptc }) => {
        const orig = makeNativeMonthly("MKT-FFM", "POL-1001", fullYearMonths(origPrem, origSlcsp, origAptc), { documentIndex: 1 });
        const corr = makeNativeMonthly("MKT-FFM", "POL-1001", fullYearMonths(corrPrem, corrSlcsp, corrAptc), {
          corrected: true,
          documentIndex: 2,
        });
        const w2Override = {
          w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: wages, box2FedWithheldCents: 400_000 }],
        };
        const single = singleBatchDraft([orig, corr], w2Override);
        const batch1Draft = singleBatchDraft([orig], w2Override);
        const batch2Draft = singleBatchDraft([corr], { w2s: [] });
        const merged = mergeDraftBatch(
          { taxInput: batch1Draft, audit: [], fileKeys: ["1095a-orig.pdf"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: batch2Draft, fileKeys: ["1095a-corrected.pdf"] },
        );

        const singleParsed = TaxReturnInputSchema.parse(single);
        const mergedParsed = TaxReturnInputSchema.parse(merged.taxInput);
        expect(mergedParsed.form1095As).toHaveLength(1);
        expect(mergedParsed.form1095As?.[0]?.corrected).toBe(true);
        expect(mergedParsed.form8962).toEqual(singleParsed.form8962);

        const singleResult = calculateReturn(singleParsed).federal;
        const mergedResult = calculateReturn(mergedParsed).federal;
        expect(mergedResult.netPremiumTaxCreditCents).toBe(singleResult.netPremiumTaxCreditCents);
        expect(mergedResult.excessAptcRepaymentCents).toBe(singleResult.excessAptcRepaymentCents);
        expect(mergedResult.totalTaxCents).toBe(singleResult.totalTaxCents);
        expect(mergedResult.refundOrOwedCents).toBe(singleResult.refundOrOwedCents);
        expect(merged.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(true);
      },
    });
  });

  it("supersedes sequential corrected Form 1095-A chains across three batches without double-counting", () => {
    runProperty({
      name: "multi-correction 1095-A chain supersedes prior corrected policy",
      runs: 25,
      baseSeed: 1095_03,
      generate: (rng) => ({
        wages: rng.int(2_800_000, 6_500_000),
        p1: rng.int(40_000, 80_000),
        p2: rng.int(40_000, 80_000),
        p3: rng.int(40_000, 80_000),
        slcsp: rng.int(50_000, 90_000),
        a1: rng.int(10_000, 45_000),
        a2: rng.int(10_000, 45_000),
        a3: rng.int(10_000, 45_000),
      }),
      check: ({ wages, p1, p2, p3, slcsp, a1, a2, a3 }) => {
        const w2Override = {
          w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: wages, box2FedWithheldCents: 400_000 }],
        };
        const orig = makeNativeMonthly("MKT-FFM", "POL-CHAIN", fullYearMonths(p1, slcsp, a1), { documentIndex: 1 });
        const corr1 = makeNativeMonthly("MKT-FFM", "POL-CHAIN", fullYearMonths(p2, slcsp, a2), { corrected: true, documentIndex: 2 });
        const corr2 = makeNativeMonthly("MKT-FFM", "POL-CHAIN", fullYearMonths(p3, slcsp, a3), { corrected: true, documentIndex: 3 });

        const step1 = singleBatchDraft([orig], w2Override);
        const step2 = mergeDraftBatch(
          { taxInput: step1, audit: [], fileKeys: ["orig.pdf"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: singleBatchDraft([corr1], { w2s: [] }), fileKeys: ["corr1.pdf"] },
        );
        const step3 = mergeDraftBatch(
          { taxInput: step2.taxInput, audit: [], fileKeys: step2.fileKeys, importWarnings: [], totalCostUsd: 0 },
          { taxInput: singleBatchDraft([corr2], { w2s: [] }), fileKeys: ["corr2.pdf"] },
        );

        const oracle = TaxReturnInputSchema.parse(singleBatchDraft([corr2], w2Override));
        const actual = TaxReturnInputSchema.parse(step3.taxInput);
        expect(actual.form1095As).toHaveLength(1);
        expect(actual.form8962).toEqual(oracle.form8962);
        expect(calculateReturn(actual).federal.totalTaxCents).toBe(calculateReturn(oracle).federal.totalTaxCents);
        expect(calculateReturn(actual).federal.refundOrOwedCents).toBe(calculateReturn(oracle).federal.refundOrOwedCents);
      },
    });
  });

  it("replaces stale annual Form 8962 totals on cross-batch corrected annual-only Form 1095-A", () => {
    runProperty({
      name: "cross-batch corrected annual 1095-A replaces stale annual totals",
      runs: 30,
      baseSeed: 1095_02,
      generate: (rng) => ({
        origPrem: rng.int(400_000, 900_000),
        origSlcsp: rng.int(500_000, 1_000_000),
        origAptc: rng.int(200_000, 600_000),
        corrPrem: rng.int(350_000, 850_000),
        corrSlcsp: rng.int(450_000, 950_000),
        corrAptc: rng.int(100_000, 500_000),
      }),
      check: ({ origPrem, origSlcsp, origAptc, corrPrem, corrSlcsp, corrAptc }) => {
        const orig: Native1095A = {
          marketplaceIdentifier: "MKT-CA",
          policyNumber: "ANN-9001",
          months: [],
          annual: { enrollmentPremiumsCents: origPrem, slcspCents: origSlcsp, aptcCents: origAptc },
          documentIndex: 1,
        };
        const corr: Native1095A = {
          marketplaceIdentifier: "MKT-CA",
          policyNumber: "ANN-9001",
          corrected: true,
          months: [],
          annual: { enrollmentPremiumsCents: corrPrem, slcspCents: corrSlcsp, aptcCents: corrAptc },
          documentIndex: 2,
        };
        const single = TaxReturnInputSchema.parse(singleBatchDraft([orig, corr]));
        const batch1 = singleBatchDraft([orig]);
        const batch2 = singleBatchDraft([corr], { w2s: [] });
        const merged = mergeDraftBatch(
          { taxInput: batch1, audit: [], fileKeys: ["annual-orig.pdf"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: batch2, fileKeys: ["annual-corr.pdf"] },
        );
        const mergedParsed = TaxReturnInputSchema.parse(merged.taxInput);
        expect(mergedParsed.form1095As).toHaveLength(1);
        expect(mergedParsed.form8962?.annual).toEqual({ enrollmentPremiumsCents: corrPrem, slcspCents: corrSlcsp, aptcCents: corrAptc });
        expect(calculateReturn(mergedParsed).federal.totalTaxCents).toBe(calculateReturn(single).federal.totalTaxCents);
        expect(calculateReturn(mergedParsed).federal.refundOrOwedCents).toBe(calculateReturn(single).federal.refundOrOwedCents);
      },
    });
  });

  it("aggregates distinct Marketplace policies accurately across batches and updates only the matching corrected policy", () => {
    const pol1Orig = makeNativeMonthly("MKT-NY", "POL-A", fullYearMonths(50_000, 60_000, 35_000), { documentIndex: 1 });
    const pol2Orig = makeNativeMonthly("MKT-CA", "POL-B", fullYearMonths(25_000, 60_000, 15_000), { documentIndex: 1 });
    const pol1Corr = makeNativeMonthly("MKT-NY", "POL-A", fullYearMonths(45_000, 60_000, 20_000), { corrected: true, documentIndex: 2 });

    const single = TaxReturnInputSchema.parse(singleBatchDraft([pol1Orig, pol2Orig, pol1Corr]));
    const batch1 = singleBatchDraft([pol1Orig]);
    const step2 = mergeDraftBatch(
      { taxInput: batch1, audit: [], fileKeys: ["pol-a.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([pol2Orig], { w2s: [] }), fileKeys: ["pol-b.pdf"] },
    );
    expect(step2.taxInput.form1095As).toHaveLength(2);
    expect(step2.taxInput.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 75_000, slcspCents: 60_000, aptcCents: 50_000 });

    const step3 = mergeDraftBatch(
      { taxInput: step2.taxInput, audit: [], fileKeys: step2.fileKeys, importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([pol1Corr], { w2s: [] }), fileKeys: ["pol-a-corrected.pdf"] },
    );
    const mergedParsed = TaxReturnInputSchema.parse(step3.taxInput);

    expect(mergedParsed.form1095As).toHaveLength(2);
    expect(mergedParsed.form1095As?.map((p) => p.policyNumber).sort()).toEqual(["POL-A", "POL-B"]);
    expect(mergedParsed.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 70_000, slcspCents: 60_000, aptcCents: 35_000 });
    expect(calculateReturn(mergedParsed).federal.totalTaxCents).toBe(calculateReturn(single).federal.totalTaxCents);
    expect(calculateReturn(mergedParsed).federal.refundOrOwedCents).toBe(calculateReturn(single).federal.refundOrOwedCents);

    const firstHalf = Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      enrollmentPremiumsCents: i < 6 ? 50_000 : 0,
      slcspCents: i < 6 ? 60_000 : 0,
      aptcCents: i < 6 ? 30_000 : 0,
    }));
    const secondHalf = Array.from({ length: 12 }, (_, i) => ({
      month: i + 1,
      enrollmentPremiumsCents: i >= 6 ? 55_000 : 0,
      slcspCents: i >= 6 ? 65_000 : 0,
      aptcCents: i >= 6 ? 32_000 : 0,
    }));
    const splitMerged = mergeDraftBatch(
      {
        taxInput: singleBatchDraft([makeNativeMonthly("MKT-TX", "POL-H1", firstHalf)]),
        audit: [],
        fileKeys: ["h1.pdf"],
        importWarnings: [],
        totalCostUsd: 0,
      },
      { taxInput: singleBatchDraft([makeNativeMonthly("MKT-CO", "POL-H2", secondHalf)], { w2s: [] }), fileKeys: ["h2.pdf"] },
    );
    expect(splitMerged.taxInput.form1095As).toHaveLength(2);
    expect(splitMerged.taxInput.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 30_000 });
    expect(splitMerged.taxInput.form8962?.months?.[6]).toEqual({ enrollmentPremiumsCents: 55_000, slcspCents: 65_000, aptcCents: 32_000 });
    expect(splitMerged.importWarnings.some((w) => /overlap/i.test(w.message))).toBe(false);
  });

  it("deduplicates identical Form 1095-A re-uploads across batches without changing Form 8962", () => {
    const pol = makeNativeMonthly("MKT-FFM", "POL-DUP", fullYearMonths(50_000, 60_000, 30_000));
    const batch1 = singleBatchDraft([pol]);
    const batch2Same = singleBatchDraft([pol], { w2s: [] });

    const renamed = mergeDraftBatch(
      { taxInput: batch1, audit: [], fileKeys: ["1095a.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batch2Same, fileKeys: ["1095a-renamed.pdf"] },
    );
    expect(renamed.taxInput.form1095As).toHaveLength(1);
    expect(renamed.taxInput.form8962).toEqual(batch1.form8962);
    expect(renamed.stats.duplicatesSkipped).toBe(1);
    expect(renamed.stats.recordsAdded).toBe(0);

    const sameFile = mergeDraftBatch(
      { taxInput: batch1, audit: [], fileKeys: ["1095a.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batch2Same, fileKeys: ["1095a.pdf"] },
    );
    expect(sameFile.taxInput.form1095As).toHaveLength(1);
    expect(sameFile.taxInput.form8962).toEqual(batch1.form8962);
  });

  it("excludes voided native Form 1095-A rows and allows zeroed corrected Form 1095-A to cancel a policy cleanly", () => {
    const mappedVoidOnly = mapNativeEducationHealth({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      form1095As: [
        {
          marketplaceIdentifier: "MKT-FFM",
          policyNumber: "POL-VOID",
          voided: true,
          months: [{ month: 1, enrollmentPremiumCents: 50_000, slcspCents: 60_000, aptcCents: 30_000 }],
        },
      ],
    });
    expect(mappedVoidOnly.form1095As).toEqual([]);

    const polA = makeNativeMonthly("MKT-FFM", "POL-A", fullYearMonths(50_000, 60_000, 35_000));
    const polB = makeNativeMonthly("MKT-FFM", "POL-B", fullYearMonths(25_000, 60_000, 15_000));
    const polAZeroed = makeNativeMonthly("MKT-FFM", "POL-A", fullYearMonths(0, 0, 0), { corrected: true });
    const batch1 = singleBatchDraft([polA, polB]);
    const cancelled = mergeDraftBatch(
      { taxInput: batch1, audit: [], fileKeys: ["b1.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([polAZeroed], { w2s: [] }), fileKeys: ["pol-a-cancelled.pdf"] },
    );
    expect(cancelled.taxInput.form1095As).toHaveLength(2);
    expect(cancelled.taxInput.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 25_000, slcspCents: 60_000, aptcCents: 15_000 });
  });

  it("preserves manual Form 8962 household, shared-policy, and alternative-marriage settings on re-derivation", () => {
    const orig = makeNativeMonthly("MKT-AK", "POL-MAN", fullYearMonths(60_000, 75_000, 40_000));
    const corr = makeNativeMonthly("MKT-AK", "POL-MAN", fullYearMonths(55_000, 75_000, 25_000), { corrected: true });
    const batch1 = singleBatchDraft([orig]);
    const editedBase: TaxReturnInputDraft = {
      ...batch1,
      form8962: {
        ...batch1.form8962!,
        familySize: 4,
        region: "alaska",
        dependentModifiedAgiCents: 180_000,
        mfsDomesticAbuseOrAbandonmentException: true,
        sharedPolicyAllocation: true,
        sharedPolicyAllocations: [{ month: 1, taxpayerAllocationBps: 5_000 }],
        alternativeMarriageCalculation: true,
        alternativeMarriageYear: {
          marriageMonth: 6,
          taxpayerPreMarriageMagiCents: 2_000_000,
          taxpayerPreMarriageFamilySize: 1,
          spousePreMarriageMagiCents: 2_500_000,
          spousePreMarriageFamilySize: 1,
        },
      },
    };
    const merged = mergeDraftBatch(
      { taxInput: editedBase, audit: [], fileKeys: ["orig.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([corr], { w2s: [] }), fileKeys: ["corr.pdf"] },
    );
    expect(merged.taxInput.form8962?.familySize).toBe(4);
    expect(merged.taxInput.form8962?.region).toBe("alaska");
    expect(merged.taxInput.form8962?.dependentModifiedAgiCents).toBe(180_000);
    expect(merged.taxInput.form8962?.mfsDomesticAbuseOrAbandonmentException).toBe(true);
    expect(merged.taxInput.form8962?.sharedPolicyAllocation).toBe(true);
    expect(merged.taxInput.form8962?.sharedPolicyAllocations).toEqual([{ month: 1, taxpayerAllocationBps: 5_000 }]);
    expect(merged.taxInput.form8962?.alternativeMarriageCalculation).toBe(true);
    expect(merged.taxInput.form8962?.alternativeMarriageYear).toEqual(editedBase.form8962?.alternativeMarriageYear);
    expect(merged.taxInput.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 55_000, slcspCents: 75_000, aptcCents: 25_000 });
  });

  it("clears stale form1095As when Form 8962 is cleared or manually edited, preventing deleted policy resurrection", () => {
    const polA = makeNativeMonthly("MKT-FFM", "POL-OLD", fullYearMonths(50_000, 60_000, 35_000));
    const polB = makeNativeMonthly("MKT-FFM", "POL-NEW", fullYearMonths(30_000, 45_000, 15_000));
    const batch1 = singleBatchDraft([polA]);

    const uiMetaEdit = setMarketplaceField(batch1, "familySize", 3);
    expect(uiMetaEdit.form1095As).toHaveLength(1);

    const uiCleared = setMarketplaceCoverage(batch1, false);
    expect(uiCleared.form8962).toBeUndefined();
    expect(uiCleared.form1095As).toBeUndefined();

    const uiAnnualEdited = setMarketplaceAnnual(batch1, "enrollmentPremiumsCents", 700_000);
    expect(uiAnnualEdited.form1095As).toBeUndefined();

    const clearedInMemory: TaxReturnInputDraft = { ...batch1, form8962: undefined };
    const afterReimport = mergeDraftBatch(
      { taxInput: clearedInMemory, audit: [], fileKeys: ["old.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([polB], { w2s: [] }), fileKeys: ["new.pdf"] },
    );
    expect(afterReimport.taxInput.form1095As).toHaveLength(1);
    expect(afterReimport.taxInput.form1095As?.[0]?.policyNumber).toBe("POL-NEW");
    expect(afterReimport.taxInput.form8962?.months?.[0]).toEqual({
      enrollmentPremiumsCents: 30_000,
      slcspCents: 45_000,
      aptcCents: 15_000,
    });

    const parsedPatch = parseOperations([{ op: "set", field: "form8962", value: null }]);
    expect(parsedPatch.ok).toBe(true);
    if (!parsedPatch.ok) return;
    const patched = applyOperations(TaxReturnInputSchema.parse(batch1), parsedPatch.operations);
    expect(patched.ok).toBe(true);
    if (!patched.ok) return;
    expect(patched.input.form8962).toBeUndefined();
    expect(patched.input.form1095As).toBeUndefined();
  });

  it("guards legacy drafts without form1095As and warns when an incoming corrected Form 1095-A is ambiguous", () => {
    const legacyDraft = baseDraft({
      form8962: {
        familySize: 1,
        region: "contiguous",
        dependentModifiedAgiCents: 0,
        mfsDomesticAbuseOrAbandonmentException: false,
        months: fullYearMonths(50_000, 60_000, 35_000).map(({ month: _m, ...rest }) => rest),
      },
    });
    const corr = makeNativeMonthly("MKT-FFM", "POL-LEGACY", fullYearMonths(50_000, 60_000, 20_000), { corrected: true });
    const legacyMerged = mergeDraftBatch(
      { taxInput: legacyDraft, audit: [], fileKeys: ["legacy.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([corr], { w2s: [] }), fileKeys: ["corrected.pdf"] },
    );
    expect(legacyMerged.taxInput.form8962).toEqual(legacyDraft.form8962);
    expect(legacyMerged.taxInput.form1095As).toBeUndefined();
    expect(legacyMerged.importWarnings.some((w) => /without stored Form 1095-A policy records/i.test(w.message))).toBe(true);

    const p1 = Form1095ASchema.parse({
      id: "1095a-1",
      marketplaceIdentifier: "MKT-FFM",
      months: [{ month: 1, enrollmentPremiumsCents: 40_000, slcspCents: 50_000, aptcCents: 20_000 }],
    });
    const p2 = Form1095ASchema.parse({
      id: "1095a-2",
      marketplaceIdentifier: "MKT-FFM",
      months: [{ month: 1, enrollmentPremiumsCents: 30_000, slcspCents: 50_000, aptcCents: 15_000 }],
    });
    const ambiguousCorr = Form1095ASchema.parse({
      id: "1095a-3",
      marketplaceIdentifier: "MKT-FFM",
      corrected: true,
      months: [{ month: 1, enrollmentPremiumsCents: 35_000, slcspCents: 50_000, aptcCents: 10_000 }],
    });
    const ambiguousMerged = mergeDraftBatch(
      {
        taxInput: baseDraft({
          form1095As: [p1, p2],
          form8962: {
            familySize: 1,
            region: "contiguous",
            months: [{ enrollmentPremiumsCents: 70_000, slcspCents: 50_000, aptcCents: 35_000 }],
          },
        }),
        audit: [],
        fileKeys: ["two-policies.pdf"],
        importWarnings: [],
        totalCostUsd: 0,
      },
      { taxInput: baseDraft({ w2s: [], form1095As: [ambiguousCorr] }), fileKeys: ["ambiguous-corr.pdf"] },
    );
    expect(ambiguousMerged.taxInput.form1095As).toHaveLength(3);
    expect(ambiguousMerged.importWarnings.some((w) => /Multiple original Form 1095-A/i.test(w.message))).toBe(true);
  });

  it("re-derives or clears Form 8962 when workspace patches update or remove stored form1095As", () => {
    runProperty({
      name: "workspace patch form1095As removal and update stay in sync with Form 8962 and taxes",
      runs: 25,
      baseSeed: 1095_04,
      generate: (rng) => ({
        wages: rng.int(2_800_000, 6_500_000),
        pA: rng.int(35_000, 75_000),
        aA: rng.int(10_000, 35_000),
        pB: rng.int(25_000, 65_000),
        aB: rng.int(8_000, 30_000),
        pBNext: rng.int(30_000, 70_000),
        slcsp: rng.int(55_000, 95_000),
      }),
      check: ({ wages, pA, aA, pB, aB, pBNext, slcsp }) => {
        const w2Override = {
          w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: wages, box2FedWithheldCents: 400_000 }],
        };
        const polA = makeNativeMonthly("MKT-AK", "POL-A", fullYearMonths(pA, slcsp, aA));
        const polB = makeNativeMonthly("MKT-AK", "POL-B", fullYearMonths(pB, slcsp, aB));
        const seeded = TaxReturnInputSchema.parse({
          ...singleBatchDraft([polA, polB], w2Override),
          form8962: { ...singleBatchDraft([polA, polB], w2Override).form8962!, familySize: 3, region: "alaska" },
        });
        const polAId = seeded.form1095As?.find((p) => p.policyNumber === "POL-A")?.id ?? "";
        const polBId = seeded.form1095As?.find((p) => p.policyNumber === "POL-B")?.id ?? "";

        const addCorrA = parseOperations([
          {
            op: "add",
            collection: "form1095As",
            record: {
              id: "1095a-corr-a",
              marketplaceIdentifier: "MKT-AK",
              policyNumber: "POL-A",
              recipientName: "Alex Rivera",
              corrected: true,
              months: fullYearMonths(pBNext, slcsp, aB),
            },
          },
        ]);
        expect(addCorrA.ok).toBe(true);
        if (!addCorrA.ok) return;
        const afterCorrA = applyOperations(seeded, addCorrA.operations);
        expect(afterCorrA.ok).toBe(true);
        if (!afterCorrA.ok) return;
        const parsedCorrA = TaxReturnInputSchema.parse(afterCorrA.input);
        const corrPolA = makeNativeMonthly("MKT-AK", "POL-A", fullYearMonths(pBNext, slcsp, aB), { corrected: true });
        const oracleCorrA = TaxReturnInputSchema.parse({
          ...singleBatchDraft([corrPolA, polB], w2Override),
          form8962: { ...singleBatchDraft([corrPolA, polB], w2Override).form8962!, familySize: 3, region: "alaska" },
        });
        expect(parsedCorrA.form1095As).toHaveLength(2);
        expect(parsedCorrA.form8962?.months).toEqual(oracleCorrA.form8962?.months);
        expect(calculateReturn(parsedCorrA).federal.totalTaxCents).toBe(calculateReturn(oracleCorrA).federal.totalTaxCents);

        const removeA = parseOperations([{ op: "remove", collection: "form1095As", id: polAId }]);
        expect(removeA.ok).toBe(true);
        if (!removeA.ok) return;
        const afterRemoveA = applyOperations(seeded, removeA.operations);
        expect(afterRemoveA.ok).toBe(true);
        if (!afterRemoveA.ok) return;
        const parsedAfterA = TaxReturnInputSchema.parse(afterRemoveA.input);
        const oracleB = TaxReturnInputSchema.parse({
          ...singleBatchDraft([polB], w2Override),
          form8962: { ...singleBatchDraft([polB], w2Override).form8962!, familySize: 3, region: "alaska" },
        });
        expect(parsedAfterA.form1095As).toHaveLength(1);
        expect(parsedAfterA.form8962?.familySize).toBe(3);
        expect(parsedAfterA.form8962?.region).toBe("alaska");
        expect(parsedAfterA.form8962?.months).toEqual(oracleB.form8962?.months);
        expect(calculateReturn(parsedAfterA).federal.totalTaxCents).toBe(calculateReturn(oracleB).federal.totalTaxCents);
        expect(calculateReturn(parsedAfterA).federal.refundOrOwedCents).toBe(calculateReturn(oracleB).federal.refundOrOwedCents);

        const updateB = parseOperations([
          { op: "update", collection: "form1095As", id: polBId, changes: { months: fullYearMonths(pBNext, slcsp, aB) } },
        ]);
        expect(updateB.ok).toBe(true);
        if (!updateB.ok) return;
        const afterUpdateB = applyOperations(parsedAfterA, updateB.operations);
        expect(afterUpdateB.ok).toBe(true);
        if (!afterUpdateB.ok) return;
        const parsedUpdatedB = TaxReturnInputSchema.parse(afterUpdateB.input);
        expect(parsedUpdatedB.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: pBNext, slcspCents: slcsp, aptcCents: aB });

        const removeB = parseOperations([{ op: "remove", collection: "form1095As", id: polBId }]);
        expect(removeB.ok).toBe(true);
        if (!removeB.ok) return;
        const afterRemoveAll = applyOperations(parsedUpdatedB, removeB.operations);
        expect(afterRemoveAll.ok).toBe(true);
        if (!afterRemoveAll.ok) return;
        const parsedEmpty = TaxReturnInputSchema.parse(afterRemoveAll.input);
        expect(parsedEmpty.form8962).toBeUndefined();
        const calcEmpty = calculateReturn(parsedEmpty).federal;
        expect(calcEmpty.netPremiumTaxCreditCents).toBe(0);
        expect(calcEmpty.excessAptcRepaymentCents).toBe(0);

        const withElections: Record<string, unknown> = {
          ...parsedUpdatedB,
          form8962: { ...parsedUpdatedB.form8962!, sharedPolicyAllocation: true },
        };
        const afterRemoveWithElection = applyOperations(withElections, removeB.operations);
        expect(afterRemoveWithElection.ok).toBe(true);
        if (!afterRemoveWithElection.ok) return;
        const parsedElection = TaxReturnInputSchema.parse(afterRemoveWithElection.input);
        expect(parsedElection.form8962?.sharedPolicyAllocation).toBe(true);
        expect(parsedElection.form8962?.months).toBeUndefined();
        expect(parsedElection.form8962?.annual).toBeUndefined();
      },
    });
  });

  it("preserves a zeroed corrected Form 1095-A cancellation record when a subsequent policy batch is imported", () => {
    runProperty({
      name: "zeroed corrected 1095-A cancellation survives subsequent policy imports and blocks stale replays",
      runs: 25,
      baseSeed: 1095_05,
      generate: (rng) => ({
        wages: rng.int(2_800_000, 6_500_000),
        pA: rng.int(35_000, 75_000),
        aA: rng.int(10_000, 35_000),
        pB: rng.int(30_000, 70_000),
        aB: rng.int(10_000, 35_000),
        slcsp: rng.int(50_000, 90_000),
      }),
      check: ({ wages, pA, aA, pB, aB, slcsp }) => {
        const w2Override = {
          w2s: [{ id: "w2-1", owner: "primary" as const, employer: "Acme Corp", box1WagesCents: wages, box2FedWithheldCents: 400_000 }],
        };
        const polAOrig = makeNativeMonthly("MKT-FFM", "POL-CANCEL", fullYearMonths(pA, slcsp, aA));
        const polACancel = makeNativeMonthly("MKT-FFM", "POL-CANCEL", fullYearMonths(0, 0, 0), { corrected: true });
        const polB = makeNativeMonthly("MKT-CA", "POL-ACTIVE", fullYearMonths(pB, slcsp, aB));

        const step1 = singleBatchDraft([polAOrig], w2Override);
        const step2 = mergeDraftBatch(
          { taxInput: step1, audit: [], fileKeys: ["pol-a.pdf"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: singleBatchDraft([polACancel], { w2s: [] }), fileKeys: ["pol-a-cancel.pdf"] },
        );
        expect(step2.taxInput.form1095As).toHaveLength(1);
        expect(step2.taxInput.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 });

        const step3 = mergeDraftBatch(
          { taxInput: step2.taxInput, audit: [], fileKeys: step2.fileKeys, importWarnings: [], totalCostUsd: 0 },
          { taxInput: singleBatchDraft([polB], { w2s: [] }), fileKeys: ["pol-b.pdf"] },
        );
        const parsedStep3 = TaxReturnInputSchema.parse(step3.taxInput);
        const oracleB = TaxReturnInputSchema.parse(singleBatchDraft([polB], w2Override));
        expect(parsedStep3.form1095As).toHaveLength(2);
        expect(parsedStep3.form1095As?.find((p) => p.policyNumber === "POL-CANCEL")?.corrected).toBe(true);
        expect(parsedStep3.form1095As?.find((p) => p.policyNumber === "POL-ACTIVE")?.months[0]?.enrollmentPremiumsCents).toBe(pB);
        expect(parsedStep3.form8962?.months).toEqual(oracleB.form8962?.months);
        expect(calculateReturn(parsedStep3).federal.totalTaxCents).toBe(calculateReturn(oracleB).federal.totalTaxCents);

        const step4ReplayOrigA = mergeDraftBatch(
          { taxInput: step3.taxInput, audit: [], fileKeys: step3.fileKeys, importWarnings: [], totalCostUsd: 0 },
          { taxInput: singleBatchDraft([polAOrig], { w2s: [] }), fileKeys: ["pol-a-late-replay.pdf"] },
        );
        const parsedStep4 = TaxReturnInputSchema.parse(step4ReplayOrigA.taxInput);
        expect(parsedStep4.form1095As).toHaveLength(2);
        expect(parsedStep4.form8962?.months).toEqual(oracleB.form8962?.months);
        expect(calculateReturn(parsedStep4).federal.totalTaxCents).toBe(calculateReturn(oracleB).federal.totalTaxCents);
      },
    });
  });
});
