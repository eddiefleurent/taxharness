import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { EXTRACTION_REVIEW_CODE } from "../../src/mcp/core/review-queue.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = "2026-04-01T12:00:00.000Z";
const dirs: string[] = [];

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-noop-rev-"));
  dirs.push(dir);
  return dir;
}

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  const text = result.content[0]?.text ?? "";
  expect(result.isError, text).not.toBe(true);
  return JSON.parse(text) as Record<string, unknown>;
}

function readRedoStack(root: string, workspace: string): number[] {
  const loaded = loadWorkspaceState(workspace, root);
  expect(loaded.ok).toBe(true);
  if (!loaded.ok) throw new Error(loaded.error);
  return loaded.loaded.head.redo;
}

function revisionFiles(root: string, workspace: string): string[] {
  return readdirSync(join(root, workspace, "revisions")).sort();
}

async function callWs(root: string, tool: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  return payloadOf(await dispatchWorkspaceTool(tool, args, { root, now: () => NOW }));
}

async function submitDocs(
  root: string,
  workspace: string,
  expectedRevision: number,
  documents: Record<string, unknown>[],
): Promise<Record<string, unknown>> {
  return payloadOf(await dispatchLocalSubmitExtraction({ workspace, expectedRevision, documents }, { root, now: () => NOW }));
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type NoopScenario =
  | { kind: "empty" }
  | { kind: "form3921_bargain"; bargainElementCents: number; shares: number; exerciseMicros: number; fmvMicros: number }
  | { kind: "w2_wrong_keys"; wages: number; withheld: number }
  | { kind: "unsupported_form" };

const noopScenarioArb: fc.Arbitrary<NoopScenario> = fc.oneof(
  fc.constant({ kind: "empty" as const }),
  fc.record({
    kind: fc.constant("form3921_bargain" as const),
    bargainElementCents: fc.integer({ min: 1, max: 50_000_000 }),
    shares: fc.integer({ min: 1, max: 5_000 }),
    exerciseMicros: fc.integer({ min: 1_000_000, max: 50_000_000 }),
    fmvMicros: fc.integer({ min: 51_000_000, max: 200_000_000 }),
  }),
  fc.record({
    kind: fc.constant("w2_wrong_keys" as const),
    wages: fc.integer({ min: 100_00, max: 20_000_000 }),
    withheld: fc.integer({ min: 0, max: 5_000_000 }),
  }),
  fc.constant({ kind: "unsupported_form" as const }),
);

function documentsForScenario(scenario: NoopScenario, docId: string): Record<string, unknown>[] {
  switch (scenario.kind) {
    case "empty":
      return [];
    case "form3921_bargain":
      return [
        {
          documentId: docId,
          form3921s: [
            {
              corporation: "Synthetic Corp",
              exercisePricePerShareMicros: scenario.exerciseMicros,
              fmvPerShareAtExerciseMicros: scenario.fmvMicros,
              sharesTransferred: scenario.shares,
              bargainElementCents: scenario.bargainElementCents,
            },
          ],
        },
      ];
    case "w2_wrong_keys":
      return [
        { documentId: docId, w2s: [{ employer: "Synthetic Employer", wagesCents: scenario.wages, fedWithheldCents: scenario.withheld }] },
      ];
    case "unsupported_form":
      return [{ documentId: docId, formType: "9999-X", record: { box1Cents: 100_00 } }];
  }
}

describe("taxharness_submit_extraction no-op revision preservation", () => {
  it("keeps revision and undo/redo history unchanged on rejected form3921s after open + patch", async () => {
    const root = tempRoot();
    const workspace = "sc07";
    const opened = await callWs(root, "taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "CA" });
    expect(opened.revision).toBe(1);

    const patched = await callWs(root, "taxharness_workspace_patch", {
      workspace,
      expectedRevision: 1,
      operations: [{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }],
    });
    expect(patched.revision).toBe(2);

    const beforeStatus = await callWs(root, "taxharness_workspace_status", { workspace, historyLimit: 20 });
    const beforeFiles = revisionFiles(root, workspace);

    const rejected = await submitDocs(root, workspace, 2, [
      {
        documentId: "form3921.pdf",
        form3921s: [
          {
            corporation: "Example Tech",
            exercisePricePerShareMicros: 10_000_000,
            fmvPerShareAtExerciseMicros: 50_000_000,
            sharesTransferred: 100,
            bargainElementCents: 400_000,
          },
        ],
      },
    ]);

    expect(rejected.appliedCount).toBe(0);
    expect(rejected.deduplicatedCount).toBe(0);
    expect(rejected.revision).toBe(2);
    expect(Array.isArray(rejected.needs_review) && rejected.needs_review.length).toBeGreaterThan(0);

    const afterStatus = await callWs(root, "taxharness_workspace_status", { workspace, historyLimit: 20 });
    expect(afterStatus.revision).toBe(2);
    expect(afterStatus.canUndo).toBe(beforeStatus.canUndo);
    expect(afterStatus.canRedo).toBe(beforeStatus.canRedo);
    expect(afterStatus.redoCount).toBe(beforeStatus.redoCount);
    expect(afterStatus.history).toEqual(beforeStatus.history);
    expect(revisionFiles(root, workspace)).toEqual(beforeFiles);
    expect(Array.isArray(afterStatus.needs_review) && afterStatus.needs_review).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: "schema_validation", revision: 2 })]),
    );

    const retried = await submitDocs(root, workspace, 2, [
      {
        documentId: "form3921.pdf",
        form3921s: [
          {
            corporation: "Example Tech",
            exercisePricePerShareMicros: 10_000_000,
            fmvPerShareAtExerciseMicros: 50_000_000,
            sharesTransferred: 100,
          },
        ],
      },
    ]);
    expect(retried.appliedCount).toBe(1);
    expect(retried.revision).toBe(3);
    const resolvedStatus = await callWs(root, "taxharness_workspace_status", { workspace });
    expect(resolvedStatus.needs_review ?? []).toEqual([]);
  });

  it("property: never bumps revision or alters history across compact baselines and rejected/empty submissions", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("open_only", "open_and_patch", "open_minimal_with_w2") as fc.Arbitrary<
          "open_only" | "open_and_patch" | "open_minimal_with_w2"
        >,
        fc.constantFrom("single", "mfj", "hoh") as fc.Arbitrary<"single" | "mfj" | "hoh">,
        fc.constantFrom("CA", "TX", "none") as fc.Arbitrary<"CA" | "TX" | "none">,
        noopScenarioArb,
        async (baselineMode, filingStatus, state, scenario) => {
          const root = tempRoot();
          const workspace = "prop-noop";
          let expectedRev = 1;
          if (baselineMode === "open_minimal_with_w2") {
            await callWs(root, "taxharness_workspace_open", {
              workspace,
              input: {
                taxYear: 2025,
                filingStatus,
                state,
                roundingMode: "wholeDollar",
                w2s: [
                  { id: "w2-1", owner: "primary", employer: "Synthetic Co", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 },
                ],
              },
            });
          } else {
            await callWs(root, "taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus, state });
            if (baselineMode === "open_and_patch") {
              const patched = await callWs(root, "taxharness_workspace_patch", {
                workspace,
                expectedRevision: 1,
                operations: [{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }],
              });
              expectedRev = patched.revision as number;
            }
          }
          const beforeStatus = await callWs(root, "taxharness_workspace_status", { workspace, historyLimit: 20 });
          const beforeFiles = revisionFiles(root, workspace);

          const submitted = await submitDocs(root, workspace, expectedRev, documentsForScenario(scenario, "doc-noop.pdf"));
          expect(submitted.appliedCount).toBe(0);
          expect(submitted.revision).toBe(expectedRev);

          const afterStatus = await callWs(root, "taxharness_workspace_status", { workspace, historyLimit: 20 });
          expect(afterStatus.revision).toBe(expectedRev);
          expect(afterStatus.canUndo).toBe(beforeStatus.canUndo);
          expect(afterStatus.canRedo).toBe(beforeStatus.canRedo);
          expect(afterStatus.redoCount).toBe(beforeStatus.redoCount);
          expect(afterStatus.history).toEqual(beforeStatus.history);
          expect(revisionFiles(root, workspace)).toEqual(beforeFiles);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: preserves redo stack when a rejected submission occurs after undo", async () => {
    await fc.assert(
      fc.asyncProperty(noopScenarioArb, fc.integer({ min: 1_000, max: 500_000 }), async (scenario, interestCents) => {
        const root = tempRoot();
        const workspace = "redo-keep";
        await callWs(root, "taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "CA" });
        await callWs(root, "taxharness_workspace_patch", {
          workspace,
          expectedRevision: 1,
          operations: [{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }],
        });
        await callWs(root, "taxharness_workspace_patch", {
          workspace,
          expectedRevision: 2,
          operations: [{ op: "set", field: "additionalIncomeCents", value: interestCents }],
        });
        const undone = await callWs(root, "taxharness_workspace_undo", { workspace });
        expect(undone.revision).toBe(2);
        expect(undone.canRedo).toBe(true);
        const beforeRedo = readRedoStack(root, workspace);
        expect(beforeRedo).toEqual([3]);

        const rejected = await submitDocs(root, workspace, 2, documentsForScenario(scenario, "redo-doc.pdf"));
        expect(rejected.appliedCount).toBe(0);
        expect(rejected.revision).toBe(2);

        const afterRejected = await callWs(root, "taxharness_workspace_status", { workspace });
        expect(afterRejected.revision).toBe(2);
        expect(afterRejected.canRedo).toBe(true);
        expect(readRedoStack(root, workspace)).toEqual(beforeRedo);

        const redone = await callWs(root, "taxharness_workspace_redo", { workspace });
        expect(redone.revision).toBe(3);
      }),
      { numRuns: 16 },
    );
  });

  it("keeps revision unchanged on duplicate rejected submission after review confirmation and reopens only on new findings", async () => {
    const root = tempRoot();
    const workspace = "confirm-reopen";
    await callWs(root, "taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "TX" });
    await callWs(root, "taxharness_workspace_patch", {
      workspace,
      expectedRevision: 1,
      operations: [{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }],
    });
    const badDocA = {
      documentId: "form3921-a.pdf",
      form3921s: [
        {
          corporation: "Example Tech",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 50_000_000,
          sharesTransferred: 100,
          bargainElementCents: 400_000,
        },
      ],
    };
    const first = await submitDocs(root, workspace, 2, [badDocA]);
    expect(first.appliedCount).toBe(0);
    expect(first.revision).toBe(2);

    const confirmed = await callWs(root, "taxharness_workspace_confirm", {
      workspace,
      expectedRevision: 2,
      confirmWarnings: [EXTRACTION_REVIEW_CODE],
    });
    expect(confirmed.revision).toBe(3);

    const replay = await submitDocs(root, workspace, 3, [badDocA]);
    expect(replay.appliedCount).toBe(0);
    expect(replay.revision).toBe(3);
    expect((await callWs(root, "taxharness_workspace_status", { workspace })).needs_review ?? []).toEqual([]);

    const badDocB = { ...badDocA, documentId: "form3921-b.pdf" };
    const reopened = await submitDocs(root, workspace, 3, [badDocB]);
    expect(reopened.appliedCount).toBe(0);
    expect(reopened.revision).toBe(4);
    const statusAfter = await callWs(root, "taxharness_workspace_status", { workspace });
    expect(Array.isArray(statusAfter.needs_review) && statusAfter.needs_review.length).toBeGreaterThan(0);
  });

  it("keeps revision unchanged for staged batch submissions with rejected form3921s", async () => {
    const root = tempRoot();
    const workspace = "batch-noop";
    await callWs(root, "taxharness_workspace_open", { workspace, taxYear: 2025, filingStatus: "single", state: "CA" });
    await callWs(root, "taxharness_workspace_patch", {
      workspace,
      expectedRevision: 1,
      operations: [{ op: "set", field: "federalDependentCredits", value: { dependents: [] } }],
    });
    const beforeFiles = revisionFiles(root, workspace);
    const batch = createStagedSubmit({ root });
    const batchDocId = `taxharness-pdf-v1:1:${"a".repeat(64)}`;
    const started = payloadOf(await batch.dispatch({ action: "start", documentId: batchDocId, workspace, expectedRevision: 2 }));
    const token = started.token as string;
    payloadOf(
      await batch.dispatch({
        action: "append",
        token,
        documents: [
          {
            documentId: batchDocId,
            pageNumber: 1,
            form3921s: [
              {
                corporation: "Example Tech",
                exercisePricePerShareMicros: 10_000_000,
                fmvPerShareAtExerciseMicros: 50_000_000,
                sharesTransferred: 100,
                bargainElementCents: 400_000,
              },
            ],
          },
        ],
      }),
    );
    const finalized = payloadOf(await batch.dispatch({ action: "finalize", token, expectedRevision: 2 }));
    expect(finalized.appliedCount).toBe(0);
    expect(finalized.revision).toBe(2);
    expect(revisionFiles(root, workspace)).toEqual(beforeFiles);
  });
});
