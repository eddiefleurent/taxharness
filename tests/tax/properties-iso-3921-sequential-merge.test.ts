import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { form3921DedupKey } from "../../src/pipeline/dedupe.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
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
});
