import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  assembleSpecialForms,
  dedupeSpecialForms,
  type Native1099C,
  type Native1099Ltc,
} from "../../src/pipeline/native-pdf/native-special-forms.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

const arb1099C: fc.Arbitrary<Native1099C> = fc.record({
  creditor: fc.constantFrom("Alpha Bank", "Beta Credit", "Gamma Finance", "Delta Lending"),
  recipientName: fc.option(fc.constantFrom("Alex Taxpayer", "Jordan Taxpayer"), { nil: undefined }),
  accountLast4: fc.option(fc.constantFrom("1111", "2222", "3333"), { nil: undefined }),
  box1DateOfIdentifiableEvent: fc.option(fc.constantFrom("2025-02-01", "2025-06-15"), { nil: undefined }),
  box2AmountOfDebtDischargedCents: fc.integer({ min: 100, max: 5_000_000 }),
  box3InterestIncludedCents: fc.integer({ min: 0, max: 100_000 }),
  box4DebtDescription: fc.option(fc.constantFrom("Credit card", "Auto loan"), { nil: undefined }),
  box5PersonallyLiable: fc.boolean(),
  box6IdentifiableEventCode: fc.option(fc.constantFrom("A", "G", "H"), { nil: undefined }),
  box7FairMarketValueOfPropertyCents: fc.integer({ min: 0, max: 1_000_000 }),
});

const arb1099Ltc: fc.Arbitrary<Native1099Ltc> = fc.record({
  payer: fc.constantFrom("Insurer A", "Insurer B", "Insurer C", "Insurer D"),
  recipientName: fc.option(fc.constantFrom("Alex Taxpayer", "Jordan Taxpayer"), { nil: undefined }),
  accountLast4: fc.option(fc.constantFrom("4444", "5555", "6666"), { nil: undefined }),
  box1GrossLtcBenefitsCents: fc.integer({ min: 100, max: 5_000_000 }),
  box2AcceleratedDeathBenefitsCents: fc.integer({ min: 0, max: 2_000_000 }),
  box3PerDiem: fc.boolean(),
  box3ReimbursedAmount: fc.boolean(),
  box4QualifiedContract: fc.boolean(),
  box5ChronicallyIll: fc.boolean(),
  box5TerminallyIll: fc.boolean(),
  dateCertified: fc.option(fc.constantFrom("2025-01-10", "2025-05-20"), { nil: undefined }),
});

function batchFromRecords(form1099Cs: Native1099C[], form1099Ltcs: Native1099Ltc[]): TaxReturnInputDraft {
  const assembled = assembleSpecialForms([{ form1099Cs, form1099Ltcs }]);
  return {
    taxYear: 2025,
    filingStatus: "single",
    ...(assembled.form982 ? { form982: assembled.form982, form1099Cs: assembled.form1099Cs } : {}),
    ...(assembled.acceleratedDeathBenefits
      ? { acceleratedDeathBenefits: assembled.acceleratedDeathBenefits, form1099Ltcs: assembled.form1099Ltcs }
      : {}),
  };
}

function sequentialMerge(batches: readonly TaxReturnInputDraft[]): TaxReturnInputDraft {
  let acc: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single" };
  for (const batch of batches) {
    const merged = mergeDraftBatch(
      { taxInput: acc, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batch, audit: [], importWarnings: [], totalCostUsd: 0 },
    );
    acc = merged.taxInput;
  }
  return acc;
}

describe("special-forms sequential merge properties", () => {
  it("sequential Form 1099-C merges match single-batch oracle, are commutative, and are idempotent on replay", () => {
    fc.assert(
      fc.property(fc.array(arb1099C, { minLength: 1, maxLength: 6 }), (records) => {
        const singleBatch = batchFromRecords(records, []);
        const forwardBatches = records.map((r) => batchFromRecords([r], []));
        const forward = sequentialMerge(forwardBatches);
        const reverse = sequentialMerge([...forwardBatches].reverse());

        const oracleUnique = new Map<string, number>();
        for (const r of records) {
          const k = JSON.stringify([
            r.creditor.trim().toUpperCase(),
            (r.recipientName ?? "").trim().toUpperCase(),
            r.accountLast4 ?? null,
            r.corrected === true,
            (r.box1DateOfIdentifiableEvent ?? "").trim().toUpperCase(),
            r.box2AmountOfDebtDischargedCents,
            r.box3InterestIncludedCents,
            (r.box4DebtDescription ?? "").trim().toUpperCase(),
            r.box5PersonallyLiable,
            r.box6IdentifiableEventCode ?? null,
            r.box7FairMarketValueOfPropertyCents,
          ]);
          const ordinaryDebtCents =
            r.box5PersonallyLiable || r.box7FairMarketValueOfPropertyCents === 0 ? r.box2AmountOfDebtDischargedCents : 0;
          if (!oracleUnique.has(k)) oracleUnique.set(k, ordinaryDebtCents);
        }
        const oracleTotal = [...oracleUnique.values()].reduce((a, b) => a + b, 0);

        expect(forward.form982?.canceledDebtCents).toBe(oracleTotal);
        expect(forward.form982?.canceledDebtCents).toBe(singleBatch.form982?.canceledDebtCents);
        expect(forward.form1099Cs?.length).toBe(oracleUnique.size);
        expect(reverse.form982).toEqual(forward.form982);
        expect(reverse.form1099Cs).toEqual(forward.form1099Cs);

        const firstBatch = forwardBatches[0];
        if (firstBatch) {
          const replayed = mergeDraftBatch(
            { taxInput: forward, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: firstBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(replayed.stats.recordsAdded).toBe(0);
          expect(replayed.taxInput.form982).toEqual(forward.form982);
        }
      }),
      { numRuns: 60 },
    );
  });

  it("sequential Form 1099-LTC merges match single-batch oracle, are commutative, and are idempotent on replay", () => {
    fc.assert(
      fc.property(fc.array(arb1099Ltc, { minLength: 1, maxLength: 6 }), (records) => {
        const singleBatch = batchFromRecords([], records);
        const forwardBatches = records.map((r) => batchFromRecords([], [r]));
        const forward = sequentialMerge(forwardBatches);
        const reverse = sequentialMerge([...forwardBatches].reverse());

        const oracleUnique = new Map<string, Native1099Ltc>();
        for (const r of records) {
          const k = JSON.stringify([
            r.payer.trim().toUpperCase(),
            (r.recipientName ?? "").trim().toUpperCase(),
            r.accountLast4 ?? null,
            r.corrected === true,
            r.box1GrossLtcBenefitsCents,
            r.box2AcceleratedDeathBenefitsCents,
            r.box3PerDiem,
            r.box3ReimbursedAmount,
            r.box4QualifiedContract,
            r.box5ChronicallyIll,
            r.box5TerminallyIll,
            (r.dateCertified ?? "").trim().toUpperCase(),
          ]);
          if (!oracleUnique.has(k)) oracleUnique.set(k, r);
        }
        const uniqueValues = [...oracleUnique.values()];
        const oracleGrossLtc = uniqueValues.reduce((a, r) => a + r.box1GrossLtcBenefitsCents, 0);
        const oracleQualifiedLtc = uniqueValues.reduce((a, r) => a + (r.box4QualifiedContract ? r.box1GrossLtcBenefitsCents : 0), 0);
        const oracleAdb = uniqueValues.reduce((a, r) => a + r.box2AcceleratedDeathBenefitsCents, 0);
        const oracleTotal = oracleGrossLtc + oracleAdb;

        expect(forward.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(oracleTotal);
        expect(forward.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(oracleGrossLtc);
        expect(forward.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(oracleQualifiedLtc);
        expect(forward.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(oracleAdb);
        expect(forward.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(
          singleBatch.acceleratedDeathBenefits?.grossBenefitsReceivedCents,
        );
        expect(forward.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(singleBatch.acceleratedDeathBenefits?.grossLtcPaymentsCents);
        expect(forward.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(
          singleBatch.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents,
        );
        expect(forward.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(
          singleBatch.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents,
        );
        expect(forward.form1099Ltcs?.length).toBe(oracleUnique.size);
        expect(reverse.acceleratedDeathBenefits).toEqual(forward.acceleratedDeathBenefits);
        expect(reverse.form1099Ltcs).toEqual(forward.form1099Ltcs);

        const firstBatch = forwardBatches[0];
        if (firstBatch) {
          const replayed = mergeDraftBatch(
            { taxInput: forward, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: firstBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(replayed.stats.recordsAdded).toBe(0);
          expect(replayed.taxInput.acceleratedDeathBenefits).toEqual(forward.acceleratedDeathBenefits);
        }
      }),
      { numRuns: 60 },
    );
  });

  it("reconciles cross-batch original and corrected Form 1099-C in both orders without double-counting", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("Alpha Bank", "Beta Credit", "Gamma Finance"),
        fc.option(fc.constantFrom("Alex Taxpayer", "Jordan Taxpayer"), { nil: undefined }),
        fc.option(fc.constantFrom("1111", "2222"), { nil: undefined }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 2_000_001, max: 5_000_000 }),
        (creditor, recipientName, accountLast4, originalCents, correctedCents) => {
          const original: Native1099C = {
            creditor,
            recipientName,
            accountLast4,
            box2AmountOfDebtDischargedCents: originalCents,
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box6IdentifiableEventCode: "G",
            box7FairMarketValueOfPropertyCents: 0,
          };
          const corrected: Native1099C = { ...original, corrected: true, box2AmountOfDebtDischargedCents: correctedCents };
          const origBatch = batchFromRecords([original], []);
          const corrBatch = batchFromRecords([corrected], []);

          const editedOrigDraft: TaxReturnInputDraft = {
            ...origBatch,
            form982: origBatch.form982
              ? { ...origBatch.form982, title11Bankruptcy: true, insolvency: false, liabilitiesBeforeDischargeCents: 750_000 }
              : undefined,
          };
          const origThenCorr = mergeDraftBatch(
            { taxInput: editedOrigDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: corrBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(origThenCorr.taxInput.form982?.canceledDebtCents).toBe(correctedCents);
          expect(origThenCorr.taxInput.form1099Cs).toHaveLength(1);
          expect(origThenCorr.taxInput.form1099Cs?.[0]?.corrected).toBe(true);
          expect(origThenCorr.taxInput.form982?.title11Bankruptcy).toBe(true);
          expect(origThenCorr.taxInput.form982?.insolvency).toBe(false);
          expect(origThenCorr.taxInput.form982?.liabilitiesBeforeDischargeCents).toBe(750_000);
          expect(origThenCorr.importWarnings.some((w) => w.message.includes("Superseded original Form 1099-C"))).toBe(true);

          const editedCorrDraft: TaxReturnInputDraft = {
            ...corrBatch,
            form982: corrBatch.form982
              ? { ...corrBatch.form982, title11Bankruptcy: true, insolvency: false, liabilitiesBeforeDischargeCents: 750_000 }
              : undefined,
          };
          const corrThenOrig = mergeDraftBatch(
            { taxInput: editedCorrDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: origBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(corrThenOrig.stats.recordsAdded).toBe(0);
          expect(corrThenOrig.taxInput.form982).toEqual(origThenCorr.taxInput.form982);
          expect(corrThenOrig.taxInput.form1099Cs).toEqual(origThenCorr.taxInput.form1099Cs);
          expect(corrThenOrig.importWarnings.some((w) => w.message.includes("Superseded original Form 1099-C"))).toBe(true);

          const replayedOrig = mergeDraftBatch(
            { taxInput: corrThenOrig.taxInput, audit: [], importWarnings: corrThenOrig.importWarnings, totalCostUsd: 0 },
            { taxInput: origBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(replayedOrig.stats.recordsAdded).toBe(0);
          expect(replayedOrig.stats.changed).toBe(false);
          expect(replayedOrig.taxInput.form982).toEqual(corrThenOrig.taxInput.form982);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("reconciles cross-batch original and corrected Form 1099-LTC in both orders without double-counting", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("Insurer A", "Insurer B", "Insurer C"),
        fc.option(fc.constantFrom("Alex Taxpayer", "Jordan Taxpayer"), { nil: undefined }),
        fc.option(fc.constantFrom("4444", "5555"), { nil: undefined }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 2_000_001, max: 5_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        (payer, recipientName, accountLast4, origLtcCents, corrLtcCents, adbCents) => {
          const original: Native1099Ltc = {
            payer,
            recipientName,
            accountLast4,
            box1GrossLtcBenefitsCents: origLtcCents,
            box2AcceleratedDeathBenefitsCents: adbCents,
            box3PerDiem: true,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          };
          const corrected: Native1099Ltc = { ...original, corrected: true, box1GrossLtcBenefitsCents: corrLtcCents };
          const origBatch = batchFromRecords([], [original]);
          const corrBatch = batchFromRecords([], [corrected]);

          const editedOrigDraft: TaxReturnInputDraft = {
            ...origBatch,
            acceleratedDeathBenefits: origBatch.acceleratedDeathBenefits
              ? { ...origBatch.acceleratedDeathBenefits, illnessStatus: "terminally_ill", isPerDiem: false, certifiedDays: 90 }
              : undefined,
          };
          const origThenCorr = mergeDraftBatch(
            { taxInput: editedOrigDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: corrBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(corrLtcCents);
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.qualifiedLtcPaymentsCents).toBe(corrLtcCents);
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.acceleratedDeathBenefitsCents).toBe(adbCents);
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(corrLtcCents + adbCents);
          expect(origThenCorr.taxInput.form1099Ltcs).toHaveLength(1);
          expect(origThenCorr.taxInput.form1099Ltcs?.[0]?.corrected).toBe(true);
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.illnessStatus).toBe("terminally_ill");
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.isPerDiem).toBe(false);
          expect(origThenCorr.taxInput.acceleratedDeathBenefits?.certifiedDays).toBe(90);
          expect(origThenCorr.importWarnings.some((w) => w.message.includes("Superseded original Form 1099-LTC"))).toBe(true);

          const editedCorrDraft: TaxReturnInputDraft = {
            ...corrBatch,
            acceleratedDeathBenefits: corrBatch.acceleratedDeathBenefits
              ? { ...corrBatch.acceleratedDeathBenefits, illnessStatus: "terminally_ill", isPerDiem: false, certifiedDays: 90 }
              : undefined,
          };
          const corrThenOrig = mergeDraftBatch(
            { taxInput: editedCorrDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
            { taxInput: origBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(corrThenOrig.stats.recordsAdded).toBe(0);
          expect(corrThenOrig.taxInput.acceleratedDeathBenefits).toEqual(origThenCorr.taxInput.acceleratedDeathBenefits);
          expect(corrThenOrig.taxInput.form1099Ltcs).toEqual(origThenCorr.taxInput.form1099Ltcs);
          expect(corrThenOrig.importWarnings.some((w) => w.message.includes("Superseded original Form 1099-LTC"))).toBe(true);

          const replayedOrig = mergeDraftBatch(
            { taxInput: corrThenOrig.taxInput, audit: [], importWarnings: corrThenOrig.importWarnings, totalCostUsd: 0 },
            { taxInput: origBatch, audit: [], importWarnings: [], totalCostUsd: 0 },
          );
          expect(replayedOrig.stats.recordsAdded).toBe(0);
          expect(replayedOrig.stats.changed).toBe(false);
          expect(replayedOrig.taxInput.acceleratedDeathBenefits).toEqual(corrThenOrig.taxInput.acceleratedDeathBenefits);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("keeps ambiguous multi-original Form 1099-C and 1099-LTC statements and emits ambiguity warnings", () => {
    const cOrig1: Native1099C = {
      creditor: "Alpha Bank",
      documentIndex: 1,
      pageIndex: 0,
      box2AmountOfDebtDischargedCents: 1_000_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    };
    const cOrig2: Native1099C = {
      creditor: "Alpha Bank",
      documentIndex: 1,
      pageIndex: 0,
      box2AmountOfDebtDischargedCents: 1_500_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    };
    const cCorr: Native1099C = {
      creditor: "Alpha Bank",
      corrected: true,
      documentIndex: 1,
      pageIndex: 0,
      box2AmountOfDebtDischargedCents: 1_200_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    };
    const cAfterOrigs = sequentialMerge([batchFromRecords([cOrig1], []), batchFromRecords([cOrig2], [])]);
    const cMerged = mergeDraftBatch(
      { taxInput: cAfterOrigs, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchFromRecords([cCorr], []), audit: [], importWarnings: [], totalCostUsd: 0 },
    );
    expect(cMerged.taxInput.form1099Cs).toHaveLength(3);
    expect(cMerged.taxInput.form982?.canceledDebtCents).toBe(3_700_000);
    expect(cMerged.importWarnings.some((w) => w.message.includes("Multiple original Form 1099-C statements"))).toBe(true);

    const ltcOrig1: Native1099Ltc = {
      payer: "Insurer A",
      documentIndex: 1,
      pageIndex: 0,
      box1GrossLtcBenefitsCents: 800_000,
      box2AcceleratedDeathBenefitsCents: 0,
      box3PerDiem: true,
      box3ReimbursedAmount: false,
      box4QualifiedContract: true,
      box5ChronicallyIll: true,
      box5TerminallyIll: false,
    };
    const ltcOrig2: Native1099Ltc = { ...ltcOrig1, box1GrossLtcBenefitsCents: 900_000 };
    const ltcCorr: Native1099Ltc = { ...ltcOrig1, corrected: true, box1GrossLtcBenefitsCents: 1_100_000 };
    const ltcAfterOrigs = sequentialMerge([batchFromRecords([], [ltcOrig1]), batchFromRecords([], [ltcOrig2])]);
    const ltcMerged = mergeDraftBatch(
      { taxInput: ltcAfterOrigs, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchFromRecords([], [ltcCorr]), audit: [], importWarnings: [], totalCostUsd: 0 },
    );
    expect(ltcMerged.taxInput.form1099Ltcs).toHaveLength(3);
    expect(ltcMerged.taxInput.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(2_800_000);
    expect(ltcMerged.importWarnings.some((w) => w.message.includes("Multiple original Form 1099-LTC statements"))).toBe(true);
  });

  it("scopes metadata-free Form 1099-C and 1099-LTC deduplication by documentIndex and warns on drops", () => {
    const bare1099C = (documentIndex: number, pageIndex: number): Native1099C => ({
      creditor: "No Metadata Bank",
      documentIndex,
      pageIndex,
      box2AmountOfDebtDischargedCents: 500_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    });
    const bare1099Ltc = (documentIndex: number, pageIndex: number): Native1099Ltc => ({
      payer: "No Metadata Insurer",
      documentIndex,
      pageIndex,
      box1GrossLtcBenefitsCents: 600_000,
      box2AcceleratedDeathBenefitsCents: 0,
      box3PerDiem: true,
      box3ReimbursedAmount: false,
      box4QualifiedContract: true,
      box5ChronicallyIll: true,
      box5TerminallyIll: false,
    });

    const crossPdf = dedupeSpecialForms([
      { form1099Cs: [bare1099C(1, 0)], form1099Ltcs: [bare1099Ltc(1, 0)] },
      { form1099Cs: [bare1099C(2, 0)], form1099Ltcs: [bare1099Ltc(2, 0)] },
    ]);
    expect(crossPdf.form1099Cs).toHaveLength(2);
    expect(crossPdf.form1099Ltcs).toHaveLength(2);
    expect(crossPdf.duplicatesDropped).toBe(0);
    expect(crossPdf.warnings).toEqual([]);

    const samePdf = dedupeSpecialForms([
      { form1099Cs: [bare1099C(1, 0)], form1099Ltcs: [bare1099Ltc(1, 0)] },
      { form1099Cs: [bare1099C(1, 1)], form1099Ltcs: [bare1099Ltc(1, 1)] },
    ]);
    expect(samePdf.form1099Cs).toHaveLength(1);
    expect(samePdf.form1099Ltcs).toHaveLength(1);
    expect(samePdf.duplicatesDropped).toBe(2);
    expect(samePdf.warnings.some((w) => w.message.includes("Dropped 1 duplicate Form 1099-C"))).toBe(true);
    expect(samePdf.warnings.some((w) => w.message.includes("Dropped 1 duplicate Form 1099-LTC"))).toBe(true);
  });

  it("emits duplicate skip warnings when Form 1099-C or 1099-LTC records are skipped with added === 0 and added > 0", () => {
    const recC1: Native1099C = {
      creditor: "Alpha Bank",
      box2AmountOfDebtDischargedCents: 500_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    };
    const recC2: Native1099C = {
      creditor: "Beta Bank",
      box2AmountOfDebtDischargedCents: 700_000,
      box3InterestIncludedCents: 0,
      box5PersonallyLiable: true,
      box7FairMarketValueOfPropertyCents: 0,
    };
    const recLtc1: Native1099Ltc = {
      payer: "Insurer A",
      box1GrossLtcBenefitsCents: 400_000,
      box2AcceleratedDeathBenefitsCents: 0,
      box3PerDiem: true,
      box3ReimbursedAmount: false,
      box4QualifiedContract: true,
      box5ChronicallyIll: true,
      box5TerminallyIll: false,
    };
    const recLtc2: Native1099Ltc = {
      payer: "Insurer B",
      box1GrossLtcBenefitsCents: 800_000,
      box2AcceleratedDeathBenefitsCents: 0,
      box3PerDiem: true,
      box3ReimbursedAmount: false,
      box4QualifiedContract: true,
      box5ChronicallyIll: true,
      box5TerminallyIll: false,
    };

    const baseDraft = batchFromRecords([recC1], [recLtc1]);
    const exactDup = mergeDraftBatch(
      { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchFromRecords([recC1], [recLtc1]), audit: [], importWarnings: [], totalCostUsd: 0 },
    );
    expect(exactDup.stats.recordsAdded).toBe(0);
    expect(exactDup.stats.duplicatesSkipped).toBe(2);
    expect(exactDup.importWarnings.some((w) => w.message.includes("Skipped 1 duplicate Form 1099-C"))).toBe(true);
    expect(exactDup.importWarnings.some((w) => w.message.includes("Skipped 1 duplicate Form 1099-LTC"))).toBe(true);

    const partialDup = mergeDraftBatch(
      { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: batchFromRecords([recC1, recC2], [recLtc1, recLtc2]), audit: [], importWarnings: [], totalCostUsd: 0 },
    );
    expect(partialDup.stats.recordsAdded).toBe(2);
    expect(partialDup.stats.duplicatesSkipped).toBe(2);
    expect(partialDup.taxInput.form982?.canceledDebtCents).toBe(1_200_000);
    expect(partialDup.taxInput.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(1_200_000);
    expect(partialDup.importWarnings.some((w) => w.message.includes("Skipped 1 duplicate Form 1099-C"))).toBe(true);
    expect(partialDup.importWarnings.some((w) => w.message.includes("Skipped 1 duplicate Form 1099-LTC"))).toBe(true);
  });

  it("keeps distinct metadata-free forms from separate documents when merging a batch into a draft, without re-adding them on replay", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 5_000_000 }), fc.integer({ min: 2, max: 4 }), (cents, documents) => {
        const documentIndexes = Array.from({ length: documents }, (_, index) => index + 1);
        const batch = batchFromRecords(
          documentIndexes.map((documentIndex) => ({
            creditor: "Alpha Bank",
            documentIndex,
            pageIndex: 0,
            box2AmountOfDebtDischargedCents: cents,
            box3InterestIncludedCents: 0,
            box5PersonallyLiable: true,
            box7FairMarketValueOfPropertyCents: 0,
          })),
          documentIndexes.map((documentIndex) => ({
            payer: "Insurer A",
            documentIndex,
            pageIndex: 0,
            box1GrossLtcBenefitsCents: cents,
            box2AcceleratedDeathBenefitsCents: 0,
            box3PerDiem: true,
            box3ReimbursedAmount: false,
            box4QualifiedContract: true,
            box5ChronicallyIll: true,
            box5TerminallyIll: false,
          })),
        );
        const first = mergeDraftBatch(
          { taxInput: { taxYear: batch.taxYear }, audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: batch, audit: [], importWarnings: [], totalCostUsd: 0 },
        );
        expect(first.taxInput.form982?.canceledDebtCents).toBe(cents * documents);
        expect(first.taxInput.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(cents * documents);

        const replayed = mergeDraftBatch(
          { taxInput: first.taxInput, audit: [], importWarnings: first.importWarnings, totalCostUsd: 0 },
          { taxInput: batch, audit: [], importWarnings: [], totalCostUsd: 0 },
        );
        expect(replayed.stats.recordsAdded).toBe(0);
        expect(replayed.taxInput.form982?.canceledDebtCents).toBe(cents * documents);
        expect(replayed.taxInput.acceleratedDeathBenefits?.grossLtcPaymentsCents).toBe(cents * documents);
      }),
      { numRuns: 30 },
    );
  });
});
