import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import type { FormSSA1099 } from "../../src/tax/core/schemas.js";
import { applyOperations } from "../../src/workspace/patch.js";

type SubmitPayload = {
  appliedCount: number;
  draft: { ssa1099s: FormSSA1099[]; w2s: unknown[]; form1098s?: unknown[] };
  needs_review: Array<{
    code: string;
    message: string;
    path?: string;
    fields?: string[];
    issues?: Array<{ field: string; message: string }>;
  }>;
  documents: Array<{ status: string; recordCounts: Record<string, number> }>;
};

async function submit(args: Record<string, unknown>): Promise<SubmitPayload> {
  const res = await dispatchLocalSubmitExtraction(args);
  expect(res.isError).not.toBe(true);
  return res.structuredContent as SubmitPayload;
}

describe("Property: submit_extraction ssa1099s parity and field-level validation issues", () => {
  it("imports every valid engine ssa1099s record that workspace_patch accepts", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: -5_000_000, max: 10_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.constantFrom<FormSSA1099["recipient"]>(undefined, "primary", "spouse"),
        async (box5NetBenefitsCents, box6FederalTaxWithheldCents, recipient) => {
          const record = { box5NetBenefitsCents, box6FederalTaxWithheldCents, ...(recipient !== undefined ? { recipient } : {}) };
          const patched = applyOperations({ taxYear: 2025, filingStatus: "mfj", state: "NJ" }, [
            { op: "add", collection: "ssa1099s", record },
          ]);
          expect(patched.ok).toBe(true);

          const payload = await submit({ taxYear: 2025, filingStatus: "mfj", state: "NJ", documents: [{ ssa1099s: [record] }] });
          const unstated = recipient === undefined;
          expect(payload.needs_review.map(({ code, path }) => [code, path])).toEqual(unstated ? [["owner_uncertain", "ssa1099s[0]"]] : []);
          expect(payload.appliedCount).toBe(1);
          expect(payload.documents[0]?.status).toBe(unstated ? "needs_review" : "applied");
          expect(payload.documents[0]?.recordCounts.ssa1099s).toBe(1);
          expect(payload.draft.ssa1099s).toHaveLength(1);
          expect(payload.draft.ssa1099s[0]?.box5NetBenefitsCents).toBe(box5NetBenefitsCents);
          expect(payload.draft.ssa1099s[0]?.box6FederalTaxWithheldCents).toBe(box6FederalTaxWithheldCents);
          expect(payload.draft.ssa1099s[0]?.recipient).toBe(recipient);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("surfaces field-level issues for invalid engine records across forms without leaking PII", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("mysteryFieldCents", "unexpectedFlag", "badBox"), async (badField) => {
        const payload = await submit({ taxYear: 2025, documents: [{ ssa1099s: [{ box5NetBenefitsCents: 2_400_000, [badField]: 100 }] }] });
        expect(payload.appliedCount).toBe(0);
        expect(payload.draft.ssa1099s).toHaveLength(0);
        expect(payload.needs_review).toHaveLength(1);
        const finding = payload.needs_review[0];
        expect(finding?.code).toBe("schema_validation");
        expect(finding?.path).toBe("ssa1099s[0]");
        expect(finding?.fields).toContain(badField);
        expect(finding?.issues?.some((issue) => issue.field === badField)).toBe(true);
        expect(finding?.message).toContain(badField);
      }),
      { numRuns: 9 },
    );

    const missingFieldPayload = await submit({ taxYear: 2025, documents: [{ form1098s: [{ box1MortgageInterestCents: 500_000 }] }] });
    const f1098Finding = missingFieldPayload.needs_review.find((item) => item.path === "form1098s[0]");
    expect(f1098Finding?.code).toBe("schema_validation");
    expect(f1098Finding?.fields).toContain("lender");
    expect(f1098Finding?.issues?.some((issue) => issue.field === "lender")).toBe(true);
    expect(f1098Finding?.message).toContain("lender");

    const badTypePayload = await submit({
      taxYear: 2025,
      documents: [{ ssa1099s: [{ box5NetBenefitsCents: "not-a-number", recipient: "primary" }] }],
    });
    const typeFinding = badTypePayload.needs_review.find((item) => item.path === "ssa1099s[0]");
    expect(typeFinding?.code).toBe("schema_validation");
    expect(typeFinding?.fields).toContain("box5NetBenefitsCents");
    expect(typeFinding?.issues?.some((issue) => issue.field === "box5NetBenefitsCents")).toBe(true);
    expect(typeFinding?.message).toContain("box5NetBenefitsCents");

    const unsafeKeyPayload = await submit({
      taxYear: 2025,
      documents: [{ ssa1099s: [{ box5NetBenefitsCents: 100_000, "123-45-6789": 1 }] }],
    });
    const unsafeFinding = unsafeKeyPayload.needs_review.find((item) => item.path === "ssa1099s[0]");
    expect(unsafeFinding?.code).toBe("schema_validation");
    expect(JSON.stringify(unsafeFinding)).not.toContain("123-45-6789");
  });
});
