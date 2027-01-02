import { describe, expect, it } from "vitest";
import { RecordIdentityShape } from "../../src/ai/native-pdf/native-pdf-schema-info-returns.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { mergeReconciledWithDraft } from "../../src/mcp/submit/assembly.js";
import { normalizePersistedAccountLast4 } from "../../src/pipeline/draft-lifecycle-merge.js";
import type { PostExtractionAssemblyResult } from "../../src/pipeline/post-extract-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { Form1099IntSchema, Form1099NecSchema, type TaxReturnInput, TaxReturnInputSchema, W2Schema } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

function draftOf(overrides: Partial<TaxReturnInput> = {}): TaxReturnInput {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", roundingMode: "cents", state: "none", ...overrides });
}

function emptyReconciled(overrides: Partial<PostExtractionAssemblyResult["reconciled"]> = {}): PostExtractionAssemblyResult["reconciled"] {
  return {
    w2s: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Rs: [],
    form1099Necs: [],
    form1099Miscs: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    form1098Es: [],
    form1099Qs: [],
    form1099SAs: [],
    ssa1099s: [],
    form1098s: [],
    form3921s: [],
    form3922s: [],
    form1095As: [],
    form1098Ts: [],
    form1099Ltcs: [],
    form1099Cs: [],
    scheduleK1s: [],
    capitalLots: [],
    supersededCount: 0,
    warnings: [],
    ...overrides,
  };
}

function compatibleScore(
  left: { accountLast4?: string; recipientName?: string },
  right: { accountLast4?: string; recipientName?: string },
): number {
  const la = left.accountLast4;
  const ra = right.accountLast4;
  const lr = left.recipientName?.toLowerCase();
  const rr = right.recipientName?.toLowerCase();
  if (la !== undefined && ra !== undefined && la !== ra) return -1;
  if (lr !== undefined && rr !== undefined && lr !== rr) return -1;
  if (la === ra && lr === rr) return 3;
  return (la !== undefined && la === ra) || (lr !== undefined && lr === rr) ? 2 : 1;
}

function oracleMaxMatches(
  left: ReadonlyArray<{ accountLast4?: string; recipientName?: string }>,
  right: ReadonlyArray<{ accountLast4?: string; recipientName?: string }>,
): number {
  const memo = new Map<number, number>();
  const solve = (index: number, usedMask: number): number => {
    if (index === right.length) return 0;
    const key = index * (1 << left.length) + usedMask;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let best = solve(index + 1, usedMask);
    for (let j = 0; j < left.length; j += 1) {
      if ((usedMask & (1 << j)) !== 0) continue;
      if (compatibleScore(left[j]!, right[index]!) >= 1) {
        best = Math.max(best, 1 + solve(index + 1, usedMask | (1 << j)));
      }
    }
    memo.set(key, best);
    return best;
  };
  return solve(0, 0);
}

function makeIntSink(ints: TaxReturnInput["form1099Ints"]) {
  const sink = createStructuredIngestSink({
    taxYear: 2025,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  sink.structured1099Ints.push(...ints);
  return sink;
}

describe("Cross-batch compatible identity matching and short mask normalization", () => {
  it("deduplicates a 1099-INT when only one side carries an accountLast4 and preserves distinct accounts", () => {
    runProperty({
      name: "one-sided 1099-INT accountLast4 suppresses duplicates while distinct accounts stay separate",
      runs: 40,
      baseSeed: 0xca11_0101,
      generate: (rng) => ({
        interestCents: rng.int(100, 500_000),
        acctA: String(rng.int(1000, 4999)),
        acctB: String(rng.int(5000, 9999)),
        savedHasAccount: rng.int(0, 1) === 0,
      }),
      check: ({ interestCents, acctA, acctB, savedHasAccount }) => {
        const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" };
        const withAcct = Form1099IntSchema.parse({
          id: "int-a",
          payer: "Chase Bank",
          box1InterestCents: interestCents,
          accountLast4: acctA,
        });
        const withoutAcct = Form1099IntSchema.parse({ id: "int-b", payer: "Chase Bank", box1InterestCents: interestCents });
        const otherAcct = Form1099IntSchema.parse({
          id: "int-c",
          payer: "Chase Bank",
          box1InterestCents: interestCents,
          accountLast4: acctB,
        });
        const [first, second] = savedHasAccount ? [withAcct, withoutAcct] : [withoutAcct, withAcct];

        const draft = mergeDraftBatch(
          { taxInput: draftOf({ form1099Ints: [first] }), audit: [], fileKeys: ["a.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ form1099Ints: [second] }), fileKeys: ["b.pdf:1"] },
        );
        expect(draft.taxInput.form1099Ints).toHaveLength(1);
        expect(draft.taxInput.form1099Ints![0]!.box1InterestCents).toBe(interestCents);
        expect(draft.stats.duplicatesSkipped).toBe(1);

        const submitted = mergeReconciledWithDraft(
          draftOf({ form1099Ints: [first] }),
          emptyReconciled({ form1099Ints: [second] }),
          "primary",
        );
        expect(submitted.records.form1099Ints).toHaveLength(1);
        expect(submitted.records.form1099Ints[0]!.box1InterestCents).toBe(interestCents);

        const structured = mergeStructuredIngest(draftOf({ form1099Ints: [first] }), makeIntSink([second]), [], meta);
        const parsedStructured = TaxReturnInputSchema.parse(structured.merged);
        expect(parsedStructured.form1099Ints).toHaveLength(1);
        expect(structured.duplicatesDropped).toBe(1);

        const distinct = mergeDraftBatch(
          { taxInput: draftOf({ form1099Ints: [withAcct] }), audit: [], fileKeys: ["d1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ form1099Ints: [otherAcct] }), fileKeys: ["d2.pdf:1"] },
        );
        expect(distinct.taxInput.form1099Ints).toHaveLength(2);
        expect(distinct.taxInput.form1099Ints!.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(interestCents * 2);
      },
    });
  });

  it("reconciles manual W-2s with named imported W-2s while keeping distinct recipients separate", () => {
    const names = ["Jane Doe", "Alex Rivera", "Pat Morgan"] as const;
    runProperty({
      name: "manual W-2 and named imported W-2 do not double-count wages or withholding",
      runs: 35,
      baseSeed: 0xca11_0102,
      generate: (rng) => ({
        wages: rng.int(10_000_00, 180_000_00),
        fed: rng.int(500_00, 40_000_00),
        nameIdx: rng.int(0, names.length - 1),
      }),
      check: ({ wages, fed, nameIdx }) => {
        const nameA = names[nameIdx]!;
        const nameB = names[(nameIdx + 1) % names.length]!;
        const manual = W2Schema.parse({
          id: "w2-m",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: wages,
          box2FedWithheldCents: fed,
        });
        const namedA = W2Schema.parse({
          id: "w2-a",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: wages,
          box2FedWithheldCents: fed,
          recipientName: nameA,
        });
        const namedB = W2Schema.parse({
          id: "w2-b",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: wages,
          box2FedWithheldCents: fed,
          recipientName: nameB,
        });

        const manualToImport = mergeDraftBatch(
          { taxInput: draftOf({ w2s: [manual] }), audit: [], fileKeys: ["m.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ w2s: [namedA] }), fileKeys: ["i.pdf:1"] },
        );
        expect(manualToImport.taxInput.w2s).toHaveLength(1);
        expect(manualToImport.taxInput.w2s![0]!.box1WagesCents).toBe(wages);
        expect(manualToImport.taxInput.w2s![0]!.box2FedWithheldCents).toBe(fed);

        const importToManual = mergeDraftBatch(
          { taxInput: draftOf({ w2s: [namedA] }), audit: [], fileKeys: ["i.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ w2s: [manual] }), fileKeys: ["m.pdf:1"] },
        );
        expect(importToManual.taxInput.w2s).toHaveLength(1);

        const distinct = mergeDraftBatch(
          { taxInput: draftOf({ w2s: [namedA] }), audit: [], fileKeys: ["a.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ w2s: [namedB] }), fileKeys: ["b.pdf:1"] },
        );
        expect(distinct.taxInput.w2s).toHaveLength(2);
        expect(distinct.taxInput.w2s!.reduce((s, w) => s + w.box1WagesCents, 0)).toBe(wages * 2);

        const exactPriority = mergeDraftBatch(
          { taxInput: draftOf({ w2s: [manual, namedA] }), audit: [], fileKeys: ["e1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ w2s: [namedA, namedB] }), fileKeys: ["e2.pdf:1"] },
        );
        expect(exactPriority.taxInput.w2s).toHaveLength(2);
        expect(exactPriority.taxInput.w2s!.reduce((s, w) => s + w.box1WagesCents, 0)).toBe(wages * 2);
      },
    });
  });

  it("strips masking characters consistently for short numeric and alphanumeric accountLast4 suffixes", () => {
    const masks = ["", "*", "**", "***", "****", "XX", "XXX", "x-", "•••", "* * "] as const;
    const suffixes = ["7", "42", "123", "A12", "B9", "Z4B", "AX1"] as const;
    for (const pureMask of ["****", "XXXX", "•••", "---", "   ", "*x-•"]) {
      expect(normalizePersistedAccountLast4(pureMask)).toBeUndefined();
    }
    runProperty({
      name: "masked short accountLast4 deduplicates between native and engine formats",
      runs: 40,
      baseSeed: 0xca11_0103,
      generate: (rng) => ({
        suffix: suffixes[rng.int(0, suffixes.length - 1)]!,
        mask: masks[rng.int(0, masks.length - 1)]!,
        amountCents: rng.int(100, 250_000),
      }),
      check: ({ suffix, mask, amountCents }) => {
        const masked = `${mask}${suffix}`;
        const nativeAcct = RecordIdentityShape.accountLast4.parse(masked) ?? undefined;
        expect(normalizePersistedAccountLast4(nativeAcct)).toBe(normalizePersistedAccountLast4(masked));
        expect(normalizePersistedAccountLast4(masked)).toBe(normalizePersistedAccountLast4(suffix));

        const nativeRec = Form1099NecSchema.parse({
          id: "nec-native",
          payer: "Client LLC",
          box1NonemployeeCompensationCents: amountCents,
          accountLast4: nativeAcct,
        });
        const engineRec = Form1099NecSchema.parse({
          id: "nec-engine",
          payer: "Client LLC",
          box1NonemployeeCompensationCents: amountCents,
          accountLast4: masked,
        });
        const merged = mergeDraftBatch(
          { taxInput: draftOf({ form1099Necs: [nativeRec] }), audit: [], fileKeys: ["n.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ form1099Necs: [engineRec] }), fileKeys: ["e.pdf:1"] },
        );
        expect(merged.taxInput.form1099Necs).toHaveLength(1);
        expect(merged.taxInput.form1099Necs![0]!.box1NonemployeeCompensationCents).toBe(amountCents);
        expect(merged.stats.duplicatesSkipped).toBe(1);
      },
    });
  });

  it("matches an independent bipartite compatibility oracle for random identity multisets", () => {
    const accts = [undefined, "1111", "2222"] as const;
    const recips = [undefined, "Alice", "Bob"] as const;
    runProperty({
      name: "compatible identity matching obeys independent bipartite oracle",
      runs: 50,
      baseSeed: 0xca11_0104,
      generate: (rng) => {
        const build = (prefix: string) =>
          Array.from({ length: rng.int(1, 4) }, (_, idx) => {
            const accountLast4 = accts[rng.int(0, accts.length - 1)];
            const recipientName = recips[rng.int(0, recips.length - 1)];
            return Form1099IntSchema.parse({
              id: `${prefix}-${idx}`,
              payer: "Chase Bank",
              box1InterestCents: 10_000,
              ...(accountLast4 ? { accountLast4 } : {}),
              ...(recipientName ? { recipientName } : {}),
            });
          });
        return { existing: build("e"), incoming: build("i") };
      },
      check: ({ existing, incoming }) => {
        const merged = mergeDraftBatch(
          { taxInput: draftOf({ form1099Ints: existing }), audit: [], fileKeys: ["o1.pdf:1"], importWarnings: [], totalCostUsd: 0 },
          { taxInput: draftOf({ form1099Ints: incoming }), fileKeys: ["o2.pdf:1"] },
        );
        const maxMatches = oracleMaxMatches(existing, incoming);
        expect(merged.stats.duplicatesSkipped).toBeLessThanOrEqual(maxMatches);
        expect(merged.stats.recordsAdded + merged.stats.duplicatesSkipped).toBe(incoming.length);
        expect(merged.taxInput.form1099Ints).toHaveLength(existing.length + merged.stats.recordsAdded);
        expect(merged.taxInput.form1099Ints!.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(
          merged.taxInput.form1099Ints!.length * 10_000,
        );
        if (
          existing.every((e) => e.accountLast4 !== undefined && e.recipientName === undefined) &&
          incoming.every((i) => i.accountLast4 !== undefined && i.recipientName === undefined)
        ) {
          expect(merged.stats.duplicatesSkipped).toBe(maxMatches);
        }
      },
    });
  });

  it("uses a resolved W-2 at most once across compatible fallback copies", () => {
    runProperty({
      name: "one spouse paycheck resolves at most one fallback paycheck",
      runs: 16,
      baseSeed: 0xca11_0106,
      generate: (rng) => rng.int(10_000, 160_000),
      check: (wages) => {
        const row = { employer: "Synthetic Employer", box1WagesCents: wages, box2FedWithheldCents: 0 };
        const fallback = ["1111", "2222"].map((accountLast4) =>
          W2Schema.parse({ ...row, id: accountLast4, accountLast4, owner: "primary", ownerFallback: true }),
        );
        const spouse = W2Schema.parse({ ...row, id: "spouse", owner: "spouse" });
        for (const [existing, incoming] of [
          [fallback, [spouse]],
          [[spouse], fallback],
        ]) {
          const draft = draftOf({ filingStatus: "mfs", w2s: existing });
          const { records } = mergeReconciledWithDraft(draft, emptyReconciled({ w2s: incoming }), "primary");
          expect(records.w2s.map(({ owner, box1WagesCents }) => [owner, box1WagesCents]).sort()).toEqual([
            ["primary", wages],
            ["spouse", wages],
          ]);
        }
      },
    });
  });

  it("reserves exact W-2 matches before assigning donors with missing identity", () => {
    runProperty({
      name: "matching precise W-2 evidence first preserves both spouse paychecks",
      runs: 16,
      baseSeed: 0xca11_0109,
      generate: (rng) => rng.int(10_000, 160_000),
      check: (wages) => {
        const row = { employer: "Synthetic Employer", box1WagesCents: wages, box2FedWithheldCents: 0 };
        for (const identities of [
          [{ accountLast4: "1111" }, { accountLast4: "2222" }],
          [{ recipientName: "Ada Example" }, { recipientName: "Mina Example" }],
        ]) {
          const [exact, other] = identities;
          const fallback = W2Schema.parse({ ...row, ...exact, id: "fallback-exact", owner: "primary", ownerFallback: true });
          const remaining = W2Schema.parse({ ...row, ...other, id: "fallback-other", owner: "primary", ownerFallback: true });
          const spouse = W2Schema.parse({ ...row, ...exact, id: "spouse-exact", owner: "spouse" });
          const blank = W2Schema.parse({ ...row, id: "spouse-blank", owner: "spouse" });
          for (const fallbacks of [
            [fallback, remaining],
            [remaining, fallback],
          ]) {
            for (const resolved of [
              [blank, spouse],
              [spouse, blank],
            ]) {
              for (const [existing, incoming] of [
                [fallbacks, resolved],
                [resolved, fallbacks],
              ]) {
                const draft = draftOf({ filingStatus: "mfs", w2s: existing });
                const { records } = mergeReconciledWithDraft(draft, emptyReconciled({ w2s: incoming }), "primary");
                expect(records.w2s.map(({ owner, box1WagesCents }) => [owner, box1WagesCents])).toEqual([
                  ["spouse", wages],
                  ["spouse", wages],
                ]);
              }
            }
          }
        }
      },
    });
  });

  it("preserves confirmed primary wages when a matching spouse W-2 is replayed", () => {
    runProperty({
      name: "confirmed primary attribution survives a spouse replay with identical wages",
      runs: 16,
      baseSeed: 0xca11_0107,
      generate: (rng) => rng.int(10_000, 160_000),
      check: (wages) => {
        const row = { employer: "Synthetic Employer", box1WagesCents: wages, box2FedWithheldCents: 0 };
        const fallback = W2Schema.parse({ ...row, id: "fallback", owner: "primary", ownerFallback: true });
        const primary = W2Schema.parse({ ...row, id: "primary", owner: "primary" });
        const spouse = W2Schema.parse({ ...row, id: "spouse", owner: "spouse" });
        for (const incoming of [
          [primary, spouse],
          [spouse, primary],
        ]) {
          const draft = draftOf({ filingStatus: "mfs", w2s: [fallback] });
          const confirmed = mergeReconciledWithDraft(draft, emptyReconciled({ w2s: incoming }), "primary").records;
          const replay = mergeReconciledWithDraft({ ...draft, ...confirmed }, emptyReconciled({ w2s: [spouse] }), "primary").records;
          expect(replay.w2s.map(({ owner, box1WagesCents }) => [owner, box1WagesCents]).sort()).toEqual([
            ["primary", wages],
            ["spouse", wages],
          ]);
          expect(confirmed.w2s.find((record) => record.owner === "primary")?.ownerFallback).toBeUndefined();
        }
      },
    });
  });

  it("replays a 1099-INT after acquiring an alphanumeric account identifier", () => {
    runProperty({
      name: "enriched account evidence stays compatible on replay",
      runs: 16,
      baseSeed: 0xca11_0108,
      generate: (rng) => ({ amount: rng.int(100, 30_000), suffix: `AX${rng.int(100, 999)}` }),
      check: ({ amount, suffix }) => {
        const row = { payer: "Synthetic Bank", box1InterestCents: amount };
        for (const accountLast4 of ["AX123", suffix]) {
          const unidentified = Form1099IntSchema.parse({ ...row, id: "unidentified" });
          const identified = Form1099IntSchema.parse({ ...row, id: "identified", accountLast4 });
          const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" } as const;
          const merge = (draft: TaxReturnInput) =>
            TaxReturnInputSchema.parse(mergeStructuredIngest(draft, makeIntSink([identified]), [], meta).merged);
          const enriched = merge(draftOf({ form1099Ints: [unidentified] }));
          expect(merge(enriched).form1099Ints.map((record) => record.box1InterestCents)).toEqual([amount]);
        }
      },
    });
  });

  it("supersedes enriched short-account statements without dropping a distinct account", () => {
    runProperty({
      name: "masked alphanumeric evidence survives replay and identifies the corrected account",
      runs: 16,
      baseSeed: 0xca11_0110,
      generate: (rng) => ({ amount: rng.int(100, 30_000), suffix: `X${rng.int(200, 999)}` }),
      check: ({ amount, suffix }) => {
        const row = { payer: "Synthetic Bank", box1InterestCents: amount };
        for (const last4 of ["X123", suffix]) {
          for (const [mask, correctedAccount, distinctAccount] of [
            [`A${last4}`, `****A${last4}`, last4.slice(1)],
            [`****A${last4}`, `A${last4}`, last4.slice(1)],
            [`****${last4}`, last4.slice(1), "124"],
          ]) {
            const unidentified = Form1099IntSchema.parse({ ...row, id: "unidentified" });
            const distinct = Form1099IntSchema.parse({
              ...row,
              id: "distinct",
              accountLast4: distinctAccount,
              box1InterestCents: amount + 1,
            });
            const identified = Form1099IntSchema.parse({ ...row, id: "identified", accountLast4: mask });
            const correction = Form1099IntSchema.parse({
              ...row,
              id: "corrected",
              accountLast4: correctedAccount,
              corrected: true,
              box1InterestCents: amount + 2,
            });
            const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" } as const;
            const merge = (draft: TaxReturnInput, rows: TaxReturnInput["form1099Ints"]) =>
              TaxReturnInputSchema.parse(mergeStructuredIngest(draft, makeIntSink(rows), [], meta).merged);
            const enriched = merge(draftOf({ form1099Ints: [unidentified, distinct] }), [identified]);
            const corrected = merge(enriched, [correction]);
            expect(corrected.form1099Ints.map(({ box1InterestCents }) => box1InterestCents).sort((a, b) => a - b)).toEqual([
              amount + 1,
              amount + 2,
            ]);
            expect(merge(corrected, [identified])).toEqual(corrected);
          }
        }
      },
    });
  });

  it("never lets an unidentified 1099-INT absorb two distinct same-payer accounts", () => {
    runProperty({
      name: "compatible replay preserves known account identity for a later distinct account",
      runs: 24,
      baseSeed: 0xca11_0105,
      generate: (rng) => ({ amount: rng.int(100, 30_000), a: String(rng.int(1000, 4999)), b: String(rng.int(5000, 9999)) }),
      check: ({ amount, a, b }) => {
        const rows = [undefined, a, b].map((accountLast4, index) =>
          Form1099IntSchema.parse({ id: `int-${index}`, payer: "Synthetic Bank", box1InterestCents: amount, accountLast4 }),
        );
        const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" } as const;
        for (const order of [
          [0, 1, 2],
          [0, 2, 1],
          [1, 0, 2],
          [1, 2, 0],
          [2, 0, 1],
          [2, 1, 0],
        ]) {
          let submitted = draftOf();
          let ingested = draftOf();
          let pipeline = draftOf();
          for (const index of order) {
            const row = rows[index];
            if (!row) throw new Error("Missing fixture");
            submitted = {
              ...submitted,
              ...mergeReconciledWithDraft(submitted, emptyReconciled({ form1099Ints: [row] }), "primary").records,
            };
            ingested = TaxReturnInputSchema.parse(mergeStructuredIngest(ingested, makeIntSink([row]), [], meta).merged);
            pipeline = TaxReturnInputSchema.parse(
              mergeDraftBatch(
                { taxInput: pipeline, audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 },
                { taxInput: draftOf({ form1099Ints: [row] }), fileKeys: [`statement-${index}.pdf:1`] },
              ).taxInput,
            );
          }
          for (const { form1099Ints } of [submitted, ingested, pipeline]) {
            expect(form1099Ints.map((row) => row.accountLast4).sort()).toEqual([a, b]);
            expect(form1099Ints.reduce((sum, row) => sum + row.box1InterestCents, 0)).toBe(2 * amount);
          }
        }
      },
    });
  });
});
