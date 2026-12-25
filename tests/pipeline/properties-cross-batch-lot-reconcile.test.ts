import { describe, expect, it } from "vitest";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { type DraftMergeBase, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { PdfSource, SourceFormat } from "../../src/pipeline/types.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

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

function makeDraftInput(capitalLots: CapitalLot[], wagesCents = 10_000_000): TaxReturnInputDraft {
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
  lotSources?: Partial<Record<number, PdfSource>>,
  wagesCents = 10_000_000,
): DraftMergeBase {
  return {
    taxInput: makeDraftInput(capitalLots, wagesCents),
    audit: [],
    fileKeys,
    ...(lotSources ? { recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: lotSources } } : {}),
    importWarnings: [],
    totalCostUsd: 0,
  };
}

function federalTaxOf(input: TaxReturnInputDraft): number {
  return calculateReturn(TaxReturnInputSchema.parse(input)).federal.totalTaxCents;
}

const CROSS_FORMAT_1099B_RE = /PDF Form 1099-B lot\(s\) matched a CSV, spreadsheet, or TXF lot/;
const CROSS_FORMAT_CRYPTO_RE = /PDF digital-asset lot\(s\) matched a CSV, spreadsheet, or TXF lot/;
const WITHHOLDING_CONFLICT_RE = /different Form 1099-B or 1099-DA tax withholding/;
const AMBIGUOUS_MASKED_RE = /masked account identifier/;
const AMBIGUOUS_UNVERIFIED_RE = /no verified account identifier/;

describe("cross-batch capital lot reconciliation via shared broker-PDF reconciler", () => {
  it("matches single-batch lot count, warning, and federal tax ($14,949.00) across both upload orders and account variants", async () => {
    const csvLot = makeLot("csv-1", { accountId: "Z12341234" });
    const pdfMasked = makeLot("pdf-masked", { accountId: "****1234" });
    const pdfOmitted = makeLot("pdf-omitted", { accountId: undefined });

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
      const singleTax = federalTaxOf(makeDraftInput(singleLots));
      expect(singleLots, label).toHaveLength(1);
      expect(singleTax, label).toBe(1_494_900);
      expect(single.crossFormatWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);

      const pdfThenCsv = mergeDraftBatch(
        makeBase([pdfLot], ["broker-1099b.pdf"], { 0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" } }),
        {
          taxInput: makeDraftInput([csvLot], 0),
          fileKeys: ["broker-1099b.csv"],
          records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, format: "csv" } } },
        },
      );
      expect(pdfThenCsv.taxInput.capitalLots, `${label}: pdf->csv`).toHaveLength(1);
      expect(pdfThenCsv.taxInput.capitalLots?.[0]?.accountId).toBe("Z12341234");
      expect(federalTaxOf(pdfThenCsv.taxInput)).toBe(singleTax);
      expect(pdfThenCsv.importWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);

      const csvThenPdf = mergeDraftBatch(makeBase([csvLot], ["broker-1099b.csv"], { 0: { uploadIndex: 0, format: "csv" } }), {
        taxInput: makeDraftInput([pdfLot], 0),
        fileKeys: ["broker-1099b.pdf"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" } } },
      });
      expect(csvThenPdf.taxInput.capitalLots, `${label}: csv->pdf`).toHaveLength(1);
      expect(csvThenPdf.taxInput.capitalLots?.[0]?.accountId).toBe("Z12341234");
      expect(federalTaxOf(csvThenPdf.taxInput)).toBe(singleTax);
      expect(csvThenPdf.importWarnings.filter((w) => CROSS_FORMAT_1099B_RE.test(w.message))).toHaveLength(1);
    }
  });

  it("property: single-batch and cross-batch mixed PDF + CSV/XLSX/TXF merges agree across 1099-b and crypto in both upload orders", async () => {
    const formats: readonly { format: Exclude<SourceFormat, "ai-pdf">; ext: string }[] = [
      { format: "csv", ext: "csv" },
      { format: "spreadsheet", ext: "xlsx" },
      { format: "txf", ext: "txf" },
    ];
    await runAsyncProperty({
      name: "cross-batch-mixed-format-parity",
      runs: 40,
      baseSeed: 0x2025_1099,
      generate: (rng) => {
        const isCrypto = rng.bool();
        const proceedsCents = rng.cents(500, 50_000);
        const costBasisCents = rng.cents(100, 40_000);
        const fmt = formats[rng.int(0, formats.length - 1)]!;
        const maskedPdf = rng.bool();
        const legacyDraft = rng.bool();
        return { isCrypto, proceedsCents, costBasisCents, fmt, maskedPdf, legacyDraft };
      },
      check: async ({ isCrypto, proceedsCents, costBasisCents, fmt, maskedPdf, legacyDraft }) => {
        const baseFields: Partial<CapitalLot> = isCrypto
          ? { source: "crypto", broker: "Coinbase", description: "0.5 BTC", symbol: "BTC", proceedsCents, costBasisCents }
          : { source: "1099-b", broker: "Charles Schwab", description: "50 SH BETA", symbol: "BETA", proceedsCents, costBasisCents };
        const structuredLot = makeLot("struct-1", { ...baseFields, accountId: "88994321" });
        const pdfLot = makeLot("pdf-1", { ...baseFields, accountId: maskedPdf ? "****4321" : undefined });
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
        const singleTax = federalTaxOf(makeDraftInput([...single.tabularLots, ...single.reconciled.capitalLots]));
        const pdfSrc: PdfSource = legacyDraft ? { uploadIndex: 0, physicalPage: 2 } : { uploadIndex: 0, physicalPage: 2, format: "ai-pdf" };
        const structSrc: PdfSource = legacyDraft ? { uploadIndex: 0 } : { uploadIndex: 0, format: fmt.format };
        const warnRe = isCrypto ? CROSS_FORMAT_CRYPTO_RE : CROSS_FORMAT_1099B_RE;

        const pdfFirst = mergeDraftBatch(makeBase([pdfLot], ["statement.pdf"], { 0: pdfSrc }), {
          taxInput: makeDraftInput([structuredLot], 0),
          fileKeys: [`export.${fmt.ext}`],
          records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: structSrc } },
        });
        const structFirst = mergeDraftBatch(makeBase([structuredLot], [`export.${fmt.ext}`], { 0: structSrc }), {
          taxInput: makeDraftInput([pdfLot], 0),
          fileKeys: ["statement.pdf"],
          records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: pdfSrc } },
        });
        for (const merged of [pdfFirst, structFirst]) {
          expect(merged.taxInput.capitalLots).toHaveLength(1);
          expect(merged.taxInput.capitalLots?.[0]?.accountId).toBe("88994321");
          expect(federalTaxOf(merged.taxInput)).toBe(singleTax);
          expect(merged.importWarnings.filter((w) => warnRe.test(w.message))).toHaveLength(1);
        }
      },
    });
  });

  it("remaps recordSources.capitalLots cleanly when existing PDF lots are removed and preserves withholding and verified accounts", () => {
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
      {
        taxInput: makeDraftInput([csv1, csv2], 0),
        fileKeys: ["broker-1099b.csv"],
        records: {
          w2s: {},
          form1099Ints: {},
          form1099Divs: {},
          capitalLots: { 0: { uploadIndex: 0, format: "csv" }, 1: { uploadIndex: 0, format: "csv" } },
        },
      },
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
  });

  it("keeps both lots without false drops when verified accounts, masked accounts, brokers, or Box C/F reporting conflict", () => {
    const cases: Array<[string, CapitalLot, CapitalLot]> = [
      ["conflicting verified accounts", makeLot("pdf", { accountId: "Z12341234" }), makeLot("csv", { accountId: "Z99999999" })],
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
    ];
    for (const [label, pdfLot, csvLot] of cases) {
      const pdfFirst = mergeDraftBatch(makeBase([pdfLot], ["broker.pdf"], { 0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" } }), {
        taxInput: makeDraftInput([csvLot], 0),
        fileKeys: ["broker.csv"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, format: "csv" } } },
      });
      const csvFirst = mergeDraftBatch(makeBase([csvLot], ["broker.csv"], { 0: { uploadIndex: 0, format: "csv" } }), {
        taxInput: makeDraftInput([pdfLot], 0),
        fileKeys: ["broker.pdf"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" } } },
      });
      expect(pdfFirst.taxInput.capitalLots, `${label}: pdf->csv`).toHaveLength(2);
      expect(csvFirst.taxInput.capitalLots, `${label}: csv->pdf`).toHaveLength(2);
      expect(
        pdfFirst.importWarnings.some((w) => CROSS_FORMAT_1099B_RE.test(w.message)),
        label,
      ).toBe(false);
      expect(
        csvFirst.importWarnings.some((w) => CROSS_FORMAT_1099B_RE.test(w.message)),
        label,
      ).toBe(false);
    }
  });

  it("keeps both lots and emits an ambiguous duplicate warning for same-format distinct files with masked or omitted accounts", () => {
    const samePdfMasked = mergeDraftBatch(
      makeBase([makeLot("pdf-a", { accountId: "****1234" })], ["broker-a.pdf"], {
        0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" },
      }),
      {
        taxInput: makeDraftInput([makeLot("pdf-b", { accountId: "****1234" })], 0),
        fileKeys: ["broker-b.pdf"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, physicalPage: 1, format: "ai-pdf" } } },
      },
    );
    expect(samePdfMasked.taxInput.capitalLots).toHaveLength(2);
    expect(samePdfMasked.importWarnings.some((w) => AMBIGUOUS_MASKED_RE.test(w.message))).toBe(true);

    const sameCsvFullVsMasked = mergeDraftBatch(
      makeBase([makeLot("csv-a", { accountId: "Z12341234" })], ["acct-a.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
      {
        taxInput: makeDraftInput([makeLot("csv-b", { accountId: "****1234" })], 0),
        fileKeys: ["acct-b.csv"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, format: "csv" } } },
      },
    );
    expect(sameCsvFullVsMasked.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvFullVsMasked.importWarnings.some((w) => AMBIGUOUS_MASKED_RE.test(w.message))).toBe(true);

    const sameCsvFullVsOmitted = mergeDraftBatch(
      makeBase([makeLot("csv-a", { accountId: "Z12341234" })], ["acct-a.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
      {
        taxInput: makeDraftInput([makeLot("csv-b", { accountId: undefined })], 0),
        fileKeys: ["acct-b.csv"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, format: "csv" } } },
      },
    );
    expect(sameCsvFullVsOmitted.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvFullVsOmitted.importWarnings.some((w) => AMBIGUOUS_UNVERIFIED_RE.test(w.message))).toBe(true);

    const sameCsvConflictingBrokers = mergeDraftBatch(
      makeBase([makeLot("csv-a", { broker: "Fidelity", accountId: "****1234" })], ["fid.csv"], { 0: { uploadIndex: 0, format: "csv" } }),
      {
        taxInput: makeDraftInput([makeLot("csv-b", { broker: "Charles Schwab", accountId: "****1234" })], 0),
        fileKeys: ["schwab.csv"],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: { 0: { uploadIndex: 0, format: "csv" } } },
      },
    );
    expect(sameCsvConflictingBrokers.taxInput.capitalLots).toHaveLength(2);
    expect(sameCsvConflictingBrokers.importWarnings).toHaveLength(0);
  });
});
