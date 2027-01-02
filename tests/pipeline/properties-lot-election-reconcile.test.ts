import { describe, expect, it } from "vitest";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { reconcileVerifiedExtractedLots, structuredLotKey } from "../../src/pipeline/dedupe-lots.js";
import { type DraftMergeBase, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { PdfSource, SourceFormat } from "../../src/pipeline/types.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

function makeLot(id: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id,
    source: "1099-b",
    broker: "Synthetic Broker",
    accountId: "ACCT-90123",
    description: "1000 SH STARTUP INC",
    symbol: "STRT",
    quantity: 1000,
    term: "long",
    covered: true,
    dateAcquired: "2019-03-15",
    dateSold: "2025-09-10",
    proceedsCents: 50_000_000,
    costBasisCents: 10_000_000,
    ...overrides,
  });
}

function makeDraftInput(capitalLots: CapitalLot[], extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", capitalLots, ...extra };
}

function makeBase(capitalLots: CapitalLot[], fileKeys: string[], lotSources: Partial<Record<number, PdfSource>>): DraftMergeBase {
  return {
    taxInput: makeDraftInput(capitalLots),
    audit: [],
    fileKeys,
    recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources },
    importWarnings: [],
    totalCostUsd: 0,
  };
}

function makeIncoming(capitalLots: CapitalLot[], fileKeys: string[], lotSources: Partial<Record<number, PdfSource>>) {
  return {
    taxInput: makeDraftInput(capitalLots),
    fileKeys,
    records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources },
  };
}

const PDF_SRC: PdfSource = { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" };
const STRUCTURED_FORMATS: readonly SourceFormat[] = ["csv", "spreadsheet", "txf"];
const ELECTION_CONFLICT_RE = /different special tax election fields/;

const ALL_ELECTION_CASES: readonly { label: string; fields: Partial<CapitalLot>; conflictFields: Partial<CapitalLot> }[] = [
  { label: "isQsbs", fields: { isQsbs: true }, conflictFields: { isQsbs: false } },
  { label: "qsbsIssuer", fields: { qsbsIssuer: "Startup Inc" }, conflictFields: { qsbsIssuer: "Other Corp" } },
  { label: "qsbsAcquiredDate", fields: { qsbsAcquiredDate: "2019-03-15" }, conflictFields: { qsbsAcquiredDate: "2018-01-10" } },
  { label: "qsbsExclusionPercent", fields: { qsbsExclusionPercent: 100 }, conflictFields: { qsbsExclusionPercent: 50 } },
  {
    label: "qsbsPriorEligibleGainCents",
    fields: { qsbsPriorEligibleGainCents: 250_000 },
    conflictFields: { qsbsPriorEligibleGainCents: 500_000 },
  },
  { label: "qsbsPriorExcludedCents", fields: { qsbsPriorExcludedCents: 125_000 }, conflictFields: { qsbsPriorExcludedCents: 300_000 } },
  {
    label: "qsbsAggregateBasisCents",
    fields: { qsbsAggregateBasisCents: 10_000_000 },
    conflictFields: { qsbsAggregateBasisCents: 20_000_000 },
  },
  {
    label: "section1045RolloverCostCents",
    fields: { section1045RolloverCostCents: 40_000_000 },
    conflictFields: { section1045RolloverCostCents: 30_000_000 },
  },
  {
    label: "section1045ReplacementDate",
    fields: { section1045ReplacementDate: "2025-10-01" },
    conflictFields: { section1045ReplacementDate: "2025-10-15" },
  },
  {
    label: "section1045ReplacementIssuer",
    fields: { section1045ReplacementIssuer: "NextGen Co" },
    conflictFields: { section1045ReplacementIssuer: "AltCo LLC" },
  },
  { label: "qofDeferredGainCents", fields: { qofDeferredGainCents: 15_000_000 }, conflictFields: { qofDeferredGainCents: 12_000_000 } },
  { label: "qofEin", fields: { qofEin: "12-3456789" }, conflictFields: { qofEin: "98-7654321" } },
  { label: "qofInvestmentDate", fields: { qofInvestmentDate: "2025-11-01" }, conflictFields: { qofInvestmentDate: "2025-12-01" } },
  { label: "isMarkToMarket", fields: { isMarkToMarket: true }, conflictFields: { isMarkToMarket: false } },
];

function filenameForFormat(format: SourceFormat): string {
  if (format === "spreadsheet") return "broker.xlsx";
  if (format === "txf") return "broker.txf";
  return "broker.csv";
}

function emptyDeduped() {
  return {
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    form3921s: [],
    form3922s: [],
    form1098s: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    form1098Es: [],
    form1099Qs: [],
    form1099SAs: [],
    ssa1099s: [],
  };
}

describe("property: preserve and merge lot election fields across reconciliation", () => {
  it("preserves 100% QSBS election on $500k/$100k sale and computes $0 TY2025 federal tax", async () => {
    const plainCsv = makeLot("csv-1");
    const qsbsPdf = makeLot("pdf-1", {
      isQsbs: true,
      qsbsIssuer: "Startup Inc",
      qsbsAcquiredDate: "2019-03-15",
      qsbsExclusionPercent: 100,
    });

    const ingest = await reconcileIngestRecords({
      deduped: emptyDeduped(),
      extractedLots: [qsbsPdf],
      structured: {
        structured1099Ints: [],
        structured1099Divs: [],
        capitalLots: [plainCsv],
        pdfIncomeIdentities: new WeakMap(),
        tabularIncomeIdentities: new WeakMap(),
      },
      lifecycles: new WeakMap(),
    });
    const combinedIngest = [...ingest.reconciled.capitalLots, ...ingest.tabularLots];
    expect(combinedIngest).toHaveLength(1);
    const survived = combinedIngest[0];
    expect(survived?.isQsbs).toBe(true);
    expect(survived?.qsbsIssuer).toBe("Startup Inc");
    expect(survived?.qsbsAcquiredDate).toBe("2019-03-15");
    expect(survived?.qsbsExclusionPercent).toBe(100);
    expect(ingest.crossFormatWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);

    const taxIngest = calculateReturn(TaxReturnInputSchema.parse(makeDraftInput(combinedIngest)));
    expect(taxIngest.federal.totalTaxCents).toBe(0);

    const csvThenPdf = mergeDraftBatch(
      makeBase([plainCsv], ["broker.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
      makeIncoming([qsbsPdf], ["broker.pdf"], { 0: PDF_SRC }),
    );
    const pdfThenCsv = mergeDraftBatch(
      makeBase([qsbsPdf], ["broker.pdf"], { 0: PDF_SRC }),
      makeIncoming([plainCsv], ["broker.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
    );
    for (const merged of [csvThenPdf, pdfThenCsv]) {
      expect(merged.taxInput.capitalLots).toHaveLength(1);
      const lot = merged.taxInput.capitalLots?.[0];
      expect(lot?.isQsbs).toBe(true);
      expect(lot?.qsbsIssuer).toBe("Startup Inc");
      expect(lot?.qsbsAcquiredDate).toBe("2019-03-15");
      expect(lot?.qsbsExclusionPercent).toBe(100);
      expect(calculateReturn(TaxReturnInputSchema.parse(merged.taxInput)).federal.totalTaxCents).toBe(0);
    }
  });

  it("produces distinct structuredLotKey for every election field and never drops election-bearing PDF lots in verified dedupe", () => {
    const plain = makeLot("base");
    const baseKey = structuredLotKey(plain);

    for (const entry of ALL_ELECTION_CASES) {
      const withElection = makeLot("el", entry.fields);
      expect(structuredLotKey(withElection)).not.toBe(baseKey);

      const verified = reconcileVerifiedExtractedLots([withElection], [plain]);
      expect(verified.dropped).toBe(0);
      expect(verified.kept).toHaveLength(1);

      const sameFormat = mergeDraftBatch(
        makeBase([plain], ["first.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
        makeIncoming([withElection], ["second.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
      );
      expect(sameFormat.taxInput.capitalLots).toHaveLength(2);
    }

    const altDateAndCase = makeLot("alt", {
      qsbsIssuer: "  startup   inc ",
      qsbsAcquiredDate: "3/15/2019",
      section1045ReplacementDate: "10/1/2025",
      section1045ReplacementIssuer: " nextgen  co ",
      qofEin: " 12-3456789 ",
      qofInvestmentDate: "11/1/2025",
    });
    const canonical = makeLot("canon", {
      qsbsIssuer: "Startup Inc",
      qsbsAcquiredDate: "2019-03-15",
      section1045ReplacementDate: "2025-10-01",
      section1045ReplacementIssuer: "NextGen Co",
      qofEin: "12-3456789",
      qofInvestmentDate: "2025-11-01",
    });
    expect(structuredLotKey(altDateAndCase)).toBe(structuredLotKey(canonical));
  });

  it("preserves arbitrary subsets of all 14 election fields across single-pass and both batch orders with proceeds conservation", async () => {
    await runAsyncProperty({
      name: "election-preservation-batch-order-invariance",
      runs: 48,
      baseSeed: 0x1202_1045,
      generate: (rng) => {
        const format = rng.pick(STRUCTURED_FORMATS);
        const proceedsCents = rng.int(500_000, 50_000_000);
        const costBasisCents = rng.int(100_000, proceedsCents - 10_000);
        const chosenIndices = ALL_ELECTION_CASES.map((_, idx) => idx).filter(() => rng.bool());
        if (chosenIndices.length === 0) chosenIndices.push(rng.int(0, ALL_ELECTION_CASES.length - 1));
        const electionPatch: Partial<CapitalLot> = {};
        for (const idx of chosenIndices) {
          const item = ALL_ELECTION_CASES[idx];
          if (item) Object.assign(electionPatch, item.fields);
        }
        return { format, proceedsCents, costBasisCents, electionPatch };
      },
      check: async ({ format, proceedsCents, costBasisCents, electionPatch }) => {
        const structLot = makeLot("struct-1", { proceedsCents, costBasisCents });
        const pdfLot = makeLot("pdf-1", { proceedsCents, costBasisCents, ...electionPatch });
        const structSrc: PdfSource = { uploadIndex: 0, format };
        const structFile = filenameForFormat(format);

        const ingest = await reconcileIngestRecords({
          deduped: emptyDeduped(),
          extractedLots: [pdfLot],
          structured: {
            structured1099Ints: [],
            structured1099Divs: [],
            capitalLots: [structLot],
            pdfIncomeIdentities: new WeakMap(),
            tabularIncomeIdentities: new WeakMap(),
          },
          lifecycles: new WeakMap(),
        });
        const ingestLots = [...ingest.reconciled.capitalLots, ...ingest.tabularLots];
        expect(ingestLots).toHaveLength(1);
        expect(ingestLots[0]?.proceedsCents).toBe(proceedsCents);
        expect(ingestLots[0]?.costBasisCents).toBe(costBasisCents);
        expect(ingest.crossFormatWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);

        const structThenPdf = mergeDraftBatch(
          makeBase([structLot], [structFile], { 0: structSrc }),
          makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
        );
        const pdfThenStruct = mergeDraftBatch(
          makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
          makeIncoming([structLot], [structFile], { 0: structSrc }),
        );

        for (const candidate of [ingestLots[0], structThenPdf.taxInput.capitalLots?.[0], pdfThenStruct.taxInput.capitalLots?.[0]]) {
          expect(candidate?.proceedsCents).toBe(proceedsCents);
          expect(candidate?.costBasisCents).toBe(costBasisCents);
          for (const [key, value] of Object.entries(electionPatch)) {
            expect(candidate?.[key as keyof CapitalLot]).toBe(value);
          }
        }
        expect(structThenPdf.taxInput.capitalLots).toHaveLength(1);
        expect(pdfThenStruct.taxInput.capitalLots).toHaveLength(1);
        expect(structThenPdf.importWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);
        expect(pdfThenStruct.importWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);
      },
    });
  });

  it("keeps surviving structured lot values, copies non-conflicting fields, and emits conflict warnings when elections disagree", () => {
    runProperty({
      name: "election-conflict-warning-and-non-conflicting-carryover",
      runs: 42,
      baseSeed: 0x1202_c0f1,
      generate: (rng) => {
        const conflictIndex = rng.int(0, ALL_ELECTION_CASES.length - 1);
        const carryIndex = (conflictIndex + rng.int(1, ALL_ELECTION_CASES.length - 1)) % ALL_ELECTION_CASES.length;
        const format = rng.pick(STRUCTURED_FORMATS);
        return { conflictIndex, carryIndex, format };
      },
      check: ({ conflictIndex, carryIndex, format }) => {
        const conflictCase = ALL_ELECTION_CASES[conflictIndex];
        const carryCase = ALL_ELECTION_CASES[carryIndex];
        if (!conflictCase || !carryCase) return;

        const structLot = makeLot("struct-1", conflictCase.fields);
        const pdfLot = makeLot("pdf-1", { ...conflictCase.conflictFields, ...carryCase.fields });
        const structSrc: PdfSource = { uploadIndex: 0, format };
        const structFile = filenameForFormat(format);

        const structThenPdf = mergeDraftBatch(
          makeBase([structLot], [structFile], { 0: structSrc }),
          makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
        );
        const pdfThenStruct = mergeDraftBatch(
          makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
          makeIncoming([structLot], [structFile], { 0: structSrc }),
        );

        for (const merged of [structThenPdf, pdfThenStruct]) {
          expect(merged.taxInput.capitalLots).toHaveLength(1);
          const surviving = merged.taxInput.capitalLots?.[0];
          for (const [key, value] of Object.entries(conflictCase.fields)) {
            expect(surviving?.[key as keyof CapitalLot]).toBe(value);
          }
          for (const [key, value] of Object.entries(carryCase.fields)) {
            expect(surviving?.[key as keyof CapitalLot]).toBe(value);
          }
          expect(merged.importWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(true);
        }
      },
    });
  });

  it("emits election-conflict warning in single-pass reconcileIngestRecords while keeping structured values", async () => {
    const structLot = makeLot("csv-1", { isQsbs: true, qsbsExclusionPercent: 50, qsbsIssuer: "Startup Inc" });
    const pdfLot = makeLot("pdf-1", { isQsbs: true, qsbsExclusionPercent: 100, qsbsIssuer: "Startup Inc", qsbsAcquiredDate: "2019-03-15" });

    const ingest = await reconcileIngestRecords({
      deduped: emptyDeduped(),
      extractedLots: [pdfLot],
      structured: {
        structured1099Ints: [],
        structured1099Divs: [],
        capitalLots: [structLot],
        pdfIncomeIdentities: new WeakMap(),
        tabularIncomeIdentities: new WeakMap(),
      },
      lifecycles: new WeakMap(),
    });
    const combined = [...ingest.reconciled.capitalLots, ...ingest.tabularLots];
    expect(combined).toHaveLength(1);
    expect(combined[0]?.qsbsExclusionPercent).toBe(50);
    expect(combined[0]?.qsbsAcquiredDate).toBe("2019-03-15");
    expect(ingest.crossFormatWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(true);
  });
});
