import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { patchAwareContent } from "../helpers/native-patch-stub.js";
import { detail, envelope } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;

async function buildPdfWithPageWidths(widths: readonly number[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  for (const width of widths) pdf.addPage([width, 600]);
  return pdf.save({ addDefaultPage: false, updateFieldAppearances: false });
}

function makeNativeFetch(payloadByWidth: ReadonlyMap<number, object>): typeof fetch {
  return async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    const fileData: string = body.messages[1].content[1].file.file_data;
    const single = await PDFDocument.load(fileData, { updateMetadata: false });
    const width = single.getPage(0).getWidth();
    const payload = payloadByWidth.get(width);
    if (!payload) throw new Error(`No synthetic payload registered for page width ${width}`);
    const content = patchAwareContent(body.messages[1].content[0].text, payload);
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.002 } });
  };
}

describe("Native PDF page hashing and capital lot deduplication", () => {
  it("computes deterministic SHA-256 pageIdentity hashes for identical pages and distinct hashes for different pages", async () => {
    const bytesA = await buildPdfWithPageWidths([400, 420]);
    const bytesCopy = new Uint8Array(bytesA);
    const bytesOverlap = await buildPdfWithPageWidths([420]);
    const [docA, docCopy, docOverlap] = await Promise.all([
      openNativePdf(bytesA, 10),
      openNativePdf(bytesCopy, 10),
      openNativePdf(bytesOverlap, 10),
    ]);
    const pageA0 = await docA.page?.(0);
    const pageA1 = await docA.page?.(1);
    const pageCopy0 = await docCopy.page?.(0);
    const pageOverlap0 = await docOverlap.page?.(0);
    expect(pageA0?.pageIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(pageA1?.pageIdentity).toMatch(/^[a-f0-9]{64}$/);
    expect(pageA0?.pageIdentity).toBe(pageCopy0?.pageIdentity);
    expect(pageA1?.pageIdentity).toBe(pageOverlap0?.pageIdentity);
    expect(pageA0?.pageIdentity).not.toBe(pageA1?.pageIdentity);
  });

  it("collapses duplicate 1099-B and 1099-DIV records from byte-identical brokerage PDFs and preserves Schedule D accuracy", async () => {
    const pdfBytes = await buildPdfWithPageWidths([400]);
    const baseLot = {
      ...detail,
      payerOrEmployerName: "Fidelity Brokerage",
      description: "100 SH VTI",
      dateAcquired: "2024-01-15",
      dateSold: "2025-06-20",
      term: "long",
      form8949Box: "D",
      proceeds: "25000.00",
      basis: "15000.00",
    };
    const payload = {
      ...envelope,
      form1099Divs: [
        {
          payerOrEmployerName: "Fidelity Brokerage",
          accountLast4: "4321",
          box1aOrdinaryDividends: "1000.00",
          box1bQualifiedDividends: "800.00",
        },
      ],
      capitalLots: [baseLot],
    };
    const config = {
      apiKey: "stub",

      fetchImpl: makeNativeFetch(new Map([[400, payload]])),
    };
    const result = await ingestDocuments(
      [
        { filename: "fidelity-2025.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 },
        { filename: "fidelity-2025-copy.pdf", mimeType: "application/pdf", content: new Uint8Array(pdfBytes), uploadIndex: 1 },
      ],
      "duplicate-broker-pdf",
      2025,
      { decisionsConfig: config, extractorConfig: config, concurrency: 2, filingStatus: "single", state: "none" },
    );
    expect(result.taxInput.form1099Divs).toHaveLength(1);
    expect(result.taxInput.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(100_000);
    expect(result.taxInput.capitalLots).toHaveLength(1);
    expect(result.taxInput.capitalLots[0]?.proceedsCents).toBe(2_500_000);
    expect(result.taxInput.capitalLots[0]?.costBasisCents).toBe(1_500_000);
    expect(result.duplicatesDropped).toBe(2);
    expect(
      result.importWarnings.some(
        (w) => w.message.includes("duplicate Form 1099-B lot") && w.message.includes("collapsed as an identical duplicate"),
      ),
    ).toBe(true);
    expect(result.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(false);

    const calc = calculateReturn(result.taxInput);
    expect(calc.invariants).toEqual([]);
    expect(calc.federal.scheduleD.longTermProceedsCents).toBe(2_500_000);
    expect(calc.federal.scheduleD.longTermBasisCents).toBe(1_500_000);
    expect(calc.federal.scheduleD.netLongTermGainLossCents).toBe(1_000_000);
  });

  it("collapses duplicate 1099-DA digital-asset lots from byte-identical PDFs and increments duplicatesDropped", async () => {
    const pdfBytes = await buildPdfWithPageWidths([405]);
    const cryptoLotA = {
      ...detail,
      source: "crypto",
      payerOrEmployerName: "Coinbase",
      description: "0.25 BTC",
      dateAcquired: "2024-02-01",
      dateSold: "2025-07-10",
      term: "long",
      form8949Box: "J",
      proceeds: "18000.00",
      basis: "12000.00",
    };
    const cryptoLotB = { ...cryptoLotA, description: "2.0 ETH", proceeds: "6000.00", basis: "4500.00" };
    const config = {
      apiKey: "stub",

      fetchImpl: makeNativeFetch(new Map([[405, { ...envelope, capitalLots: [cryptoLotA, cryptoLotB] }]])),
    };
    const result = await ingestDocuments(
      [
        { filename: "coinbase-1099da.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 },
        { filename: "coinbase-1099da-copy.pdf", mimeType: "application/pdf", content: new Uint8Array(pdfBytes), uploadIndex: 1 },
      ],
      "duplicate-1099da-pdf",
      2025,
      { decisionsConfig: config, extractorConfig: config, concurrency: 2, filingStatus: "single", state: "none" },
    );
    expect(result.taxInput.capitalLots).toHaveLength(2);
    expect(result.taxInput.capitalLots.map((l) => l.proceedsCents)).toEqual([1_800_000, 600_000]);
    expect(result.duplicatesDropped).toBe(2);
    expect(
      result.importWarnings.some(
        (w) => w.message.includes("2 duplicate Form 1099-DA lots") && w.message.includes("collapsed as identical duplicates"),
      ),
    ).toBe(true);
    expect(result.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(false);
  });

  it("deduplicates repeated pages in partial PDF overlap while keeping lots from unique pages", async () => {
    const fullStatement = await buildPdfWithPageWidths([410, 411, 412]);
    const repeatedPage = await buildPdfWithPageWidths([411]);
    const lotFor = (ticker: string, proceeds: string, basis: string) => ({
      ...detail,
      payerOrEmployerName: "Schwab",
      description: ticker,
      dateAcquired: "2024-03-01",
      dateSold: "2025-04-01",
      term: "long",
      form8949Box: "D",
      proceeds,
      basis,
    });
    const config = {
      apiKey: "stub",

      fetchImpl: makeNativeFetch(
        new Map([
          [410, { ...envelope, capitalLots: [lotFor("AAPL", "5000.00", "3000.00")] }],
          [411, { ...envelope, capitalLots: [lotFor("MSFT", "8000.00", "5000.00")] }],
          [412, { ...envelope, capitalLots: [lotFor("GOOG", "7000.00", "4000.00")] }],
        ]),
      ),
    };
    const result = await ingestDocuments(
      [
        { filename: "schwab-full.pdf", mimeType: "application/pdf", content: fullStatement, uploadIndex: 0 },
        { filename: "schwab-page2.pdf", mimeType: "application/pdf", content: repeatedPage, uploadIndex: 1 },
      ],
      "partial-overlap-pdf",
      2025,
      { decisionsConfig: config, extractorConfig: config, concurrency: 2, filingStatus: "single", state: "none" },
    );
    expect(result.taxInput.capitalLots).toHaveLength(3);
    expect(result.taxInput.capitalLots.map((l) => l.proceedsCents)).toEqual([500_000, 800_000, 700_000]);
    expect(result.duplicatesDropped).toBe(1);
    expect(result.importWarnings.some((w) => w.message.includes("1 duplicate Form 1099-B lot"))).toBe(true);
    expect(result.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(false);
  });

  it("keeps two identical lots printed on the same PDF page and keeps identical lots on distinct PDF pages with overlap warning", async () => {
    const samePagePdf = await buildPdfWithPageWidths([420]);
    const distinctPdfA = await buildPdfWithPageWidths([421]);
    const distinctPdfB = await buildPdfWithPageWidths([422]);
    const identicalLot = {
      ...detail,
      payerOrEmployerName: "Vanguard",
      description: "50 SH VOO",
      dateAcquired: "2024-01-10",
      dateSold: "2025-05-15",
      term: "long",
      form8949Box: "D",
      proceeds: "20000.00",
      basis: "14000.00",
    };

    const samePageConfig = {
      apiKey: "stub",

      fetchImpl: makeNativeFetch(new Map([[420, { ...envelope, capitalLots: [identicalLot, identicalLot] }]])),
    };
    const samePageResult = await ingestDocuments(
      [{ filename: "vanguard-same-page.pdf", mimeType: "application/pdf", content: samePagePdf, uploadIndex: 0 }],
      "same-page-identical-lots",
      2025,
      { decisionsConfig: samePageConfig, extractorConfig: samePageConfig, concurrency: 1, filingStatus: "single", state: "none" },
    );
    expect(samePageResult.taxInput.capitalLots).toHaveLength(2);
    expect(samePageResult.duplicatesDropped).toBe(0);
    expect(samePageResult.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(false);

    const distinctConfig = {
      apiKey: "stub",

      fetchImpl: makeNativeFetch(
        new Map([
          [421, { ...envelope, capitalLots: [identicalLot] }],
          [422, { ...envelope, capitalLots: [identicalLot] }],
        ]),
      ),
    };
    const distinctResult = await ingestDocuments(
      [
        { filename: "vanguard-acct-a.pdf", mimeType: "application/pdf", content: distinctPdfA, uploadIndex: 0 },
        { filename: "vanguard-acct-b.pdf", mimeType: "application/pdf", content: distinctPdfB, uploadIndex: 1 },
      ],
      "distinct-pages-identical-lots",
      2025,
      { decisionsConfig: distinctConfig, extractorConfig: distinctConfig, concurrency: 2, filingStatus: "single", state: "none" },
    );
    expect(distinctResult.taxInput.capitalLots).toHaveLength(2);
    expect(distinctResult.duplicatesDropped).toBe(0);
    expect(distinctResult.importWarnings.some((w) => w.message.includes("Possible PDF sales overlap"))).toBe(true);
  });

  it("property: duplicate brokerage uploads preserve exact Schedule D gain/loss across random lot amounts", async () => {
    const pdfBytes = await buildPdfWithPageWidths([430]);
    const cases: Array<{ proceedsCents: number; basisCents: number; divCents: number }> = [];
    runProperty({
      name: "generate duplicate brokerage cases",
      runs: 8,
      baseSeed: 0x1099_d001,
      generate: (rng) => ({ proceedsCents: rng.cents(500, 50_000), basisCents: rng.cents(500, 50_000), divCents: rng.cents(50, 5_000) }),
      check: (sample) => {
        cases.push(sample);
      },
    });
    for (const { proceedsCents, basisCents, divCents } of cases) {
      const payload = {
        ...envelope,
        form1099Divs: [{ payerOrEmployerName: "Fidelity", accountLast4: "9999", box1aOrdinaryDividends: dollars(divCents) }],
        capitalLots: [
          {
            ...detail,
            payerOrEmployerName: "Fidelity",
            description: "10 SH SPY",
            dateAcquired: "2024-01-05",
            dateSold: "2025-08-05",
            term: "long",
            form8949Box: "D",
            proceeds: dollars(proceedsCents),
            basis: dollars(basisCents),
          },
        ],
      };
      const config = {
        apiKey: "stub",

        fetchImpl: makeNativeFetch(new Map([[430, payload]])),
      };
      const result = await ingestDocuments(
        [
          { filename: "broker.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 },
          { filename: "broker-dup.pdf", mimeType: "application/pdf", content: new Uint8Array(pdfBytes), uploadIndex: 1 },
        ],
        "prop-dup-broker",
        2025,
        { decisionsConfig: config, extractorConfig: config, concurrency: 2, filingStatus: "single", state: "none" },
      );
      expect(result.taxInput.form1099Divs).toHaveLength(1);
      expect(result.taxInput.capitalLots).toHaveLength(1);
      expect(result.duplicatesDropped).toBe(2);
      const calc = calculateReturn(result.taxInput);
      expect(calc.invariants).toEqual([]);
      expect(calc.federal.scheduleD.longTermProceedsCents).toBe(proceedsCents);
      expect(calc.federal.scheduleD.longTermBasisCents).toBe(basisCents);
      expect(calc.federal.scheduleD.netLongTermGainLossCents).toBe(proceedsCents - basisCents);
    }
  });
});
