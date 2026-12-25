import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { form3921DedupKey, form3921RecordKey } from "../../src/pipeline/dedupe.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { Form3921ExerciseSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const SubmitResponseSchema = z.object({
  draft: TaxReturnInputSchema,
  appliedCount: z.number(),
  deduplicatedCount: z.number(),
  warnings: z.array(z.object({ code: z.string(), message: z.string() })),
  documents: z.array(z.object({ status: z.string(), pathDigest: z.string().nullable() })),
});

function parseSubmit(result: McpToolCallResult) {
  expect(result.isError).toBeUndefined();
  return SubmitResponseSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function usd(dollars: number): string {
  return `${dollars}.00`;
}

function isoDoc(
  sourcePath: string,
  corporation: string,
  exerciseDollars: number,
  fmvDollars: number,
  shares: number,
  dateExercised: string,
) {
  return {
    sourcePath,
    form3921s: [
      {
        payerOrEmployerName: corporation,
        dateGranted: "2022-01-15",
        dateExercised,
        exercisePricePerShare: usd(exerciseDollars),
        fmvPerShareAtExercise: usd(fmvDollars),
        sharesTransferred: String(shares),
      },
    ],
  };
}

const emptyDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC" });

const uiBase = () => ({ taxInput: emptyDraft, audit: [], importWarnings: [], totalCostUsd: 0 });

describe("sequential Form 3921 ISO merge", () => {
  it("Property ISO-1: distinct sequential exercises sum to Form 6251 line 2i and match single-batch, UI, and reverse order", async () => {
    await runAsyncProperty({
      name: "sequential Form 3921 sums and parity",
      runs: 6,
      baseSeed: 0x3921_a001,
      generate: (rng) => {
        const exerciseDollars = rng.int(1, 60);
        const fmvDollars = exerciseDollars + rng.int(1, 90);
        const shares = rng.int(1, 120);
        const equalBargain = rng.bool(0.5);
        const sharesB = equalBargain ? shares : shares + rng.int(1, 25);
        const fmvB = equalBargain ? fmvDollars : fmvDollars + rng.int(1, 20);
        return { exerciseDollars, fmvDollars, shares, sharesB, fmvB };
      },
      check: async ({ exerciseDollars, fmvDollars, shares, sharesB, fmvB }) => {
        const docA = isoDoc("/docs/3921-a.pdf", "Acme Corp", exerciseDollars, fmvDollars, shares, "2025-03-01");
        const docB = isoDoc("/docs/3921-b.pdf", "Acme Corp", exerciseDollars, fmvB, sharesB, "2025-06-15");
        const docADuplicate = isoDoc("/docs/3921-a-copy.pdf", "Acme Corp", exerciseDollars, fmvDollars, shares, "2025-03-01");
        const expectedA = (fmvDollars - exerciseDollars) * 100 * shares;
        const expectedB = (fmvB - exerciseDollars) * 100 * sharesB;
        const expected = expectedA + expectedB;

        const first = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [docA] }));
        const second = parseSubmit(await dispatchLocalSubmitExtraction({ draft: first.draft, documents: [docB] }));
        const single = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [docA, docB] }));
        const standaloneB = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [docB] }));

        expect(first.draft.isoBargainElementCents).toBe(expectedA);
        expect(second.draft.isoBargainElementCents).toBe(expected);
        expect(single.draft.isoBargainElementCents).toBe(expected);
        expect(second.draft.isoExercises).toHaveLength(2);
        expect(single.draft.isoExercises).toHaveLength(2);
        expect(second.draft.isoExercises?.map(form3921DedupKey)).toEqual(single.draft.isoExercises?.map(form3921DedupKey));
        expect(calculateReturn(TaxReturnInputSchema.parse(second.draft)).federal.form6251?.isoBargainElementCents).toBe(expected);
        expect(calculateReturn(TaxReturnInputSchema.parse(single.draft)).federal.form6251?.isoBargainElementCents).toBe(expected);

        const uiFirst = mergeIngestBatch(uiBase(), { taxInput: first.draft });
        const uiSecond = mergeIngestBatch(uiFirst, { taxInput: standaloneB.draft });
        const uiReverse = mergeIngestBatch(mergeIngestBatch(uiBase(), { taxInput: standaloneB.draft }), { taxInput: first.draft });
        const uiParsed = TaxReturnInputSchema.parse(uiSecond.taxInput);
        const uiReverseParsed = TaxReturnInputSchema.parse(uiReverse.taxInput);
        expect(uiParsed.isoBargainElementCents).toBe(expected);
        expect(uiReverseParsed.isoBargainElementCents).toBe(expected);
        expect(calculateReturn(uiParsed).federal.form6251?.isoBargainElementCents).toBe(expected);
        expect(calculateReturn(uiReverseParsed).federal.form6251?.isoBargainElementCents).toBe(expected);
        expect(uiParsed.isoExercises?.map(form3921DedupKey)).toEqual(second.draft.isoExercises?.map(form3921DedupKey));
        expect(uiReverseParsed.isoExercises?.map(form3921DedupKey)).toEqual(second.draft.isoExercises?.map(form3921DedupKey));

        const replay = parseSubmit(await dispatchLocalSubmitExtraction({ draft: second.draft, documents: [docADuplicate] }));
        expect(replay.appliedCount).toBe(0);
        expect(replay.deduplicatedCount).toBe(1);
        expect(replay.documents[0]?.status).toBe("duplicate");
        expect(replay.draft.isoBargainElementCents).toBe(expected);
        expect(replay.draft.isoExercises).toHaveLength(2);
        expect(calculateReturn(TaxReturnInputSchema.parse(replay.draft)).federal.form6251?.isoBargainElementCents).toBe(expected);

        const uiReplay = mergeIngestBatch(uiSecond, { taxInput: first.draft });
        const uiReplayParsed = TaxReturnInputSchema.parse(uiReplay.taxInput);
        expect(uiReplay.stats.recordsAdded).toBe(0);
        expect(uiReplay.stats.duplicatesSkipped).toBe(1);
        expect(uiReplayParsed.isoBargainElementCents).toBe(expected);
        expect(uiReplayParsed.isoExercises).toHaveLength(2);
        expect(calculateReturn(uiReplayParsed).federal.form6251?.isoBargainElementCents).toBe(expected);
      },
    });
  });

  it("deduplicates an equal-amount Form 3921 replay without marking the document applied", async () => {
    const doc = isoDoc("/docs/3921-equal.pdf", "Equal Corp", 10, 35, 100, "2025-04-01");
    const first = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [doc] }));
    expect(first.draft.isoBargainElementCents).toBe(250_000);
    const replay = parseSubmit(await dispatchLocalSubmitExtraction({ draft: first.draft, documents: [doc] }));
    expect(replay.appliedCount).toBe(0);
    expect(replay.deduplicatedCount).toBe(1);
    expect(replay.documents[0]?.status).toBe("duplicate");
    expect(replay.draft.isoBargainElementCents).toBe(250_000);
    expect(replay.draft.isoExercises).toHaveLength(1);
    expect(calculateReturn(TaxReturnInputSchema.parse(replay.draft)).federal.form6251?.isoBargainElementCents).toBe(250_000);
  });

  it("Property ISO-2: legacy scalar reconciles conservatively while two distinct equal Form 3921s still sum", async () => {
    const legacyDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "NC", isoBargainElementCents: 250_000 });
    const legacyDoc = isoDoc("/docs/3921-legacy-2500.pdf", "Legacy Corp", 10, 35, 100, "2025-04-01");
    const legacy = parseSubmit(await dispatchLocalSubmitExtraction({ draft: legacyDraft, documents: [legacyDoc] }));
    expect(legacy.draft.isoBargainElementCents).toBe(250_000);
    expect(legacy.draft.isoExercises).toHaveLength(1);
    expect(calculateReturn(TaxReturnInputSchema.parse(legacy.draft)).federal.form6251?.isoBargainElementCents).toBe(250_000);
    expect(legacy.warnings).toContainEqual(
      expect.objectContaining({ code: "iso_bargain_element_conflict", message: expect.stringContaining("double-counting") }),
    );

    await runAsyncProperty({
      name: "legacy scalar vs distinct equal Form 3921 exercises",
      runs: 5,
      baseSeed: 0x3921_a002,
      generate: (rng) => ({ bargainDollars: rng.int(1, 120), shares: rng.int(1, 100) }),
      check: async ({ bargainDollars, shares }) => {
        const exerciseDollars = 10;
        const fmvDollars = exerciseDollars + bargainDollars;
        const expected = bargainDollars * 100 * shares;
        const firstDoc = isoDoc("/docs/3921-seq-a.pdf", "Equal Corp", exerciseDollars, fmvDollars, shares, "2025-04-01");
        const secondDoc = isoDoc("/docs/3921-seq-b.pdf", "Equal Corp", exerciseDollars, fmvDollars, shares, "2025-04-02");
        const legacyDraftValue = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          isoBargainElementCents: expected,
        });
        const legacyOutcome = parseSubmit(await dispatchLocalSubmitExtraction({ draft: legacyDraftValue, documents: [firstDoc] }));
        expect(legacyOutcome.draft.isoBargainElementCents).toBe(expected);
        expect(legacyOutcome.draft.isoExercises).toHaveLength(1);
        expect(calculateReturn(TaxReturnInputSchema.parse(legacyOutcome.draft)).federal.form6251?.isoBargainElementCents).toBe(expected);

        const first = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [firstDoc] }));
        const second = parseSubmit(await dispatchLocalSubmitExtraction({ draft: first.draft, documents: [secondDoc] }));
        expect(second.draft.isoBargainElementCents).toBe(expected * 2);
        expect(second.draft.isoExercises).toHaveLength(2);
        expect(calculateReturn(TaxReturnInputSchema.parse(second.draft)).federal.form6251?.isoBargainElementCents).toBe(expected * 2);
      },
    });
  });

  it("Property ISO-3: cross-batch corrected Form 3921 supersedes original cleanly without AMT double-count across mergeDraftBatch, UI, and MCP", async () => {
    const baseDraft = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
    });

    const exactOrig = {
      sourcePath: "/docs/3921-exact-orig.pdf",
      form3921s: [
        {
          payerOrEmployerName: "Acme Corp",
          accountLast4: "4321",
          recipientName: "Jane Doe",
          ownerHint: "primary",
          dateGranted: "2021-01-15",
          dateExercised: "2025-03-15",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "110.00",
          sharesTransferred: "1000",
        },
      ],
    };
    const exactCorr = {
      sourcePath: "/docs/3921-exact-corr.pdf",
      form3921s: [
        {
          payerOrEmployerName: "Acme Corp",
          accountLast4: "4321",
          recipientName: "Jane Doe",
          ownerHint: "primary",
          corrected: true,
          dateGranted: "2021-01-15",
          dateExercised: "2025-03-15",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "90.00",
          sharesTransferred: "1000",
        },
      ],
    };
    const step1 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [exactOrig] }));
    const step2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: step1.draft, documents: [exactCorr] }));
    const singleExact = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [exactOrig, exactCorr] }));
    expect(step2.draft.isoExercises).toHaveLength(1);
    expect(step2.draft.isoExercises?.[0]?.corrected).toBe(true);
    expect(step2.draft.isoBargainElementCents).toBe(8_000_000);
    expect(calculateReturn(TaxReturnInputSchema.parse(step2.draft)).federal.amtCents).toBe(1_282_700);
    expect(calculateReturn(TaxReturnInputSchema.parse(singleExact.draft)).federal.amtCents).toBe(1_282_700);
    expect(step2.warnings.some((w) => w.code === "statement_lifecycle" && /supersed/i.test(w.message))).toBe(true);
    expect(step2.warnings.some((w) => w.code === "iso_bargain_element_conflict")).toBe(false);

    await runAsyncProperty({
      name: "cross-batch corrected Form 3921 supersession and Form 6251 oracle",
      runs: 8,
      baseSeed: 0x3921_b003,
      generate: (rng) => {
        const exerciseDollars = rng.int(5, 30);
        const origSpreadDollars = rng.int(20, 120);
        const corrSpreadDollars = rng.int(10, 110);
        const finalCorrSpread = corrSpreadDollars === origSpreadDollars ? corrSpreadDollars + 5 : corrSpreadDollars;
        const shares = rng.int(100, 1000);
        return {
          exerciseDollars,
          origFmvDollars: exerciseDollars + origSpreadDollars,
          corrFmvDollars: exerciseDollars + finalCorrSpread,
          shares,
          accountLast4: String(rng.int(1000, 9999)),
        };
      },
      check: async ({ exerciseDollars, origFmvDollars, corrFmvDollars, shares, accountLast4 }) => {
        const expectedCents = (corrFmvDollars - exerciseDollars) * 100 * shares;
        const origDoc = {
          sourcePath: "/docs/3921-p-orig.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(exerciseDollars),
              fmvPerShareAtExercise: usd(origFmvDollars),
              sharesTransferred: String(shares),
            },
          ],
        };
        const corrDoc = {
          sourcePath: "/docs/3921-p-corr.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(exerciseDollars),
              fmvPerShareAtExercise: usd(corrFmvDollars),
              sharesTransferred: String(shares),
            },
          ],
        };
        const b1 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [origDoc] }));
        const b2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: b1.draft, documents: [corrDoc] }));
        const corrOnly = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [corrDoc] }));
        const single = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [origDoc, corrDoc] }));
        const reverse = parseSubmit(await dispatchLocalSubmitExtraction({ draft: corrOnly.draft, documents: [origDoc] }));

        const expectedAmt = calculateReturn(TaxReturnInputSchema.parse(corrOnly.draft)).federal.amtCents;
        const seqReturn = calculateReturn(TaxReturnInputSchema.parse(b2.draft));
        const singleReturn = calculateReturn(TaxReturnInputSchema.parse(single.draft));
        const revReturn = calculateReturn(TaxReturnInputSchema.parse(reverse.draft));

        expect(b2.draft.isoExercises).toHaveLength(1);
        expect(b2.draft.isoExercises?.[0]?.corrected).toBe(true);
        expect(b2.draft.isoBargainElementCents).toBe(expectedCents);
        expect(seqReturn.federal.form6251?.isoBargainElementCents).toBe(expectedCents);
        expect(seqReturn.federal.amtCents).toBe(expectedAmt);
        expect(singleReturn.federal.amtCents).toBe(expectedAmt);
        expect(revReturn.federal.amtCents).toBe(expectedAmt);
        expect(reverse.appliedCount).toBe(0);
        expect(reverse.documents[0]?.status).toBe("duplicate");
        expect(b2.draft.isoExercises?.map(form3921RecordKey)).toEqual(single.draft.isoExercises?.map(form3921RecordKey));

        const draftMerged = mergeDraftBatch(
          {
            taxInput: b1.draft,
            audit: [],
            recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
            importWarnings: [],
            totalCostUsd: 0,
            fileKeys: ["orig.pdf"],
          },
          { taxInput: corrOnly.draft, fileKeys: ["corr.pdf"] },
        );
        const uiMerged = mergeIngestBatch(mergeIngestBatch(uiBase(), { taxInput: b1.draft }), { taxInput: corrOnly.draft });
        expect(draftMerged.taxInput.isoExercises).toHaveLength(1);
        expect(draftMerged.taxInput.isoBargainElementCents).toBe(expectedCents);
        expect(calculateReturn(TaxReturnInputSchema.parse(draftMerged.taxInput)).federal.amtCents).toBe(expectedAmt);
        expect(uiMerged.taxInput.isoExercises).toHaveLength(1);
        expect(uiMerged.taxInput.isoBargainElementCents).toBe(expectedCents);
        expect(calculateReturn(TaxReturnInputSchema.parse(uiMerged.taxInput)).federal.form6251?.isoBargainElementCents).toBe(expectedCents);
      },
    });
  });

  it("Property ISO-4: preserves distinct same-employer ISO exercises under shared or distinct accounts during correction and dedup", async () => {
    await runAsyncProperty({
      name: "multi-exercise same-employer isolation",
      runs: 6,
      baseSeed: 0x3921_c004,
      generate: (rng) => ({
        ex1: rng.int(5, 25),
        fmv1Orig: rng.int(40, 90),
        fmv1Corr: rng.int(30, 80),
        shares1: rng.int(50, 300),
        ex2: rng.int(10, 35),
        fmv2: rng.int(50, 120),
        shares2: rng.int(50, 300),
        accountLast4: String(rng.int(1000, 9999)),
      }),
      check: async ({ ex1, fmv1Orig, fmv1Corr, shares1, ex2, fmv2, shares2, accountLast4 }) => {
        const adjCorr = fmv1Corr === fmv1Orig ? fmv1Corr + 3 : fmv1Corr;
        const expected1 = (adjCorr - ex1) * 100 * shares1;
        const expected2 = (fmv2 - ex2) * 100 * shares2;
        const expectedTotal = expected1 + expected2;

        const doc1 = {
          sourcePath: "/docs/3921-multi-1.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(ex1),
              fmvPerShareAtExercise: usd(fmv1Orig),
              sharesTransferred: String(shares1),
            },
          ],
        };
        const doc2 = {
          sourcePath: "/docs/3921-multi-2.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              dateGranted: "2022-06-01",
              dateExercised: "2025-09-15",
              exercisePricePerShare: usd(ex2),
              fmvPerShareAtExercise: usd(fmv2),
              sharesTransferred: String(shares2),
            },
          ],
        };
        const doc1Corr = {
          sourcePath: "/docs/3921-multi-1-corr.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(ex1),
              fmvPerShareAtExercise: usd(adjCorr),
              sharesTransferred: String(shares1),
            },
          ],
        };

        const batch1 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [doc1, doc2] }));
        expect(batch1.draft.isoExercises).toHaveLength(2);
        const batch2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: batch1.draft, documents: [doc1Corr] }));
        const single = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [doc1, doc2, doc1Corr] }));
        const corrFirst = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [doc1, doc1Corr] }));
        const thenDoc2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: corrFirst.draft, documents: [doc2] }));
        const doc2Only = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [doc2] }));
        const unmatchedCorr = parseSubmit(await dispatchLocalSubmitExtraction({ draft: doc2Only.draft, documents: [doc1Corr] }));

        expect(batch2.draft.isoExercises).toHaveLength(2);
        expect(batch2.draft.isoBargainElementCents).toBe(expectedTotal);
        expect(single.draft.isoExercises).toHaveLength(2);
        expect(single.draft.isoBargainElementCents).toBe(expectedTotal);
        expect(thenDoc2.draft.isoExercises).toHaveLength(2);
        expect(thenDoc2.draft.isoBargainElementCents).toBe(expectedTotal);
        expect(unmatchedCorr.draft.isoExercises).toHaveLength(2);
        expect(unmatchedCorr.draft.isoBargainElementCents).toBe(expectedTotal);
        expect(unmatchedCorr.warnings.some((w) => w.code === "statement_lifecycle" && /does not match any original/i.test(w.message))).toBe(
          true,
        );
        expect(calculateReturn(TaxReturnInputSchema.parse(batch2.draft)).federal.form6251?.isoBargainElementCents).toBe(expectedTotal);
        expect(batch2.draft.isoExercises?.map(form3921RecordKey)).toEqual(single.draft.isoExercises?.map(form3921RecordKey));

        const spouse1 = {
          sourcePath: "/docs/3921-spouse-1.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "1111",
              ownerHint: "primary",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(ex1),
              fmvPerShareAtExercise: usd(fmv1Orig),
              sharesTransferred: String(shares1),
            },
          ],
        };
        const spouse2 = {
          sourcePath: "/docs/3921-spouse-2.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "2222",
              ownerHint: "spouse",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: usd(ex1),
              fmvPerShareAtExercise: usd(fmv1Orig),
              sharesTransferred: String(shares1),
            },
          ],
        };
        const mfjDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "NC" });
        const s1 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: mfjDraft, documents: [spouse1] }));
        const s12 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: s1.draft, documents: [spouse2] }));
        const sSingle = parseSubmit(await dispatchLocalSubmitExtraction({ draft: mfjDraft, documents: [spouse1, spouse2] }));
        const origSpread = (fmv1Orig - ex1) * 100 * shares1;
        expect(s12.draft.isoExercises).toHaveLength(2);
        expect(s12.draft.isoBargainElementCents).toBe(origSpread * 2);
        expect(sSingle.draft.isoExercises).toHaveLength(2);
        expect(sSingle.draft.isoBargainElementCents).toBe(origSpread * 2);
      },
    });
  });

  it("handles same-amount correction, same-day ambiguity preservation, unmatched corrections, voided rows, and engine-format MCP rows", async () => {
    const origEngine = {
      sourcePath: "/docs/3921-engine-orig.pdf",
      form3921s: [
        {
          id: "eng-orig",
          corporation: "Beta Inc",
          dateGranted: "2021-02-01",
          dateExercised: "2025-04-01",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 50_000_000,
          sharesTransferred: 500,
          accountLast4: "9876",
          recipientName: "Alex Smith",
          ownerHint: "primary",
        },
        {
          id: "eng-other",
          corporation: "Beta Inc",
          dateGranted: "2022-03-01",
          dateExercised: "2025-08-01",
          exercisePricePerShareMicros: 15_000_000,
          fmvPerShareAtExerciseMicros: 55_000_000,
          sharesTransferred: 200,
          accountLast4: "9876",
          recipientName: "Alex Smith",
          ownerHint: "primary",
        },
      ],
    };
    const sameAmountCorrectedEngine = {
      sourcePath: "/docs/3921-engine-corr.pdf",
      form3921s: [
        {
          id: "eng-corr",
          corporation: "Beta Inc",
          dateGranted: "2021-02-01",
          dateExercised: "2025-04-01",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 50_000_000,
          sharesTransferred: 500,
          accountLast4: "9876",
          recipientName: "Alex Smith",
          ownerHint: "primary",
          corrected: true,
        },
      ],
    };
    const first = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [origEngine] }));
    expect(first.draft.isoExercises).toHaveLength(2);
    expect(first.draft.isoBargainElementCents).toBe(2_800_000);

    const sameAmountReplaced = parseSubmit(
      await dispatchLocalSubmitExtraction({ draft: first.draft, documents: [sameAmountCorrectedEngine] }),
    );
    expect(sameAmountReplaced.draft.isoExercises).toHaveLength(2);
    expect(sameAmountReplaced.draft.isoExercises?.filter((r) => r.corrected === true)).toHaveLength(1);
    expect(sameAmountReplaced.draft.isoBargainElementCents).toBe(2_800_000);
    expect(sameAmountReplaced.warnings.some((w) => w.code === "statement_lifecycle" && /supersed/i.test(w.message))).toBe(true);

    const unmatchedDoc = {
      sourcePath: "/docs/3921-unmatched.pdf",
      form3921s: [
        {
          payerOrEmployerName: "Gamma LLC",
          accountLast4: "5555",
          corrected: true,
          dateGranted: "2022-01-01",
          dateExercised: "2025-05-01",
          exercisePricePerShare: "5.00",
          fmvPerShareAtExercise: "25.00",
          sharesTransferred: "100",
        },
      ],
    };
    const unmatched = parseSubmit(await dispatchLocalSubmitExtraction({ draft: first.draft, documents: [unmatchedDoc] }));
    expect(unmatched.draft.isoExercises).toHaveLength(3);
    expect(unmatched.draft.isoBargainElementCents).toBe(3_000_000);
    expect(unmatched.warnings.some((w) => w.code === "statement_lifecycle" && /does not match any original/i.test(w.message))).toBe(true);

    const sameDayA = isoDoc("/docs/3921-amb-a.pdf", "Delta Corp", 10, 30, 100, "2025-02-01");
    const sameDayB = isoDoc("/docs/3921-amb-b.pdf", "Delta Corp", 15, 30, 200, "2025-02-01");
    const sameDayCorr = {
      sourcePath: "/docs/3921-amb-corr.pdf",
      form3921s: [
        {
          payerOrEmployerName: "Delta Corp",
          corrected: true,
          dateGranted: "2022-01-15",
          dateExercised: "2025-02-01",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "35.00",
          sharesTransferred: "100",
        },
      ],
    };
    const twoSameDay = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [sameDayA, sameDayB] }));
    expect(twoSameDay.draft.isoExercises).toHaveLength(2);
    const ambiguous = parseSubmit(await dispatchLocalSubmitExtraction({ draft: twoSameDay.draft, documents: [sameDayCorr] }));
    expect(ambiguous.draft.isoExercises).toHaveLength(3);
    expect(ambiguous.warnings.some((w) => w.code === "statement_lifecycle" && /multiple|cannot determine|review/i.test(w.message))).toBe(
      true,
    );

    const voidedDoc = {
      sourcePath: "/docs/3921-voided.pdf",
      form3921s: [
        {
          payerOrEmployerName: "Void Corp",
          voided: true,
          dateGranted: "2022-01-15",
          dateExercised: "2025-04-01",
          exercisePricePerShare: "10.00",
          fmvPerShareAtExercise: "90.00",
          sharesTransferred: "500",
        },
      ],
    };
    const voidedRes = parseSubmit(await dispatchLocalSubmitExtraction({ draft: emptyDraft, documents: [voidedDoc] }));
    expect(voidedRes.draft.isoExercises ?? []).toHaveLength(0);
    expect(voidedRes.draft.isoBargainElementCents).toBe(0);

    const manualOverrideBase = TaxReturnInputSchema.parse({
      ...emptyDraft,
      isoBargainElementCents: 4_000_000,
      isoExercises: [
        Form3921ExerciseSchema.parse({
          id: "manual-1",
          corporation: "Override Corp",
          dateGranted: "2021-01-15",
          dateExercised: "2025-03-15",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 110_000_000,
          sharesTransferred: 1000,
          bargainElementCents: 10_000_000,
          accountLast4: "3333",
        }),
      ],
    });
    const extraExercise = isoDoc("/docs/3921-extra.pdf", "Other Corp", 10, 30, 100, "2025-07-01");
    const withExtra = parseSubmit(await dispatchLocalSubmitExtraction({ draft: manualOverrideBase, documents: [extraExercise] }));
    expect(withExtra.draft.isoExercises).toHaveLength(2);
    expect(withExtra.draft.isoBargainElementCents).toBe(4_200_000);
  });
});
