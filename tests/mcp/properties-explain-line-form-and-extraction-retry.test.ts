import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalSubmitExtraction, pathDigestFor } from "../../src/mcp/submit/extraction.js";
import { repairWorkspaceSidecar } from "../../src/mcp/workspace/extraction-review.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { SIDECAR_FILE } from "../../src/workspace/sidecar-store.js";
import { resolveWorkspaceRef, writeHead } from "../../src/workspace/store.js";

const NOW = () => "2026-04-15T12:00:00.000Z";
const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};
const EXPLAIN_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 500_000 }],
  capitalLots: [
    {
      id: "lot1",
      broker: "Broker",
      description: "ABC",
      dateAcquired: "2024-01-01",
      dateSold: "2025-06-01",
      proceedsCents: 2_000_000,
      costBasisCents: 1_000_000,
      term: "long",
      covered: true,
      source: "1099-b",
      reportedOn1099B: true,
    },
  ],
  form2210: { priorYearTaxCents: 1_000_000, priorYearAgiCents: 6_000_000 },
};
const validW2 = (employer: string) => ({
  owner: "primary",
  employer,
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_200_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
});

type Listing = { error?: string; lines: Array<{ form: string; line: string }>; availableForms?: string[]; hint?: string };
type Review = { code: string; pageNumber?: number; documentId?: string; pathDigest?: string | null };

const dirs: string[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-form-retry-")));
  dirs.push(root);
  return root;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const readinessOf = (payload: Record<string, unknown>) =>
  (payload.readiness ?? {}) as { needsReviewCount?: number; blockingReasonCount?: number };

const submitDocs = async (root: string, workspace: string, documents: unknown[]) =>
  payloadOf(await dispatchLocalSubmitExtraction({ workspace, includeInput: true, documents }, { root, now: NOW }));

const wsStatus = async (root: string, workspace: string) =>
  payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace }, { root }));

const reviewPairs = (payload: Record<string, unknown>) =>
  ((payload.needs_review ?? []) as Review[]).map(({ code, pageNumber }) => [code, pageNumber]);

function explainListing(args: Record<string, unknown>): { isError: boolean | undefined; payload: Listing } {
  const result = dispatchReasoningTool("taxharness_explain_line", args);
  return { isError: result.isError, payload: JSON.parse(result.content[0]?.text ?? "{}") as Listing };
}

describe("explain_line form filter normalization", () => {
  it("matches underscored, hyphenated, spaced and bare form filters and reports unknown forms without dumping all lines", async () => {
    const all = explainListing({ input: EXPLAIN_INPUT });
    expect(all.isError).toBeUndefined();
    const allForms = [...new Set(all.payload.lines.map((line) => line.form))];
    expect(allForms).toEqual(expect.arrayContaining(["Schedule D", "Form 2210"]));

    await fc.assert(
      fc.property(
        fc.constantFrom(
          { query: "schedule_d", expected: "Schedule D" },
          { query: "schedule-d", expected: "Schedule D" },
          { query: "  Schedule   D  ", expected: "Schedule D" },
          { query: "form_2210", expected: "Form 2210" },
          { query: "2210", expected: "Form 2210" },
        ),
        ({ query, expected }) => {
          const { isError, payload } = explainListing({ input: EXPLAIN_INPUT, form: query });
          expect(isError).toBeUndefined();
          expect(payload.lines.length).toBeGreaterThan(0);
          expect(payload.lines.every((line) => line.form === expected)).toBe(true);
        },
      ),
      { numRuns: 10 },
    );

    await fc.assert(
      fc.property(fc.constantFrom("Form 9999", "schedule_z", "nonexistent_form", "form_0000"), (form) => {
        const { isError, payload } = explainListing({ input: EXPLAIN_INPUT, form });
        expect(isError).toBeUndefined();
        expect(payload.lines).toEqual([]);
        expect(payload.availableForms).toEqual(expect.arrayContaining(["Schedule D", "Form 2210"]));
        expect(payload.hint).toContain("No federal lines match");
      }),
      { numRuns: 8 },
    );
  });
});

describe("submit_extraction schema_validation retry cleanup", () => {
  it("clears stale schema_validation reviews after a clean retry for the same documentId and unblocks readiness", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 999 }), fc.constantFrom("w2", "int"), async (suffix, kind) => {
        const root = tempRoot();
        const ws = `retry-${suffix}-${kind}`;
        const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
        expect(opened.isError).toBeUndefined();
        const documentId = `doc-${suffix}-${kind}`;
        const failedDocument =
          kind === "w2"
            ? { documentId, pageNumber: 1, w2s: [{ ...validW2(`Bad Employer ${suffix}`), mysteryBonusCents: 500 }] }
            : { documentId, pageNumber: 1, form1099Ints: [{ payer: `Bad Bank ${suffix}`, box1InterestCents: 12_345, mysteryCents: 7 }] };
        const failed = payloadOf(await dispatchLocalSubmitExtraction({ workspace: ws, documents: [failedDocument] }, { root, now: NOW }));
        expect(failed.appliedCount).toBe(0);
        expect((failed.needs_review as Review[]).some((finding) => finding.code === "schema_validation")).toBe(true);
        const blocked = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
        expect((blocked.needs_review as Review[]).map((review) => review.code)).toContain("schema_validation");
        expect((blocked.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);

        const cleanDocument =
          kind === "w2"
            ? { documentId, pageNumber: 1, w2s: [validW2(`Good Employer ${suffix}`)] }
            : { documentId, pageNumber: 1, form1099Ints: [{ payer: `Good Bank ${suffix}`, box1InterestCents: 12_345 }] };
        const retried = payloadOf(await dispatchLocalSubmitExtraction({ workspace: ws, documents: [cleanDocument] }, { root, now: NOW }));
        expect(retried.appliedCount).toBeGreaterThan(0);
        expect(retried.needs_review).toEqual([]);
        const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
        expect(status.needs_review ?? []).toEqual([]);
        expect(status.filingReadiness).toBe("ready");
        expect((status.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(false);
      }),
      { numRuns: 8 },
    );
  });

  it("keeps schema_validation and legibility reviews for other documents and legibility for the retried document", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 999 }), async (suffix) => {
        const root = tempRoot();
        const ws = `retry-scope-${suffix}`;
        const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
        expect(opened.isError).toBeUndefined();
        const [docA, docB, docC] = [`doc-a-${suffix}`, `doc-b-${suffix}`, `doc-c-${suffix}`];
        const first = payloadOf(
          await dispatchLocalSubmitExtraction(
            {
              workspace: ws,
              documents: [
                {
                  documentId: docA,
                  pageNumber: 1,
                  legibility: "degraded",
                  w2s: [{ ...validW2(`Bad A ${suffix}`), mysteryBonusCents: 500 }],
                },
                { documentId: docB, pageNumber: 2, w2s: [{ ...validW2(`Bad B ${suffix}`), mysteryBonusCents: 500 }] },
                { documentId: docC, pageNumber: 3, legibility: "degraded", w2s: [validW2(`Good C ${suffix}`)] },
              ],
            },
            { root, now: NOW },
          ),
        );
        const firstReviews = first.needs_review as Review[];
        expect(firstReviews).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ code: "legibility", documentId: docA }),
            expect.objectContaining({ code: "schema_validation", documentId: docA }),
            expect.objectContaining({ code: "schema_validation", documentId: docB }),
            expect.objectContaining({ code: "legibility", documentId: docC }),
          ]),
        );
        const retried = payloadOf(
          await dispatchLocalSubmitExtraction(
            { workspace: ws, documents: [{ documentId: docA, pageNumber: 1, w2s: [validW2(`Good A ${suffix}`)] }] },
            { root, now: NOW },
          ),
        );
        expect(retried.appliedCount).toBeGreaterThan(0);
        expect(retried.needs_review).toEqual([]);
        const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
        const reviews = (status.needs_review ?? []) as Review[];
        expect(reviews.map(({ code, pageNumber }) => [code, pageNumber])).toEqual([
          ["legibility", 1],
          ["schema_validation", 2],
          ["legibility", 3],
        ]);
        expect(reviews.some((review) => review.code === "schema_validation" && review.pageNumber === 1)).toBe(false);
      }),
      { numRuns: 6 },
    );
  });

  it("clears page one schema_validation review after a two-page PDF retry with an empty second page", async () => {
    const root = tempRoot();
    const ws = "retry-blank-page";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const documentId = `taxharness-pdf-v1:2:${"a".repeat(64)}`;
    const failed = payloadOf(
      await dispatchLocalSubmitExtraction(
        {
          workspace: ws,
          documents: [
            { documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Employer"), mysteryBonusCents: 500 }] },
            { documentId, pageNumber: 2, pageKind: "blank" },
          ],
        },
        { root, now: NOW },
      ),
    );
    expect((failed.needs_review as Review[]).some((finding) => finding.code === "schema_validation" && finding.pageNumber === 1)).toBe(
      true,
    );
    const retried = payloadOf(
      await dispatchLocalSubmitExtraction(
        {
          workspace: ws,
          documents: [
            { documentId, pageNumber: 1, w2s: [validW2("Good Employer")] },
            { documentId, pageNumber: 2, pageKind: "blank" },
          ],
        },
        { root, now: NOW },
      ),
    );
    expect(retried.appliedCount).toBeGreaterThan(0);
    const documents = retried.documents as Array<{ status: string; pageNumber?: number }>;
    expect(documents.map((doc) => [doc.pageNumber, doc.status])).toEqual([
      [1, "applied"],
      [2, "empty"],
    ]);
    const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.needs_review ?? []).toEqual([]);
    expect(status.filingReadiness).toBe("ready");
    expect((status.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(false);
  });

  it("keeps page two schema_validation review when only page one is retried cleanly", async () => {
    const root = tempRoot();
    const ws = "retry-page-scope";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const documentId = "shared-document";
    const failed = payloadOf(
      await dispatchLocalSubmitExtraction(
        {
          workspace: ws,
          documents: [
            { documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Employer One"), mysteryBonusCents: 500 }] },
            { documentId, pageNumber: 2, form1099Ints: [{ payer: "Bad Bank Two", box1InterestCents: 12_345, mysteryCents: 7 }] },
          ],
        },
        { root, now: NOW },
      ),
    );
    expect((failed.needs_review as Review[]).map(({ code, pageNumber }) => [code, pageNumber])).toEqual([
      ["schema_validation", 1],
      ["schema_validation", 2],
    ]);
    const retried = payloadOf(
      await dispatchLocalSubmitExtraction(
        { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [validW2("Good Employer One")] }] },
        { root, now: NOW },
      ),
    );
    expect(retried.appliedCount).toBeGreaterThan(0);
    const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect((status.needs_review as Review[]).map(({ code, pageNumber }) => [code, pageNumber])).toEqual([["schema_validation", 2]]);
  });

  it("restores the blocking schema_validation review after undoing a clean retry and hides it on redo", async () => {
    const root = tempRoot();
    const ws = "retry-undo";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const documentId = "doc-undo";
    const failed = payloadOf(
      await dispatchLocalSubmitExtraction(
        { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Employer"), mysteryBonusCents: 500 }] }] },
        { root, now: NOW },
      ),
    );
    expect((failed.needs_review as Review[]).some((finding) => finding.code === "schema_validation")).toBe(true);
    const retried = payloadOf(
      await dispatchLocalSubmitExtraction(
        { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [validW2("Good Employer")] }] },
        { root, now: NOW },
      ),
    );
    expect(retried.appliedCount).toBeGreaterThan(0);
    const ready = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(ready.needs_review ?? []).toEqual([]);
    const undone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root, now: NOW }));
    expect(readinessOf(undone).needsReviewCount).toBe(1);
    const undoneStatus = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect((undoneStatus.needs_review as Review[]).map(({ code, pageNumber }) => [code, pageNumber])).toEqual([["schema_validation", 1]]);
    expect((undoneStatus.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(
      true,
    );
    const redone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_redo", { workspace: ws }, { root, now: NOW }));
    expect(readinessOf(redone).needsReviewCount).toBeUndefined();
    expect(redone.filingReadiness).toBe("ready");
  });

  it("resolves the prior schema_validation review for the same documentId across a server restart", async () => {
    const previous = process.env.TAXHARNESS_PATH_DIGEST_SECRET;
    const root = tempRoot();
    const ws = "retry-restart";
    try {
      delete process.env.TAXHARNESS_PATH_DIGEST_SECRET;
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
      const documentId = "restart-document";
      const failed = payloadOf(
        await dispatchLocalSubmitExtraction(
          { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Employer"), mysteryBonusCents: 500 }] }] },
          { root, now: NOW },
        ),
      );
      expect((failed.needs_review as Review[]).some((finding) => finding.code === "schema_validation")).toBe(true);
      process.env.TAXHARNESS_PATH_DIGEST_SECRET = "restart-secret";
      const retried = payloadOf(
        await dispatchLocalSubmitExtraction(
          { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [validW2("Good Employer")] }] },
          { root, now: NOW },
        ),
      );
      expect(retried.appliedCount).toBeGreaterThan(0);
      const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
      expect(status.needs_review ?? []).toEqual([]);
      expect(status.filingReadiness).toBe("ready");
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_PATH_DIGEST_SECRET;
      else process.env.TAXHARNESS_PATH_DIGEST_SECRET = previous;
    }
  });

  it("clears a synthetic-page schema_validation review when a batched document is retried alone without pageNumber", async () => {
    const root = tempRoot();
    const ws = "retry-synthetic-page";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const [docA, docB] = ["batch-doc-a", "batch-doc-b"];
    const first = payloadOf(
      await dispatchLocalSubmitExtraction(
        {
          workspace: ws,
          documents: [
            { documentId: docA, w2s: [validW2("Good Batch Employer A")] },
            { documentId: docB, w2s: [{ ...validW2("Bad Batch Employer B"), mysteryBonusCents: 500 }] },
          ],
        },
        { root, now: NOW },
      ),
    );
    expect(
      (first.needs_review as Review[]).some(
        (finding) => finding.code === "schema_validation" && finding.documentId === docB && finding.pageNumber === 2,
      ),
    ).toBe(true);
    const retried = payloadOf(
      await dispatchLocalSubmitExtraction(
        { workspace: ws, documents: [{ documentId: docB, w2s: [validW2("Good Batch Employer B")] }] },
        { root, now: NOW },
      ),
    );
    expect(retried.appliedCount).toBeGreaterThan(0);
    const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
    expect(status.needs_review ?? []).toEqual([]);
    expect((status.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(false);
  });

  it("clears a pre-upgrade pathDigestFor(documentId) schema_validation review on retry with documentId", async () => {
    const previous = process.env.TAXHARNESS_PATH_DIGEST_SECRET;
    const root = tempRoot();
    const ws = "retry-legacy-digest";
    try {
      process.env.TAXHARNESS_PATH_DIGEST_SECRET = "legacy-digest-secret";
      await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
      const documentId = "legacy-document-id";
      const failed = payloadOf(
        await dispatchLocalSubmitExtraction(
          {
            workspace: ws,
            documents: [
              { documentId, sourcePath: documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Legacy Employer"), mysteryBonusCents: 500 }] },
            ],
          },
          { root, now: NOW },
        ),
      );
      expect(
        (failed.needs_review as Review[]).some(
          (finding) => finding.code === "schema_validation" && finding.pathDigest === pathDigestFor(documentId),
        ),
      ).toBe(true);
      const retried = payloadOf(
        await dispatchLocalSubmitExtraction(
          { workspace: ws, documents: [{ documentId, pageNumber: 1, w2s: [validW2("Good Legacy Employer")] }] },
          { root, now: NOW },
        ),
      );
      expect(retried.appliedCount).toBeGreaterThan(0);
      const status = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: ws }, { root }));
      expect(status.needs_review ?? []).toEqual([]);
      expect(status.filingReadiness).toBe("ready");
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_PATH_DIGEST_SECRET;
      else process.env.TAXHARNESS_PATH_DIGEST_SECRET = previous;
    }
  });

  it("keeps page two blocking when retrying only entry one of a multi-entry unnumbered document, and clears both on full retry", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 999 }), async (suffix) => {
        const root = tempRoot();
        const ws = `retry-multi-unnumbered-${suffix}`;
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
        const documentId = `multi-unnumbered-${suffix}`;
        const failed = await submitDocs(root, ws, [
          { documentId, w2s: [{ ...validW2(`Bad W2 ${suffix}`), mysteryBonusCents: 500 }] },
          { documentId, form1099Ints: [{ payer: `Bad Bank ${suffix}`, box1InterestCents: 12_345, mysteryCents: 7 }] },
        ]);
        expect(reviewPairs(failed)).toEqual([
          ["schema_validation", 1],
          ["schema_validation", 2],
        ]);
        const partial = await submitDocs(root, ws, [{ documentId, w2s: [validW2(`Good W2 ${suffix}`)] }]);
        expect(partial.appliedCount).toBe(1);
        expect(((partial.draft as { form1099Ints?: unknown[] }).form1099Ints ?? []).length).toBe(0);
        const partialStatus = await wsStatus(root, ws);
        expect(reviewPairs(partialStatus)).toEqual([["schema_validation", 2]]);
        expect((partialStatus.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(
          true,
        );
        const full = await submitDocs(root, ws, [
          { documentId, w2s: [validW2(`Good W2 ${suffix}`)] },
          { documentId, form1099Ints: [{ payer: `Good Bank ${suffix}`, box1InterestCents: 12_345 }] },
        ]);
        expect(full.appliedCount).toBe(1);
        const fullStatus = await wsStatus(root, ws);
        expect(fullStatus.needs_review ?? []).toEqual([]);
        expect(fullStatus.filingReadiness).toBe("ready");
      }),
      { numRuns: 5 },
    );
  });

  it("clears only the exact page match when separate single-entry calls created multiple synthetic reviews for one digest", async () => {
    const root = tempRoot();
    const ws = "retry-two-synthetic";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const shared = "shared-synthetic-doc";
    await submitDocs(root, ws, [{ documentId: shared, w2s: [{ ...validW2("Bad One"), mysteryBonusCents: 500 }] }]);
    await submitDocs(root, ws, [
      { documentId: "other-doc", w2s: [validW2("Good Other")] },
      { documentId: shared, form1099Ints: [{ payer: "Bad Bank", box1InterestCents: 12_345, mysteryCents: 7 }] },
    ]);
    await submitDocs(root, ws, [{ documentId: shared, w2s: [validW2("Good One")] }]);
    const after = await wsStatus(root, ws);
    expect(reviewPairs(after)).toEqual([["schema_validation", 2]]);
    expect((after.blockingReasons as Array<{ code: string }>).some((reason) => reason.code === "EXTRACTION_NEEDS_REVIEW")).toBe(true);
  });

  it("preserves per-branch resolutions when sibling branches independently resolve the same schema_validation review", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 999 }), async (suffix) => {
        const root = tempRoot();
        const ws = `retry-sibling-${suffix}`;
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
        const documentId = `sibling-doc-${suffix}`;
        await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [{ ...validW2(`Bad ${suffix}`), mysteryBonusCents: 500 }] }]);
        expect((await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [validW2(`Branch A ${suffix}`)] }])).revision).toBe(3);
        const undone = payloadOf(await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root, now: NOW }));
        expect(undone.revision).toBe(2);
        expect((await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [validW2(`Branch B ${suffix}`)] }])).revision).toBe(4);
        const resolved = resolveWorkspaceRef(ws, root);
        expect(resolved.ok).toBe(true);
        if (!resolved.ok) return;
        for (const rev of [3, 4]) {
          writeHead(resolved.value, { head: rev, redo: [] });
          const status = await wsStatus(root, ws);
          expect(status.needs_review ?? []).toEqual([]);
          expect(status.filingReadiness).toBe("ready");
        }
        writeHead(resolved.value, { head: 2, redo: [] });
        expect(reviewPairs(await wsStatus(root, ws))).toEqual([["schema_validation", 1]]);
      }),
      { numRuns: 5 },
    );
  });

  it("supports legacy scalar resolvedAtRevision sidecars across reads, sibling retries, and repairWorkspaceSidecar salvage", async () => {
    const root = tempRoot();
    const ws = "retry-legacy-scalar";
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: ws, input: BASE_INPUT }, { root, now: NOW });
    const documentId = "legacy-scalar-doc";
    await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [{ ...validW2("Bad Scalar"), mysteryBonusCents: 500 }] }]);
    await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [validW2("Good Scalar A")] }]);
    const resolved = resolveWorkspaceRef(ws, root);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) return;
    const sidecarPath = join(resolved.value.dir, SIDECAR_FILE);
    const parsed = JSON.parse(readFileSync(sidecarPath, "utf8")) as {
      schemaVersion: number;
      ingestWarnings: Array<Record<string, unknown>>;
    };
    const [firstEntry] = parsed.ingestWarnings;
    expect(firstEntry?.resolvedAtRevisions).toEqual([3]);
    const { resolvedAtRevisions: _removed, ...legacyEntry } = firstEntry ?? {};
    writeFileSync(sidecarPath, JSON.stringify({ ...parsed, ingestWarnings: [{ ...legacyEntry, resolvedAtRevision: 3 }] }, null, 2));
    const legacyStatus = await wsStatus(root, ws);
    expect(legacyStatus.needs_review ?? []).toEqual([]);
    expect(legacyStatus.filingReadiness).toBe("ready");
    await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws }, { root, now: NOW });
    await submitDocs(root, ws, [{ documentId, pageNumber: 1, w2s: [validW2("Good Scalar B")] }]);
    const afterSibling = JSON.parse(readFileSync(sidecarPath, "utf8")) as {
      schemaVersion: number;
      ingestWarnings: Array<Record<string, unknown>>;
    };
    expect(afterSibling.ingestWarnings[0]?.resolvedAtRevisions).toEqual([3, 4]);
    writeFileSync(
      sidecarPath,
      JSON.stringify(
        {
          ...afterSibling,
          corruptExtraField: true,
          ingestWarnings: [afterSibling.ingestWarnings[0], { ...legacyEntry, resolvedAtRevision: 3 }],
        },
        null,
        2,
      ),
    );
    const repaired = repairWorkspaceSidecar(resolved.value, NOW);
    expect(repaired.ok).toBe(true);
    if (!repaired.ok) return;
    expect(repaired.value.ingestWarnings?.map((entry) => [entry.resolvedAtRevision, entry.resolvedAtRevisions])).toEqual([
      [undefined, [3, 4]],
      [3, undefined],
    ]);
    writeHead(resolved.value, { head: 3, redo: [] });
    expect((await wsStatus(root, ws)).needs_review ?? []).toEqual([]);
  });
});
