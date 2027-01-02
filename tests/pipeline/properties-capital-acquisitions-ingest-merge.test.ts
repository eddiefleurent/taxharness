import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CapitalLotLimitError } from "../../src/pipeline/capital-lot-limit.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type CapitalAcquisition, MAX_CAPITAL_LOTS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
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
});
