import { describe, expect, it } from "vitest";
import { toPersistedForm1095As } from "../../src/pipeline/dedupe-form1095a.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { assembleEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerEducationHealthMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { Native1095A } from "../../src/pipeline/types.js";
import { Form1095ASchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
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
  it("matches single-batch Form 8962 and federal tax totals for cross-batch corrected monthly Form 1095-A", () => {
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
        expect(mergedResult.totalTaxCents).toBe(singleResult.totalTaxCents);
        expect(mergedResult.refundOrOwedCents).toBe(singleResult.refundOrOwedCents);
        expect(merged.importWarnings.some((w) => /supersed/i.test(w.message))).toBe(true);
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

  it("updates only the matching policy in a multi-policy household while preserving the second policy", () => {
    const pol1Orig = makeNativeMonthly("MKT-NY", "POL-A", fullYearMonths(50_000, 60_000, 35_000), { documentIndex: 1 });
    const pol2Orig = makeNativeMonthly("MKT-NY", "POL-B", fullYearMonths(25_000, 60_000, 15_000), { documentIndex: 1 });
    const pol1Corr = makeNativeMonthly("MKT-NY", "POL-A", fullYearMonths(45_000, 60_000, 20_000), { corrected: true, documentIndex: 2 });

    const single = TaxReturnInputSchema.parse(singleBatchDraft([pol1Orig, pol2Orig, pol1Corr]));
    const batch1 = singleBatchDraft([pol1Orig, pol2Orig]);
    const batch2 = singleBatchDraft([pol1Corr], { w2s: [] });
    const merged = mergeDraftBatch(
      { taxInput: batch1, audit: [], fileKeys: ["batch1.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batch2, fileKeys: ["pol-a-corrected.pdf"] },
    );
    const mergedParsed = TaxReturnInputSchema.parse(merged.taxInput);

    expect(mergedParsed.form1095As).toHaveLength(2);
    expect(mergedParsed.form1095As?.map((p) => p.policyNumber).sort()).toEqual(["POL-A", "POL-B"]);
    expect(mergedParsed.form8962?.months?.[0]).toEqual({ enrollmentPremiumsCents: 70_000, slcspCents: 60_000, aptcCents: 35_000 });
    expect(calculateReturn(mergedParsed).federal.totalTaxCents).toBe(calculateReturn(single).federal.totalTaxCents);
    expect(calculateReturn(mergedParsed).federal.refundOrOwedCents).toBe(calculateReturn(single).federal.refundOrOwedCents);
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

  it("does not double premiums or APTC when merging a corrected Form 1095-A into a legacy draft without form1095As", () => {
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
    const merged = mergeDraftBatch(
      { taxInput: legacyDraft, audit: [], fileKeys: ["legacy.pdf"], importWarnings: [], totalCostUsd: 0 },
      { taxInput: singleBatchDraft([corr], { w2s: [] }), fileKeys: ["corrected.pdf"] },
    );
    expect(merged.taxInput.form8962).toEqual(legacyDraft.form8962);
    expect(merged.taxInput.form1095As).toBeUndefined();
    expect(merged.importWarnings.some((w) => /without stored Form 1095-A policy records/i.test(w.message))).toBe(true);
  });

  it("emits an actionable warning when an incoming corrected Form 1095-A is ambiguous across stored policies", () => {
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
    const corr = Form1095ASchema.parse({
      id: "1095a-3",
      marketplaceIdentifier: "MKT-FFM",
      corrected: true,
      months: [{ month: 1, enrollmentPremiumsCents: 35_000, slcspCents: 50_000, aptcCents: 10_000 }],
    });
    const merged = mergeDraftBatch(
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
      { taxInput: baseDraft({ w2s: [], form1095As: [corr] }), fileKeys: ["ambiguous-corr.pdf"] },
    );
    expect(merged.taxInput.form1095As).toHaveLength(3);
    expect(merged.importWarnings.some((w) => /Multiple original Form 1095-A/i.test(w.message))).toBe(true);
  });
});
