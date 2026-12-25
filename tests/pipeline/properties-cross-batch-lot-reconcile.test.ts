import { describe, expect, it } from "vitest";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { type DraftMergeBase, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { PdfSource, SourceFormat } from "../../src/pipeline/types.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

function makeLot(id: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return CapitalLotSchema.parse({
    id,
    source: "1099-b",
    broker: "Fidelity Brokerage Services",
    description: "100 SH ACME CORP",
    symbol: "ACME",
    quantity: 100,
    term: "long",
    covered: true,
    dateAcquired: "2023-02-15",
    dateSold: "2025-08-20",
    proceedsCents: 2_000_000,
    costBasisCents: 1_000_000,
    ...overrides,
  });
}

function makeDraftInput(capitalLots: CapitalLot[], wagesCents = 10_000_000, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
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
    ...extra,
  };
}

function makeBase(
  capitalLots: CapitalLot[],
  fileKeys: string[],
  lotSources?: Partial<Record<number, PdfSource>>,
  wagesCents = 10_000_000,
  extra: Partial<TaxReturnInputDraft> = {},
): DraftMergeBase {
  return {
    taxInput: makeDraftInput(capitalLots, wagesCents, extra),
    audit: [],
    fileKeys,
    ...(lotSources ? { recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources } } : {}),
    importWarnings: [],
    totalCostUsd: 0,
  };
}

function makeIncoming(
  capitalLots: CapitalLot[],
  fileKeys: string[],
  lotSources: Partial<Record<number, PdfSource>>,
  extra: Partial<TaxReturnInputDraft> = {},
) {
  return {
    taxInput: makeDraftInput(capitalLots, 0, extra),
    fileKeys,
    records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources },
  };
}

const PDF_SRC: PdfSource = { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" };
const CSV_SRC: PdfSource = { uploadIndex: 0, format: "csv" };

function independentScheduleDOracle(lots: readonly CapitalLot[]) {
  let proceedsCents = 0;
  let basisCents = 0;
  let adjustmentCents = 0;
  let shortNetCents = 0;
  let longNetCents = 0;
  let fedWithheldCents = 0;
  for (const lot of lots) {
    const rawGain = lot.proceedsCents - lot.costBasisCents;
    const wash =
      lot.adjustmentCents !== undefined ? lot.adjustmentCents : rawGain < 0 ? Math.min(lot.washSaleDisallowedCents ?? 0, -rawGain) : 0;
    const gain = rawGain + wash;
    proceedsCents += lot.proceedsCents;
    basisCents += lot.costBasisCents;
    adjustmentCents += wash;
    if (lot.term === "short") shortNetCents += gain;
    else longNetCents += gain;
    fedWithheldCents += lot.box4FedWithheldCents ?? 0;
  }
  return {
    proceedsCents,
    basisCents,
    adjustmentCents,
    shortNetCents,
    longNetCents,
    totalNetCents: shortNetCents + longNetCents,
    fedWithheldCents,
  };
}

function engineCapitalTotals(input: TaxReturnInputDraft) {
  const result = calculateReturn(TaxReturnInputSchema.parse(input));
  const d = result.federal.scheduleD;
  return {
    proceedsCents: d.shortTermProceedsCents + d.longTermProceedsCents,
    basisCents: d.shortTermBasisCents + d.longTermBasisCents,
    adjustmentCents: d.shortTermAdjustmentsCents + d.longTermAdjustmentsCents,
    shortNetCents: d.netShortTermGainLossCents,
    longNetCents: d.netLongTermGainLossCents,
    totalNetCents: d.combinedCapitalGainLossCents,
    fedWithheldCents: result.federal.totalWithheldCents,
    totalTaxCents: result.federal.totalTaxCents,
  };
}

const CROSS_FORMAT_1099B_RE = /PDF Form 1099-B lot\(s\) matched a CSV, spreadsheet, or TXF lot/;
const CROSS_FORMAT_CRYPTO_RE = /PDF digital-asset lot\(s\) matched a CSV, spreadsheet, or TXF lot/;
const WITHHOLDING_CONFLICT_RE = /different Form 1099-B or 1099-DA tax withholding/;
const AMBIGUOUS_MASKED_RE = /masked account identifier/;
const AMBIGUOUS_UNVERIFIED_RE = /no verified account identifier/;

describe("cross-batch capital lot reconciliation via shared broker-PDF reconciler", () => {
  it("matches single-batch lot count, Schedule D totals, and federal tax across both upload orders and account variants", async () => {
    const lossBase = { proceedsCents: 1_000_000, costBasisCents: 1_500_000 };
    const csvLot = makeLot("csv-1", { ...lossBase, accountId: "Z12341234", washSaleDisallowedCents: 25_000 });
    const pdfMasked = makeLot("pdf-masked", { ...lossBase, accountId: "****1234", adjustmentCode: "W", adjustmentCents: 25_000 });
    const pdfOmitted = makeLot("pdf-omitted", {
      ...lossBase,
      accountId: undefined,
      dateAcquired: "02/15/2023",
      washSaleDisallowedCents: 25_000,
    });
    const oracle = independentScheduleDOracle([csvLot]);

    for (const [label, pdfLot] of [
      ["masked", pdfMasked],
      ["omitted", pdfOmitted],
    ] as const) {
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
      const singleTotals = engineCapitalTotals(makeDraftInput(singleLots));
      expect(singleLots, label).toHaveLength(1);
      expect(singleTotals, label).toMatchObject(oracle);
      expect(single.crossFormatWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);

      const pdfThenCsv = mergeDraftBatch(
        makeBase([pdfLot], ["broker-1099b.pdf"], { 0: PDF_SRC }),
        makeIncoming([csvLot], ["broker-1099b.csv"], { 0: CSV_SRC }),
      );
      const csvThenPdf = mergeDraftBatch(
        makeBase([csvLot], ["broker-1099b.csv"], { 0: CSV_SRC }),
        makeIncoming([pdfLot], ["broker-1099b.pdf"], { 0: PDF_SRC }),
      );
      for (const [dir, merged] of [
        ["pdf->csv", pdfThenCsv],
        ["csv->pdf", csvThenPdf],
      ] as const) {
        expect(merged.taxInput.capitalLots, `${label}: ${dir}`).toHaveLength(1);
        expect(merged.taxInput.capitalLots?.[0]?.accountId).toBe("Z12341234");
        expect(engineCapitalTotals(merged.taxInput)).toEqual(singleTotals);
        expect(merged.importWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);
      }
    }
  });

  it("property: single-batch and cross-batch mixed PDF + CSV/XLSX/TXF merges conserve Form 8949 and Schedule D in both orders", async () => {
    const formats: readonly { format: Exclude<SourceFormat, "ai-pdf">; ext: string }[] = [
      { format: "csv", ext: "csv" },
      { format: "spreadsheet", ext: "xlsx" },
      { format: "txf", ext: "txf" },
    ];
    const brokerAliases: readonly [string, string][] = [
      ["Fidelity Brokerage Services", "National Financial Services"],
      ["Charles Schwab & Co.", "Schwab"],
      ["E*TRADE Securities", "Morgan Stanley"],
    ];
    await runAsyncProperty({
      name: "cross-batch-mixed-format-conservation",
      runs: 50,
      baseSeed: 0x2025_1099,
      generate: (rng) => {
        const proceedsCents = rng.cents(500, 50_000);
        const costBasisCents = rng.cents(100, 40_000);
        const lossCents = Math.max(0, costBasisCents - proceedsCents);
        return {
          isCrypto: rng.bool(),
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: lossCents > 0 && rng.bool() ? rng.int(1, lossCents) : 0,
          term: rng.pick(["short", "long"] as const),
          fmt: formats[rng.int(0, formats.length - 1)]!,
          alias: brokerAliases[rng.int(0, brokerAliases.length - 1)]!,
          maskedPdf: rng.bool(),
          legacyDraft: rng.bool(),
          fedWithheldCents: rng.bool() ? rng.cents(10, 1_500) : 0,
        };
      },
      check: async ({
        isCrypto,
        proceedsCents,
        costBasisCents,
        washSaleDisallowedCents,
        term,
        fmt,
        alias,
        maskedPdf,
        legacyDraft,
        fedWithheldCents,
      }) => {
        const baseFields: Partial<CapitalLot> = isCrypto
          ? {
              source: "crypto",
              broker: "Coinbase",
              description: "0.5 BTC",
              symbol: "BTC",
              term,
              proceedsCents,
              costBasisCents,
              washSaleDisallowedCents,
            }
          : {
              source: "1099-b",
              broker: alias[0],
              description: "50 SH BETA",
              symbol: "BETA",
              term,
              proceedsCents,
              costBasisCents,
              washSaleDisallowedCents,
            };
        const structuredLot = makeLot("struct-1", { ...baseFields, broker: isCrypto ? "Coinbase" : alias[1], accountId: "88994321" });
        const pdfLot = makeLot("pdf-1", {
          ...baseFields,
          accountId: maskedPdf ? "****4321" : undefined,
          ...(fedWithheldCents > 0 ? { box4FedWithheldCents: fedWithheldCents } : {}),
        });
        const expectedOracle = independentScheduleDOracle([{ ...structuredLot, box4FedWithheldCents: fedWithheldCents }]);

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
        const singleTotals = engineCapitalTotals(makeDraftInput([...single.tabularLots, ...single.reconciled.capitalLots]));
        expect(singleTotals).toMatchObject(expectedOracle);

        const pdfSrc: PdfSource = legacyDraft ? { uploadIndex: 0, physicalPage: 2 } : { uploadIndex: 0, physicalPage: 2, format: "ai-pdf" };
        const structSrc: PdfSource = legacyDraft ? { uploadIndex: 0 } : { uploadIndex: 0, format: fmt.format };
        const warnRe = isCrypto ? CROSS_FORMAT_CRYPTO_RE : CROSS_FORMAT_1099B_RE;

        const pdfFirst = mergeDraftBatch(
          makeBase([pdfLot], ["statement.pdf"], { 0: pdfSrc }),
          makeIncoming([structuredLot], [`export.${fmt.ext}`], { 0: structSrc }),
        );
        const structFirst = mergeDraftBatch(
          makeBase([structuredLot], [`export.${fmt.ext}`], { 0: structSrc }),
          makeIncoming([pdfLot], ["statement.pdf"], { 0: pdfSrc }),
        );
        for (const merged of [pdfFirst, structFirst]) {
          expect(merged.taxInput.capitalLots).toHaveLength(1);
          expect(merged.taxInput.capitalLots?.[0]?.accountId).toBe("88994321");
          expect(engineCapitalTotals(merged.taxInput)).toEqual(singleTotals);
          expect(merged.importWarnings.filter((w) => warnRe.test(w.message))).toHaveLength(1);
        }
      },
    });
  });

  it("property: preserves legitimately distinct identical lots via 1-to-1 multiset reconciliation in both arrival orders", () => {
    runProperty({
      name: "cross-batch-multiset-distinct-lots",
      runs: 40,
      baseSeed: 0x2025_2026,
      generate: (rng) => ({
        csvCount: rng.int(1, 4),
        pdfCount: rng.int(1, 4),
        proceedsCents: rng.cents(500, 10_000),
        costBasisCents: rng.cents(200, 8_000),
      }),
      check: ({ csvCount, pdfCount, proceedsCents, costBasisCents }) => {
        const csvLots = Array.from({ length: csvCount }, (_, i) =>
          makeLot(`csv-${i}`, { accountId: "Z12341234", proceedsCents, costBasisCents }),
        );
        const pdfLots = Array.from({ length: pdfCount }, (_, i) =>
          makeLot(`pdf-${i}`, { accountId: "****1234", proceedsCents, costBasisCents }),
        );
        const csvSources = Object.fromEntries(csvLots.map((_, i) => [i, CSV_SRC]));
        const pdfSources = Object.fromEntries(
          pdfLots.map((_, i) => [i, { uploadIndex: 0, physicalPage: i + 1, format: "ai-pdf" as const }]),
        );
        const expectedCount = Math.max(csvCount, pdfCount);
        const expectedOracle = independentScheduleDOracle(
          Array.from({ length: expectedCount }, (_, i) => makeLot(`exp-${i}`, { proceedsCents, costBasisCents })),
        );

        const pdfFirst = mergeDraftBatch(makeBase(pdfLots, ["broker.pdf"], pdfSources), makeIncoming(csvLots, ["broker.csv"], csvSources));
        const csvFirst = mergeDraftBatch(makeBase(csvLots, ["broker.csv"], csvSources), makeIncoming(pdfLots, ["broker.pdf"], pdfSources));
        for (const merged of [pdfFirst, csvFirst]) {
          expect(merged.taxInput.capitalLots).toHaveLength(expectedCount);
          expect(engineCapitalTotals(merged.taxInput)).toMatchObject(expectedOracle);
        }
      },
    });
  });

  it("keeps distinct accounts, brokers, 1099-B vs 1099-DA, and Box C/F lots isolated without false drops", () => {
    const cases: Array<[string, CapitalLot, CapitalLot]> = [
      [
        "distinct verified accounts same ticker same day",
        makeLot("pdf", { accountId: "Z12341234" }),
        makeLot("csv", { accountId: "Z99999999" }),
      ],
      ["conflicting masked accounts", makeLot("pdf", { accountId: "****1234" }), makeLot("csv", { accountId: "Z99999999" })],
      [
        "conflicting known brokers",
        makeLot("pdf", { broker: "Fidelity", accountId: "****1234" }),
        makeLot("csv", { broker: "Charles Schwab", accountId: "Z12341234" }),
      ],
      [
        "reported vs unreported on 1099-B",
        makeLot("pdf", { accountId: "****1234", reportedOn1099B: false }),
        makeLot("csv", { accountId: "Z12341234", reportedOn1099B: true }),
      ],
      [
        "1099-B vs 1099-DA crypto isolation",
        makeLot("pdf", { source: "crypto", broker: "Robinhood", accountId: "****1234" }),
        makeLot("csv", { source: "1099-b", broker: "Robinhood", accountId: "Z12341234" }),
      ],
      [
        "different owners on same broker",
        makeLot("pdf", { owner: "primary", accountId: "****1234" }),
        makeLot("csv", { owner: "spouse", accountId: "Z12341234" }),
      ],
    ];
    const extra: Partial<TaxReturnInputDraft> = { filingStatus: "mfj" };
    for (const [label, pdfLot, csvLot] of cases) {
      const expected = independentScheduleDOracle([pdfLot, csvLot]);
      const pdfFirst = mergeDraftBatch(
        makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }, 10_000_000, extra),
        makeIncoming([csvLot], ["broker.csv"], { 0: CSV_SRC }, extra),
      );
      const csvFirst = mergeDraftBatch(
        makeBase([csvLot], ["broker.csv"], { 0: CSV_SRC }, 10_000_000, extra),
        makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }, extra),
      );
      for (const [dir, merged] of [
        ["pdf->csv", pdfFirst],
        ["csv->pdf", csvFirst],
      ] as const) {
        expect(merged.taxInput.capitalLots, `${label}: ${dir}`).toHaveLength(2);
        expect(engineCapitalTotals(merged.taxInput), `${label}: ${dir}`).toMatchObject(expected);
        expect(
          merged.importWarnings.some((w) => CROSS_FORMAT_1099B_RE.test(w.message) || CROSS_FORMAT_CRYPTO_RE.test(w.message)),
          label,
        ).toBe(false);
      }
    }
  });

  it("handles exact file replay cleanly and avoids false withholding conflicts when a mixed batch upgrades account identity", () => {
    const csvLot = makeLot("csv-1", { accountId: undefined, box4FedWithheldCents: 10_000 });
    const csvReplay = mergeDraftBatch(
      makeBase([csvLot], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([csvLot], ["broker.csv"], { 0: CSV_SRC }),
    );
    expect(csvReplay.taxInput.capitalLots).toHaveLength(1);
    expect(csvReplay.stats.recordsAdded).toBe(0);
    expect(csvReplay.importWarnings).toEqual([]);

    const pdfLot = makeLot("pdf-1", { accountId: "Z12341234", box4FedWithheldCents: 10_000 });
    const pdfReplay = mergeDraftBatch(
      makeBase([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
      makeIncoming([pdfLot], ["broker.pdf"], { 0: PDF_SRC }),
    );
    expect(pdfReplay.taxInput.capitalLots).toHaveLength(1);
    expect(pdfReplay.stats.recordsAdded).toBe(0);
    expect(pdfReplay.importWarnings).toEqual([]);

    const mixedReplayAndPdf = mergeDraftBatch(
      makeBase([csvLot], ["broker.csv"], { 0: CSV_SRC }),
      makeIncoming([csvLot, pdfLot], ["broker.csv", "broker.pdf"], {
        0: CSV_SRC,
        1: { uploadIndex: 1, physicalPage: 1, format: "ai-pdf" },
      }),
    );
    expect(mixedReplayAndPdf.taxInput.capitalLots).toHaveLength(1);
    expect(mixedReplayAndPdf.taxInput.capitalLots?.[0]?.accountId).toBe("Z12341234");
    expect(mixedReplayAndPdf.taxInput.capitalLots?.[0]?.box4FedWithheldCents).toBe(10_000);
    expect(mixedReplayAndPdf.importWarnings.some((w) => WITHHOLDING_CONFLICT_RE.test(w.message))).toBe(false);
  });

  it("lets corrected 1099-B/1099-DA PDF or CSV supersede normal lots cleanly without stale withholding carryover", () => {
    const normalCsv = makeLot("csv-orig", { accountId: "Z12341234", box4FedWithheldCents: 50_000 });
    const correctedPdf = makeLot("pdf-corr", { accountId: "****1234", corrected: true, box4FedWithheldCents: 0 });
    const normalPdf = makeLot("pdf-orig", { accountId: "****1234", box4FedWithheldCents: 50_000 });
    const correctedCsv = makeLot("csv-corr", { accountId: "Z12341234", corrected: true, box4FedWithheldCents: 0 });

    const supersedingPairs = [
      mergeDraftBatch(makeBase([normalCsv], ["broker.csv"], { 0: CSV_SRC }), makeIncoming([correctedPdf], ["corr.pdf"], { 0: PDF_SRC })),
      mergeDraftBatch(makeBase([correctedPdf], ["corr.pdf"], { 0: PDF_SRC }), makeIncoming([normalCsv], ["broker.csv"], { 0: CSV_SRC })),
      mergeDraftBatch(makeBase([normalPdf], ["broker.pdf"], { 0: PDF_SRC }), makeIncoming([correctedCsv], ["corr.csv"], { 0: CSV_SRC })),
      mergeDraftBatch(makeBase([normalCsv], ["broker.csv"], { 0: CSV_SRC }), makeIncoming([correctedCsv], ["corr.csv"], { 0: CSV_SRC })),
    ];
    for (const merged of supersedingPairs) {
      expect(merged.taxInput.capitalLots).toHaveLength(1);
      expect(merged.taxInput.capitalLots?.[0]?.corrected).toBe(true);
      expect(merged.taxInput.capitalLots?.[0]?.box4FedWithheldCents).toBe(0);
    }

    const bothCorrected = mergeDraftBatch(
      makeBase([correctedPdf], ["corr.pdf"], { 0: PDF_SRC }),
      makeIncoming([correctedCsv], ["corr.csv"], { 0: CSV_SRC }),
    );
    expect(bothCorrected.taxInput.capitalLots).toHaveLength(1);
    expect(bothCorrected.taxInput.capitalLots?.[0]?.accountId).toBe("Z12341234");
    expect(bothCorrected.importWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);
  });

  it("remaps recordSources.capitalLots cleanly, preserves withholding and verified accounts, and round-trips snapshots with format", async () => {
    const pdfDrop1 = makeLot("pdf-drop-1", {
      accountId: "88994321",
      description: "10 SH ALPHA",
      proceedsCents: 500_000,
      costBasisCents: 300_000,
      box4FedWithheldCents: 15_000,
      state: "NC",
      box16StateWithholdingCents: 3_000,
    });
    const pdfKeep = makeLot("pdf-keep", {
      accountId: "****4321",
      description: "20 SH GAMMA",
      proceedsCents: 700_000,
      costBasisCents: 400_000,
    });
    const pdfDrop2 = makeLot("pdf-drop-2", {
      accountId: "****4321",
      accountLast4: "4321",
      description: "30 SH DELTA",
      proceedsCents: 900_000,
      costBasisCents: 600_000,
      box4FedWithheldCents: 20_000,
    });
    const csv1 = makeLot("csv-1", { accountId: undefined, description: "10 SH ALPHA", proceedsCents: 500_000, costBasisCents: 300_000 });
    const csv2 = makeLot("csv-2", {
      accountId: "88994321",
      description: "30 SH DELTA",
      proceedsCents: 900_000,
      costBasisCents: 600_000,
      box4FedWithheldCents: 12_000,
    });

    const merged = mergeDraftBatch(
      makeBase([pdfDrop1, pdfKeep, pdfDrop2], ["broker-1099b.pdf"], {
        0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" },
        1: { uploadIndex: 0, physicalPage: 2, format: "ai-pdf" },
        2: { uploadIndex: 0, physicalPage: 3, format: "ai-pdf" },
      }),
      makeIncoming([csv1, csv2], ["broker-1099b.csv"], { 0: CSV_SRC, 1: CSV_SRC }),
      { remapSource: (src) => ({ ...src, uploadIndex: src.uploadIndex + 1 }) },
    );

    expect(merged.taxInput.capitalLots).toHaveLength(3);
    expect(merged.taxInput.capitalLots?.map((lot) => lot.description)).toEqual(["20 SH GAMMA", "10 SH ALPHA", "30 SH DELTA"]);
    expect(merged.records.capitalLots).toEqual({
      0: { uploadIndex: 0, physicalPage: 2, format: "ai-pdf" },
      1: { uploadIndex: 1, format: "csv" },
      2: { uploadIndex: 1, format: "csv" },
    });
    expect(merged.taxInput.capitalLots?.[1]?.accountId).toBe("88994321");
    expect(merged.taxInput.capitalLots?.[1]?.box4FedWithheldCents).toBe(15_000);
    expect(merged.taxInput.capitalLots?.[1]?.box16StateWithholdingCents).toBe(3_000);
    expect(merged.taxInput.capitalLots?.[2]?.box4FedWithheldCents).toBe(12_000);
    expect(merged.taxInput.capitalLots?.[2]?.accountLast4).toBe("4321");
    expect(merged.importWarnings.some((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toBe(true);
    expect(merged.importWarnings.some((w) => WITHHOLDING_CONFLICT_RE.test(w.message))).toBe(true);

    const serialized = await serializeSnapshot({
      options: { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" },
      taxInput: merged.taxInput,
      confirmations: {},
      importWarnings: merged.importWarnings,
      importSources: { records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: merged.records.capitalLots ?? {} } },
    });
    expect(serialized.ok).toBe(true);
    if (!serialized.ok) return;
    const restored = await parseSnapshot(serialized.value);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.value.importSources?.records?.capitalLots).toEqual(merged.records.capitalLots);
  });

  it("keeps both lots and emits an ambiguous duplicate warning for same-format distinct files with masked or omitted accounts", () => {
    const samePdfMasked = mergeDraftBatch(
      makeBase([makeLot("pdf-a", { accountId: "****1234" })], ["broker-a.pdf"], { 0: PDF_SRC }),
      makeIncoming([makeLot("pdf-b", { accountId: "****1234" })], ["broker-b.pdf"], { 0: PDF_SRC }),
    );
    expect(samePdfMasked.taxInput.capitalLots).toHaveLength(2);
    expect(samePdfMasked.importWarnings.some((w) => AMBIGUOUS_MASKED_RE.test(w.message))).toBe(true);

    const sameCsvFullVsMasked = mergeDraftBatch(
      makeBase([makeLot("csv-a", { accountId: "Z12341234" })], ["acct-a.csv"], { 0: CSV_SRC }),
      makeIncoming([makeLot("csv-b", { accountId: "****1234" })], ["acct-b.csv"], { 0: CSV_SRC }),
    );
    expect(sameCsvFullVsMasked.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvFullVsMasked.importWarnings.some((w) => AMBIGUOUS_MASKED_RE.test(w.message))).toBe(true);

    const sameCsvFullVsOmitted = mergeDraftBatch(
      makeBase([makeLot("csv-a", { accountId: "Z12341234" })], ["acct-a.csv"], { 0: CSV_SRC }),
      makeIncoming([makeLot("csv-b", { accountId: undefined })], ["acct-b.csv"], { 0: CSV_SRC }),
    );
    expect(sameCsvFullVsOmitted.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvFullVsOmitted.importWarnings.some((w) => AMBIGUOUS_UNVERIFIED_RE.test(w.message))).toBe(true);

    const sameCsvConflictingBrokers = mergeDraftBatch(
      makeBase([makeLot("csv-a", { broker: "Fidelity", accountId: "****1234" })], ["fid.csv"], { 0: CSV_SRC }),
      makeIncoming([makeLot("csv-b", { broker: "Charles Schwab", accountId: "****1234" })], ["schwab.csv"], { 0: CSV_SRC }),
    );
    expect(sameCsvConflictingBrokers.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvConflictingBrokers.importWarnings).toHaveLength(0);
  });
});
