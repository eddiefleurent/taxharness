import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
import { CapitalLotSchema, type FilingStatus, Form1099IntSchema, TaxReturnInputSchema, W2Schema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createHousehold, createHubReturn } from "../../src/workspace/hub.js";

const FILING_STATUSES = ["single", "mfj", "mfs"] as const satisfies readonly FilingStatus[];
const HINTS = { primaryNames: ["Alice Smith"], spouseNames: ["Bob Smith"] };
const NOW = "2026-05-01T00:00:00.000Z";
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-merge-attr-reg-")));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  tempDirs.length = 0;
});

function parseBody(res: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("merge attribution and supersession regression invariants", () => {
  it("never uses an inferred account suffix to destructively supersede an accountless original", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>(...FILING_STATUSES),
        fc.integer({ min: 1_000, max: 50_000 }),
        fc.integer({ min: 50_001, max: 100_000 }),
        fc.integer({ min: 1000, max: 9999 }),
        async (filingStatus, origCents, corrCents, acctNum) => {
          const acct = String(acctNum);
          const step1 = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: origCents }] }],
            }),
          );
          const step2 = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              draft: step1.draft,
              documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: origCents, accountLast4: acct }] }],
            }),
          );
          const step3 = parseBody(
            await dispatchLocalSubmitExtraction({
              taxYear: 2025,
              filingStatus,
              state: "none",
              draft: step2.draft,
              documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: corrCents, accountLast4: acct, corrected: true }] }],
            }),
          );
          const draft = TaxReturnInputSchema.parse(step3.draft);
          expect(draft.form1099Ints).toHaveLength(2);
          expect(draft.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(origCents + corrCents);
          const warnings = step3.warnings as Array<{ code: string; message: string }>;
          expect(warnings.some((w) => w.message.includes("has no account number and was not superseded"))).toBe(true);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("allows corrections with equivalent recipient name spellings after duplicate enrichment while rejecting distinct recipients", async () => {
    for (const filingStatus of FILING_STATUSES) {
      const s1 = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111" }] }],
        }),
      );
      const s2 = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          draft: s1.draft,
          documents: [
            { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Alice Smith" }] },
          ],
        }),
      );
      for (const equivalentName of ["Smith, Alice", "Alice M. Smith", "Smith, Alice Jr."]) {
        const s3 = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus,
            state: "none",
            draft: s2.draft,
            documents: [
              {
                form1099Ints: [
                  { payer: "Chase Bank", box1InterestCents: 15_000, accountLast4: "1111", recipientName: equivalentName, corrected: true },
                ],
              },
            ],
          }),
        );
        const parsed = TaxReturnInputSchema.parse(s3.draft);
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(15_000);
      }

      const distinctRes = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          draft: s2.draft,
          documents: [
            {
              form1099Ints: [
                { payer: "Chase Bank", box1InterestCents: 15_000, accountLast4: "1111", recipientName: "Bob Smith", corrected: true },
              ],
            },
          ],
        }),
      );
      const parsedDistinct = TaxReturnInputSchema.parse(distinctRes.draft);
      expect(parsedDistinct.form1099Ints).toHaveLength(2);
      expect(parsedDistinct.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(25_000);
    }
  });

  it("reconciles ownerless-to-spouse resubmission without duplicating income when spouseNames is added later", async () => {
    for (const filingStatus of FILING_STATUSES) {
      const row = { payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Bob Smith" };
      const first = parseBody(
        await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", documents: [{ form1099Ints: [row] }] }),
      );
      const firstDraft = TaxReturnInputSchema.parse(first.draft);
      expect(firstDraft.form1099Ints).toHaveLength(1);
      expect(firstDraft.form1099Ints[0]?.owner).toBeUndefined();

      const second = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          ...HINTS,
          draft: first.draft,
          documents: [{ form1099Ints: [row] }],
        }),
      );
      const secondDraft = TaxReturnInputSchema.parse(second.draft);
      expect(secondDraft.form1099Ints).toHaveLength(1);
      expect(secondDraft.form1099Ints[0]?.owner).toBe("spouse");
      expect(secondDraft.form1099Ints[0]?.box1InterestCents).toBe(10_000);
      expect(second.needs_review).toEqual([]);

      const calc = calculateReturn(secondDraft);
      expect(calc.federal.agiCents).toBe(filingStatus === "mfj" ? 10_000 : 0);

      const reverse = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          draft: second.draft,
          documents: [{ form1099Ints: [row] }],
        }),
      );
      const reverseDraft = TaxReturnInputSchema.parse(reverse.draft);
      expect(reverseDraft.form1099Ints).toHaveLength(1);
      expect(reverseDraft.form1099Ints[0]?.owner).toBe("spouse");
    }
  });

  it("blocks workspace filing readiness with owner_conflict when the same account is reuploaded with conflicting owner hints", async () => {
    const root = makeTempDir();
    const household = createHousehold(root, "Owner Conflict Gate", NOW);
    const created = createHubReturn(root, {
      householdId: household.id,
      label: "2025 Joint vs Spouse",
      taxYear: 2025,
      input: { taxYear: 2025, filingStatus: "mfj", state: "TX" },
      now: NOW,
    });

    const first = parseBody(
      await dispatchLocalSubmitExtraction(
        {
          workspace: created.workspaceId,
          expectedRevision: 1,
          includeInput: true,
          taxYear: 2025,
          filingStatus: "mfj",
          documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "3333", ownerHint: "spouse" }] }],
        },
        { root, now: () => NOW },
      ),
    );
    expect(TaxReturnInputSchema.parse(first.draft).form1099Ints).toHaveLength(1);

    const second = parseBody(
      await dispatchLocalSubmitExtraction(
        {
          workspace: created.workspaceId,
          expectedRevision: 2,
          includeInput: true,
          taxYear: 2025,
          filingStatus: "mfj",
          documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "3333", ownerHint: "joint" }] }],
        },
        { root, now: () => NOW },
      ),
    );
    const draft = TaxReturnInputSchema.parse(second.draft);
    expect(draft.form1099Ints).toHaveLength(2);
    const reviews = second.needs_review as Array<{ code: string; message: string }>;
    const warnings = second.warnings as Array<{ code: string; message: string }>;
    expect(reviews.some((f) => f.code === "owner_conflict" && f.message.includes("3333"))).toBe(true);
    expect(warnings.some((f) => f.code === "owner_conflict" && f.message.includes("3333"))).toBe(true);

    const status = parseBody(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: created.workspaceId }, { root, now: () => NOW }),
    );
    expect(status.filingReadiness).toBe("draft");
    const blockers = status.blockingReasons as Array<{ code: string }>;
    expect(blockers.some((b) => b.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);

    const distinctRecipients = parseBody(
      await dispatchLocalSubmitExtraction({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "none",
        ...HINTS,
        draft: {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          form1099Ints: [
            {
              id: "i-alice",
              payer: "Chase Bank",
              box1InterestCents: 10_000,
              owner: "primary",
              accountLast4: "3333",
              recipientName: "Alice Smith",
            },
          ],
        },
        documents: [
          { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "3333", recipientName: "Bob Smith" }] },
        ],
      }),
    );
    expect(TaxReturnInputSchema.parse(distinctRecipients.draft).form1099Ints).toHaveLength(2);
    expect((distinctRecipients.needs_review as Array<{ code: string }>).some((f) => f.code === "owner_conflict")).toBe(false);
  });

  it("supersedes a spouse-attributed native original when a corrected statement supplies explicit joint ownership for the same account and recipient", async () => {
    const origDoc = {
      form1099Ints: [{ payerOrEmployerName: "Chase Bank", box1Interest: "100.00", accountLast4: "1111", recipientName: "Bob Smith" }],
    };
    const corrDoc = {
      form1099Ints: [
        {
          payerOrEmployerName: "Chase Bank",
          box1Interest: "150.00",
          accountLast4: "1111",
          recipientName: "Smith, Bob",
          ownerHint: "joint",
          corrected: true,
        },
      ],
    };

    for (const filingStatus of FILING_STATUSES) {
      for (const order of [
        [origDoc, corrDoc],
        [corrDoc, origDoc],
      ] as const) {
        let draft: unknown = { taxYear: 2025, filingStatus, state: "none" };
        for (const doc of order) {
          const res = parseBody(
            await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", ...HINTS, draft, documents: [doc] }),
          );
          draft = res.draft;
        }
        const parsed = TaxReturnInputSchema.parse(draft);
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(15_000);
        expect(parsed.form1099Ints[0]?.owner).toBe("joint");
        expect(parsed.form1099Ints[0]?.corrected).toBe(true);
        const calc = calculateReturn(parsed);
        expect(calc.federal.agiCents).toBe(15_000);
      }

      const singleBatch = parseBody(
        await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", ...HINTS, documents: [origDoc, corrDoc] }),
      );
      const parsedSingle = TaxReturnInputSchema.parse(singleBatch.draft);
      expect(parsedSingle.form1099Ints).toHaveLength(1);
      expect(parsedSingle.form1099Ints[0]?.box1InterestCents).toBe(15_000);
      expect(parsedSingle.form1099Ints[0]?.owner).toBe("joint");

      const mismatchRecip = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus,
          state: "none",
          ...HINTS,
          documents: [
            origDoc,
            {
              form1099Ints: [
                {
                  payerOrEmployerName: "Chase Bank",
                  box1Interest: "150.00",
                  accountLast4: "1111",
                  recipientName: "Alice Smith",
                  ownerHint: "joint",
                  corrected: true,
                },
              ],
            },
          ],
        }),
      );
      expect(TaxReturnInputSchema.parse(mismatchRecip.draft).form1099Ints).toHaveLength(2);
    }
  });

  it("resolves cross-batch non-MFJ W-2 fallback copies across all [unknown, resolved, unknown] permutations and protects inferred suffixes", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>("single", "mfs"),
        fc.constantFrom<"primary" | "spouse">("primary", "spouse"),
        fc.integer({ min: 100_000, max: 5_000_000 }),
        async (filingStatus, resolvedOwner, wagesCents) => {
          const base = { employer: "Acme Corp", box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
          const unknown1 = { ...base, ownerHint: "unknown" };
          const resolved = { ...base, ownerHint: resolvedOwner };
          const unknown2 = { ...base };
          const orders = [
            [unknown1, resolved, unknown2],
            [unknown1, unknown2, resolved],
            [resolved, unknown1, unknown2],
          ];
          for (const order of orders) {
            let draft: unknown = { taxYear: 2025, filingStatus, state: "none" };
            for (const w2 of order) {
              const res = parseBody(
                await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", draft, documents: [{ w2s: [w2] }] }),
              );
              draft = res.draft;
            }
            const parsed = TaxReturnInputSchema.parse(draft);
            expect(parsed.w2s).toHaveLength(1);
            expect(parsed.w2s[0]?.owner).toBe(resolvedOwner);
            expect(parsed.w2s[0]?.ownerFallback).toBeUndefined();
            expect(calculateReturn(parsed).federal.agiCents).toBe(resolvedOwner === "primary" ? wagesCents : 0);
          }

          const fbRow = W2Schema.parse({ ...base, id: "fb", owner: "primary", ownerFallback: true });
          const spRow = W2Schema.parse({ ...base, id: "sp", owner: "spouse", accountLast4: "1111", ownerHint: "spouse" });
          const corrRow = W2Schema.parse({
            ...base,
            id: "corr",
            owner: "spouse",
            box1WagesCents: wagesCents + 50_000,
            accountLast4: "1111",
            ownerHint: "spouse",
            corrected: true,
          });
          let batchState = {
            taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus, roundingMode: "cents", state: "none" }),
            audit: [],
            fileKeys: [] as string[],
            importWarnings: [],
            totalCostUsd: 0,
          };
          for (const [idx, w2s] of [[fbRow], [spRow], [corrRow]].entries()) {
            const out = mergeDraftBatch(batchState, { taxInput: { taxYear: 2025, filingStatus, w2s }, fileKeys: [`w-${idx}.pdf:1`] });
            batchState = {
              taxInput: TaxReturnInputSchema.parse(out.taxInput),
              audit: [],
              fileKeys: out.fileKeys,
              importWarnings: [],
              totalCostUsd: 0,
            };
          }
          expect(batchState.taxInput.w2s).toHaveLength(2);
          expect(batchState.taxInput.w2s.find((w) => w.id === "fb")?.accountLast4Inferred).toBe(true);
        },
      ),
      { numRuns: 10 },
    );

    const baseRow = { employer: "Acme Corp", box1WagesCents: 600_000, box2FedWithheldCents: 0 };
    const confirmedPrimary = W2Schema.parse({ ...baseRow, id: "p", owner: "primary" });
    const spouse = W2Schema.parse({ ...baseRow, id: "s", owner: "spouse" });
    const fallback = W2Schema.parse({ ...baseRow, id: "fb", owner: "primary", ownerFallback: true });
    const step1 = mergeDraftBatch(
      {
        taxInput: TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfs", roundingMode: "cents", state: "none", w2s: [fallback] }),
        audit: [],
        fileKeys: ["a.pdf:1"],
        importWarnings: [],
        totalCostUsd: 0,
      },
      { taxInput: { taxYear: 2025, filingStatus: "mfs", w2s: [confirmedPrimary, spouse] }, fileKeys: ["b.pdf:1"] },
    );
    const step2 = mergeDraftBatch(
      { taxInput: TaxReturnInputSchema.parse(step1.taxInput), audit: [], fileKeys: step1.fileKeys, importWarnings: [], totalCostUsd: 0 },
      { taxInput: { taxYear: 2025, filingStatus: "mfs", w2s: [spouse] }, fileKeys: ["c.pdf:1"] },
    );
    const finalW2s = TaxReturnInputSchema.parse(step2.taxInput).w2s;
    expect(finalW2s.map((w) => w.owner).sort()).toEqual(["primary", "spouse"]);
    expect(finalW2s.every((w) => w.ownerFallback === undefined)).toBe(true);
  });

  it("supersedes legacy short broker accounts 123 with X123/****X123 corrections and excludes superseded enriched base records from warnings", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1_000, max: 50_000 }), (proceedsCents) => {
        const fields = { source: "1099-b" as const, broker: "Schwab", description: "AAPL", costBasisCents: 500, term: "long" as const };
        const orig = CapitalLotSchema.parse({ ...fields, id: "orig", accountLast4: "123", proceedsCents });
        const distinct = CapitalLotSchema.parse({ ...fields, id: "dist", accountLast4: "456", proceedsCents: proceedsCents + 100 });
        const meta = { taxYear: 2025, filingStatus: "mfj", state: "none" };
        for (const masked of ["X123", "****X123"]) {
          const sink = createStructuredIngestSink({
            taxYear: 2025,
            importWarnings: [],
            sources: new WeakMap(),
            pdfSources: new WeakMap(),
            lifecycles: new WeakMap(),
            accountIds: new WeakMap(),
          });
          sink.capitalLots.push(
            CapitalLotSchema.parse({ ...fields, id: "corr", accountLast4: masked, proceedsCents: proceedsCents + 200, corrected: true }),
          );
          const merged = TaxReturnInputSchema.parse(
            mergeStructuredIngest({ taxYear: 2025, filingStatus: "mfj", state: "none", capitalLots: [orig, distinct] }, sink, [], meta)
              .merged,
          );
          expect(merged.capitalLots.map((l) => [l.id, l.proceedsCents])).toEqual([
            ["dist", proceedsCents + 100],
            ["corr", proceedsCents + 200],
          ]);
        }

        const intBase = Form1099IntSchema.parse({ id: "i0", payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111" });
        const intSink = createStructuredIngestSink({
          taxYear: 2025,
          importWarnings: [],
          sources: new WeakMap(),
          pdfSources: new WeakMap(),
          lifecycles: new WeakMap(),
          accountIds: new WeakMap(),
        });
        intSink.structured1099Ints.push(
          Form1099IntSchema.parse({
            id: "i1",
            payer: "Chase Bank",
            box1InterestCents: 10_000,
            accountLast4: "1111",
            recipientName: "Alice Smith",
          }),
          Form1099IntSchema.parse({
            id: "i2",
            payer: "Chase Bank",
            box1InterestCents: 15_000,
            accountLast4: "1111",
            recipientName: "Alice Smith",
            corrected: true,
          }),
        );
        const warnings: Array<{ filename: string; message: string }> = [];
        const res = mergeStructuredIngest(
          { taxYear: 2025, filingStatus: "mfj", state: "none", form1099Ints: [intBase] },
          intSink,
          warnings,
          meta,
        );
        const parsed = TaxReturnInputSchema.parse(res.merged);
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(15_000);
        expect(warnings.some((w) => w.message.includes("already appears in"))).toBe(false);
      }),
      { numRuns: 15 },
    );
  });

  it("never drops a distinct spouse account after an accountless statement receives an inferred suffix with no name hints", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1_000, max: 50_000 }), async (amt) => {
        const s1 = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            documents: [{ form1099Ints: [{ payer: "Chase Bank", box1InterestCents: amt, recipientName: "Bob Smith" }] }],
          }),
        );
        const s2 = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            draft: s1.draft,
            documents: [
              { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: amt, accountLast4: "1111", recipientName: "Bob Smith" }] },
            ],
          }),
        );
        const s3 = parseBody(
          await dispatchLocalSubmitExtraction({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            draft: s2.draft,
            documents: [
              {
                form1099Ints: [
                  { payer: "Chase Bank", box1InterestCents: amt, accountLast4: "2222", recipientName: "Bob Smith", ownerHint: "spouse" },
                ],
              },
            ],
          }),
        );
        const parsed = TaxReturnInputSchema.parse(s3.draft);
        expect(parsed.form1099Ints).toHaveLength(2);
        expect(parsed.form1099Ints.reduce((s, r) => s + r.box1InterestCents, 0)).toBe(amt * 2);
      }),
      { numRuns: 10 },
    );
  });

  it("never emits false owner_conflict for Bob Smith after an in-batch copy enriches a nameless primary statement with Alice Smith", async () => {
    for (const incomingDocs of [
      [
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Alice Smith" }] },
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Bob Smith" }] },
      ],
      [
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Bob Smith" }] },
        { form1099Ints: [{ payer: "Chase Bank", box1InterestCents: 10_000, accountLast4: "1111", recipientName: "Alice Smith" }] },
      ],
    ]) {
      const res = parseBody(
        await dispatchLocalSubmitExtraction({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "none",
          ...HINTS,
          draft: {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            form1099Ints: [{ id: "p-1111", payer: "Chase Bank", box1InterestCents: 10_000, owner: "primary", accountLast4: "1111" }],
          },
          documents: incomingDocs,
        }),
      );
      const parsed = TaxReturnInputSchema.parse(res.draft);
      expect(parsed.form1099Ints).toHaveLength(2);
      expect(parsed.form1099Ints.map((r) => r.owner).sort()).toEqual(["primary", "spouse"]);
      expect((res.needs_review as Array<{ code: string }>).some((f) => f.code === "owner_conflict")).toBe(false);
      expect((res.warnings as Array<{ code: string }>).some((w) => w.code === "owner_conflict")).toBe(false);
    }
  });
});
