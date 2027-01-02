import { describe, expect, it } from "vitest";
import { reconcileCrossFormatCapitalLots } from "../../src/pipeline/broker-lot-reconcile.js";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { reconcileVerifiedExtractedLots, saleMatchKey, structuredLotKey } from "../../src/pipeline/dedupe-lots.js";
import { LOT_ELECTION_CONFLICT_MESSAGE, mergeLotElections } from "../../src/pipeline/lot-election-merge.js";
import { type DraftMergeBase, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { PdfSource, SourceFormat } from "../../src/pipeline/types.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const ELECTION_FIELDS = [
  "isQsbs",
  "qsbsIssuer",
  "qsbsAcquiredDate",
  "qsbsExclusionPercent",
  "qsbsPriorEligibleGainCents",
  "qsbsPriorExcludedCents",
  "qsbsAggregateBasisCents",
  "section1045RolloverCostCents",
  "section1045ReplacementDate",
  "section1045ReplacementIssuer",
  "qofDeferredGainCents",
  "qofEin",
  "qofInvestmentDate",
  "isMarkToMarket",
] as const;

type ElectionField = (typeof ELECTION_FIELDS)[number];

const PDF_SRC: PdfSource = { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" };
const CSV_SRC: PdfSource = { uploadIndex: 0, format: "csv" };
const ELECTION_CONFLICT_RE = /conflicting tax election fields/;

function makeLot(id: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id,
    source: "1099-b",
    broker: "Fidelity Brokerage Services",
    description: "1000 SH FOUNDER CO",
    symbol: "FNDR",
    quantity: 1000,
    term: "long",
    covered: true,
    dateAcquired: "2018-03-15",
    dateSold: "2025-07-20",
    proceedsCents: 50_000_000,
    costBasisCents: 10_000_000,
    ...overrides,
  });
}

function makeDraftInput(capitalLots: CapitalLot[], wagesCents = 0): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w2-1",
              employer: "Synthetic Employer",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box3SsWagesCents: wagesCents,
              box5MedicareWagesCents: wagesCents,
              owner: "primary",
            },
          ]
        : [],
    capitalLots,
  };
}

function makeBase(
  capitalLots: CapitalLot[],
  fileKeys: string[],
  lotSources: Partial<Record<number, PdfSource>>,
  wagesCents = 0,
): DraftMergeBase {
  return {
    taxInput: makeDraftInput(capitalLots, wagesCents),
    audit: [],
    fileKeys,
    recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources },
    importWarnings: [],
    totalCostUsd: 0,
  };
}

function makeIncoming(capitalLots: CapitalLot[], fileKeys: string[], lotSources: Partial<Record<number, PdfSource>>) {
  return {
    taxInput: makeDraftInput(capitalLots, 0),
    fileKeys,
    records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources },
  };
}

function pickElections(lot: Partial<Pick<CapitalLot, ElectionField>> | undefined): Partial<Pick<CapitalLot, ElectionField>> {
  const out: Partial<Pick<CapitalLot, ElectionField>> = {};
  if (!lot) return out;
  for (const field of ELECTION_FIELDS) {
    if (lot[field] !== undefined) (out as Record<string, unknown>)[field] = lot[field];
  }
  return out;
}

describe("property: preserve and merge capital lot election fields across reconciliation", () => {
  it("preserves TY2025 100% QSBS election ($500k proceeds, $100k basis) and computes $0 federal tax across single-batch and cross-batch merges", async () => {
    const qsbsFields: Partial<CapitalLot> = {
      isQsbs: true,
      qsbsIssuer: "Founders Inc",
      qsbsAcquiredDate: "2018-03-15",
      qsbsExclusionPercent: 100,
    };
    const csvLot = makeLot("csv-qsbs", { accountId: "Z88991234" });
    const pdfLot = makeLot("pdf-qsbs", { accountId: "****1234", ...qsbsFields });

    const single = await reconcileIngestRecords({
      deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
      extractedLots: [pdfLot],
      structured: {
        structured1099Ints: [],
        structured1099Divs: [],
        capitalLots: [csvLot],
        pdfIncomeIdentities: new WeakMap(),
        tabularIncomeIdentities: new WeakMap(),
      },
      lifecycles: new WeakMap(),
    });
    const singleLots = [...single.tabularLots, ...single.reconciled.capitalLots];
    expect(singleLots).toHaveLength(1);
    expect(pickElections(singleLots[0])).toEqual(qsbsFields);
    const singleReturn = calculateReturn(TaxReturnInputSchema.parse(makeDraftInput(singleLots)));
    expect(singleReturn.federal.totalTaxCents).toBe(0);

    const pdfThenCsv = mergeDraftBatch(
      makeBase([pdfLot], ["broker-1099b.pdf"], { 0: PDF_SRC }),
      makeIncoming([csvLot], ["broker-1099b.csv"], { 0: CSV_SRC }),
    );
    const csvThenPdf = mergeDraftBatch(
      makeBase([csvLot], ["broker-1099b.csv"], { 0: CSV_SRC }),
      makeIncoming([pdfLot], ["broker-1099b.pdf"], { 0: PDF_SRC }),
    );

    for (const merged of [pdfThenCsv, csvThenPdf]) {
      expect(merged.taxInput.capitalLots).toHaveLength(1);
      expect(merged.taxInput.capitalLots?.[0]?.accountId).toBe("Z88991234");
      expect(pickElections(merged.taxInput.capitalLots?.[0])).toEqual(qsbsFields);
      const computed = calculateReturn(TaxReturnInputSchema.parse(merged.taxInput));
      expect(computed.federal.totalTaxCents).toBe(0);
      expect(merged.importWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);
    }
  });

  it("property: preserves all 13 active election fields plus qsbsPriorExcludedCents with batch-order invariance across CSV, XLSX, and TXF", async () => {
    const formats: readonly { format: Exclude<SourceFormat, "ai-pdf">; ext: string }[] = [
      { format: "csv", ext: "csv" },
      { format: "spreadsheet", ext: "xlsx" },
      { format: "txf", ext: "txf" },
    ];
    await runAsyncProperty({
      name: "lot-election-carryover-batch-order-invariance",
      runs: 60,
      baseSeed: 0x1202_1045,
      generate: (rng) => {
        const proceedsCents = rng.cents(10_000, 80_000);
        const costBasisCents = rng.cents(1_000, 9_000);
        const profile = rng.pick(["qsbs", "qsbs-legacy", "sec1045", "qof", "mtm", "all"] as const);
        const fmt = formats[rng.int(0, formats.length - 1)]!;
        const exclusion = rng.pick([50, 75, 100] as const);
        const priorEligible = rng.cents(0, 5_000);
        const priorExcluded = rng.cents(100, 4_000);
        const aggBasis = rng.cents(500, 5_000);
        const rolloverCost = rng.cents(1_000, 30_000);
        const qofDeferred = rng.cents(1_000, 20_000);
        const elections: Partial<CapitalLot> =
          profile === "qsbs"
            ? {
                isQsbs: true,
                qsbsIssuer: "Alpha Biotech Inc",
                qsbsAcquiredDate: "2018-05-01",
                qsbsExclusionPercent: exclusion,
                qsbsPriorEligibleGainCents: priorEligible,
                qsbsAggregateBasisCents: aggBasis,
              }
            : profile === "qsbs-legacy"
              ? {
                  isQsbs: true,
                  qsbsIssuer: "Legacy Startup LLC",
                  qsbsAcquiredDate: "2017-04-10",
                  qsbsExclusionPercent: exclusion,
                  qsbsPriorExcludedCents: priorExcluded,
                }
              : profile === "sec1045"
                ? {
                    isQsbs: true,
                    qsbsIssuer: "Relinquished Corp",
                    qsbsAcquiredDate: "2024-01-15",
                    section1045RolloverCostCents: rolloverCost,
                    section1045ReplacementDate: "2025-08-10",
                    section1045ReplacementIssuer: "Replacement Corp",
                  }
                : profile === "qof"
                  ? { qofDeferredGainCents: qofDeferred, qofEin: "12-3456789", qofInvestmentDate: "2025-09-01" }
                  : profile === "mtm"
                    ? { isMarkToMarket: true }
                    : {
                        isQsbs: true,
                        qsbsIssuer: "Full Election Co",
                        qsbsAcquiredDate: "2019-02-14",
                        qsbsExclusionPercent: exclusion,
                        qsbsPriorEligibleGainCents: priorEligible,
                        qsbsPriorExcludedCents: priorExcluded,
                        qsbsAggregateBasisCents: aggBasis,
                        section1045RolloverCostCents: rolloverCost,
                        section1045ReplacementDate: "2025-08-25",
                        section1045ReplacementIssuer: "Next Co",
                        qofDeferredGainCents: qofDeferred,
                        qofEin: "98-7654321",
                        qofInvestmentDate: "2025-09-15",
                        isMarkToMarket: false,
                      };
        return { proceedsCents, costBasisCents, elections, fmt };
      },
      check: async ({ proceedsCents, costBasisCents, elections, fmt }) => {
        const structuredLot = makeLot("struct-1", { accountId: "Z12349876", proceedsCents, costBasisCents });
        const pdfLot = makeLot("pdf-1", { accountId: "****9876", proceedsCents, costBasisCents, ...elections });
        expect(saleMatchKey(pdfLot)).toBe(saleMatchKey(structuredLot));

        const single = await reconcileIngestRecords({
          deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
          extractedLots: [pdfLot],
          structured: {
            structured1099Ints: [],
            structured1099Divs: [],
            capitalLots: [structuredLot],
            pdfIncomeIdentities: new WeakMap(),
            tabularIncomeIdentities: new WeakMap(),
          },
          lifecycles: new WeakMap(),
        });
        const singleLots = [...single.tabularLots, ...single.reconciled.capitalLots];
        expect(singleLots).toHaveLength(1);
        expect(pickElections(singleLots[0])).toEqual(elections);
        expect(single.crossFormatWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message))).toBe(false);

        const structSrc: PdfSource = { uploadIndex: 0, format: fmt.format };
        const pdfFirst = mergeDraftBatch(
          makeBase([pdfLot], ["statement.pdf"], { 0: PDF_SRC }),
          makeIncoming([structuredLot], [`export.${fmt.ext}`], { 0: structSrc }),
        );
        const structFirst = mergeDraftBatch(
          makeBase([structuredLot], [`export.${fmt.ext}`], { 0: structSrc }),
          makeIncoming([pdfLot], ["statement.pdf"], { 0: PDF_SRC }),
        );
        expect(pdfFirst.taxInput.capitalLots).toHaveLength(1);
        expect(structFirst.taxInput.capitalLots).toHaveLength(1);
        expect(pickElections(pdfFirst.taxInput.capitalLots?.[0])).toEqual(elections);
        expect(pickElections(structFirst.taxInput.capitalLots?.[0])).toEqual(elections);
        expect(pdfFirst.taxInput.capitalLots?.[0]?.accountId).toBe("Z12349876");
        expect(structFirst.taxInput.capitalLots?.[0]?.accountId).toBe("Z12349876");
      },
    });
  });

  it("preserves surviving lot values, copies non-conflicting fields, and emits import warnings on field-level conflicts across all 14 fields", () => {
    const conflictPairs: ReadonlyArray<[ElectionField, Partial<CapitalLot>, Partial<CapitalLot>]> = [
      ["isQsbs", { isQsbs: true }, { isQsbs: false }],
      ["qsbsIssuer", { qsbsIssuer: "Alpha Corp" }, { qsbsIssuer: "Beta Corp" }],
      ["qsbsAcquiredDate", { qsbsAcquiredDate: "2018-01-10" }, { qsbsAcquiredDate: "2019-06-15" }],
      ["qsbsExclusionPercent", { qsbsExclusionPercent: 50 }, { qsbsExclusionPercent: 100 }],
      ["qsbsPriorEligibleGainCents", { qsbsPriorEligibleGainCents: 100_000 }, { qsbsPriorEligibleGainCents: 200_000 }],
      ["qsbsPriorExcludedCents", { qsbsPriorExcludedCents: 150_000 }, { qsbsPriorExcludedCents: 250_000 }],
      ["qsbsAggregateBasisCents", { qsbsAggregateBasisCents: 300_000 }, { qsbsAggregateBasisCents: 400_000 }],
      ["section1045RolloverCostCents", { section1045RolloverCostCents: 500_000 }, { section1045RolloverCostCents: 600_000 }],
      ["section1045ReplacementDate", { section1045ReplacementDate: "2025-08-01" }, { section1045ReplacementDate: "2025-08-15" }],
      ["section1045ReplacementIssuer", { section1045ReplacementIssuer: "NewCo A" }, { section1045ReplacementIssuer: "NewCo B" }],
      ["qofDeferredGainCents", { qofDeferredGainCents: 700_000 }, { qofDeferredGainCents: 800_000 }],
      ["qofEin", { qofEin: "11-1111111" }, { qofEin: "22-2222222" }],
      ["qofInvestmentDate", { qofInvestmentDate: "2025-09-01" }, { qofInvestmentDate: "2025-09-20" }],
      ["isMarkToMarket", { isMarkToMarket: false }, { isMarkToMarket: true }],
    ];

    for (const [field, survivingPatch, pdfPatch] of conflictPairs) {
      const extraNonConflict: Partial<CapitalLot> = field === "qofEin" ? { qsbsIssuer: "Carried Issuer" } : { qofEin: "77-7777777" };
      const csvLot = makeLot("csv", { accountId: "Z12341234", ...survivingPatch });
      const pdfLot = makeLot("pdf", { accountId: "****1234", ...pdfPatch, ...extraNonConflict });

      const direct = reconcileCrossFormatCapitalLots([pdfLot], [csvLot]);
      expect(direct.electionConflicts, field).toBe(1);
      expect(direct.structuredLots[0]?.[field], field).toEqual(survivingPatch[field]);
      for (const [extraKey, extraVal] of Object.entries(extraNonConflict)) {
        expect(direct.structuredLots[0]?.[extraKey as ElectionField], field).toEqual(extraVal);
      }
      expect(
        direct.warnings.some((w) => w.message.includes(LOT_ELECTION_CONFLICT_MESSAGE)),
        field,
      ).toBe(true);

      const csvFirst = mergeDraftBatch(
        makeBase([csvLot], ["broker.csv"], { 0: CSV_SRC }),
        makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
      );
      const pdfFirst = mergeDraftBatch(
        makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
        makeIncoming([csvLot], ["broker.csv"], { 0: CSV_SRC }),
      );
      for (const merged of [csvFirst, pdfFirst]) {
        expect(merged.taxInput.capitalLots, field).toHaveLength(1);
        expect(merged.taxInput.capitalLots?.[0]?.[field], field).toEqual(survivingPatch[field]);
        expect(
          merged.importWarnings.some((w) => ELECTION_CONFLICT_RE.test(w.message)),
          field,
        ).toBe(true);
      }
    }
  });

  it("treats canonically equivalent strings and dates as non-conflicting", () => {
    const csvLot = makeLot("csv", {
      accountId: "Z12341234",
      qsbsIssuer: "Acme Corp",
      qsbsAcquiredDate: "2018-03-15",
      section1045ReplacementDate: "2025-08-05",
      section1045ReplacementIssuer: "Beta Inc",
      qofEin: "12-3456789",
      qofInvestmentDate: "2025-09-09",
    });
    const pdfLot = makeLot("pdf", {
      accountId: "****1234",
      qsbsIssuer: "  acme   corp ",
      qsbsAcquiredDate: "03/15/2018",
      section1045ReplacementDate: "8/5/2025",
      section1045ReplacementIssuer: "BETA  INC",
      qofEin: " 12-3456789 ",
      qofInvestmentDate: "09/09/2025",
      isQsbs: true,
    });
    const merged = mergeLotElections(csvLot, pdfLot);
    expect(merged.conflicted).toBe(false);
    expect(merged.lot.isQsbs).toBe(true);
    expect(merged.lot.qsbsIssuer).toBe("Acme Corp");
  });

  it("property: structuredLotKey distinguishes every one of the 14 election fields and reconcileVerifiedExtractedLots never drops an election-bearing PDF lot against a plain structured lot", () => {
    const fieldValues: ReadonlyArray<[ElectionField, Partial<CapitalLot>]> = [
      ["isQsbs", { isQsbs: true }],
      ["qsbsIssuer", { qsbsIssuer: "Issuer Co" }],
      ["qsbsAcquiredDate", { qsbsAcquiredDate: "2018-03-15" }],
      ["qsbsExclusionPercent", { qsbsExclusionPercent: 100 }],
      ["qsbsPriorEligibleGainCents", { qsbsPriorEligibleGainCents: 100_000 }],
      ["qsbsPriorExcludedCents", { qsbsPriorExcludedCents: 100_000 }],
      ["qsbsAggregateBasisCents", { qsbsAggregateBasisCents: 250_000 }],
      ["section1045RolloverCostCents", { section1045RolloverCostCents: 500_000 }],
      ["section1045ReplacementDate", { section1045ReplacementDate: "2025-08-10" }],
      ["section1045ReplacementIssuer", { section1045ReplacementIssuer: "Replacement Co" }],
      ["qofDeferredGainCents", { qofDeferredGainCents: 300_000 }],
      ["qofEin", { qofEin: "12-3456789" }],
      ["qofInvestmentDate", { qofInvestmentDate: "2025-09-01" }],
      ["isMarkToMarket", { isMarkToMarket: true }],
    ];

    runProperty({
      name: "structured-lot-key-election-sensitivity",
      runs: 28,
      baseSeed: 0x1202_2025,
      generate: (rng) => ({
        proceedsCents: rng.cents(5_000, 50_000),
        costBasisCents: rng.cents(1_000, 4_000),
        idx: rng.int(0, fieldValues.length - 1),
      }),
      check: ({ proceedsCents, costBasisCents, idx }) => {
        const [field, patch] = fieldValues[idx]!;
        const plain = makeLot("plain", { accountId: "Z12345678", proceedsCents, costBasisCents });
        const elected = makeLot("elected", { accountId: "Z12345678", proceedsCents, costBasisCents, ...patch });

        expect(structuredLotKey(elected), field).not.toBe(structuredLotKey(plain));
        expect(saleMatchKey(elected), field).toBe(saleMatchKey(plain));

        const verified = reconcileVerifiedExtractedLots([elected], [plain]);
        expect(verified.dropped, field).toBe(0);
        expect(verified.kept, field).toHaveLength(1);
        expect(verified.kept[0]?.[field], field).toEqual(patch[field]);
      },
    });
  });

  it("property: re-uploading a CSV after a matching PDF supplies tax elections never duplicates verified or masked sales and preserves merged elections", () => {
    const fieldValues: ReadonlyArray<[ElectionField, Partial<CapitalLot>, Partial<CapitalLot>]> = [
      ["isQsbs", { isQsbs: true }, { isQsbs: false }],
      ["qsbsIssuer", { qsbsIssuer: "Founders Inc" }, { qsbsIssuer: "Other Corp" }],
      ["qsbsAcquiredDate", { qsbsAcquiredDate: "2018-03-15" }, { qsbsAcquiredDate: "2019-06-01" }],
      ["qsbsExclusionPercent", { qsbsExclusionPercent: 100 }, { qsbsExclusionPercent: 50 }],
      ["qsbsPriorEligibleGainCents", { qsbsPriorEligibleGainCents: 100_000 }, { qsbsPriorEligibleGainCents: 200_000 }],
      ["qsbsPriorExcludedCents", { qsbsPriorExcludedCents: 100_000 }, { qsbsPriorExcludedCents: 50_000 }],
      ["qsbsAggregateBasisCents", { qsbsAggregateBasisCents: 250_000 }, { qsbsAggregateBasisCents: 500_000 }],
      ["section1045RolloverCostCents", { section1045RolloverCostCents: 500_000 }, { section1045RolloverCostCents: 750_000 }],
      ["section1045ReplacementDate", { section1045ReplacementDate: "2025-08-10" }, { section1045ReplacementDate: "2025-09-10" }],
      ["section1045ReplacementIssuer", { section1045ReplacementIssuer: "Replacement Co" }, { section1045ReplacementIssuer: "Alt Co" }],
      ["qofDeferredGainCents", { qofDeferredGainCents: 300_000 }, { qofDeferredGainCents: 400_000 }],
      ["qofEin", { qofEin: "12-3456789" }, { qofEin: "98-7654321" }],
      ["qofInvestmentDate", { qofInvestmentDate: "2025-09-01" }, { qofInvestmentDate: "2025-10-01" }],
      ["isMarkToMarket", { isMarkToMarket: true }, { isMarkToMarket: false }],
    ];

    runProperty({
      name: "csv-reupload-after-pdf-election",
      runs: 28,
      baseSeed: 0x2025_0930,
      generate: (rng) => ({
        idx: rng.int(0, fieldValues.length - 1),
        proceedsCents: rng.cents(5_000, 50_000),
        costBasisCents: rng.cents(1_000, 4_000),
        maskedCsv: rng.bool(),
        pdfFirst: rng.bool(),
        mixedBatch: rng.bool(),
      }),
      check: ({ idx, proceedsCents, costBasisCents, maskedCsv, pdfFirst, mixedBatch }) => {
        const [field, pdfElection, conflictingElection] = fieldValues[idx]!;
        const csvAccount = maskedCsv ? "****1234" : "Z12341234";
        const pdfAccount = "Z12341234";
        const csvLot = makeLot("csv-1", { accountId: csvAccount, proceedsCents, costBasisCents });
        const pdfLot = makeLot("pdf-1", { accountId: pdfAccount, proceedsCents, costBasisCents, ...pdfElection });

        const afterPair = pdfFirst
          ? mergeDraftBatch(makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }), makeIncoming([csvLot], ["broker.csv"], { 0: CSV_SRC }))
          : mergeDraftBatch(makeBase([csvLot], ["broker.csv"], { 0: CSV_SRC }), makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }));
        expect(afterPair.taxInput.capitalLots, field).toHaveLength(1);
        expect(afterPair.taxInput.capitalLots?.[0]?.[field], field).toEqual(pdfElection[field]);

        const extraLot = makeLot("other-1", { accountId: "Z99990001", description: "OTHER CO", proceedsCents: 1_000, costBasisCents: 500 });
        const reuploadBatch = mixedBatch
          ? makeIncoming([csvLot, extraLot], ["broker.csv", "other.csv"], {
              0: { uploadIndex: 0, format: "csv" },
              1: { uploadIndex: 1, format: "csv" },
            })
          : makeIncoming([csvLot], ["broker.csv"], { 0: CSV_SRC });
        const afterPairBase: DraftMergeBase = {
          taxInput: afterPair.taxInput,
          audit: afterPair.audit,
          fileKeys: afterPair.fileKeys,
          recordSources: {
            w2s: afterPair.records.w2s ?? {},
            form1099Ints: afterPair.records.form1099Ints ?? {},
            form1099Divs: afterPair.records.form1099Divs ?? {},
            capitalLots: afterPair.records.capitalLots ?? {},
          },
          importWarnings: afterPair.importWarnings,
          totalCostUsd: afterPair.totalCostUsd,
        };
        const afterReupload = mergeDraftBatch(afterPairBase, reuploadBatch);

        const expectedCount = mixedBatch ? 2 : 1;
        expect(afterReupload.taxInput.capitalLots, field).toHaveLength(expectedCount);
        expect(afterReupload.stats.duplicatesSkipped, field).toBe(1);
        expect(afterReupload.taxInput.capitalLots?.[0]?.[field], field).toEqual(pdfElection[field]);
        expect(afterReupload.taxInput.capitalLots?.[0]?.accountId, field).toBe("Z12341234");

        const conflictReplay = mergeDraftBatch(
          afterPairBase,
          makeIncoming(
            [makeLot("csv-conflict", { accountId: csvAccount, proceedsCents, costBasisCents, ...conflictingElection })],
            ["broker.csv"],
            { 0: CSV_SRC },
          ),
        );
        expect(conflictReplay.taxInput.capitalLots, field).toHaveLength(2);
      },
    });
  });

  it("prioritizes exact replay matches before election-subset fallbacks, keeps new elections, and carries withholding on replayed plain CSV", () => {
    const qsbs = makeLot("qsbs-1", { accountId: "Z12341234", isQsbs: true });
    const mtm = makeLot("mtm-1", { accountId: "Z12341234", isMarkToMarket: true });
    const plain = makeLot("plain-1", { accountId: "Z12341234" });

    const exactFirst = mergeDraftBatch(
      makeBase([qsbs, mtm], ["broker.csv"], { 0: CSV_SRC, 1: CSV_SRC }),
      makeIncoming([plain, qsbs], ["broker.csv"], { 0: CSV_SRC, 1: CSV_SRC }),
    );
    expect(exactFirst.taxInput.capitalLots).toHaveLength(2);
    expect(exactFirst.stats.duplicatesSkipped).toBe(2);

    const newElection = mergeDraftBatch(
      makeBase([plain], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([qsbs], ["broker.csv"], { 0: CSV_SRC }),
    );
    expect(newElection.taxInput.capitalLots).toHaveLength(2);

    const plainWithholding = makeLot("csv-wh", { accountId: "Z12341234", box4FedWithheldCents: 12_345 });
    const electedNoWh = makeLot("pdf-wh", { accountId: "Z12341234", isQsbs: true, qsbsIssuer: "Acme Corp" });
    const afterWh = mergeDraftBatch(
      makeBase([electedNoWh], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([plainWithholding], ["broker.csv"], { 0: CSV_SRC }),
    );
    expect(afterWh.taxInput.capitalLots).toHaveLength(1);
    expect(afterWh.taxInput.capitalLots?.[0]?.isQsbs).toBe(true);
    expect(afterWh.taxInput.capitalLots?.[0]?.box4FedWithheldCents).toBe(12_345);
  });

  it("matches partial election subset replays and different verified accounts remain distinct", () => {
    const partial = makeLot("csv-partial", { accountId: "Z12341234", isQsbs: true });
    const enriched = makeLot("pdf-enriched", {
      accountId: "Z12341234",
      isQsbs: true,
      qsbsIssuer: "Founders Inc",
      qsbsAcquiredDate: "2018-03-15",
      qsbsExclusionPercent: 100,
    });
    const otherAccount = makeLot("csv-other", { accountId: "Z99998888" });

    const partialReplay = mergeDraftBatch(
      makeBase([enriched], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([partial], ["broker.csv"], { 0: CSV_SRC }),
    );
    expect(partialReplay.taxInput.capitalLots).toHaveLength(1);
    expect(partialReplay.taxInput.capitalLots?.[0]?.qsbsIssuer).toBe("Founders Inc");

    const distinctAccount = mergeDraftBatch(
      makeBase([enriched], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([otherAccount], ["broker.csv"], { 0: CSV_SRC }),
    );
    expect(distinctAccount.taxInput.capitalLots).toHaveLength(2);
  });
});
