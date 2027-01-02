import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CAPITAL_LOT_LIMIT_MESSAGE, CapitalLotLimitError } from "../../src/pipeline/capital-lot-limit.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { ingestErrorResponse } from "../../src/server/ingest/ingest-form.js";
import { type CapitalAcquisition, MAX_CAPITAL_LOTS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { previewWalletBasisForReturn } from "../../src/tax/index.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import type { ReturnOptions } from "../../src/workspace/return-options.js";

const usd = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
const two = (value: number) => String(value).padStart(2, "0");

const purchaseArb = fc.record({
  asset: fc.constantFrom("BTC", "ETH", "SOL"),
  milli: fc.integer({ min: 1, max: 5_000_000 }),
  cents: fc.integer({ min: 1, max: 50_000_000 }),
  month: fc.integer({ min: 1, max: 12 }),
  day: fc.integer({ min: 1, max: 28 }),
});

const accountArb = fc.constantFrom(
  { raw: "ACCT-7781", normalized: "ACCT-7781", verified: true },
  { raw: "7781", normalized: "****7781", verified: false },
  { raw: "****7781", normalized: "****7781", verified: false },
  { raw: "", normalized: undefined, verified: false },
);

function buildPurchaseCsv(
  rows: readonly { asset: string; milli: number; cents: number; month: number; day: number }[],
  accountRaw: string,
  padding = "",
): string {
  const header = "Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number";
  const lines = rows.map(
    (row) =>
      `2024-${two(row.month)}-${two(row.day)},${row.asset},${(row.milli / 1000).toFixed(3)},${usd(row.cents)},Coinbase,${accountRaw}`,
  );
  return `${header}\n${lines.join("\n")}\n${padding}`;
}

const LOCAL_OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" };

function makeBaseDraft(taxInput: TaxReturnInputDraft) {
  return { taxInput, audit: [], importWarnings: [], totalCostUsd: 0 };
}

describe("capitalAcquisitions pipeline ingest, local ingest, and draft merge", () => {
  it("ingests crypto purchase CSVs identically in ingestDocuments and runLocalDeterministicIngest", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(purchaseArb, { minLength: 1, maxLength: 6 }), accountArb, async (rows, account) => {
        const csv = buildPurchaseCsv(rows, account.raw);
        const bytes = new TextEncoder().encode(csv);

        const pipelineResult = await ingestDocuments(
          [{ filename: "purchases.csv", mimeType: "text/csv", content: bytes }],
          "case-1",
          2025,
          { filingStatus: "single", state: "none" },
        );

        const file = new File([csv], "purchases.csv", { type: "text/csv", lastModified: 1_700_000_000_000 });
        const localOutcome = await runLocalDeterministicIngest([file], LOCAL_OPTIONS);
        expect(localOutcome.kind).toBe("local");
        if (localOutcome.kind !== "local") return;

        const expected = rows.map((row) => [
          row.asset,
          row.milli / 1000,
          row.cents,
          `2024-${two(row.month)}-${two(row.day)}`,
          "Coinbase",
          account.normalized,
        ]);

        const project = (acquisitions: readonly CapitalAcquisition[] | undefined) =>
          (acquisitions ?? []).map((item) => [
            item.description,
            item.quantity,
            item.costBasisCents,
            item.dateAcquired,
            item.broker,
            item.accountId,
          ]);

        expect(project(pipelineResult.taxInput.capitalAcquisitions)).toEqual(expected);
        expect(project(localOutcome.data.taxInput.capitalAcquisitions)).toEqual(expected);
        expect(localOutcome.data.taxInput.capitalAcquisitions).toEqual(pipelineResult.taxInput.capitalAcquisitions);
      }),
      { numRuns: 10 },
    );
  });

  it("preserves capitalAcquisitions across mergeDraftBatch, stays idempotent on replay, and warns on unverified duplicates across files", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(purchaseArb, { minLength: 1, maxLength: 4 }), accountArb, async (rows, account) => {
        const csvA = buildPurchaseCsv(rows, account.raw);
        const csvB = buildPurchaseCsv(rows, account.raw, "\n");

        const batchA = await ingestDocuments(
          [{ filename: "a.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvA) }],
          "case-a",
          2025,
          { filingStatus: "single", state: "none" },
        );
        const batchB = await ingestDocuments(
          [{ filename: "b.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvB) }],
          "case-b",
          2025,
          { filingStatus: "single", state: "none" },
        );

        const emptyBase = makeBaseDraft({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" });
        const mergedA = mergeDraftBatch(emptyBase, {
          taxInput: batchA.taxInput,
          fileKeys: ["a.csv"],
          importWarnings: batchA.importWarnings,
        });
        expect(mergedA.stats.changed).toBe(true);
        expect(mergedA.stats.recordsAdded).toBe(rows.length);
        expect(mergedA.taxInput.capitalAcquisitions).toHaveLength(rows.length);

        const replayedA = mergeDraftBatch(mergedA, {
          taxInput: batchA.taxInput,
          fileKeys: ["a.csv"],
          importWarnings: batchA.importWarnings,
        });
        expect(replayedA.stats.changed).toBe(false);
        expect(replayedA.stats.recordsAdded).toBe(0);
        expect(replayedA.stats.duplicatesSkipped).toBe(rows.length);
        expect(replayedA.taxInput).toBe(mergedA.taxInput);

        const mergedAB = mergeDraftBatch(mergedA, {
          taxInput: batchB.taxInput,
          fileKeys: ["b.csv"],
          importWarnings: batchB.importWarnings,
        });
        const expectedAdded = account.verified ? 0 : rows.length;
        const expectedSkipped = account.verified ? rows.length : 0;
        expect(mergedAB.stats.recordsAdded).toBe(expectedAdded);
        expect(mergedAB.stats.duplicatesSkipped).toBe(expectedSkipped);
        expect(mergedAB.taxInput.capitalAcquisitions).toHaveLength(rows.length + expectedAdded);
        expect(mergedAB.importWarnings.some((w) => w.message.includes("no verified account identifier"))).toBe(!account.verified);

        const replayedB = mergeDraftBatch(mergedAB, {
          taxInput: batchB.taxInput,
          fileKeys: ["b.csv"],
          importWarnings: batchB.importWarnings,
        });
        expect(replayedB.stats.changed).toBe(false);
        expect(replayedB.taxInput).toBe(mergedAB.taxInput);
      }),
      { numRuns: 10 },
    );
  });

  it("leaves taxInput reference unchanged when merging empty incoming capitalAcquisitions and enforces MAX_CAPITAL_LOTS", () => {
    const baseInput: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" };
    const unchanged = mergeDraftBatch(makeBaseDraft(baseInput), { taxInput: { ...baseInput, capitalAcquisitions: [] } });
    expect(unchanged.stats.changed).toBe(false);
    expect(unchanged.taxInput).toBe(baseInput);

    const makeAcq = (index: number): CapitalAcquisition => ({
      id: `acq-${index}`,
      broker: "Coinbase",
      description: "BTC",
      symbol: "BTC",
      accountId: "ACCT-7781",
      quantity: 1,
      dateAcquired: "2024-01-02",
      costBasisCents: 100 + index,
    });
    const fullBase: TaxReturnInputDraft = {
      ...baseInput,
      capitalAcquisitions: Array.from({ length: MAX_CAPITAL_LOTS }, (_, index) => makeAcq(index)),
    };
    expect(() =>
      mergeDraftBatch(makeBaseDraft(fullBase), { taxInput: { ...baseInput, capitalAcquisitions: [makeAcq(MAX_CAPITAL_LOTS)] } }),
    ).toThrow(CapitalLotLimitError);
  });

  it("throws CapitalLotLimitError and maps to too_many_capital_lots when purchase CSV exceeds MAX_CAPITAL_LOTS", async () => {
    const header = "Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number";
    const lines = Array.from({ length: MAX_CAPITAL_LOTS + 1 }, (_, index) => `2024-01-02,BTC,1,${usd(100 + index)},Coinbase,ACCT-7781`);
    const csv = `${header}\n${lines.join("\n")}\n`;
    const bytes = new TextEncoder().encode(csv);

    let pipelineError: unknown;
    try {
      await ingestDocuments([{ filename: "purchases.csv", mimeType: "text/csv", content: bytes }], "case-limit", 2025, {
        filingStatus: "single",
        state: "none",
      });
    } catch (error) {
      pipelineError = error;
    }
    expect(pipelineError).toBeInstanceOf(CapitalLotLimitError);
    const httpResponse = ingestErrorResponse(pipelineError);
    expect(httpResponse?.status).toBe(400);
    expect(await httpResponse?.json()).toEqual({ error: "too_many_capital_lots", message: CAPITAL_LOT_LIMIT_MESSAGE });

    const file = new File([csv], "purchases.csv", { type: "text/csv", lastModified: 1_700_000_000_000 });
    await expect(runLocalDeterministicIngest([file], LOCAL_OPTIONS)).rejects.toThrow(CapitalLotLimitError);
  });

  it("excludes crypto acquisitions from stock wash-sale matching on colliding tickers while preserving wallet basis", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("SOL", "COIN", "MSTR", "MARA"),
        fc.integer({ min: 1000, max: 500_000 }),
        fc.integer({ min: 1, max: 25 }),
        async (ticker, lossCents, dayOffset) => {
          const proceedsCents = 100_000;
          const basisCents = proceedsCents + lossCents;
          const saleDate = "2025-06-01";
          const buyDate = `2025-06-${two(1 + dayOffset)}`;
          const stockSalesCsv = [
            "Description,Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Broker,Account Number",
            `${ticker} Corp,${ticker},10,2025-01-10,${saleDate},${usd(proceedsCents)},${usd(basisCents)},Fidelity,FID-1001`,
          ].join("\n");
          const cryptoBuyCsv = [
            "Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number",
            `${buyDate},${ticker},10,${usd(proceedsCents)},Coinbase,CB-2002`,
          ].join("\n");
          const stockBuyCsv = [
            "Date Acquired,Symbol,Quantity,Cost Basis,Broker,Account Number",
            `${buyDate},${ticker},10,${usd(proceedsCents)},Schwab,SCHW-3003`,
          ].join("\n");

          const cryptoFiles = [
            new File([stockSalesCsv], "fidelity-1099b.csv", { type: "text/csv" }),
            new File([cryptoBuyCsv], "coinbase-buys.csv", { type: "text/csv" }),
          ];
          const cryptoLocal = await runLocalDeterministicIngest(cryptoFiles, LOCAL_OPTIONS);
          expect(cryptoLocal.kind).toBe("local");
          if (cryptoLocal.kind !== "local") return;
          expect(cryptoLocal.data.taxInput.capitalAcquisitions?.[0]?.source).toBe("crypto");
          expect(cryptoLocal.data.result.federal.scheduleD.washSaleChains?.appliedDisallowedCents ?? 0).toBe(0);
          expect(cryptoLocal.data.result.federal.scheduleD.netShortTermGainLossCents).toBe(-lossCents);

          const cryptoPipeline = await ingestDocuments(
            [
              { filename: "fidelity-1099b.csv", mimeType: "text/csv", content: new TextEncoder().encode(stockSalesCsv) },
              { filename: "coinbase-buys.csv", mimeType: "text/csv", content: new TextEncoder().encode(cryptoBuyCsv) },
            ],
            "case-collision",
            2025,
            { filingStatus: "single", state: "none" },
          );
          const pipelineCalc = calculateReturn(cryptoPipeline.taxInput);
          expect(pipelineCalc.federal.scheduleD.washSaleChains?.appliedDisallowedCents ?? 0).toBe(0);
          expect(pipelineCalc.federal.scheduleD.netShortTermGainLossCents).toBe(-lossCents);

          const walletPreview = previewWalletBasisForReturn(
            [
              {
                id: "da-1",
                source: "crypto",
                broker: "Coinbase",
                accountId: "CB-2002",
                description: ticker,
                symbol: ticker,
                quantity: 10,
                term: "short",
                covered: false,
                reportedOn1099B: true,
                dateSold: "2025-12-01",
                proceedsCents: proceedsCents + 5000,
                costBasisCents: 0,
                washSaleDisallowedCents: 0,
              },
            ],
            cryptoLocal.data.taxInput.capitalAcquisitions ?? [],
            { method: "fifo" },
          );
          expect(walletPreview.assignments).toHaveLength(1);
          expect(walletPreview.assignments[0]?.costBasisCents).toBe(proceedsCents);

          const stockFiles = [
            new File([stockSalesCsv], "fidelity-1099b.csv", { type: "text/csv" }),
            new File([stockBuyCsv], "schwab-buys.csv", { type: "text/csv" }),
          ];
          const stockLocal = await runLocalDeterministicIngest(stockFiles, LOCAL_OPTIONS);
          expect(stockLocal.kind).toBe("local");
          if (stockLocal.kind !== "local") return;
          expect(stockLocal.data.taxInput.capitalAcquisitions?.[0]?.source).toBe("1099-b");
          expect(stockLocal.data.result.federal.scheduleD.washSaleChains?.appliedDisallowedCents).toBe(lossCents);
          expect(stockLocal.data.result.federal.scheduleD.netShortTermGainLossCents).toBe(0);
        },
      ),
      { numRuns: 8 },
    );
  });

  it("preserves distinct same-day fills with different timestamps or transaction IDs across batches and draft merges", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("VTI", "AAPL", "BTC"),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 0, max: 11 }),
        fc.integer({ min: 12, max: 23 }),
        async (asset, cents, morningHour, afternoonHour) => {
          const csvMorning = [
            "Timestamp,Symbol,Quantity,Cost Basis,Broker,Account Number",
            `2025-03-04T${two(morningHour)}:30:00Z,${asset},1,${usd(cents)},Fidelity,ACCT-9001`,
          ].join("\n");
          const csvAfternoon = [
            "Timestamp,Symbol,Quantity,Cost Basis,Broker,Account Number",
            `2025-03-04T${two(afternoonHour)}:00:00Z,${asset},1,${usd(cents)},Fidelity,ACCT-9001`,
          ].join("\n");
          const csvMorningEquivalent = [
            "Timestamp,Symbol,Quantity,Cost Basis,Broker,Account Number",
            `2025-03-04 ${two(morningHour)}:30:00 UTC,${asset},1,${usd(cents)},Fidelity,ACCT-9001`,
          ].join("\n");

          const sameBatch = await ingestDocuments(
            [
              { filename: "morning.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvMorning) },
              { filename: "afternoon.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvAfternoon) },
            ],
            "case-same-day",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(sameBatch.taxInput.capitalAcquisitions).toHaveLength(2);
          expect(sameBatch.duplicatesDropped).toBe(0);

          const batchA = await ingestDocuments(
            [{ filename: "morning.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvMorning) }],
            "case-a",
            2025,
            { filingStatus: "single", state: "none" },
          );
          const batchB = await ingestDocuments(
            [{ filename: "afternoon.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvAfternoon) }],
            "case-b",
            2025,
            { filingStatus: "single", state: "none" },
          );
          const batchAEquiv = await ingestDocuments(
            [{ filename: "morning-copy.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvMorningEquivalent) }],
            "case-a-copy",
            2025,
            { filingStatus: "single", state: "none" },
          );

          const emptyBase = makeBaseDraft({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" });
          const mergedA = mergeDraftBatch(emptyBase, { taxInput: batchA.taxInput, fileKeys: ["morning.csv"] });
          const mergedAB = mergeDraftBatch(mergedA, { taxInput: batchB.taxInput, fileKeys: ["afternoon.csv"] });
          expect(mergedAB.stats.recordsAdded).toBe(1);
          expect(mergedAB.stats.duplicatesSkipped).toBe(0);
          expect(mergedAB.taxInput.capitalAcquisitions).toHaveLength(2);

          const mergedDup = mergeDraftBatch(mergedAB, { taxInput: batchAEquiv.taxInput, fileKeys: ["morning-copy.csv"] });
          expect(mergedDup.stats.recordsAdded).toBe(0);
          expect(mergedDup.stats.duplicatesSkipped).toBe(1);
          expect(mergedDup.taxInput.capitalAcquisitions).toHaveLength(2);

          const txCsvA = `Date Acquired,Symbol,Quantity,Cost Basis,Broker,Account Number,Transaction ID\n2025-03-04,${asset},1,${usd(cents)},Fidelity,ACCT-9001,TX-1\n`;
          const txCsvB = `Date Acquired,Symbol,Quantity,Cost Basis,Broker,Account Number,Transaction ID\n2025-03-04,${asset},1,${usd(cents)},Fidelity,ACCT-9001,TX-2\n`;
          const txBatch = await ingestDocuments(
            [
              { filename: "tx1.csv", mimeType: "text/csv", content: new TextEncoder().encode(txCsvA) },
              { filename: "tx2.csv", mimeType: "text/csv", content: new TextEncoder().encode(txCsvB) },
            ],
            "case-txid",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(txBatch.taxInput.capitalAcquisitions).toHaveLength(2);
        },
      ),
      { numRuns: 8 },
    );
  });

  it("classifies stock repurchases with Exchange, Exchange Name, or Platform headers as 1099-b for wash sales", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("AAPL", "MSFT", "NVDA", "VTI"),
        fc.constantFrom("Exchange", "Exchange Name", "Platform"),
        fc.constantFrom("NASDAQ", "NYSE", "ARCA", "BATS"),
        fc.integer({ min: 1000, max: 500_000 }),
        fc.integer({ min: 1, max: 25 }),
        async (ticker, exchangeHeader, venue, lossCents, dayOffset) => {
          const proceedsCents = 100_000;
          const basisCents = proceedsCents + lossCents;
          const saleDate = "2025-06-01";
          const buyDate = `2025-06-${two(1 + dayOffset)}`;
          const stockSalesCsv = [
            "Description,Symbol,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis,Broker,Account Number",
            `${ticker} Corp,${ticker},10,2025-01-10,${saleDate},${usd(proceedsCents)},${usd(basisCents)},Fidelity,FID-1001`,
          ].join("\n");
          const stockBuyCsv = [
            `Date Acquired,Symbol,Quantity,Cost Basis,${exchangeHeader},Account Number`,
            `${buyDate},${ticker},10,${usd(proceedsCents)},${venue},ACCT-2002`,
          ].join("\n");

          const local = await runLocalDeterministicIngest(
            [
              new File([stockSalesCsv], "fidelity-1099b.csv", { type: "text/csv" }),
              new File([stockBuyCsv], "buys.csv", { type: "text/csv" }),
            ],
            LOCAL_OPTIONS,
          );
          expect(local.kind).toBe("local");
          if (local.kind !== "local") return;
          expect(local.data.taxInput.capitalAcquisitions?.[0]?.source).toBe("1099-b");
          expect(local.data.result.federal.scheduleD.washSaleChains?.appliedDisallowedCents).toBe(lossCents);
          expect(local.data.result.federal.scheduleD.netShortTermGainLossCents).toBe(0);

          const pipeline = await ingestDocuments(
            [
              { filename: "fidelity-1099b.csv", mimeType: "text/csv", content: new TextEncoder().encode(stockSalesCsv) },
              { filename: "buys.csv", mimeType: "text/csv", content: new TextEncoder().encode(stockBuyCsv) },
            ],
            "case-exchange-stock",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(pipeline.taxInput.capitalAcquisitions?.[0]?.source).toBe("1099-b");
          const calc = calculateReturn(pipeline.taxInput);
          expect(calc.federal.scheduleD.washSaleChains?.appliedDisallowedCents).toBe(lossCents);
          expect(calc.federal.scheduleD.netShortTermGainLossCents).toBe(0);

          const cryptoBuyCsv = [
            `Date Acquired,Symbol,Quantity,Cost Basis,${exchangeHeader},Account Number`,
            `${buyDate},${ticker},10,${usd(proceedsCents)},Coinbase,CB-2002`,
          ].join("\n");
          const cryptoPipeline = await ingestDocuments(
            [{ filename: "buys.csv", mimeType: "text/csv", content: new TextEncoder().encode(cryptoBuyCsv) }],
            "case-exchange-crypto",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(cryptoPipeline.taxInput.capitalAcquisitions?.[0]?.source).toBe("crypto");

          const assetStockBrokerCsv = [
            "Date Acquired,Asset,Quantity,Cost Basis,Broker,Account Number",
            `${buyDate},${ticker},10,${usd(proceedsCents)},Fidelity,FID-2002`,
          ].join("\n");
          const assetStockPipeline = await ingestDocuments(
            [{ filename: "buys.csv", mimeType: "text/csv", content: new TextEncoder().encode(assetStockBrokerCsv) }],
            "case-asset-stock-broker",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(assetStockPipeline.taxInput.capitalAcquisitions?.[0]?.source).toBe("1099-b");
        },
      ),
      { numRuns: 8 },
    );
  });

  it("dedupes overlapping verified purchases with equivalent UTC/offset timestamps while keeping distinct sub-millisecond fills", async () => {
    const csvFor = (timestamp: string, asset: string, cents: number) =>
      ["Timestamp,Symbol,Quantity,Cost Basis,Broker,Account Number", `${timestamp},${asset},1,${usd(cents)},Fidelity,ACCT-9001`].join("\n");

    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("VTI", "AAPL", "BTC"),
        fc.integer({ min: 100, max: 500_000 }),
        fc.constantFrom(
          ["2025-03-04T09:30:00Z", "2025-03-04T09:30:00+00:00"],
          ["2025-03-04T09:30:00Z", "2025-03-04T09:30:00-00:00"],
          ["2025-03-04T09:30:00Z", "2025-03-04T09:30:00+0000"],
          ["2025-03-04T09:30:00Z", "2025-03-04T04:30:00-05:00"],
          ["2025-03-04T09:30:00Z", "2025-03-04T11:30:00+02:00"],
          ["2025-03-04T09:30:00Z", "2025-03-04 04:30:00 EST-05:00"],
          ["2025-03-04T09:30:00.500Z", "2025-03-04T09:30:00.5+00:00"],
          ["2025-03-04T23:30:00-05:00", "2025-03-05T04:30:00Z"],
        ),
        async (asset, cents, [tsA, tsB]) => {
          const sameInstant = await ingestDocuments(
            [
              { filename: "a.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvFor(tsA, asset, cents)) },
              { filename: "b.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvFor(tsB, asset, cents)) },
            ],
            "case-equiv-ts",
            2025,
            { filingStatus: "single", state: "none" },
          );
          expect(sameInstant.taxInput.capitalAcquisitions).toHaveLength(1);
          expect(sameInstant.duplicatesDropped).toBe(1);

          const baseAcq: CapitalAcquisition = {
            id: "direct-1",
            source: "1099-b",
            broker: "Fidelity",
            symbol: asset,
            description: asset,
            accountId: "ACCT-9001",
            quantity: 1,
            dateAcquired: "2025-03-04",
            acquiredAt: tsA,
            costBasisCents: cents,
          };
          const mergedDirect = mergeDraftBatch(
            makeBaseDraft({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", capitalAcquisitions: [baseAcq] }),
            {
              taxInput: {
                taxYear: 2025,
                filingStatus: "single",
                roundingMode: "cents",
                state: "none",
                capitalAcquisitions: [{ ...baseAcq, id: "direct-2", dateAcquired: tsB.slice(0, 10), acquiredAt: tsB }],
              },
              fileKeys: ["direct-b.json"],
            },
          );
          expect(mergedDirect.stats.recordsAdded).toBe(0);
          expect(mergedDirect.stats.duplicatesSkipped).toBe(1);
          expect(mergedDirect.taxInput.capitalAcquisitions).toHaveLength(1);
        },
      ),
      { numRuns: 16 },
    );

    const subMs = await ingestDocuments(
      [
        {
          filename: "sub1.csv",
          mimeType: "text/csv",
          content: new TextEncoder().encode(csvFor("2025-03-04T09:30:00.123456Z", "AAPL", 10_000)),
        },
        {
          filename: "sub2.csv",
          mimeType: "text/csv",
          content: new TextEncoder().encode(csvFor("2025-03-04T09:30:00.123789Z", "AAPL", 10_000)),
        },
        {
          filename: "diff-offset.csv",
          mimeType: "text/csv",
          content: new TextEncoder().encode(csvFor("2025-03-04T09:30:00-05:00", "AAPL", 10_000)),
        },
        { filename: "utc.csv", mimeType: "text/csv", content: new TextEncoder().encode(csvFor("2025-03-04T09:30:00Z", "AAPL", 10_000)) },
      ],
      "case-distinct-ts",
      2025,
      { filingStatus: "single", state: "none" },
    );
    expect(subMs.taxInput.capitalAcquisitions).toHaveLength(4);
    expect(subMs.duplicatesDropped).toBe(0);
  });
});
