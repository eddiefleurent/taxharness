import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { reconcileIngestRecords } from "../../src/pipeline/broker-pdf-lifecycle.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { IngestDocument } from "../../src/pipeline/types.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type CapitalLot, CapitalLotSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { csvDoc, dollars, xlsxDoc } from "../helpers/dedup-upload-fixtures.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { patchAwareContent } from "../helpers/native-patch-stub.js";
import { envelope } from "../helpers/properties-native-pdf-ingest-helpers.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

interface BrokerSale {
  description: string;
  acquired: string;
  sold: string;
  term: "short" | "long";
  covered: boolean;
  proceedsCents: number;
  basisCents: number;
  washSaleCents?: number;
}

const pdfSale = (sale: BrokerSale, options: { broker?: string; accountLast4?: string; ownerHint?: "primary" | "spouse" } = {}) => ({
  source: "1099-b",
  form8949Box: sale.term === "short" ? (sale.covered ? "A" : "B") : sale.covered ? "D" : "E",
  payerOrEmployerName: options.broker ?? "Charles Schwab",
  ...(options.accountLast4 ? { accountLast4: options.accountLast4 } : {}),
  ...(options.ownerHint ? { ownerHint: options.ownerHint } : {}),
  description: sale.description,
  dateAcquired: sale.acquired,
  dateSold: sale.sold,
  term: sale.term,
  covered: sale.covered,
  proceeds: dollars(sale.proceedsCents),
  basis: dollars(sale.basisCents),
  washSale: dollars(sale.washSaleCents ?? 0),
  gainLoss: dollars(sale.proceedsCents - sale.basisCents + (sale.washSaleCents ?? 0)),
});

const salesCsv = (sales: readonly BrokerSale[], account?: string): string => {
  const header = account
    ? "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered,Account"
    : "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered";
  const rows = sales.map((sale) => {
    const base = [
      sale.description,
      sale.acquired,
      sale.sold,
      `$${dollars(sale.proceedsCents)}`,
      `$${dollars(sale.basisCents)}`,
      `$${dollars(sale.washSaleCents ?? 0)}`,
      sale.term === "short" ? "Short Term" : "Long Term",
      sale.covered ? "Yes" : "No",
    ];
    return account ? [...base, account].join(",") : base.join(",");
  });
  return [header, ...rows].join("\n");
};

const salesXlsx = (sales: readonly BrokerSale[], account?: string) =>
  makeXlsx([
    {
      name: "1099-B",
      rows: [
        account
          ? ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale", "Term", "Covered", "Account"]
          : ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale", "Term", "Covered"],
        ...sales.map((sale) => [
          sale.description,
          sale.acquired,
          sale.sold,
          `$${dollars(sale.proceedsCents)}`,
          `$${dollars(sale.basisCents)}`,
          `$${dollars(sale.washSaleCents ?? 0)}`,
          sale.term === "short" ? "Short Term" : "Long Term",
          sale.covered ? "Yes" : "No",
          ...(account ? [account] : []),
        ]),
      ],
    },
  ]);

const mdy = (iso: string): string => {
  const [year, month, day] = iso.split("-");
  return `${month}/${day}/${year}`;
};

const salesTxf = (sales: readonly BrokerSale[], exporter: string): string => {
  const records = sales.map((sale) => {
    const code = sale.term === "short" ? (sale.covered ? 321 : 711) : sale.covered ? 323 : 713;
    return [
      "TD",
      `N${code}`,
      "C1",
      "L1",
      `P${sale.description}`,
      `D${mdy(sale.acquired)}`,
      `D${mdy(sale.sold)}`,
      `$${dollars(sale.basisCents)}`,
      `$${dollars(sale.proceedsCents)}`,
      "^",
    ].join("\n");
  });
  return `V042\nA${exporter}\nD12/31/2025\n^\n${records.join("\n")}\n`;
};

const txfDoc = (filename: string, content: string): IngestDocument => ({ filename, mimeType: "application/x-txf", content });

async function ingestOrdered(pagePayload: object, structured: readonly IngestDocument[], structuredFirst: boolean) {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  const bytes = await pdf.save();
  const fetchImpl: typeof fetch = async (_url, options) => {
    const body = JSON.parse(String(options?.body));
    const content = patchAwareContent(body.messages[1].content[0].text, pagePayload);
    return Response.json({ choices: [{ message: { content } }], usage: { cost: 0.002 } });
  };
  const config = { apiKey: "stub", fetchImpl };
  const pdfDocument: IngestDocument = { filename: "broker-1099b.pdf", mimeType: "application/pdf", content: bytes };
  const ordered = structuredFirst ? [...structured, pdfDocument] : [pdfDocument, ...structured];
  return ingestDocuments(
    ordered.map((doc, index) => ({ ...doc, uploadIndex: index })),
    "dedup-1099b",
    2025,
    { decisionsConfig: config, extractorConfig: config, concurrency: 1 },
  );
}

const oracleReturn = (sales: readonly BrokerSale[]) =>
  calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "none",
      capitalLots: sales.map((sale, index) => ({
        id: `oracle-${index}`,
        source: "1099-b",
        broker: "Oracle Broker",
        description: sale.description,
        term: sale.term,
        covered: sale.covered,
        dateAcquired: sale.acquired,
        dateSold: sale.sold,
        proceedsCents: sale.proceedsCents,
        costBasisCents: sale.basisCents,
        washSaleDisallowedCents: sale.washSaleCents ?? 0,
      })),
    }),
  );

describe("PDF plus structured 1099-B fallback deduplication", () => {
  it("property: native 1099-B PDF with masked or missing account plus CSV, XLSX, or TXF collapses in both upload orders", async () => {
    await runAsyncProperty({
      name: "pdf plus structured 1099-b collapses in every order",
      runs: 6,
      baseSeed: 0x1099_b501,
      generate: (rng) => ({
        sale: {
          description: "100 SH ACME CORP",
          acquired: "2025-01-15",
          sold: "2025-06-15",
          term: "short" as const,
          covered: true,
          proceedsCents: rng.int(1_500_000, 9_000_000),
          basisCents: rng.int(500_000, 1_400_000),
        },
        accountLast4: rng.bool() ? "4321" : undefined,
      }),
      check: async ({ sale, accountLast4 }) => {
        const expected = oracleReturn([sale]);
        const docs: readonly IngestDocument[] = [
          csvDoc("schwab-1099b.csv", salesCsv([sale], "88994321")),
          xlsxDoc("schwab-1099b.xlsx", salesXlsx([sale], "88994321")),
          txfDoc("schwab-1099b.txf", salesTxf([sale], "Charles Schwab")),
        ];
        const payload = { ...envelope, capitalLots: [pdfSale(sale, { broker: "Charles Schwab", accountLast4 })] };
        for (const doc of docs) {
          for (const structuredFirst of [false, true]) {
            const result = await ingestOrdered(payload, [doc], structuredFirst);
            expect(result.taxInput.capitalLots).toHaveLength(1);
            expect(result.duplicatesDropped).toBe(1);
            const matchedWarnings = result.importWarnings.filter((w) => /1 PDF Form 1099-B lot\(s\) matched/.test(w.message));
            expect(matchedWarnings).toHaveLength(1);
            for (const warning of matchedWarnings) {
              expect(warning.filename).toBe("Import");
              expect(warning.message).not.toMatch(/88994321|4321|Schwab|ACME|2025-01-15|2025-06-15/i);
            }
            expect(result.importWarnings.some((w) => /AI-extracted lot\(s\) match a structured lot/.test(w.message))).toBe(false);
            expect(result.importWarnings.some((w) => /Possible duplicate 1099-B/.test(w.message))).toBe(false);
            const actual = calculateReturn(result.taxInput);
            expect(actual.federal.agiCents).toBe(expected.federal.agiCents);
            expect(actual.federal.totalTaxCents).toBe(expected.federal.totalTaxCents);
          }
        }
      },
    });
  });

  it("retains both 1099-B lots when known brokers or account numbers conflict", async () => {
    const sale: BrokerSale = {
      description: "50 SH BETA INC",
      acquired: "2024-01-10",
      sold: "2025-07-15",
      term: "long",
      covered: true,
      proceedsCents: 4_000_000,
      basisCents: 1_500_000,
    };
    const expectedTwo = oracleReturn([sale, sale]);

    const conflictingBroker = await ingestOrdered(
      { ...envelope, capitalLots: [pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" })] },
      [csvDoc("fidelity-1099b.csv", salesCsv([sale], "88994321"))],
      false,
    );
    expect(conflictingBroker.taxInput.capitalLots).toHaveLength(2);
    expect(conflictingBroker.duplicatesDropped).toBe(0);
    expect(conflictingBroker.importWarnings.some((w) => /PDF Form 1099-B lot\(s\) matched/.test(w.message))).toBe(false);
    expect(calculateReturn(conflictingBroker.taxInput).federal.totalTaxCents).toBe(expectedTwo.federal.totalTaxCents);

    const conflictingAccount = await ingestOrdered(
      { ...envelope, capitalLots: [pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" })] },
      [csvDoc("schwab-1099b.csv", salesCsv([sale], "88999999"))],
      false,
    );
    expect(conflictingAccount.taxInput.capitalLots).toHaveLength(2);
    expect(conflictingAccount.duplicatesDropped).toBe(0);
    expect(conflictingAccount.importWarnings.some((w) => /PDF Form 1099-B lot\(s\) matched/.test(w.message))).toBe(false);
    expect(calculateReturn(conflictingAccount.taxInput).federal.totalTaxCents).toBe(expectedTwo.federal.totalTaxCents);
  });

  it("matches broker aliases and generic filenames, and preserves one-to-one claiming for repeated identical sales", async () => {
    const sale: BrokerSale = {
      description: "25 SH GAMMA ETF",
      acquired: "2025-02-01",
      sold: "2025-08-01",
      term: "short",
      covered: true,
      proceedsCents: 1_200_000,
      basisCents: 1_000_000,
    };
    const aliasMatch = await ingestOrdered(
      { ...envelope, capitalLots: [pdfSale(sale, { broker: "National Financial Services LLC", accountLast4: "7788" })] },
      [csvDoc("fidelity-2025.csv", salesCsv([sale]))],
      false,
    );
    expect(aliasMatch.taxInput.capitalLots).toHaveLength(1);
    expect(aliasMatch.duplicatesDropped).toBe(1);

    const genericMatch = await ingestOrdered(
      { ...envelope, capitalLots: [pdfSale(sale, { broker: "Vanguard Brokerage Services", accountLast4: "7788" })] },
      [csvDoc("trades.csv", salesCsv([sale], "99007788"))],
      true,
    );
    expect(genericMatch.taxInput.capitalLots).toHaveLength(1);
    expect(genericMatch.duplicatesDropped).toBe(1);

    const repeatedPdf = await ingestOrdered(
      {
        ...envelope,
        capitalLots: [
          pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" }),
          pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" }),
          pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" }),
        ],
      },
      [csvDoc("schwab-1099b.csv", salesCsv([sale], "88994321"))],
      false,
    );
    expect(repeatedPdf.taxInput.capitalLots).toHaveLength(3);
    expect(repeatedPdf.duplicatesDropped).toBe(1);
    expect(sumSafeCents(repeatedPdf.taxInput.capitalLots.map((lot) => lot.proceedsCents))).toBe(sale.proceedsCents * 3);

    const matchedPair = await ingestOrdered(
      {
        ...envelope,
        capitalLots: [
          pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" }),
          pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" }),
        ],
      },
      [csvDoc("schwab-1099b.csv", salesCsv([sale, sale], "88994321"))],
      false,
    );
    expect(matchedPair.taxInput.capitalLots).toHaveLength(2);
    expect(matchedPair.duplicatesDropped).toBe(2);
    expect(sumSafeCents(matchedPair.taxInput.capitalLots.map((lot) => lot.proceedsCents))).toBe(sale.proceedsCents * 2);

    const extraStructured = await ingestOrdered(
      { ...envelope, capitalLots: [pdfSale(sale, { broker: "Charles Schwab", accountLast4: "4321" })] },
      [csvDoc("schwab-1099b.csv", salesCsv([sale, sale], "88994321"))],
      true,
    );
    expect(extraStructured.taxInput.capitalLots).toHaveLength(2);
    expect(extraStructured.duplicatesDropped).toBe(1);
    expect(sumSafeCents(extraStructured.taxInput.capitalLots.map((lot) => lot.proceedsCents))).toBe(sale.proceedsCents * 2);
  });

  it("keeps distinct owners, sources, accounts, and non-matching sale details separate", async () => {
    const makeLot = (id: string, overrides: Partial<CapitalLot>): CapitalLot =>
      CapitalLotSchema.parse({
        id,
        source: "1099-b",
        broker: "Charles Schwab",
        description: "10 SH DELTA CORP",
        term: "short",
        covered: true,
        dateAcquired: "2025-01-10",
        dateSold: "2025-06-10",
        proceedsCents: 500_000,
        costBasisCents: 400_000,
        washSaleDisallowedCents: 0,
        ...overrides,
      });

    const reconcilePair = (extracted: CapitalLot[], structuredLots: CapitalLot[]) =>
      reconcileIngestRecords({
        deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
        extractedLots: extracted,
        structured: {
          structured1099Ints: [],
          structured1099Divs: [],
          capitalLots: structuredLots,
          pdfIncomeIdentities: new WeakMap(),
          tabularIncomeIdentities: new WeakMap(),
        },
        lifecycles: new WeakMap(),
      });

    for (const [pdfOwner, csvOwner, shouldDrop] of [
      ["spouse", "primary", false],
      ["joint", "primary", false],
      ["joint", "spouse", false],
      ["joint", "joint", true],
      ["spouse", undefined, true],
      [undefined, "spouse", true],
    ] as const) {
      const out = await reconcilePair(
        [makeLot("pdf-owner", { accountId: "****4321", owner: pdfOwner })],
        [makeLot("csv-owner", { accountId: "88994321", owner: csvOwner })],
      );
      expect(out.reconciled.capitalLots).toHaveLength(shouldDrop ? 0 : 1);
      expect(out.tabularLots).toHaveLength(1);
      expect(out.verifiedLotsDropped).toBe(shouldDrop ? 1 : 0);
    }

    const crossSource = await reconcilePair(
      [makeLot("pdf-1099b", { source: "1099-b", accountId: "****4321" })],
      [makeLot("csv-crypto", { source: "crypto", accountId: "88994321" })],
    );
    expect(crossSource.reconciled.capitalLots).toHaveLength(1);
    expect(crossSource.tabularLots).toHaveLength(1);
    expect(crossSource.verifiedLotsDropped).toBe(0);

    const sameLast4DistinctFull = await reconcilePair(
      [makeLot("pdf-full-a", { accountId: "11114321" })],
      [makeLot("csv-full-b", { accountId: "88994321" })],
    );
    expect(sameLast4DistinctFull.reconciled.capitalLots).toHaveLength(1);
    expect(sameLast4DistinctFull.verifiedLotsDropped).toBe(0);

    const conflictingMasked = await reconcilePair(
      [makeLot("pdf-mask-a", { accountId: "****4321" })],
      [makeLot("csv-mask-b", { accountId: "****5678" })],
    );
    expect(conflictingMasked.reconciled.capitalLots).toHaveLength(1);
    expect(conflictingMasked.verifiedLotsDropped).toBe(0);

    const last4Match = await reconcilePair(
      [makeLot("pdf-last4", { accountLast4: "4321" })],
      [makeLot("csv-full", { accountId: "88994321" })],
    );
    expect(last4Match.reconciled.capitalLots).toHaveLength(0);
    expect(last4Match.verifiedLotsDropped).toBe(1);

    const last4Conflict = await reconcilePair(
      [makeLot("pdf-last4-conflict", { accountLast4: "5678" })],
      [makeLot("csv-full", { accountId: "88994321" })],
    );
    expect(last4Conflict.reconciled.capitalLots).toHaveLength(1);
    expect(last4Conflict.verifiedLotsDropped).toBe(0);

    const washMismatch = await reconcilePair(
      [makeLot("pdf-wash", { accountId: "****4321", proceedsCents: 400_000, costBasisCents: 500_000, washSaleDisallowedCents: 5_000 })],
      [makeLot("csv-nowash", { accountId: "88994321", proceedsCents: 400_000, costBasisCents: 500_000, washSaleDisallowedCents: 0 })],
    );
    expect(washMismatch.reconciled.capitalLots).toHaveLength(1);
    expect(washMismatch.tabularLots).toHaveLength(1);
    expect(washMismatch.verifiedLotsDropped).toBe(0);

    for (const term of ["short", "long"] as const) {
      const boxMismatch = await reconcilePair(
        [makeLot("pdf-unreported", { accountId: "****4321", term, covered: false, reportedOn1099B: false })],
        [makeLot("csv-reported", { accountId: "88994321", term, covered: false })],
      );
      expect(boxMismatch.reconciled.capitalLots).toHaveLength(1);
      expect(boxMismatch.tabularLots).toHaveLength(1);
      expect(boxMismatch.verifiedLotsDropped).toBe(0);

      const bothUnreported = await reconcilePair(
        [makeLot("pdf-unreported", { accountId: "****4321", term, covered: false, reportedOn1099B: false })],
        [makeLot("txf-unreported", { term, covered: false, reportedOn1099B: false })],
      );
      expect(bothUnreported.reconciled.capitalLots).toHaveLength(0);
      expect(bothUnreported.tabularLots).toHaveLength(1);
      expect(bothUnreported.tabularLots[0]?.reportedOn1099B).toBe(false);
      expect(bothUnreported.verifiedLotsDropped).toBe(1);
    }
  });

  it("carries federal and state withholding once across fallback 1099-B matches without losing, double-counting, or mixing across verified passes", async () => {
    const makeLot = (id: string, overrides: Partial<CapitalLot> = {}): CapitalLot =>
      CapitalLotSchema.parse({
        id,
        source: "1099-b",
        broker: "Charles Schwab",
        description: "10 SH EPSILON CORP",
        term: "short",
        covered: true,
        dateAcquired: "2025-01-10",
        dateSold: "2025-06-10",
        proceedsCents: 600_000,
        costBasisCents: 450_000,
        washSaleDisallowedCents: 0,
        ...overrides,
      });

    const reconcileLots = (extractedLots: CapitalLot[], capitalLots: CapitalLot[]) =>
      reconcileIngestRecords({
        deduped: { w2s: [], form1099Ints: [], form1099Divs: [] },
        extractedLots,
        structured: {
          structured1099Ints: [],
          structured1099Divs: [],
          capitalLots,
          pdfIncomeIdentities: new WeakMap(),
          tabularIncomeIdentities: new WeakMap(),
        },
        lifecycles: new WeakMap(),
      });

    const paymentsOf = (lots: CapitalLot[]) => {
      const res = calculateReturn(
        TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "NC", capitalLots: lots }),
      );
      return [res.federal.totalWithheldCents, res.state.withholdingCents];
    };

    const carried = await reconcileLots(
      [makeLot("pdf-1", { accountId: "****4321", box4FedWithheldCents: 12_000, state: "NC", box16StateWithholdingCents: 3_000 })],
      [makeLot("csv-1", { accountId: "88994321" })],
    );
    expect(carried.reconciled.capitalLots).toHaveLength(0);
    expect(carried.tabularLots).toHaveLength(1);
    expect(paymentsOf(carried.tabularLots)).toEqual([12_000, 3_000]);
    expect(carried.crossFormatWarnings.some((w) => /different Form 1099-B or 1099-DA tax withholding/.test(w.message))).toBe(false);

    const alreadyPresent = await reconcileLots(
      [makeLot("pdf-2", { accountId: "****4321", box4FedWithheldCents: 12_000, state: "NC", box16StateWithholdingCents: 3_000 })],
      [makeLot("csv-2", { accountId: "88994321", box4FedWithheldCents: 12_000, state: "NC", box16StateWithholdingCents: 3_000 })],
    );
    expect(alreadyPresent.reconciled.capitalLots).toHaveLength(0);
    expect(paymentsOf(alreadyPresent.tabularLots)).toEqual([12_000, 3_000]);
    expect(alreadyPresent.crossFormatWarnings.some((w) => /different Form 1099-B or 1099-DA tax withholding/.test(w.message))).toBe(false);

    const conflictingWithholding = await reconcileLots(
      [makeLot("pdf-3", { accountId: "****4321", box4FedWithheldCents: 15_000, state: "NC", box16StateWithholdingCents: 3_000 })],
      [makeLot("csv-3", { accountId: "88994321", box4FedWithheldCents: 12_000, state: "NC", box16StateWithholdingCents: 3_000 })],
    );
    expect(conflictingWithholding.reconciled.capitalLots).toHaveLength(0);
    expect(paymentsOf(conflictingWithholding.tabularLots)).toEqual([12_000, 3_000]);
    expect(conflictingWithholding.crossFormatWarnings.some((w) => /different Form 1099-B or 1099-DA tax withholding/.test(w.message))).toBe(
      true,
    );

    const withheld = { box4FedWithheldCents: 10_000, state: "NC", box16StateWithholdingCents: 2_000 };
    const conflictRe = /different Form 1099-B or 1099-DA tax withholding/;
    const sameTotalOppositeOrder = await reconcileLots(
      [makeLot("pdf-verified-zero", { accountId: "88994321" }), makeLot("pdf-masked-withheld", { accountId: "****4321", ...withheld })],
      [makeLot("csv-withheld", { accountId: "88994321", ...withheld }), makeLot("csv-bare", { accountId: "88994321" })],
    );
    expect(sameTotalOppositeOrder.reconciled.capitalLots).toHaveLength(0);
    expect(sameTotalOppositeOrder.tabularLots).toHaveLength(2);
    expect(paymentsOf(sameTotalOppositeOrder.tabularLots)).toEqual([10_000, 2_000]);
    expect(sameTotalOppositeOrder.crossFormatWarnings.some((w) => conflictRe.test(w.message))).toBe(false);

    const bothPdfWithheld = await reconcileLots(
      [makeLot("pdf-verified-w", { accountId: "88994321", ...withheld }), makeLot("pdf-masked-w", { accountId: "****4321", ...withheld })],
      [makeLot("csv-w1", { accountId: "88994321", ...withheld }), makeLot("csv-b1", { accountId: "88994321" })],
    );
    expect(bothPdfWithheld.reconciled.capitalLots).toHaveLength(0);
    expect(paymentsOf(bothPdfWithheld.tabularLots)).toEqual([20_000, 4_000]);
    expect(bothPdfWithheld.crossFormatWarnings.some((w) => conflictRe.test(w.message))).toBe(false);

    const withheldOnAccountless = await reconcileLots(
      [makeLot("pdf-full-acct", { accountId: "88994321", ...withheld })],
      [makeLot("csv-no-acct", withheld)],
    );
    expect(withheldOnAccountless.reconciled.capitalLots).toHaveLength(0);
    expect(withheldOnAccountless.tabularLots[0]?.accountId).toBe("88994321");

    const draftOf = (capitalLots: CapitalLot[]) => ({
      taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "NC", capitalLots }),
      audit: [],
      fileKeys: ["broker-1099b.pdf", "broker-1099b.csv"],
      importWarnings: [],
      totalCostUsd: 0,
    });
    const baseDraft = draftOf(withheldOnAccountless.tabularLots);
    const reuploadPdfCopy = mergeDraftBatch(baseDraft, {
      taxInput: { ...baseDraft.taxInput, capitalLots: [makeLot("pdf-reupload", { accountId: "88994321", ...withheld })] },
      fileKeys: ["broker-1099b-copy.pdf"],
    });
    expect(reuploadPdfCopy.taxInput.capitalLots).toHaveLength(1);
    expect(reuploadPdfCopy.stats.duplicatesSkipped).toBe(1);
    expect(reuploadPdfCopy.importWarnings.some((w) => conflictRe.test(w.message))).toBe(false);

    const replayAccountlessWithheld = mergeDraftBatch(baseDraft, {
      taxInput: { ...baseDraft.taxInput, capitalLots: [makeLot("csv-replay", withheld)] },
      fileKeys: ["broker-1099b.csv"],
    });
    expect(replayAccountlessWithheld.taxInput.capitalLots).toHaveLength(1);
    expect(replayAccountlessWithheld.stats.duplicatesSkipped).toBe(1);
    expect(replayAccountlessWithheld.importWarnings.some((w) => conflictRe.test(w.message))).toBe(false);

    const upgradedMasked = await reconcileLots(
      [makeLot("pdf-full-upgrade", { accountId: "88994321" })],
      [makeLot("csv-masked", { accountId: "****4321", ...withheld })],
    );
    expect(upgradedMasked.tabularLots[0]?.accountId).toBe("88994321");
    const maskedDraft = draftOf(upgradedMasked.tabularLots);
    const replayMasked = mergeDraftBatch(maskedDraft, {
      taxInput: { ...maskedDraft.taxInput, capitalLots: [makeLot("csv-masked-replay", { accountId: "****4321", ...withheld })] },
      fileKeys: ["broker-1099b.csv"],
    });
    expect(replayMasked.taxInput.capitalLots).toHaveLength(1);
    expect(replayMasked.stats.duplicatesSkipped).toBe(1);
    expect(replayMasked.importWarnings.some((w) => conflictRe.test(w.message))).toBe(false);

    const replayConflictingMasked = mergeDraftBatch(maskedDraft, {
      taxInput: { ...maskedDraft.taxInput, capitalLots: [makeLot("csv-other-masked", { accountId: "****9999" })] },
      fileKeys: ["broker-1099b.csv"],
    });
    expect(replayConflictingMasked.taxInput.capitalLots).toHaveLength(2);
  });

  it("keeps PDF Box C/F sales separate from broker-reported CSV rows and preserves carried account IDs on reupload", async () => {
    const unreportedSale: BrokerSale = {
      description: "15 SH ZETA CORP",
      acquired: "2024-02-01",
      sold: "2025-07-01",
      term: "long",
      covered: false,
      proceedsCents: 900_000,
      basisCents: 600_000,
    };
    const pdfUnreported = { ...pdfSale(unreportedSale, { broker: "Charles Schwab", accountLast4: "4321" }), form8949Box: "F" };
    const mismatch = await ingestOrdered(
      { ...envelope, capitalLots: [pdfUnreported] },
      [csvDoc("schwab-1099b.csv", salesCsv([unreportedSale], "88994321"))],
      false,
    );
    expect(mismatch.taxInput.capitalLots).toHaveLength(2);
    expect(mismatch.duplicatesDropped).toBe(0);
    expect(mismatch.taxInput.capitalLots.filter((lot) => lot.reportedOn1099B === false)).toHaveLength(1);
    expect(mismatch.importWarnings.some((w) => /Possible duplicate 1099-B/.test(w.message))).toBe(true);
  });
});
