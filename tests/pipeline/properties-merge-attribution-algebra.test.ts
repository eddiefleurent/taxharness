import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import {
  type CapitalLot,
  CapitalLotSchema,
  type FilingStatus,
  Form1099DivSchema,
  Form1099IntSchema,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FILING_STATUSES = ["single", "mfj", "mfs"] as const satisfies readonly FilingStatus[];
const HINTS = { primaryNames: ["Alice Smith"], spouseNames: ["Bob Smith"] };
const CANONICAL_NAMES = [undefined, "Alice Smith", "Bob Smith", "Chris Unmatched"] as const;
const CANONICAL_HINTS = [undefined, "primary", "spouse", "joint", "unknown"] as const;

function parseBody(res: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, idx) => permutations(items.filter((_, j) => j !== idx)).map((rest) => [item, ...rest]));
}

async function submitSequence(
  filingStatus: FilingStatus,
  batches: readonly Record<string, unknown>[],
  withHints = true,
): Promise<Record<string, unknown>> {
  let draft: Record<string, unknown> = { taxYear: 2025, filingStatus, state: "none" };
  for (const doc of batches) {
    const res = await dispatchLocalSubmitExtraction({
      taxYear: 2025,
      filingStatus,
      state: "none",
      ...(withHints ? HINTS : {}),
      draft,
      documents: [doc],
    });
    expect(res.isError).toBeUndefined();
    const body = parseBody(res);
    draft = body.draft as Record<string, unknown>;
  }
  return draft;
}

function canonicalIntSnapshot(draft: Record<string, unknown>): string {
  const parsed = TaxReturnInputSchema.parse(draft);
  return JSON.stringify(
    parsed.form1099Ints
      .map((r) => ({
        payer: r.payer,
        owner: r.owner ?? "primary",
        amt: r.box1InterestCents,
        acct: r.accountLast4?.replace(/^\*+/, "") ?? "",
        corr: r.corrected === true,
      }))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  );
}

function expectedJointOwner(
  name: (typeof CANONICAL_NAMES)[number],
  hint: (typeof CANONICAL_HINTS)[number],
): "primary" | "spouse" | "joint" | undefined {
  if (hint === "joint") return "joint";
  if (name === "Alice Smith") return "primary";
  if (name === "Bob Smith") return "spouse";
  return hint === "spouse" ? "spouse" : undefined;
}

describe("merge, masked-account, supersession, and owner-attribution algebra", () => {
  it("satisfies idempotence and 2-batch / 3-batch commutativity for masked accounts and corrected supersession", async () => {
    const intEmpty = { payer: "Chase Bank", box1InterestCents: 10_000 };
    const int1111 = { payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111" };
    const intMasked = { payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "****1111" };
    const int2222 = { payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "2222" };
    const int1111Corr = { payer: "Chase Bank", box1InterestCents: 15_000, accountLast4: "1111", corrected: true };

    const scenarios: ReadonlyArray<{
      label: string;
      batches: readonly Record<string, unknown>[];
      expectedCount: number;
      expectedTotal: number;
    }> = [
      {
        label: "2-batch empty + accountLast4",
        batches: [{ form1099Ints: [intEmpty] }, { form1099Ints: [int1111] }],
        expectedCount: 1,
        expectedTotal: 10_000,
      },
      {
        label: "2-batch masked + plain accountLast4",
        batches: [{ form1099Ints: [intMasked] }, { form1099Ints: [int1111] }],
        expectedCount: 1,
        expectedTotal: 10_000,
      },
      {
        label: "2-batch original + corrected",
        batches: [{ form1099Ints: [int1111] }, { form1099Ints: [int1111Corr] }],
        expectedCount: 1,
        expectedTotal: 15_000,
      },
      {
        label: "3-batch empty + 1111 + distinct 2222 never drops 2222",
        batches: [{ form1099Ints: [intEmpty] }, { form1099Ints: [int1111] }, { form1099Ints: [int2222] }],
        expectedCount: 2,
        expectedTotal: 20_000,
      },
      {
        label: "3-batch masked + plain + distinct 2222",
        batches: [{ form1099Ints: [intMasked] }, { form1099Ints: [int1111] }, { form1099Ints: [int2222] }],
        expectedCount: 2,
        expectedTotal: 20_000,
      },
      {
        label: "3-batch original + corrected + distinct 2222",
        batches: [{ form1099Ints: [int1111] }, { form1099Ints: [int1111Corr] }, { form1099Ints: [int2222] }],
        expectedCount: 2,
        expectedTotal: 25_000,
      },
      {
        label: "3-batch original + corrected + duplicate original",
        batches: [{ form1099Ints: [int1111] }, { form1099Ints: [int1111Corr] }, { form1099Ints: [int1111] }],
        expectedCount: 1,
        expectedTotal: 15_000,
      },
      {
        label: "3-batch original + corrected + duplicate corrected",
        batches: [{ form1099Ints: [int1111] }, { form1099Ints: [int1111Corr] }, { form1099Ints: [int1111Corr] }],
        expectedCount: 1,
        expectedTotal: 15_000,
      },
    ];

    for (const filingStatus of FILING_STATUSES) {
      for (const scenario of scenarios) {
        const orders = permutations(scenario.batches);
        let baseline: string | undefined;
        for (const order of orders) {
          const finalDraft = await submitSequence(filingStatus, order, false);
          const parsed = TaxReturnInputSchema.parse(finalDraft);
          const total = parsed.form1099Ints.reduce((sum, r) => sum + r.box1InterestCents, 0);
          expect(parsed.form1099Ints.length, `${scenario.label} (${filingStatus})`).toBe(scenario.expectedCount);
          expect(total, `${scenario.label} (${filingStatus})`).toBe(scenario.expectedTotal);
          const snap = canonicalIntSnapshot(finalDraft);
          baseline ??= snap;
          expect(snap, `order-independence for ${scenario.label} (${filingStatus})`).toBe(baseline);
        }
      }

      const printedOrder = await submitSequence(
        filingStatus,
        [{ form1099Ints: [int1111] }, { form1099Ints: [intEmpty] }, { form1099Ints: [int1111Corr] }],
        false,
      );
      const parsedPrinted = TaxReturnInputSchema.parse(printedOrder);
      expect(parsedPrinted.form1099Ints).toHaveLength(1);
      expect(parsedPrinted.form1099Ints[0]?.box1InterestCents).toBe(15_000);
      expect(parsedPrinted.form1099Ints[0]?.corrected).toBe(true);

      const inferredOrder = await submitSequence(
        filingStatus,
        [{ form1099Ints: [intEmpty] }, { form1099Ints: [int1111] }, { form1099Ints: [int1111Corr] }],
        false,
      );
      const parsedInferred = TaxReturnInputSchema.parse(inferredOrder);
      expect(parsedInferred.form1099Ints).toHaveLength(2);
      expect(parsedInferred.form1099Ints.reduce((sum, r) => sum + r.box1InterestCents, 0)).toBe(25_000);

      const replayOnce = await submitSequence(filingStatus, [{ form1099Ints: [int1111, int2222] }], false);
      const replayTwice = await submitSequence(
        filingStatus,
        [{ form1099Ints: [int1111, int2222] }, { form1099Ints: [int1111, int2222] }],
        false,
      );
      expect(canonicalIntSnapshot(replayTwice)).toBe(canonicalIntSnapshot(replayOnce));
    }
  });

  it("enforces structured ingest masked-lot and corrected-statement 3-batch permutation commutativity", () => {
    const lotMasked = CapitalLotSchema.parse({
      id: "l-mask",
      source: "1099-b",
      broker: "Schwab",
      description: "AAPL",
      term: "long",
      covered: true,
      dateAcquired: "2024-01-01",
      dateSold: "2025-06-01",
      proceedsCents: 150_000,
      costBasisCents: 100_000,
      washSaleDisallowedCents: 0,
      accountId: "****1111",
    });
    const lotFull = CapitalLotSchema.parse({ ...lotMasked, id: "l-full", accountId: "ACC-1111" });
    const lotDistinct = CapitalLotSchema.parse({ ...lotMasked, id: "l-dist", accountId: "ACC-2222" });
    const lotCorr = CapitalLotSchema.parse({ ...lotFull, id: "l-corr", proceedsCents: 180_000, corrected: true });
    const div1111 = Form1099DivSchema.parse({ id: "d-1", payer: "Vanguard", box1aOrdinaryDividendsCents: 30_000, accountLast4: "1111" });
    const div1111c = Form1099DivSchema.parse({
      id: "d-1c",
      payer: "Vanguard",
      box1aOrdinaryDividendsCents: 45_000,
      accountLast4: "1111",
      corrected: true,
    });
    const div2222 = Form1099DivSchema.parse({ id: "d-2", payer: "Vanguard", box1aOrdinaryDividendsCents: 30_000, accountLast4: "2222" });

    for (const filingStatus of FILING_STATUSES) {
      const meta = { taxYear: 2025, filingStatus, state: "none" };
      const emptySink = () =>
        createStructuredIngestSink({
          taxYear: 2025,
          importWarnings: [],
          sources: new WeakMap(),
          pdfSources: new WeakMap(),
          lifecycles: new WeakMap(),
          accountIds: new WeakMap(),
        });
      const runLots = (lots: readonly CapitalLot[]) => {
        let cur: Record<string, unknown> = { taxYear: 2025, filingStatus, state: "none" };
        for (const lot of lots) {
          const sink = emptySink();
          sink.capitalLots.push(lot);
          cur = mergeStructuredIngest(cur, sink, [], meta).merged;
        }
        return TaxReturnInputSchema.parse(cur);
      };
      for (const perm of permutations([lotMasked, lotFull, lotDistinct])) {
        const parsed = runLots(perm);
        expect(parsed.capitalLots).toHaveLength(2);
        expect(parsed.capitalLots.reduce((s, r) => s + r.proceedsCents, 0)).toBe(300_000);
        const replayed = runLots([...perm, perm[0]!]);
        expect(replayed.capitalLots).toHaveLength(2);
      }
      for (const perm of permutations([lotFull, lotCorr, lotDistinct])) {
        const parsed = runLots(perm);
        expect(parsed.capitalLots).toHaveLength(2);
        expect(parsed.capitalLots.reduce((s, r) => s + r.proceedsCents, 0)).toBe(330_000);
        expect(parsed.capitalLots.filter((r) => r.corrected === true)).toHaveLength(1);
      }
      for (const perm of permutations([div1111, div1111c, div2222])) {
        let cur: Record<string, unknown> = { taxYear: 2025, filingStatus, state: "none" };
        for (const div of perm) {
          const sink = emptySink();
          sink.structured1099Divs.push(div);
          cur = mergeStructuredIngest(cur, sink, [], meta).merged;
        }
        const parsed = TaxReturnInputSchema.parse(cur);
        expect(parsed.form1099Divs).toHaveLength(2);
        expect(parsed.form1099Divs.reduce((s, d) => s + d.box1aOrdinaryDividendsCents, 0)).toBe(75_000);
      }
    }
  });

  it("never downgrades explicit joint ownership to spouse-only across native and engine 1099-INT, 1099-DIV, and 1099-B", async () => {
    for (const filingStatus of FILING_STATUSES) {
      for (const name of CANONICAL_NAMES) {
        for (const hint of CANONICAL_HINTS) {
          const want = expectedJointOwner(name, hint);
          const wantLot = want ?? (hint === "primary" ? "primary" : undefined);

          const nativeRes = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus,
            state: "none",
            ...HINTS,
            documents: [
              {
                form1099Ints: [
                  {
                    payerOrEmployerName: "Chase",
                    box1Interest: "100.00",
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
                form1099Divs: [
                  {
                    payerOrEmployerName: "Vanguard",
                    box1aOrdinaryDividends: "200.00",
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
                capitalLots: [
                  {
                    payerOrEmployerName: "Schwab",
                    description: "AAPL",
                    term: "long",
                    source: "1099-b",
                    dateAcquired: "2024-01-01",
                    dateSold: "2025-06-01",
                    proceeds: "1500.00",
                    basis: "1000.00",
                    form8949Box: "D",
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
              },
            ],
          });
          expect(nativeRes.isError).toBeUndefined();
          const nativeDraft = TaxReturnInputSchema.parse(parseBody(nativeRes).draft);
          expect(nativeDraft.form1099Ints[0]?.owner, `native INT (${filingStatus}, ${name}, ${hint})`).toBe(want);
          expect(nativeDraft.form1099Divs[0]?.owner, `native DIV (${filingStatus}, ${name}, ${hint})`).toBe(want);
          expect(nativeDraft.capitalLots[0]?.owner, `native 1099-B (${filingStatus}, ${name}, ${hint})`).toBe(wantLot);

          const engineRes = await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus,
            state: "none",
            ...HINTS,
            documents: [
              {
                form1099Ints: [
                  {
                    payer: "Chase",
                    box1InterestCents: 10_000,
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
                form1099Divs: [
                  {
                    payer: "Vanguard",
                    box1aOrdinaryDividendsCents: 20_000,
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
                capitalLots: [
                  {
                    source: "1099-b",
                    broker: "Schwab",
                    description: "AAPL",
                    term: "long",
                    covered: true,
                    dateAcquired: "2024-01-01",
                    dateSold: "2025-06-01",
                    proceedsCents: 150_000,
                    costBasisCents: 100_000,
                    washSaleDisallowedCents: 0,
                    ...(name ? { recipientName: name } : {}),
                    ...(hint ? { ownerHint: hint } : {}),
                  },
                ],
              },
            ],
          });
          expect(engineRes.isError).toBeUndefined();
          const engineDraft = TaxReturnInputSchema.parse(parseBody(engineRes).draft);
          expect(engineDraft.form1099Ints[0]?.owner, `engine INT (${filingStatus}, ${name}, ${hint})`).toBe(want);
          expect(engineDraft.form1099Divs[0]?.owner, `engine DIV (${filingStatus}, ${name}, ${hint})`).toBe(want);
          expect(engineDraft.capitalLots[0]?.owner, `engine 1099-B (${filingStatus}, ${name}, ${hint})`).toBe(want);
        }
      }
    }
  });

  it("prevents non-MFJ unmatched fallback copies from conflicting with resolved spouse/primary copies and matches tax oracle", async () => {
    const wagesCents = 8_000_000;
    const fedWithheld = 1_200_000;
    for (const filingStatus of ["single", "mfs"] as const) {
      const makeW2 = (extra: Record<string, unknown>) => ({
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: fedWithheld,
        ...extra,
      });
      for (const fallbackExtra of [{}, { ownerHint: "unknown" }] as const) {
        for (const resolved of [
          { extra: { recipientName: "Bob Smith" }, expectedOwner: "spouse", expectedAgi: 0 },
          { extra: { ownerHint: "spouse" }, expectedOwner: "spouse", expectedAgi: 0 },
          { extra: { recipientName: "Alice Smith" }, expectedOwner: "primary", expectedAgi: wagesCents },
          { extra: { ownerHint: "primary" }, expectedOwner: "primary", expectedAgi: wagesCents },
          { extra: { recipientName: "Alice Smith", ownerHint: "spouse" }, expectedOwner: "primary", expectedAgi: wagesCents },
        ] as const) {
          for (const order of permutations([makeW2(fallbackExtra), makeW2(resolved.extra)])) {
            const res = await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              ...HINTS,
              documents: [{ w2s: order }],
            });
            expect(res.isError).toBeUndefined();
            const parsed = TaxReturnInputSchema.parse(parseBody(res).draft);
            expect(parsed.w2s).toHaveLength(1);
            expect(parsed.w2s[0]?.owner).toBe(resolved.expectedOwner);
            expect(parsed.w2s[0]?.ownerUncertain).not.toBe(true);
            const calc = calculateReturn(parsed);
            expect(calc.federal.agiCents).toBe(resolved.expectedAgi);
          }
        }
      }

      const triple = [makeW2({}), makeW2({ recipientName: "Alice Smith" }), makeW2({ recipientName: "Bob Smith" })];
      for (const order of permutations(triple)) {
        const res = await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          ...HINTS,
          documents: [{ w2s: order }],
        });
        expect(res.isError).toBeUndefined();
        const parsed = TaxReturnInputSchema.parse(parseBody(res).draft);
        expect(parsed.w2s).toHaveLength(2);
        expect(parsed.w2s.map((w) => w.owner).sort()).toEqual(["primary", "spouse"]);
        const calc = calculateReturn(parsed);
        expect(calc.federal.agiCents).toBe(wagesCents);
      }

      const conflictRes = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          ...HINTS,
          documents: [{ form1099Ints: [{ payer: "Chase", box1InterestCents: 10_000, owner: "spouse", ownerHint: "joint" }] }],
        }),
      );
      expect((conflictRes.needs_review as Array<{ code: string }>).some((f) => f.code === "owner_conflict")).toBe(true);
    }
  });

  it("conserves randomized 3-batch masked-account and corrected-statement totals across all 6 permutations", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<FilingStatus>("single", "mfj", "mfs"),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 1000, max: 4999 }),
        fc.integer({ min: 5000, max: 9999 }),
        (filingStatus, origCents, corrCents, acctNumA, acctNumB) => {
          const acctA = String(acctNumA);
          const acctB = String(acctNumB);
          const emptyRec = Form1099IntSchema.parse({ id: "e", payer: "Chase Bank", box1InterestCents: origCents });
          const acctARec = Form1099IntSchema.parse({ id: "a", payer: "Chase Bank", box1InterestCents: origCents, accountLast4: acctA });
          const acctBRec = Form1099IntSchema.parse({ id: "b", payer: "Chase Bank", box1InterestCents: origCents, accountLast4: acctB });
          const corrARec = Form1099IntSchema.parse({
            id: "ac",
            payer: "Chase Bank",
            box1InterestCents: corrCents,
            accountLast4: acctA,
            corrected: true,
          });

          const mergeAll = (batches: readonly (readonly (typeof acctARec)[])[]) => {
            let state = {
              taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus, roundingMode: "cents", state: "none" }),
              audit: [],
              fileKeys: [] as string[],
              importWarnings: [],
              totalCostUsd: 0,
            };
            batches.forEach((rows, idx) => {
              const out = mergeDraftBatch(state, {
                taxInput: { taxYear: 2025, filingStatus, form1099Ints: [...rows] },
                fileKeys: [`p-${idx}.pdf:1`],
              });
              state = {
                taxInput: TaxReturnInputSchema.parse(out.taxInput),
                audit: [],
                fileKeys: out.fileKeys,
                importWarnings: [],
                totalCostUsd: 0,
              };
            });
            return state.taxInput;
          };

          for (const perm of permutations([[emptyRec], [acctARec], [acctBRec]])) {
            const out = mergeAll(perm);
            expect(out.form1099Ints).toHaveLength(2);
            expect(out.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(origCents * 2);
          }
          for (const perm of permutations([[acctARec], [corrARec], [acctBRec]])) {
            const out = mergeAll(perm);
            expect(out.form1099Ints).toHaveLength(2);
            expect(out.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(corrCents + origCents);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("handles equivalent enriched names, ownerless-to-spouse resubmission, conflicting owner hints, and joint-upgrade corrections", async () => {
    const equivDraft = await submitSequence(
      "mfj",
      [
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111" }] },
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Alice Smith" }] },
        {
          form1099Ints: [
            { payer: "Chase Bank", box1InterestCents: 15_000, accountLast4: "1111", recipientName: "Smith, Alice", corrected: true },
          ],
        },
      ],
      false,
    );
    const parsedEquiv = TaxReturnInputSchema.parse(equivDraft);
    expect(parsedEquiv.form1099Ints).toHaveLength(1);
    expect(parsedEquiv.form1099Ints[0]?.box1InterestCents).toBe(15_000);

    const submit = (documents: Record<string, unknown>[], draft?: unknown, hints = false) =>
      dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        ...(hints ? HINTS : {}),
        ...(draft ? { draft } : {}),
        documents,
      });
    const ownerlessRow = { payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Bob Smith" };
    const first = parseBody(await submit([{ form1099Ints: [ownerlessRow] }]));
    const second = parseBody(await submit([{ form1099Ints: [ownerlessRow] }], first.draft, true));
    const attributed = TaxReturnInputSchema.parse(second.draft);
    expect(attributed.form1099Ints).toHaveLength(1);
    expect(attributed.form1099Ints[0]?.owner).toBe("spouse");

    const lotRow = {
      source: "1099-b",
      broker: "Schwab",
      description: "AAPL",
      term: "long",
      covered: true,
      dateAcquired: "2024-01-01",
      dateSold: "2025-06-01",
      proceedsCents: 150_000,
      costBasisCents: 100_000,
      washSaleDisallowedCents: 0,
      accountId: "ACC-1111",
      recipientName: "Bob Smith",
    };
    const lotDocId = `taxharness-pdf-v1:1:${"e".repeat(64)}`;
    const lotFirst = parseBody(await submit([{ documentId: lotDocId, pageNumber: 1, capitalLots: [lotRow] }]));
    const lotSecond = parseBody(await submit([{ documentId: lotDocId, pageNumber: 1, capitalLots: [lotRow] }], lotFirst.draft, true));
    const attributedLot = TaxReturnInputSchema.parse(lotSecond.draft);
    expect(attributedLot.capitalLots).toHaveLength(1);
    expect(attributedLot.capitalLots[0]?.owner).toBe("spouse");

    const spouseFirst = parseBody(
      await submit([{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "3333", ownerHint: "spouse" }] }]),
    );
    const jointConflict = parseBody(
      await submit(
        [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "3333", ownerHint: "joint" }] }],
        spouseFirst.draft,
      ),
    );
    expect((jointConflict.needs_review as Array<{ code: string }>).some((f) => f.code === "owner_conflict")).toBe(true);

    const jointUpgrade = await submitSequence(
      "mfj",
      [
        { form1099Ints: [{ payerOrEmployerName: "Chase Bank", box1Interest: "100.00", accountLast4: "1111", recipientName: "Bob Smith" }] },
        {
          form1099Ints: [
            {
              payerOrEmployerName: "Chase Bank",
              box1Interest: "150.00",
              accountLast4: "1111",
              recipientName: "Bob Smith",
              ownerHint: "joint",
              corrected: true,
            },
          ],
        },
      ],
      true,
    );
    const parsedUpgrade = TaxReturnInputSchema.parse(jointUpgrade);
    expect(parsedUpgrade.form1099Ints).toHaveLength(1);
    expect(parsedUpgrade.form1099Ints[0]?.box1InterestCents).toBe(15_000);
    expect(parsedUpgrade.form1099Ints[0]?.owner).toBe("joint");
  });
});
