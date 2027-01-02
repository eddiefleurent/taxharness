import { describe, expect, it } from "vitest";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeSubmittedLots } from "../../src/mcp/submit/capital.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import type { SourceFormat, StructuredImportSink, StructuredSource } from "../../src/pipeline/structured-import.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { maskAccountIds } from "../../src/redaction/index.js";
import { type CapitalLot, CapitalLotSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty } from "../helpers/property-harness.js";

const TAX_YEAR = 2025 as const;
const META = { taxYear: TAX_YEAR, filingStatus: "mfj", state: "none" } as const;

interface LotIdentity {
  broker: string;
  accountLast4: string;
  description: string;
  dateAcquired: string;
  dateSold: string;
  proceedsCents: number;
  costBasisCents: number;
  source: CapitalLot["source"];
  corrected: boolean;
}

function draftOf(capitalLots: readonly CapitalLot[]): TaxReturnInputDraft {
  return { taxYear: TAX_YEAR, filingStatus: "mfj", roundingMode: "cents", state: "none", capitalLots: [...capitalLots] };
}

function makeLot(args: {
  id: string;
  broker: string;
  accountId: string;
  description: string;
  dateAcquired: string;
  dateSold: string;
  proceedsCents: number;
  costBasisCents: number;
  source?: CapitalLot["source"];
  corrected?: boolean;
}): CapitalLot {
  const digits = args.accountId.replace(/\D/g, "");
  return CapitalLotSchema.parse({
    id: args.id,
    broker: args.broker,
    accountId: args.accountId,
    accountLast4: digits.slice(-4),
    description: args.description,
    dateAcquired: args.dateAcquired,
    dateSold: args.dateSold,
    proceedsCents: args.proceedsCents,
    costBasisCents: args.costBasisCents,
    term: "long",
    covered: true,
    source: args.source ?? "1099-b",
    ...(args.corrected ? { corrected: true } : {}),
  });
}

function lotSignature(lot: CapitalLot): LotIdentity {
  const acct = (lot.accountLast4 ?? lot.accountId ?? "").replace(/\D/g, "").slice(-4);
  return {
    broker: lot.broker,
    accountLast4: acct,
    description: lot.description,
    dateAcquired: lot.dateAcquired ?? "",
    dateSold: lot.dateSold ?? "",
    proceedsCents: lot.proceedsCents,
    costBasisCents: lot.costBasisCents,
    source: lot.source,
    corrected: lot.corrected === true,
  };
}

function canonicalLots(lots: readonly CapitalLot[]): LotIdentity[] {
  return lots.map(lotSignature).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

function sumProceeds(lots: readonly CapitalLot[]): number {
  return lots.reduce((sum, lot) => sum + lot.proceedsCents, 0);
}

function sumBasis(lots: readonly CapitalLot[]): number {
  return lots.reduce((sum, lot) => sum + lot.costBasisCents, 0);
}

function makeStructuredSink(lots: readonly CapitalLot[], filename = "broker-c2.csv"): StructuredImportSink {
  const sources = new WeakMap<object, StructuredSource>();
  const sourceFormats = new WeakMap<object, SourceFormat>();
  const sink = createStructuredIngestSink({
    taxYear: TAX_YEAR,
    importWarnings: [],
    sources,
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  for (const lot of lots) {
    const parsed = CapitalLotSchema.parse({ ...lot });
    sources.set(parsed, { filename, documentIndex: 0 });
    sourceFormats.set(parsed, "csv");
    sink.capitalLots.push(parsed);
  }
  return { ...sink, sourceFormats };
}

function runDraftMerge(
  baseLots: readonly CapitalLot[],
  incomingLots: readonly CapitalLot[],
  baseFile = "c1.csv:1",
  incomingFile = "c2.csv:2",
) {
  const merged = mergeDraftBatch(
    { taxInput: draftOf(baseLots), audit: [], fileKeys: [baseFile], importWarnings: [], totalCostUsd: 0 },
    { taxInput: draftOf(incomingLots), fileKeys: [incomingFile] },
  );
  return {
    lots: TaxReturnInputSchema.parse(merged.taxInput).capitalLots,
    warnings: merged.importWarnings,
    recordsAdded: merged.stats.recordsAdded,
    duplicatesSkipped: merged.stats.duplicatesSkipped,
  };
}

function runUiMerge(baseLots: readonly CapitalLot[], incomingLots: readonly CapitalLot[], sameFile = false) {
  const uiEmpty = { taxInput: draftOf([]), audit: [], importWarnings: [], totalCostUsd: 0 };
  const file1 = new File(["batch-1"], "broker-c1.csv", { lastModified: 1_700_000_000_001 });
  const file2 = sameFile ? file1 : new File(["batch-2"], "broker-c2.csv", { lastModified: 1_700_000_000_002 });
  const first = mergeIngestBatch(uiEmpty, { taxInput: draftOf(baseLots), audit: [], files: [file1], importWarnings: [], totalCostUsd: 0 });
  const second = mergeIngestBatch(first, {
    taxInput: draftOf(incomingLots),
    audit: [],
    files: [file2],
    importWarnings: [],
    totalCostUsd: 0,
  });
  return {
    lots: TaxReturnInputSchema.parse(second.taxInput).capitalLots,
    warnings: second.importWarnings,
    recordsAdded: second.stats.recordsAdded,
  };
}

function runStructuredIngest(baseLots: readonly CapitalLot[], incomingLots: readonly CapitalLot[], options: { maskBase?: boolean } = {}) {
  const warnings: Array<{ filename: string; message: string }> = [];
  const rawBase: Record<string, unknown> = { taxYear: TAX_YEAR, filingStatus: "mfj", state: "none", capitalLots: [...baseLots] };
  const base = options.maskBase ? maskAccountIds(rawBase) : rawBase;
  const result = mergeStructuredIngest(base, makeStructuredSink(incomingLots), warnings, META);
  return {
    lots: TaxReturnInputSchema.parse(result.merged).capitalLots,
    duplicatesDropped: result.duplicatesDropped,
    structuredProvenance: result.structuredProvenance,
    warnings,
  };
}

it("supersedes a legacy short broker account when the correction includes a mask", () => {
  runProperty({
    name: "masked short broker corrections replace the legacy account",
    runs: 16,
    baseSeed: 0xca11_0111,
    generate: (rng) => rng.int(100, 30_000),
    check: (proceedsCents) => {
      const fields = {
        source: "1099-b",
        broker: "Synthetic Brokerage",
        description: "Synthetic security",
        costBasisCents: 25,
        term: "long",
      };
      const original = CapitalLotSchema.parse({ ...fields, id: "original", accountLast4: "123", proceedsCents });
      const distinct = CapitalLotSchema.parse({ ...fields, id: "distinct", accountLast4: "456", proceedsCents: proceedsCents + 1 });
      for (const accountLast4 of ["X123", "****X123"]) {
        const correction = CapitalLotSchema.parse({
          ...fields,
          id: "correction",
          accountLast4,
          proceedsCents: proceedsCents + 2,
          corrected: true,
        });
        const { lots } = runStructuredIngest([original, distinct], [correction]);
        expect(lots.map(({ id, proceedsCents }) => [id, proceedsCents])).toEqual([
          ["distinct", proceedsCents + 1],
          ["correction", proceedsCents + 2],
        ]);
      }
    },
  });
});

function runSubmitLots(baseLots: readonly CapitalLot[], incomingLots: readonly CapitalLot[], docPath = "c2-digest") {
  const clonedIncoming = incomingLots.map((lot) => CapitalLotSchema.parse({ ...lot }));
  const warnings: Array<{ code: string; message: string }> = [];
  const result = mergeSubmittedLots(
    baseLots.map((lot) => CapitalLotSchema.parse({ ...lot })),
    clonedIncoming,
    [{ pathDigest: docPath, pageNumber: 1, counts: { capitalLots: clonedIncoming.length }, extracted: clonedIncoming, findings: [] }],
    warnings,
  );
  return { lots: result.lots, warnings };
}

async function runSubmitExtraction(
  baseLots: readonly CapitalLot[],
  incomingLots: readonly CapitalLot[],
  sourcePath: string,
  maskBase = false,
) {
  const rawDraft: Record<string, unknown> = { taxYear: TAX_YEAR, filingStatus: "mfj", state: "none", capitalLots: [...baseLots] };
  const draft = maskBase ? maskAccountIds(rawDraft) : rawDraft;
  const response = await dispatchLocalSubmitExtraction({
    taxYear: TAX_YEAR,
    filingStatus: "mfj",
    state: "none",
    draft,
    documents: [{ sourcePath, capitalLots: incomingLots.map(({ id: _id, ...fields }) => fields) }],
  });
  expect(response.isError).not.toBe(true);
  const payload = response.structuredContent as {
    draft: unknown;
    appliedCount: number;
    deduplicatedCount: number;
    warnings: Array<{ code: string; message: string }>;
  };
  return {
    lots: TaxReturnInputSchema.parse(payload.draft).capitalLots,
    appliedCount: payload.appliedCount,
    deduplicatedCount: payload.deduplicatedCount,
    warnings: payload.warnings,
  };
}

function assertLotParity(actual: readonly CapitalLot[], expected: readonly CapitalLot[], label: string) {
  expect(actual, `${label} count`).toHaveLength(expected.length);
  expect(canonicalLots(actual), `${label} lot identities`).toEqual(canonicalLots(expected));
  expect(sumProceeds(actual), `${label} proceeds total`).toBe(sumProceeds(expected));
  expect(sumBasis(actual), `${label} basis total`).toBe(sumBasis(expected));
  const actualTax = calculateReturn(TaxReturnInputSchema.parse(draftOf(actual))).federal;
  const expectedTax = calculateReturn(TaxReturnInputSchema.parse(draftOf(expected))).federal;
  expect(actualTax.agiCents, `${label} AGI`).toBe(expectedTax.agiCents);
  expect(actualTax.totalTaxCents, `${label} totalTax`).toBe(expectedTax.totalTaxCents);
}

describe("MCP corrected 1099-B cross-batch lot conservation and parity with draft import", () => {
  it("retains unchanged lots in second corrected 1099-B for the same verified account across all entrypoints", async () => {
    const baseChanged = makeLot({
      id: "doc:aaaaaaaaaaaaaaaa:lot-a1",
      broker: "Schwab",
      accountId: "12345678",
      description: "10 sh AAPL",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-10",
      proceedsCents: 100_000,
      costBasisCents: 80_000,
      corrected: true,
    });
    const baseUnchanged = makeLot({
      id: "doc:aaaaaaaaaaaaaaaa:lot-b1",
      broker: "Schwab",
      accountId: "12345678",
      description: "20 sh MSFT",
      dateAcquired: "2023-02-10",
      dateSold: "2025-05-10",
      proceedsCents: 200_000,
      costBasisCents: 150_000,
      corrected: true,
    });
    const nextChanged = makeLot({
      id: "lot-a2",
      broker: "Schwab",
      accountId: "12345678",
      description: "10 sh AAPL",
      dateAcquired: "2023-01-10",
      dateSold: "2025-04-10",
      proceedsCents: 135_000,
      costBasisCents: 80_000,
      corrected: true,
    });
    const nextUnchanged = makeLot({
      id: "lot-b2",
      broker: "Schwab",
      accountId: "12345678",
      description: "20 sh MSFT",
      dateAcquired: "2023-02-10",
      dateSold: "2025-05-10",
      proceedsCents: 200_000,
      costBasisCents: 150_000,
      corrected: true,
    });

    const baseLots = [baseChanged, baseUnchanged];
    const incomingOrders = [
      [nextChanged, nextUnchanged],
      [nextUnchanged, nextChanged],
    ];
    const expected = [nextChanged, nextUnchanged];

    for (const [orderIdx, incomingLots] of incomingOrders.entries()) {
      const draftRes = runDraftMerge(baseLots, incomingLots);
      const uiRes = runUiMerge(baseLots, incomingLots);
      const ingestRes = runStructuredIngest(baseLots, incomingLots);
      const maskedIngestRes = runStructuredIngest(baseLots, incomingLots, { maskBase: true });
      const submitLotsRes = runSubmitLots(baseLots, incomingLots, "bbbbbbbbbbbbbbbb");
      const submitToolRes = await runSubmitExtraction(baseLots, incomingLots, `/tmp/schwab-c2-${orderIdx}.pdf`);

      assertLotParity(draftRes.lots, expected, `draft order=${orderIdx}`);
      assertLotParity(uiRes.lots, expected, `ui order=${orderIdx}`);
      assertLotParity(ingestRes.lots, expected, `mcp-ingest order=${orderIdx}`);
      assertLotParity(maskedIngestRes.lots, expected, `mcp-ingest-masked order=${orderIdx}`);
      assertLotParity(submitLotsRes.lots, expected, `mcp-submit-lots order=${orderIdx}`);
      assertLotParity(submitToolRes.lots, expected, `mcp-submit-tool order=${orderIdx}`);

      expect(ingestRes.duplicatesDropped, `mcp-ingest duplicatesDropped order=${orderIdx}`).toBe(0);
      expect(ingestRes.structuredProvenance.capitalLots.size, `mcp-ingest provenance count order=${orderIdx}`).toBe(2);
      expect(
        submitLotsRes.warnings.some((w) => w.code === "duplicate_lot"),
        `mcp-submit duplicate warning order=${orderIdx}`,
      ).toBe(false);
      expect(
        submitToolRes.warnings.some((w) => w.code === "cross_format_duplicate" || w.code === "duplicate_lot"),
        `mcp-submit-tool spurious warnings order=${orderIdx}`,
      ).toBe(false);
    }

    const step1 = await runSubmitExtraction([], baseLots, "/tmp/schwab-e2e-c1.pdf");
    assertLotParity(step1.lots, baseLots, "e2e submit c1");
    const step2 = await runSubmitExtraction(step1.lots, [nextChanged, nextUnchanged], "/tmp/schwab-e2e-c2.pdf");
    assertLotParity(step2.lots, expected, "e2e submit c2 on masked c1 draft");
    expect(step2.appliedCount).toBe(2);
    expect(
      step2.warnings.some((w) => w.code === "cross_format_duplicate" || w.code === "duplicate_lot" || w.code === "ambiguous_duplicate_lot"),
    ).toBe(false);
    const step2Replay = await runSubmitExtraction(step2.lots, [nextChanged, nextUnchanged], "/tmp/schwab-e2e-c2.pdf");
    assertLotParity(step2Replay.lots, expected, "e2e submit c2 replay same sourcePath");
    expect(step2Replay.appliedCount).toBe(0);

    const noLast4Base = baseLots.map(({ accountLast4: _last4, ...rest }) => CapitalLotSchema.parse(rest));
    const noLast4Next = [nextChanged, nextUnchanged].map(({ accountLast4: _last4, ...rest }) => CapitalLotSchema.parse(rest));
    assertLotParity(runStructuredIngest(noLast4Base, noLast4Next).lots, expected, "no-accountLast4 ingest");
    assertLotParity(runSubmitLots(noLast4Base, noLast4Next, "ffffffffffffffff").lots, expected, "no-accountLast4 submit");
  });

  it("retains unchanged lots on first corrected 1099-B after normal lots across MCP submit and ingest", async () => {
    const origA = makeLot({
      id: "orig-a",
      broker: "Fidelity",
      accountId: "88776655",
      description: "15 sh VTI",
      dateAcquired: "2022-03-01",
      dateSold: "2025-02-15",
      proceedsCents: 310_000,
      costBasisCents: 240_000,
      corrected: false,
    });
    const origB = makeLot({
      id: "orig-b",
      broker: "Fidelity",
      accountId: "88776655",
      description: "8 sh VXUS",
      dateAcquired: "2022-04-01",
      dateSold: "2025-03-15",
      proceedsCents: 95_000,
      costBasisCents: 70_000,
      corrected: false,
    });
    const corrA = { ...origA, id: "corr-a", proceedsCents: 325_000, corrected: true };
    const corrB = { ...origB, id: "corr-b", corrected: true };
    const expected = [corrA, corrB];

    assertLotParity(runDraftMerge([origA, origB], [corrA, corrB]).lots, expected, "first-corr draft");
    assertLotParity(runStructuredIngest([origA, origB], [corrA, corrB]).lots, expected, "first-corr ingest");
    assertLotParity(runSubmitLots([origA, origB], [corrA, corrB], "cccccccccccccccc").lots, expected, "first-corr submit-lots");
    assertLotParity(
      (await runSubmitExtraction([origA, origB], [corrA, corrB], "/tmp/fid-c1.pdf")).lots,
      expected,
      "first-corr submit-tool",
    );
  });

  it("preserves replay idempotence and unrelated accounts across randomized multi-lot corrected batches", () => {
    runProperty({
      name: "MCP corrected 1099-B parity, replay idempotence, and unrelated account isolation",
      runs: 30,
      baseSeed: 2026_418,
      generate: (rng) => {
        const targetAcct = `${rng.int(1000, 9999)}${rng.int(1000, 9999)}`;
        let otherAcct = `${rng.int(1000, 9999)}${rng.int(1000, 9999)}`;
        while (otherAcct.slice(-4) === targetAcct.slice(-4)) {
          otherAcct = `${rng.int(1000, 9999)}${rng.int(1000, 9999)}`;
        }
        const unchangedCount = rng.int(1, 3);
        const changedCount = rng.int(1, 2);
        const unchangedLots = Array.from({ length: unchangedCount }, (_, idx) => {
          const basis = rng.int(50_000, 400_000);
          return makeLot({
            id: `u-${idx}`,
            broker: "Schwab",
            accountId: targetAcct,
            description: `${10 + idx} sh UNCH${idx}`,
            dateAcquired: `2023-0${idx + 1}-10`,
            dateSold: `2025-0${idx + 1}-20`,
            proceedsCents: basis + rng.int(5_000, 150_000),
            costBasisCents: basis,
            corrected: true,
          });
        });
        const changedBefore = Array.from({ length: changedCount }, (_, idx) => {
          const basis = rng.int(50_000, 400_000);
          return makeLot({
            id: `c1-${idx}`,
            broker: "Schwab",
            accountId: targetAcct,
            description: `${20 + idx} sh CHG${idx}`,
            dateAcquired: `2023-0${idx + 4}-05`,
            dateSold: `2025-0${idx + 4}-15`,
            proceedsCents: basis + rng.int(10_000, 120_000),
            costBasisCents: basis,
            corrected: true,
          });
        });
        const changedAfter = changedBefore.map((lot, idx) =>
          CapitalLotSchema.parse({ ...lot, id: `c2-${idx}`, proceedsCents: lot.proceedsCents + rng.int(1_000, 40_000) }),
        );
        const sameBrokerOtherAcct = makeLot({
          id: "other-acct",
          broker: "Schwab",
          accountId: otherAcct,
          description: "30 sh OTHER",
          dateAcquired: "2023-07-01",
          dateSold: "2025-07-01",
          proceedsCents: rng.int(100_000, 500_000),
          costBasisCents: rng.int(50_000, 90_000),
          corrected: true,
        });
        const otherBrokerLot = makeLot({
          id: "other-broker",
          broker: "Vanguard",
          accountId: targetAcct,
          description: "40 sh VOO",
          dateAcquired: "2023-08-01",
          dateSold: "2025-08-01",
          proceedsCents: rng.int(100_000, 500_000),
          costBasisCents: rng.int(50_000, 90_000),
          corrected: true,
        });
        const cryptoSameAcct = makeLot({
          id: "crypto-same",
          broker: "Schwab",
          accountId: targetAcct,
          description: "1 ETH",
          dateAcquired: "2023-09-01",
          dateSold: "2025-09-01",
          proceedsCents: rng.int(100_000, 500_000),
          costBasisCents: rng.int(50_000, 90_000),
          source: "crypto",
          corrected: true,
        });
        const includeUnchangedOtherAcct = rng.bool();
        const unchangedFirst = rng.bool();
        return {
          unchangedLots,
          changedBefore,
          changedAfter,
          unrelated: [sameBrokerOtherAcct, otherBrokerLot, cryptoSameAcct],
          sameBrokerOtherAcct,
          includeUnchangedOtherAcct,
          unchangedFirst,
        };
      },
      check: ({
        unchangedLots,
        changedBefore,
        changedAfter,
        unrelated,
        sameBrokerOtherAcct,
        includeUnchangedOtherAcct,
        unchangedFirst,
      }) => {
        const baseLots = [...changedBefore, ...unchangedLots, ...unrelated];
        const unchangedNext = unchangedLots.map((lot, idx) => CapitalLotSchema.parse({ ...lot, id: `u2-${idx}` }));
        const targetIncoming = unchangedFirst ? [...unchangedNext, ...changedAfter] : [...changedAfter, ...unchangedNext];
        const incomingLots = includeUnchangedOtherAcct
          ? [...targetIncoming, CapitalLotSchema.parse({ ...sameBrokerOtherAcct, id: "dup-other" })]
          : targetIncoming;
        const expected = [...changedAfter, ...unchangedNext, ...unrelated];

        const draftAfter = runDraftMerge(baseLots, incomingLots);
        const uiAfter = runUiMerge(baseLots, incomingLots);
        const ingestAfter = runStructuredIngest(baseLots, incomingLots);
        const submitLotsAfter = runSubmitLots(baseLots, incomingLots, "dddddddddddddddd");

        assertLotParity(draftAfter.lots, expected, "prop draft");
        assertLotParity(uiAfter.lots, expected, "prop ui");
        assertLotParity(ingestAfter.lots, expected, "prop ingest");
        assertLotParity(submitLotsAfter.lots, expected, "prop submit-lots");

        const replayDraft = runDraftMerge(draftAfter.lots, targetIncoming, "c2.csv:2", "c2.csv:2");
        const replayIngest = runStructuredIngest(ingestAfter.lots, targetIncoming);
        const replaySubmitSameDoc = runSubmitLots(submitLotsAfter.lots, targetIncoming, "dddddddddddddddd");
        const replaySubmitNewDoc = runSubmitLots(submitLotsAfter.lots, targetIncoming, "eeeeeeeeeeeeeeee");

        expect(replayDraft.recordsAdded).toBe(0);
        expect(replayIngest.duplicatesDropped).toBe(targetIncoming.length);
        assertLotParity(replayDraft.lots, expected, "prop replay draft");
        assertLotParity(replayIngest.lots, expected, "prop replay ingest");
        assertLotParity(replaySubmitSameDoc.lots, expected, "prop replay submit same-doc");
        assertLotParity(replaySubmitNewDoc.lots, expected, "prop replay submit new-doc");
      },
    });
  });

  it("handles duplicate unchanged lots and multi-page corrected submit extractions cleanly", async () => {
    const lotDup1 = makeLot({
      id: "dup-1",
      broker: "Schwab",
      accountId: "55443322",
      description: "5 sh QQQ",
      dateAcquired: "2023-05-01",
      dateSold: "2025-05-01",
      proceedsCents: 180_000,
      costBasisCents: 120_000,
      corrected: true,
    });
    const lotDup2 = { ...lotDup1, id: "dup-2" };
    const lotChg1 = makeLot({
      id: "chg-1",
      broker: "Schwab",
      accountId: "55443322",
      description: "12 sh SPY",
      dateAcquired: "2023-06-01",
      dateSold: "2025-06-01",
      proceedsCents: 400_000,
      costBasisCents: 300_000,
      corrected: true,
    });
    const lotChg2 = { ...lotChg1, id: "chg-2", proceedsCents: 415_000 };

    const multiPageRes = await dispatchLocalSubmitExtraction({
      taxYear: TAX_YEAR,
      filingStatus: "mfj",
      state: "none",
      draft: { taxYear: TAX_YEAR, filingStatus: "mfj", state: "none", capitalLots: [lotDup1, lotChg1] },
      documents: [
        { sourcePath: "/tmp/schwab-mp-c2.pdf", pageNumber: 1, capitalLots: [{ ...lotDup1, id: undefined }] },
        {
          sourcePath: "/tmp/schwab-mp-c2.pdf",
          pageNumber: 2,
          capitalLots: [
            { ...lotDup2, id: undefined },
            { ...lotChg2, id: undefined },
          ],
        },
      ],
    });
    expect(multiPageRes.isError).not.toBe(true);
    const payload = multiPageRes.structuredContent as { draft: unknown; appliedCount: number };
    const actualLots = TaxReturnInputSchema.parse(payload.draft).capitalLots;
    const expected = [lotDup1, lotDup2, lotChg2];
    assertLotParity(actualLots, expected, "multi-page submit 1->2 duplicate lot");

    const draftTwoCopy = runDraftMerge([lotDup1, lotChg1], [lotDup1, lotDup2, lotChg2]);
    const ingestTwoCopy = runStructuredIngest([lotDup1, lotChg1], [lotDup1, lotDup2, lotChg2]);
    assertLotParity(draftTwoCopy.lots, expected, "draft 1->2 duplicate lot");
    assertLotParity(ingestTwoCopy.lots, expected, "ingest 1->2 duplicate lot");

    const dupDocRes = await dispatchLocalSubmitExtraction({
      taxYear: TAX_YEAR,
      filingStatus: "mfj",
      state: "none",
      draft: { taxYear: TAX_YEAR, filingStatus: "mfj", state: "none", capitalLots: [lotDup1, lotChg1] },
      documents: [
        {
          sourcePath: "/tmp/schwab-dup-a.pdf",
          capitalLots: [
            { ...lotDup1, id: undefined },
            { ...lotChg2, id: undefined },
          ],
        },
        {
          sourcePath: "/tmp/schwab-dup-b.pdf",
          capitalLots: [
            { ...lotDup1, id: undefined },
            { ...lotChg2, id: undefined },
          ],
        },
      ],
    });
    expect(dupDocRes.isError).not.toBe(true);
    const dupPayload = dupDocRes.structuredContent as { draft: unknown };
    assertLotParity(TaxReturnInputSchema.parse(dupPayload.draft).capitalLots, [lotDup1, lotChg2], "duplicate docs in single submit call");
  });
});
