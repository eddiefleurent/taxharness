import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { createNativeRecordSinks, pushNativeRecords } from "../../src/pipeline/ingest-records.js";
import { nativeDuplicateLotWarning } from "../../src/pipeline/ingest-warnings.js";
import { assembleEducationHealth, type NativeEducationHealth } from "../../src/pipeline/native-pdf/native-education-health.js";
import type { PageWorkItem } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { reconcileNativePdfDocuments } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import {
  assemblePostExtractionRecords,
  createNativeAssemblyMeta,
  registerEducationHealthMeta,
  registerNativeBatchMeta,
} from "../../src/pipeline/post-extract-assembly.js";
import type { PageStageResult } from "../../src/pipeline/types.js";
import { type CapitalLot, type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type WireRow = Record<string, unknown>;
type PageSpec = { documentIndex: number; pageIndex: number; wire: WireRow; pageIdentity?: string };

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

function runNativePipeline(pages: readonly PageSpec[], filingStatus: FilingStatus = "single") {
  const work: PageWorkItem[] = [];
  const results: PageStageResult[] = [];
  for (const spec of pages) {
    const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...spec.wire });
    work.push({
      filename: `doc-${spec.documentIndex}.pdf`,
      documentIndex: spec.documentIndex,
      pageIndex: spec.pageIndex,
      page: "",
      isPdf: true,
    });
    results.push({
      audit: {
        filename: `doc-${spec.documentIndex}.pdf`,
        pageIndex: spec.pageIndex,
        outcome: "nothing_to_import",
        triage: { formType: "tax_data", formTypeConfidence: 1, route: "extract", model: "deterministic", costUsd: 0 },
        skippedAsNoise: false,
        modelUsed: "deterministic",
        escalated: false,
        recordsExtracted: 0,
        totalCostUsd: 0,
      },
      importWarnings: [],
      unsupportedForms: [],
      records: null,
      nativePage: normalizePageToCents(parsed).page,
      pageIdentity: spec.pageIdentity ?? `native-pdf:${spec.documentIndex}:${spec.pageIndex}`,
      pagesNeedingReview: 0,
    });
  }

  reconcileNativePdfDocuments(work, results, undefined, filingStatus, 2025);

  const sinks = createNativeRecordSinks();
  const meta = createNativeAssemblyMeta();
  const extractedLots: CapitalLot[] = [];
  const educationHealthPages: NativeEducationHealth[] = [];
  const seenLotIdentities = new Set<string>();
  const documentLotOccurrences = new Map<string, number>();
  let currentDoc = -1;
  let duplicateLotsDropped = 0;
  const duplicateLotWarnings: Array<{ filename: string; message: string }> = [];

  for (const [index, item] of work.entries()) {
    const result = results[index];
    if (!result) continue;
    if (item.documentIndex !== currentDoc) {
      currentDoc = item.documentIndex;
      documentLotOccurrences.clear();
    }
    if (result.educationHealth) {
      registerEducationHealthMeta(meta, result.educationHealth, { documentIndex: item.documentIndex, pageIndex: item.pageIndex });
      educationHealthPages.push(result.educationHealth);
    }
    for (const batch of result.nativeRecords ?? []) {
      const isCrypto = batch.kind === "crypto";
      const isLot = batch.kind === "1099_b" || isCrypto;
      const occurrences = isLot ? documentLotOccurrences : new Map<string, number>();
      registerNativeBatchMeta(meta, batch, {
        documentIndex: item.documentIndex,
        pageIndex: item.pageIndex,
        pageIdentity: isLot ? result.pageIdentity : "native-pdf",
        scheduleCOwner: "primary",
        trackNativeSource: true,
        occurrences,
        isPdf: true,
        isNative: true,
      });
      if (isLot) {
        let batchDuplicateLots = 0;
        for (const lot of batch.records) {
          const identity = meta.identities.get(lot);
          if (identity !== undefined) {
            if (seenLotIdentities.has(identity)) {
              duplicateLotsDropped++;
              batchDuplicateLots++;
              continue;
            }
            seenLotIdentities.add(identity);
          }
          extractedLots.push(lot);
        }
        if (batchDuplicateLots > 0) {
          duplicateLotWarnings.push(
            nativeDuplicateLotWarning(item.documentIndex, item.pageIndex, isCrypto ? "crypto" : "1099_b", batchDuplicateLots),
          );
        }
      } else {
        pushNativeRecords(batch, sinks);
      }
    }
  }

  const assembled = assemblePostExtractionRecords({
    sinks,
    capitalLots: extractedLots,
    educationHealth: educationHealthPages,
    scheduleCOwner: "primary",
    meta,
  });
  const educationHealth = assembleEducationHealth(
    [{ form1098Ts: assembled.reconciled.form1098Ts, form1095As: assembled.reconciled.form1095As }],
    filingStatus,
  );
  const warnings = [
    ...results.flatMap((r) => r.importWarnings),
    ...duplicateLotWarnings,
    ...assembled.duplicateWarnings,
    ...assembled.lifecycleWarnings,
    ...assembled.incompleteEquityWarnings,
    ...educationHealth.warnings,
  ];
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [
      { id: "base-w2", owner: "primary", employer: "Base Corp", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 },
      ...assembled.reconciled.w2s,
    ],
    form1099Ints: assembled.reconciled.form1099Ints,
    form1099Divs: assembled.reconciled.form1099Divs,
    form1099Rs: assembled.reconciled.form1099Rs,
    form1099Necs: assembled.reconciled.form1099Necs,
    form1099Miscs: assembled.reconciled.form1099Miscs,
    form1099Gs: assembled.reconciled.form1099Gs,
    form1099Ks: assembled.reconciled.form1099Ks,
    formW2Gs: assembled.reconciled.formW2Gs,
    form1098Es: assembled.reconciled.form1098Es,
    form1099SAs: assembled.reconciled.form1099SAs,
    ssa1099s: assembled.reconciled.ssa1099s,
    capitalLots: assembled.reconciled.capitalLots,
    ...(educationHealth.form8863 ? { form8863: educationHealth.form8863 } : {}),
    ...(educationHealth.form8962 ? { form8962: educationHealth.form8962 } : {}),
  };
  const taxInput = TaxReturnInputSchema.parse(draft);
  const calc = calculateReturn(taxInput);
  return {
    assembled,
    reconciled: assembled.reconciled,
    educationHealth,
    warnings,
    duplicatesDropped:
      assembled.deduped.duplicatesDropped +
      assembled.educationHealthDuplicatesDropped +
      educationHealth.duplicatesDropped +
      duplicateLotsDropped,
    taxInput,
    calc,
  };
}

const saleLotWire = (source: "1099-b" | "crypto", proceedsCents: number, basisCents: number, extra: WireRow = {}): WireRow => ({
  payerOrEmployerName: source === "crypto" ? "Coinbase" : "Fidelity Brokerage",
  description: source === "crypto" ? "BTC" : "AAPL",
  dateAcquired: "2024-01-10",
  dateSold: "2025-06-15",
  term: "long",
  covered: true,
  source,
  form8949Box: source === "crypto" ? "J" : "D",
  proceeds: dollars(proceedsCents),
  basis: dollars(basisCents),
  ...extra,
});

const form1095AWire = (premiumCents: number, slcspCents: number, aptcCents: number, extra: WireRow = {}): WireRow => ({
  marketplaceIdentifier: "CA",
  policyNumber: "POL-100",
  recipientName: "Jane Doe",
  months: [{ month: 1, enrollmentPremium: dollars(premiumCents), slcsp: dollars(slcspCents), aptc: dollars(aptcCents) }],
  ...extra,
});

const form1098TWire = (box1Cents: number, box5Cents: number, extra: WireRow = {}): WireRow => ({
  payerOrEmployerName: "State University",
  recipientName: "Alex Student",
  box1PaymentsReceived: dollars(box1Cents),
  box5ScholarshipsGrants: dollars(box5Cents),
  box8AtLeastHalfTime: true,
  box9GraduateStudent: false,
  ...extra,
});

describe("Unified native PDF lifecycle for lots and credits", () => {
  it("supersedes single-page and multi-page native PDF Form 1099-B statements without double-counting proceeds", () => {
    runProperty({
      name: "1099-B single and multi-page supersession",
      runs: 25,
      baseSeed: 0x1099_b001,
      generate: (rng) => ({
        origP1: rng.cents(100, 10_000),
        origP2: rng.cents(100, 10_000),
        corrP1: rng.cents(100, 10_000),
        corrP2: rng.cents(100, 10_000),
        withAccount: rng.bool(),
      }),
      check: ({ origP1, origP2, corrP1, corrP2, withAccount }) => {
        const accountExtra = withAccount ? { accountLast4: "4321" } : {};
        const single = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", origP1, 5_000, accountExtra)] } },
          {
            documentIndex: 1,
            pageIndex: 0,
            wire: { capitalLots: [saleLotWire("1099-b", corrP1, 5_000, { ...accountExtra, corrected: true })] },
          },
        ]);
        expect(single.reconciled.capitalLots).toHaveLength(1);
        expect(single.reconciled.capitalLots[0]?.proceedsCents).toBe(corrP1);
        expect(single.reconciled.supersededCount).toBe(1);
        expect(single.warnings.some((w) => w.message.includes("Superseded original Form 1099-B"))).toBe(true);

        const multi = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", origP1, 4_000, accountExtra)] } },
          { documentIndex: 0, pageIndex: 1, wire: { capitalLots: [saleLotWire("1099-b", origP2, 4_000, accountExtra)] } },
          {
            documentIndex: 1,
            pageIndex: 0,
            wire: { capitalLots: [saleLotWire("1099-b", corrP1, 4_000, { ...accountExtra, corrected: true })] },
          },
          {
            documentIndex: 1,
            pageIndex: 1,
            wire: { capitalLots: [saleLotWire("1099-b", corrP2, 4_000, { ...accountExtra, corrected: true })] },
          },
        ]);
        expect(multi.reconciled.capitalLots).toHaveLength(2);
        expect(multi.reconciled.capitalLots.reduce((sum, lot) => sum + lot.proceedsCents, 0)).toBe(corrP1 + corrP2);
        expect(multi.reconciled.supersededCount).toBe(2);
        expect(multi.warnings.some((w) => w.message.includes("Superseded original Form 1099-B"))).toBe(true);
      },
    });
  });

  it("supersedes native PDF Form 1099-B summary-only statements and Form 1099-DA crypto statements", () => {
    const summaryOnly = runNativePipeline([
      {
        documentIndex: 0,
        pageIndex: 0,
        wire: {
          form1099BSummaries: [
            {
              payerOrEmployerName: "Vanguard Brokerage",
              accountLast4: "8888",
              term: "long",
              covered: true,
              form8949Box: "D",
              proceeds: "1000.00",
              basis: "600.00",
            },
          ],
        },
      },
      {
        documentIndex: 1,
        pageIndex: 0,
        wire: {
          form1099BSummaries: [
            {
              payerOrEmployerName: "Vanguard Brokerage",
              accountLast4: "8888",
              corrected: true,
              term: "long",
              covered: true,
              form8949Box: "D",
              proceeds: "1250.00",
              basis: "600.00",
            },
          ],
        },
      },
    ]);
    expect(summaryOnly.reconciled.capitalLots).toHaveLength(1);
    expect(summaryOnly.reconciled.capitalLots[0]?.proceedsCents).toBe(125_000);
    expect(summaryOnly.reconciled.supersededCount).toBe(1);
    expect(summaryOnly.warnings.some((w) => w.message.includes("Superseded original Form 1099-B"))).toBe(true);

    const crypto = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("crypto", 300_000, 200_000, { accountLast4: "9001" })] } },
      {
        documentIndex: 1,
        pageIndex: 0,
        wire: { capitalLots: [saleLotWire("crypto", 350_000, 200_000, { accountLast4: "9001", corrected: true })] },
      },
    ]);
    expect(crypto.reconciled.capitalLots).toHaveLength(1);
    expect(crypto.reconciled.capitalLots[0]?.source).toBe("crypto");
    expect(crypto.reconciled.capitalLots[0]?.proceedsCents).toBe(350_000);
    expect(crypto.reconciled.supersededCount).toBe(1);
    expect(crypto.warnings.some((w) => w.message.includes("Superseded original Form 1099-DA"))).toBe(true);
  });

  it("supersedes corrected Form 1095-A policies and preserves distinct policies without false supersession", () => {
    runProperty({
      name: "Form 1095-A lifecycle reconciliation",
      runs: 25,
      baseSeed: 0x1095_a001,
      generate: (rng) => ({
        origPrem: rng.cents(200, 1_500),
        corrPrem: rng.cents(200, 1_500),
        otherPrem: rng.cents(200, 1_500),
        slcsp: rng.cents(300, 1_500),
        aptc: rng.cents(50, 500),
      }),
      check: ({ origPrem, corrPrem, otherPrem, slcsp, aptc }) => {
        const replaced = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { form1095As: [form1095AWire(origPrem, slcsp, aptc)] } },
          { documentIndex: 1, pageIndex: 0, wire: { form1095As: [form1095AWire(corrPrem, slcsp, aptc, { corrected: true })] } },
        ]);
        expect(replaced.reconciled.form1095As).toHaveLength(1);
        expect(replaced.reconciled.supersededCount).toBe(1);
        expect(replaced.taxInput.form8962?.months?.[0]?.enrollmentPremiumsCents).toBe(corrPrem);
        expect(replaced.warnings.some((w) => w.message.includes("Superseded original Form 1095-A"))).toBe(true);

        const distinct = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { form1095As: [form1095AWire(origPrem, slcsp, aptc, { policyNumber: "POL-100" })] } },
          { documentIndex: 1, pageIndex: 0, wire: { form1095As: [form1095AWire(otherPrem, slcsp, aptc, { policyNumber: "POL-200" })] } },
        ]);
        expect(distinct.reconciled.form1095As).toHaveLength(2);
        expect(distinct.reconciled.supersededCount).toBe(0);
        expect(distinct.taxInput.form8962?.months?.[0]?.enrollmentPremiumsCents).toBe(origPrem + otherPrem);
      },
    });
  });

  it("supersedes corrected Form 1098-T records and preserves distinct students without false supersession", () => {
    runProperty({
      name: "Form 1098-T lifecycle reconciliation",
      runs: 25,
      baseSeed: 0x1098_0001,
      generate: (rng) => ({ origBox1: rng.cents(2_000, 8_000), corrBox1: rng.cents(2_000, 8_000), box5: rng.cents(0, 1_500) }),
      check: ({ origBox1, corrBox1, box5 }) => {
        const replaced = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { form1098Ts: [form1098TWire(origBox1, box5)] } },
          { documentIndex: 1, pageIndex: 0, wire: { form1098Ts: [form1098TWire(corrBox1, box5, { corrected: true })] } },
        ]);
        expect(replaced.reconciled.form1098Ts).toHaveLength(1);
        expect(replaced.reconciled.supersededCount).toBe(1);
        expect(replaced.taxInput.form8863?.students).toHaveLength(1);
        expect(replaced.taxInput.form8863?.students[0]?.qualifiedExpensesCents).toBe(Math.max(0, corrBox1 - box5));
        expect(replaced.warnings.some((w) => w.message.includes("Superseded original Form 1098-T"))).toBe(true);

        const twoStudents = runNativePipeline([
          { documentIndex: 0, pageIndex: 0, wire: { form1098Ts: [form1098TWire(origBox1, box5, { recipientName: "Alex Student" })] } },
          { documentIndex: 1, pageIndex: 0, wire: { form1098Ts: [form1098TWire(corrBox1, box5, { recipientName: "Sam Student" })] } },
        ]);
        expect(twoStudents.reconciled.form1098Ts).toHaveLength(2);
        expect(twoStudents.reconciled.supersededCount).toBe(0);
        expect(twoStudents.taxInput.form8863?.students).toHaveLength(2);
      },
    });
  });

  it("keeps ambiguous statements with an explicit warning and never silently deletes multiple originals", () => {
    const ambiguousLots = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 100_000, 50_000)] } },
      { documentIndex: 1, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 120_000, 60_000)] } },
      { documentIndex: 2, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 130_000, 60_000, { corrected: true })] } },
    ]);
    expect(ambiguousLots.reconciled.capitalLots).toHaveLength(3);
    expect(ambiguousLots.reconciled.supersededCount).toBe(0);
    expect(ambiguousLots.warnings.some((w) => w.message.includes("Multiple original Form 1099-B"))).toBe(true);

    const sameDocTwoAccounts = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 100_000, 50_000, { accountLast4: "1111" })] } },
      { documentIndex: 0, pageIndex: 1, wire: { capitalLots: [saleLotWire("1099-b", 120_000, 60_000, { accountLast4: "2222" })] } },
      { documentIndex: 1, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 130_000, 60_000, { corrected: true })] } },
    ]);
    expect(sameDocTwoAccounts.reconciled.capitalLots).toHaveLength(3);
    expect(sameDocTwoAccounts.reconciled.supersededCount).toBe(0);
    expect(sameDocTwoAccounts.warnings.some((w) => w.message.includes("Multiple original Form 1099-B"))).toBe(true);

    const ambiguous1098T = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { form1098Ts: [form1098TWire(500_000, 100_000, { recipientName: undefined })] } },
      { documentIndex: 1, pageIndex: 0, wire: { form1098Ts: [form1098TWire(600_000, 100_000, { recipientName: undefined })] } },
      {
        documentIndex: 2,
        pageIndex: 0,
        wire: { form1098Ts: [form1098TWire(650_000, 100_000, { recipientName: undefined, corrected: true })] },
      },
    ]);
    expect(ambiguous1098T.reconciled.form1098Ts).toHaveLength(3);
    expect(ambiguous1098T.reconciled.supersededCount).toBe(0);
    expect(ambiguous1098T.warnings.some((w) => w.message.includes("Multiple original Form 1098-T"))).toBe(true);
  });

  it("emits unmatched-correction warnings when no original statement exists and keeps the corrected record", () => {
    const unmatched = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 100_000, 50_000, { corrected: true })] } },
      { documentIndex: 1, pageIndex: 0, wire: { capitalLots: [saleLotWire("crypto", 200_000, 100_000, { corrected: true })] } },
      { documentIndex: 2, pageIndex: 0, wire: { form1095As: [form1095AWire(50_000, 60_000, 20_000, { corrected: true })] } },
      { documentIndex: 3, pageIndex: 0, wire: { form1098Ts: [form1098TWire(500_000, 100_000, { corrected: true })] } },
    ]);
    expect(unmatched.reconciled.capitalLots).toHaveLength(2);
    expect(unmatched.reconciled.form1095As).toHaveLength(1);
    expect(unmatched.reconciled.form1098Ts).toHaveLength(1);
    expect(unmatched.reconciled.supersededCount).toBe(0);
    for (const label of ["Form 1099-B", "Form 1099-DA", "Form 1095-A", "Form 1098-T"]) {
      expect(
        unmatched.warnings.some((w) => w.message.includes(`Corrected ${label}`) && w.message.includes("does not match any original")),
      ).toBe(true);
    }
  });

  it("matches native PDF records by recipientName when account numbers are absent, excludes voided rows, and preserves exact duplicate counts", () => {
    const recipientScoped = runNativePipeline([
      {
        documentIndex: 0,
        pageIndex: 0,
        wire: { form1099Ints: [{ payerOrEmployerName: "Acme Bank", recipientName: "Jane Doe", box1Interest: "100.00" }] },
      },
      {
        documentIndex: 1,
        pageIndex: 0,
        wire: { form1099Ints: [{ payerOrEmployerName: "Acme Bank", recipientName: "John Doe", box1Interest: "200.00" }] },
      },
      {
        documentIndex: 2,
        pageIndex: 0,
        wire: {
          form1099Ints: [{ payerOrEmployerName: "Acme Bank", recipientName: "  JANE   DOE ", corrected: true, box1Interest: "150.00" }],
        },
      },
    ]);
    expect(recipientScoped.reconciled.form1099Ints.map((r) => r.box1InterestCents).sort((a, b) => a - b)).toEqual([15_000, 20_000]);
    expect(recipientScoped.reconciled.supersededCount).toBe(1);

    const dupAndVoided = runNativePipeline([
      { documentIndex: 0, pageIndex: 0, wire: { form1095As: [form1095AWire(50_000, 60_000, 20_000)] } },
      { documentIndex: 1, pageIndex: 0, wire: { form1095As: [form1095AWire(50_000, 60_000, 20_000)] } },
      { documentIndex: 2, pageIndex: 0, wire: { form1095As: [form1095AWire(90_000, 90_000, 30_000, { voided: true })] } },
      { documentIndex: 3, pageIndex: 0, wire: { form1098Ts: [form1098TWire(500_000, 100_000, { voided: true })] } },
      { documentIndex: 4, pageIndex: 0, wire: { capitalLots: [saleLotWire("1099-b", 100_000, 50_000, { voided: true })] } },
    ]);
    expect(dupAndVoided.reconciled.form1095As).toHaveLength(1);
    expect(dupAndVoided.reconciled.form1098Ts).toHaveLength(0);
    expect(dupAndVoided.reconciled.capitalLots).toHaveLength(0);
    expect(dupAndVoided.duplicatesDropped).toBe(1);
  });

  it("reconciles Form 1095-A without marketplaceIdentifier and preserves MFJ spouse vs primary capital lots by ownerHint", () => {
    runProperty({
      name: "1095-A without marketplaceIdentifier and MFJ ownerHint scoping",
      runs: 20,
      baseSeed: 0x1095_b002,
      generate: (rng) => ({
        origPrem: rng.cents(200, 1_500),
        corrPrem: rng.cents(200, 1_500),
        primaryOrig: rng.cents(100, 10_000),
        spouseOrig: rng.cents(100, 10_000),
        primaryCorr: rng.cents(100, 10_000),
      }),
      check: ({ origPrem, corrPrem, primaryOrig, spouseOrig, primaryCorr }) => {
        const noMarketplace = runNativePipeline([
          {
            documentIndex: 0,
            pageIndex: 0,
            wire: { form1095As: [form1095AWire(origPrem, 80_000, 20_000, { marketplaceIdentifier: undefined, policyNumber: "POL-777" })] },
          },
          {
            documentIndex: 1,
            pageIndex: 0,
            wire: {
              form1095As: [
                form1095AWire(corrPrem, 80_000, 20_000, { marketplaceIdentifier: undefined, policyNumber: "POL-777", corrected: true }),
              ],
            },
          },
        ]);
        expect(noMarketplace.reconciled.form1095As).toHaveLength(1);
        expect(noMarketplace.reconciled.supersededCount).toBe(1);
        expect(noMarketplace.taxInput.form8962?.months?.[0]?.enrollmentPremiumsCents).toBe(corrPrem);

        const mfjSameDoc = runNativePipeline(
          [
            {
              documentIndex: 0,
              pageIndex: 0,
              wire: { capitalLots: [saleLotWire("1099-b", primaryOrig, 5_000, { ownerHint: "primary" })] },
            },
            { documentIndex: 0, pageIndex: 1, wire: { capitalLots: [saleLotWire("1099-b", spouseOrig, 5_000, { ownerHint: "spouse" })] } },
            {
              documentIndex: 1,
              pageIndex: 0,
              wire: { capitalLots: [saleLotWire("1099-b", primaryCorr, 5_000, { ownerHint: "primary", corrected: true })] },
            },
          ],
          "mfj",
        );
        expect(mfjSameDoc.reconciled.capitalLots).toHaveLength(2);
        expect(mfjSameDoc.reconciled.supersededCount).toBe(1);
        expect(mfjSameDoc.reconciled.capitalLots.reduce((sum, lot) => sum + lot.proceedsCents, 0)).toBe(primaryCorr + spouseOrig);

        const crossOwner = runNativePipeline(
          [
            {
              documentIndex: 0,
              pageIndex: 0,
              wire: { capitalLots: [saleLotWire("1099-b", primaryOrig, 5_000, { ownerHint: "primary" })] },
            },
            {
              documentIndex: 1,
              pageIndex: 0,
              wire: { capitalLots: [saleLotWire("1099-b", spouseOrig, 5_000, { ownerHint: "spouse", corrected: true })] },
            },
          ],
          "mfj",
        );
        expect(crossOwner.reconciled.capitalLots).toHaveLength(2);
        expect(crossOwner.reconciled.supersededCount).toBe(0);
        expect(crossOwner.warnings.some((w) => w.message.includes("does not match any original"))).toBe(true);
      },
    });
  });

  it("preserves corrected, ownerHint, and recipientName on aggregate Form 1099-B summary children for lifecycle supersession", () => {
    runProperty({
      name: "1099-B aggregate summary facet propagation and supersession",
      runs: 15,
      baseSeed: 0x1099_b002,
      generate: (rng) => ({
        origShort: rng.cents(5_000, 20_000),
        origLong: rng.cents(5_000, 20_000),
        corrShort: rng.cents(5_000, 20_000),
        corrLong: rng.cents(5_000, 20_000),
      }),
      check: ({ origShort, origLong, corrShort, corrLong }) => {
        const basis = 400_000;
        const broker = "Fidelity Brokerage";
        const boxRow = (term: "short" | "long", form8949Box: "A" | "D", p: number) => ({
          payerOrEmployerName: broker,
          term,
          covered: true,
          form8949Box,
          proceeds: dollars(p),
          basis: dollars(basis),
        });
        const parentRow = (p: number, corrected?: boolean) => ({
          payerOrEmployerName: broker,
          accountLast4: "4321",
          term: "unknown",
          ...(corrected ? { corrected: true } : {}),
          ownerHint: "spouse",
          recipientName: "Sam Spouse",
          proceeds: dollars(p),
          basis: dollars(basis * 2),
        });
        const docPages = (documentIndex: number, s: number, l: number, corrected?: boolean): PageSpec[] => [
          { documentIndex, pageIndex: 0, wire: { form1099BSummaries: [parentRow(s + l, corrected)] } },
          { documentIndex, pageIndex: 1, wire: { form1099BSummaries: [boxRow("short", "A", s), boxRow("long", "D", l)] } },
        ];
        const res = runNativePipeline([...docPages(0, origShort, origLong), ...docPages(1, corrShort, corrLong, true)], "mfj");
        const oracleLots = [
          saleLotWire("1099-b", corrShort, basis, { term: "short", form8949Box: "A", ownerHint: "spouse" }),
          saleLotWire("1099-b", corrLong, basis, { ownerHint: "spouse" }),
        ];
        const oracle = runNativePipeline([{ documentIndex: 0, pageIndex: 0, wire: { capitalLots: oracleLots } }], "mfj");
        expect(res.reconciled.capitalLots).toHaveLength(2);
        expect(res.reconciled.supersededCount).toBe(2);
        expect(res.reconciled.capitalLots.every((lot) => lot.owner === "spouse" && lot.accountId === "****4321")).toBe(true);
        expect(res.warnings.some((w) => w.message.includes("Superseded original Form 1099-B"))).toBe(true);
        expect(res.calc.federal.totalTaxCents).toBe(oracle.calc.federal.totalTaxCents);
      },
    });
  });
});
