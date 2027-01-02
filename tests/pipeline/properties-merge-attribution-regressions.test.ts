import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { type FilingStatus, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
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
});
