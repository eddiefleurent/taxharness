import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type FilingStatus, Form1099IntSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FILING_STATUSES = ["single", "mfj", "mfs"] as const satisfies readonly FilingStatus[];

function parseBody(res: McpToolCallResult): Record<string, unknown> {
  expect(res.isError, res.content[0]?.text).toBeUndefined();
  return JSON.parse(res.content[0]?.text ?? "{}") as Record<string, unknown>;
}

async function submitBatches(
  filingStatus: FilingStatus,
  batches: readonly Record<string, unknown>[],
): Promise<{ draft: Record<string, unknown>; warnings: Array<{ code: string; message: string; pageNumber?: number }> }> {
  let draft: Record<string, unknown> = { taxYear: 2025, filingStatus, state: "none" };
  let warnings: Array<{ code: string; message: string; pageNumber?: number }> = [];
  for (const doc of batches) {
    const body = parseBody(await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus, state: "none", draft, documents: [doc] }));
    draft = body.draft as Record<string, unknown>;
    warnings = (body.warnings as Array<{ code: string; message: string; pageNumber?: number }>) ?? [];
  }
  return { draft, warnings };
}

function mergeIntBatches(filingStatus: FilingStatus, batches: readonly (readonly ReturnType<typeof Form1099IntSchema.parse>[])[]) {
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
      fileKeys: [`batch-${idx}.pdf:1`],
    });
    state = { taxInput: TaxReturnInputSchema.parse(out.taxInput), audit: [], fileKeys: out.fileKeys, importWarnings: [], totalCostUsd: 0 };
  });
  return state.taxInput;
}

describe("cross-batch joint-upgrade supersession when recipientName is absent", () => {
  it("supersedes Marcus Bank primary ****9012 with corrected joint 9012 without double-counting interest", async () => {
    const batch1 = { form1099Ints: [{ payer: "Marcus Bank", accountLast4: "****9012", owner: "primary", box1InterestCents: 30_000 }] };
    const batch2 = {
      form1099Ints: [{ payer: "Marcus Bank", accountLast4: "9012", owner: "joint", corrected: true, box1InterestCents: 32_000 }],
    };
    for (const filingStatus of FILING_STATUSES) {
      for (const order of [
        [batch1, batch2],
        [batch2, batch1],
      ] as const) {
        const { draft, warnings } = await submitBatches(filingStatus, order);
        const parsed = TaxReturnInputSchema.parse(draft);
        expect(parsed.form1099Ints).toHaveLength(1);
        expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(32_000);
        expect(parsed.form1099Ints[0]?.owner).toBe("joint");
        expect(parsed.form1099Ints[0]?.corrected).toBe(true);
        expect(calculateReturn(parsed).federal.agiCents).toBe(32_000);
        expect(warnings.some((w) => w.code === "statement_lifecycle" && /Superseded original Form 1099-INT/.test(w.message))).toBe(true);
        expect(warnings.some((w) => w.message.includes("does not match any original statement"))).toBe(false);
      }
    }
  });

  it("satisfies order-independent joint-upgrade supersession across filing statuses, individual owners, and masked accounts without recipientName", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<FilingStatus>(...FILING_STATUSES),
        fc.constantFrom<"primary" | "spouse">("primary", "spouse"),
        fc.integer({ min: 1000, max: 9999 }),
        fc.integer({ min: 1_000, max: 50_000 }),
        fc.integer({ min: 50_001, max: 120_000 }),
        fc.constantFrom<"none" | "origOnly" | "corrOnly">("none", "origOnly", "corrOnly"),
        async (filingStatus, origOwner, acctNum, origCents, corrCents, recipMode) => {
          const digits = String(acctNum);
          const masked = `****${digits}`;
          const origRecip = recipMode === "origOnly" ? { recipientName: "Alice Smith" } : {};
          const corrRecip = recipMode === "corrOnly" ? { recipientName: "Alice Smith" } : {};
          const origDoc = {
            form1099Ints: [{ payer: "Marcus Bank", accountLast4: masked, owner: origOwner, box1InterestCents: origCents, ...origRecip }],
          };
          const corrDoc = {
            form1099Ints: [
              { payer: "Marcus Bank", accountLast4: digits, owner: "joint", corrected: true, box1InterestCents: corrCents, ...corrRecip },
            ],
          };
          for (const order of [
            [origDoc, corrDoc],
            [corrDoc, origDoc],
          ] as const) {
            const { draft } = await submitBatches(filingStatus, order);
            const parsed = TaxReturnInputSchema.parse(draft);
            expect(parsed.form1099Ints).toHaveLength(1);
            expect(parsed.form1099Ints[0]?.box1InterestCents).toBe(corrCents);
            expect(parsed.form1099Ints[0]?.owner).toBe("joint");
            expect(calculateReturn(parsed).federal.agiCents).toBe(corrCents);
          }

          const origRow = Form1099IntSchema.parse({
            id: "o1",
            payer: "Marcus Bank",
            accountLast4: masked,
            owner: origOwner,
            box1InterestCents: origCents,
            ...origRecip,
          });
          const corrRow = Form1099IntSchema.parse({
            id: "c1",
            payer: "Marcus Bank",
            accountLast4: digits,
            owner: "joint",
            corrected: true,
            box1InterestCents: corrCents,
            ...corrRecip,
          });
          for (const order of [
            [[origRow], [corrRow]],
            [[corrRow], [origRow]],
          ] as const) {
            const merged = mergeIntBatches(filingStatus, order);
            expect(merged.form1099Ints).toHaveLength(1);
            expect(merged.form1099Ints[0]?.box1InterestCents).toBe(corrCents);
            expect(merged.form1099Ints[0]?.owner).toBe("joint");
          }
        },
      ),
      { numRuns: 18 },
    );
  });

  it("preserves guards when original has explicit ownerHint, missing account, distinct account, or conflicting recipientName", async () => {
    for (const filingStatus of FILING_STATUSES) {
      const explicitHint = await submitBatches(filingStatus, [
        { form1099Ints: [{ payer: "Marcus Bank", accountLast4: "9012", owner: "spouse", ownerHint: "spouse", box1InterestCents: 30_000 }] },
        {
          form1099Ints: [
            { payer: "Marcus Bank", accountLast4: "9012", owner: "joint", ownerHint: "joint", corrected: true, box1InterestCents: 32_000 },
          ],
        },
      ]);
      expect(TaxReturnInputSchema.parse(explicitHint.draft).form1099Ints).toHaveLength(2);

      const missingAccount = await submitBatches(filingStatus, [
        { form1099Ints: [{ payer: "Marcus Bank", owner: "primary", box1InterestCents: 30_000 }] },
        { form1099Ints: [{ payer: "Marcus Bank", accountLast4: "9012", owner: "joint", corrected: true, box1InterestCents: 32_000 }] },
      ]);
      expect(TaxReturnInputSchema.parse(missingAccount.draft).form1099Ints).toHaveLength(2);

      const distinctAccount = await submitBatches(filingStatus, [
        { form1099Ints: [{ payer: "Marcus Bank", accountLast4: "1111", owner: "primary", box1InterestCents: 30_000 }] },
        { form1099Ints: [{ payer: "Marcus Bank", accountLast4: "9012", owner: "joint", corrected: true, box1InterestCents: 32_000 }] },
      ]);
      expect(TaxReturnInputSchema.parse(distinctAccount.draft).form1099Ints).toHaveLength(2);

      const distinctRecipient = await submitBatches(filingStatus, [
        {
          form1099Ints: [
            { payer: "Marcus Bank", accountLast4: "9012", owner: "primary", recipientName: "Alice Smith", box1InterestCents: 30_000 },
          ],
        },
        {
          form1099Ints: [
            {
              payer: "Marcus Bank",
              accountLast4: "9012",
              owner: "joint",
              recipientName: "Bob Smith",
              corrected: true,
              box1InterestCents: 32_000,
            },
          ],
        },
      ]);
      expect(TaxReturnInputSchema.parse(distinctRecipient.draft).form1099Ints).toHaveLength(2);
    }
  });
});
