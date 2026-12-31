import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type RecordLifecycles, reconcileStatementLifecycle } from "../../src/pipeline/statement-lifecycle.js";
import { CapitalLotSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const makeOwnedLot = (
  id: string,
  source: "1099-b" | "crypto",
  broker: string,
  proceedsCents: number,
  costBasisCents: number,
  owner?: "primary" | "spouse" | "joint",
) =>
  CapitalLotSchema.parse({
    id,
    source,
    broker,
    description: id,
    term: "long",
    proceedsCents,
    costBasisCents,
    ...(owner !== undefined ? { owner } : {}),
  });

describe("Capital-lot statement lifecycle source and owner partitioning", () => {
  it("Property SL-CL-1: isolates primary, spouse, and joint 1099-B and 1099-DA lots sharing the same broker without account tokens", () => {
    runProperty({
      name: "MFJ capital-lot owner isolation across 1099-B and 1099-DA",
      runs: 40,
      baseSeed: 0x5100_0101,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        correctedOwner: rng.pick(["primary", "spouse", "joint"] as const),
        includeCorrectedOwnerOriginal: rng.bool(),
        reverseOrder: rng.bool(),
        primaryProceeds: rng.cents(500, 40_000),
        spouseProceeds: rng.cents(500, 40_000),
        jointProceeds: rng.cents(500, 40_000),
        correctedProceeds: rng.cents(500, 40_000),
      }),
      check: ({
        source,
        correctedOwner,
        includeCorrectedOwnerOriginal,
        reverseOrder,
        primaryProceeds,
        spouseProceeds,
        jointProceeds,
        correctedProceeds,
      }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const primaryLot = makeOwnedLot("lot-primary", source, "Fidelity Brokerage Services LLC", primaryProceeds, 300, "primary");
        const spouseLot = makeOwnedLot("lot-spouse", source, "Fidelity Investments", spouseProceeds, 300, "spouse");
        const jointLot = makeOwnedLot("lot-joint", source, "Fidelity", jointProceeds, 300, "joint");
        const correctedLot = makeOwnedLot("lot-corrected", source, "Fidelity", correctedProceeds, 300, correctedOwner);

        const originals = [primaryLot, spouseLot, jointLot].filter((lot) => includeCorrectedOwnerOriginal || lot.owner !== correctedOwner);
        for (const [idx, lot] of originals.entries()) {
          lifecycles.set(lot, { lifecycle: "normal", account: null, recipient: null, documentIndex: idx, pageIndex: 0 });
        }
        lifecycles.set(correctedLot, {
          lifecycle: "corrected",
          account: null,
          recipient: null,
          documentIndex: originals.length,
          pageIndex: 0,
        });

        const inputLots = reverseOrder ? [correctedLot, ...[...originals].reverse()] : [...originals, correctedLot];
        const expectedKept = inputLots.filter((lot) => lot === correctedLot || lot.owner !== correctedOwner);

        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: inputLots }, lifecycles);

        expect(res.capitalLots).toEqual(expectedKept);
        expect(res.supersededCount).toBe(includeCorrectedOwnerOriginal ? 1 : 0);
        if (includeCorrectedOwnerOriginal) {
          expect(res.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
        } else {
          expect(res.warnings.some((w) => w.message.includes("does not match any original statement"))).toBe(true);
        }
      },
    });
  });

  it("Property SL-CL-2: keeps 1099-B and 1099-DA lots isolated under a shared normalized broker alias while preserving input order", () => {
    runProperty({
      name: "same-broker 1099-B vs 1099-DA isolation and order preservation",
      runs: 40,
      baseSeed: 0x5100_0102,
      generate: (rng) => ({
        correctedSource: rng.pick(["1099-b", "crypto"] as const),
        owner: rng.pick(["primary", "spouse", undefined] as const),
        includeSameSourceOriginal: rng.bool(),
        bOrigProceeds: rng.cents(500, 40_000),
        daOrigProceeds: rng.cents(500, 40_000),
        corrProceeds: rng.cents(500, 40_000),
      }),
      check: ({ correctedSource, owner, includeSameSourceOriginal, bOrigProceeds, daOrigProceeds, corrProceeds }) => {
        const lifecycles: RecordLifecycles = new WeakMap();
        const bOrig = makeOwnedLot("rh-b-orig", "1099-b", "Robinhood Securities LLC", bOrigProceeds, 200, owner);
        const daOrig = makeOwnedLot("rh-da-orig", "crypto", "Robinhood Crypto LLC", daOrigProceeds, 200, owner);
        const corrBroker = correctedSource === "crypto" ? "Robinhood Crypto" : "Robinhood Securities";
        const corrLot = makeOwnedLot("rh-corr", correctedSource, corrBroker, corrProceeds, 200, owner);

        lifecycles.set(bOrig, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
        lifecycles.set(daOrig, { lifecycle: "normal", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });
        lifecycles.set(corrLot, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 2, pageIndex: 0 });

        const inputLots = includeSameSourceOriginal
          ? [bOrig, daOrig, corrLot]
          : correctedSource === "crypto"
            ? [bOrig, corrLot]
            : [daOrig, corrLot];
        const expectedKept = includeSameSourceOriginal ? [correctedSource === "crypto" ? bOrig : daOrig, corrLot] : inputLots;

        const res = reconcileStatementLifecycle({ w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: inputLots }, lifecycles);

        expect(res.capitalLots).toEqual(expectedKept);
        expect(res.supersededCount).toBe(includeSameSourceOriginal ? 1 : 0);
      },
    });
  });

  it("Property SL-CL-3: permits supersession when either lot omits optional owner within the same source and broker", () => {
    runProperty({
      name: "omitted capital-lot owner compatibility",
      runs: 40,
      baseSeed: 0x5100_0103,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        pair: rng.pick([
          [undefined, undefined],
          [undefined, "primary"],
          [undefined, "spouse"],
          ["primary", undefined],
          ["spouse", undefined],
        ] as const),
        origProceeds: rng.cents(500, 40_000),
        corrProceeds: rng.cents(500, 40_000),
      }),
      check: ({ source, pair, origProceeds, corrProceeds }) => {
        const [origOwner, corrOwner] = pair;
        const lifecycles: RecordLifecycles = new WeakMap();
        const origLot = makeOwnedLot("lot-orig", source, "Charles Schwab & Co.", origProceeds, 250, origOwner);
        const corrLot = makeOwnedLot("lot-corr", source, "Schwab", corrProceeds, 250, corrOwner);

        lifecycles.set(origLot, { lifecycle: "normal", account: null, recipient: null, documentIndex: 0, pageIndex: 0 });
        lifecycles.set(corrLot, { lifecycle: "corrected", account: null, recipient: null, documentIndex: 1, pageIndex: 0 });

        const res = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [origLot, corrLot] },
          lifecycles,
        );

        expect(res.capitalLots).toEqual([corrLot]);
        expect(res.supersededCount).toBe(1);
        expect(res.warnings.some((w) => w.message.includes("was replaced by a corrected statement"))).toBe(true);
      },
    });
  });

  it("Property SL-CL-4: conserves all continuation lots, exact proceeds/basis, and corrected flags across multi-page corrected 1099-B and 1099-DA PDFs in ingestDocuments", async () => {
    const dollars = (cents: number) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
    const makePdfBytes = async (pageCount: number) => {
      const pdf = await PDFDocument.create();
      for (let i = 0; i < pageCount; i++) pdf.addPage([400 + i, 600]);
      return pdf.save();
    };
    const makePage = (
      source: "1099-b" | "crypto",
      broker: string,
      accountLast4: string,
      pageKind: "tax_form" | "continuation",
      proceedsCents: number,
      basisCents: number,
      description: string,
      corrected: boolean,
    ) => ({
      pageKind,
      taxYear: 2025,
      legibility: "clear",
      capitalLots: [
        {
          source,
          payerOrEmployerName: broker,
          accountLast4,
          description,
          term: "long",
          covered: true,
          dateAcquired: "2022-01-10",
          dateSold: "2025-04-15",
          proceeds: dollars(proceedsCents),
          basis: dollars(basisCents),
          ...(corrected ? { corrected: true } : {}),
        },
      ],
    });

    await runAsyncProperty({
      name: "multi-page corrected 1099-B and 1099-DA lot conservation in ingestDocuments",
      runs: 12,
      baseSeed: 0x5100_0104,
      generate: (rng) => {
        const source = rng.pick(["1099-b", "crypto"] as const);
        const pageCount = rng.int(2, 4);
        const continuationKind = rng.pick(["continuation", "tax_form"] as const);
        const accountLast4 = String(rng.int(1000, 9999));
        const lots = Array.from({ length: pageCount }, (_, i) => ({
          proceedsCents: rng.cents(500, 50_000),
          basisCents: rng.cents(200, 30_000),
          description: `${source === "crypto" ? "BTC" : "VTI"} lot ${i + 1}`,
        }));
        const extraProceeds = rng.cents(500, 15_000);
        return { source, pageCount, continuationKind, accountLast4, lots, extraProceeds };
      },
      check: async ({ source, pageCount, continuationKind, accountLast4, lots, extraProceeds }) => {
        const broker = source === "crypto" ? "Coinbase Digital LLC" : "Charles Schwab & Co.";
        const pdfBytes = await makePdfBytes(pageCount);
        const pages = lots.map((lot, idx) =>
          makePage(
            source,
            broker,
            accountLast4,
            idx === 0 ? "tax_form" : continuationKind,
            lot.proceedsCents,
            lot.basisCents,
            lot.description,
            idx === 0,
          ),
        );
        const expectedProceeds = lots.reduce((sum, l) => sum + l.proceedsCents, 0);
        const expectedBasis = lots.reduce((sum, l) => sum + l.basisCents, 0);

        const ingested = await ingestDocuments(
          [{ filename: "corrected-multipage.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 }],
          "sl-cl-4",
          2025,
          { transcriptions: new Map([[1, pages]]) },
        );

        expect(ingested.taxInput.capitalLots).toHaveLength(pageCount);
        expect(ingested.taxInput.capitalLots.reduce((sum, l) => sum + l.proceedsCents, 0)).toBe(expectedProceeds);
        expect(ingested.taxInput.capitalLots.reduce((sum, l) => sum + l.costBasisCents, 0)).toBe(expectedBasis);
        expect(ingested.taxInput.capitalLots.every((l) => l.corrected === true)).toBe(true);
        expect(ingested.importWarnings.some((w) => /superseded original|was replaced by a corrected statement/i.test(w.message))).toBe(
          false,
        );

        const followUpLot = makeOwnedLot("other-broker-lot", source, "Vanguard Brokerage", extraProceeds, 100);
        const merged = mergeDraftBatch(ingested, {
          taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "none", capitalLots: [followUpLot] }),
        });

        const mergedLots = merged.taxInput.capitalLots ?? [];
        expect(mergedLots).toHaveLength(pageCount + 1);
        expect(mergedLots.reduce((sum, l) => sum + l.proceedsCents, 0)).toBe(expectedProceeds + extraProceeds);
        expect(merged.importWarnings.some((w) => /superseded original|was replaced by a corrected statement/i.test(w.message))).toBe(false);
      },
    });
  });

  it("Property SL-CL-5: supersedes original PDF lots with multi-page corrected PDF in single-batch and cross-batch merges", async () => {
    const dollars = (cents: number) => `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
    const makePdfBytes = async (pageCount: number) => {
      const pdf = await PDFDocument.create();
      for (let i = 0; i < pageCount; i++) pdf.addPage([400 + i, 600]);
      return pdf.save();
    };
    await runAsyncProperty({
      name: "original PDF superseded by multi-page corrected PDF",
      runs: 8,
      baseSeed: 0x5100_0105,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        accountLast4: String(rng.int(1000, 9999)),
        origProceeds: rng.cents(500, 30_000),
        corr1Proceeds: rng.cents(500, 30_000),
        corr2Proceeds: rng.cents(500, 30_000),
        basisCents: rng.cents(200, 10_000),
      }),
      check: async ({ source, accountLast4, origProceeds, corr1Proceeds, corr2Proceeds, basisCents }) => {
        const broker = source === "crypto" ? "Kraken Exchange" : "Fidelity Brokerage Services";
        const origPdf = await makePdfBytes(1);
        const corrPdf = await makePdfBytes(2);
        const lotPage = (pageKind: "tax_form" | "continuation", proceedsCents: number, desc: string, corrected: boolean) => ({
          pageKind,
          taxYear: 2025,
          legibility: "clear",
          capitalLots: [
            {
              source,
              payerOrEmployerName: broker,
              accountLast4,
              description: desc,
              term: "long",
              covered: true,
              dateAcquired: "2022-02-01",
              dateSold: "2025-05-10",
              proceeds: dollars(proceedsCents),
              basis: dollars(basisCents),
              ...(corrected ? { corrected: true } : {}),
            },
          ],
        });
        const origPages = [lotPage("tax_form", origProceeds, "LOT ORIG", false)];
        const corrPages = [lotPage("tax_form", corr1Proceeds, "LOT C1", true), lotPage("continuation", corr2Proceeds, "LOT C2", false)];

        const singleBatch = await ingestDocuments(
          [
            { filename: "orig.pdf", mimeType: "application/pdf", content: origPdf, uploadIndex: 0 },
            { filename: "corr.pdf", mimeType: "application/pdf", content: corrPdf, uploadIndex: 1 },
          ],
          "sl-cl-5-single",
          2025,
          {
            transcriptions: new Map([
              [1, origPages],
              [2, corrPages],
            ]),
          },
        );
        expect(singleBatch.taxInput.capitalLots).toHaveLength(2);
        expect(singleBatch.taxInput.capitalLots.reduce((sum, l) => sum + l.proceedsCents, 0)).toBe(corr1Proceeds + corr2Proceeds);
        expect(singleBatch.taxInput.capitalLots.every((l) => l.corrected === true)).toBe(true);
        expect(singleBatch.importWarnings.some((w) => /was replaced by a corrected statement/i.test(w.message))).toBe(true);

        const batch1 = await ingestDocuments(
          [{ filename: "orig.pdf", mimeType: "application/pdf", content: origPdf, uploadIndex: 0 }],
          "sl-cl-5-b1",
          2025,
          { transcriptions: new Map([[1, origPages]]) },
        );
        const batch2 = await ingestDocuments(
          [{ filename: "corr.pdf", mimeType: "application/pdf", content: corrPdf, uploadIndex: 1 }],
          "sl-cl-5-b2",
          2025,
          { transcriptions: new Map([[1, corrPages]]) },
        );
        const crossBatch = mergeDraftBatch(batch1, { taxInput: batch2.taxInput });
        const crossBatchLots = crossBatch.taxInput.capitalLots ?? [];
        expect(crossBatchLots).toHaveLength(2);
        expect(crossBatchLots.reduce((sum, l) => sum + l.proceedsCents, 0)).toBe(corr1Proceeds + corr2Proceeds);
        expect(crossBatchLots.every((l) => l.corrected === true)).toBe(true);
      },
    });
  });

  it("Property SL-CL-6: blocks same-statementKey self-supersession while preserving same-PDF distinct-statement supersession", () => {
    runProperty({
      name: "same-statementKey guard vs distinct-statement supersession",
      runs: 40,
      baseSeed: 0x5100_0106,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        account: rng.pick(["1234", null] as const),
        p1: rng.cents(500, 40_000),
        p2: rng.cents(500, 40_000),
      }),
      check: ({ source, account, p1, p2 }) => {
        const sameStmtLifecycles: RecordLifecycles = new WeakMap();
        const corrLot = makeOwnedLot("corr-p1", source, "Schwab", p1, 200);
        const contLot = makeOwnedLot("cont-p2", source, "Schwab", p2, 200);
        sameStmtLifecycles.set(corrLot, {
          lifecycle: "corrected",
          account,
          recipient: null,
          documentIndex: 1,
          pageIndex: 0,
          statementKey: "stmt-shared",
        });
        sameStmtLifecycles.set(contLot, {
          lifecycle: "normal",
          account,
          recipient: null,
          documentIndex: 1,
          pageIndex: 1,
          statementKey: "stmt-shared",
        });
        const sameRes = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [corrLot, contLot] },
          sameStmtLifecycles,
        );
        expect(sameRes.capitalLots).toEqual([corrLot, contLot]);
        expect(sameRes.supersededCount).toBe(0);
        expect(sameRes.warnings.some((w) => /was replaced by a corrected statement|kept for review/i.test(w.message))).toBe(false);

        const distinctLifecycles: RecordLifecycles = new WeakMap();
        const origSamePdf = makeOwnedLot("orig-same-pdf", source, "Schwab", p1, 200);
        const corrSamePdf = makeOwnedLot("corr-same-pdf", source, "Schwab", p2, 200);
        distinctLifecycles.set(origSamePdf, {
          lifecycle: "normal",
          account,
          recipient: null,
          documentIndex: 1,
          pageIndex: 0,
          statementKey: "stmt-orig",
        });
        distinctLifecycles.set(corrSamePdf, {
          lifecycle: "corrected",
          account,
          recipient: null,
          documentIndex: 1,
          pageIndex: 1,
          statementKey: "stmt-corr",
        });
        const distinctRes = reconcileStatementLifecycle(
          { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [origSamePdf, corrSamePdf] },
          distinctLifecycles,
        );
        expect(distinctRes.capitalLots).toEqual([corrSamePdf]);
        expect(distinctRes.supersededCount).toBe(1);
      },
    });
  });
});
