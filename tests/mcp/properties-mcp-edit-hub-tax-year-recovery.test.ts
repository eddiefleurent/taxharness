import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { configuredUiOrigins, startUiBridge, type UiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { HUB_COMMIT_JOURNAL_FILE, stageHubCommitJournal } from "../../src/workspace/commit-journal.js";
import { createHousehold, createHubReturn, HUB_INDEX_FILE, hubWorkspaceRef, readHubIndexAt } from "../../src/workspace/hub.js";
import { withFileLockAsync } from "../../src/workspace/lock.js";
import { appendRevisionUnlocked } from "../../src/workspace/revisions.js";
import { readHead } from "../../src/workspace/store.js";
import { auth, raw } from "../helpers/mcp-ui-bridge.js";

const NOW = "2026-05-01T00:00:00.000Z";
const CRASH_NOW = "2026-05-02T00:00:00.000Z";
const LATER_NOW = "2026-05-03T00:00:00.000Z";
const GUARD_ERROR = "Cannot change taxYear on a hub-indexed workspace; create a new return instead.";
const BUSY_ERROR = "Workspace is busy with another write; retry shortly.";
const HUB_LOCK_FILE = ".hub-index.lock";
const SUPPORTED_YEARS = [2024, 2025, 2026] as const;

const roots: string[] = [];
const bridges: UiBridge[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-edit-hub-recovery-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  for (const bridge of bridges) await bridge.close();
  bridges.length = 0;
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function baseInput(taxYear: number, wagesCents: number, state: "NC" | "CA" = "NC"): Record<string, unknown> {
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 100_000 }],
  };
}

function parseResult(result: McpToolCallResult): { isError: boolean; body: Record<string, unknown> } {
  const text = result.content[0]?.type === "text" ? result.content[0].text : "{}";
  return { isError: result.isError === true, body: JSON.parse(text) as Record<string, unknown> };
}

async function openBridge(root: string, workspace: string): Promise<UiBridge> {
  const started = await startUiBridge({ workspace, root, origins: configuredUiOrigins(""), now: () => LATER_NOW });
  if (!started.ok) throw new Error(started.error);
  bridges.push(started.bridge);
  return started.bridge;
}

const yearPairArb = fc.tuple(fc.constantFrom(...SUPPORTED_YEARS), fc.constantFrom(...SUPPORTED_YEARS)).filter(([a, b]) => a !== b);

const wagesArb = fc.integer({ min: 1_000_000, max: 15_000_000 });
const mutationPathArb = fc.constantFrom("patch" as const, "edit" as const);
const standaloneIdArb = fc.constantFrom("my-return", "standalone-draft", "ty2025-personal");

describe("hub taxYear guard legacy recovery, pre-existing mismatch, and standalone workspaces", () => {
  it("recovers committed and uncommitted legacy hub journals before same-year MCP edits advance head", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), mutationPathArb, wagesArb, async (committed, path, wages) => {
        const root = tempRoot();
        const household = createHousehold(root, "Home", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Initial 2025",
          input: baseInput(2025, wages, "NC"),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);
        const staged = {
          ...created,
          label: committed ? "Filed 2025" : "Uncommitted 2025",
          status: "filed" as const,
          updatedAt: CRASH_NOW,
          revision: 2,
        };
        stageHubCommitJournal(root, created.workspaceId, 2, staged);
        if (committed) {
          appendRevisionUnlocked(ref, {
            parent: 1,
            op: "edit",
            changes: [],
            input: baseInput(2025, wages + 10_000, "NC"),
            createdAt: CRASH_NOW,
          });
        }
        const expectedHeadBefore = committed ? 2 : 1;

        const outcome =
          path === "patch"
            ? parseResult(
                await dispatchWorkspaceTool(
                  "taxharness_workspace_patch",
                  { workspace: created.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
                  { root, now: () => LATER_NOW },
                ),
              )
            : parseResult(
                editWorkspace(
                  created.workspaceId,
                  { baseRevision: expectedHeadBefore, input: baseInput(2025, wages + 20_000, "CA") },
                  root,
                  () => LATER_NOW,
                ),
              );

        expect(outcome.isError).toBe(false);
        expect(outcome.body.revision).toBe(expectedHeadBefore + 1);
        expect(existsSync(join(root, HUB_COMMIT_JOURNAL_FILE))).toBe(false);
        expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(
          committed ? staged : created,
        );
      }),
      { numRuns: 12 },
    );
  });

  it("blocks same-year edits while busy hub recovery protects a pending legacy journal, but allows them for commitId journals", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), wagesArb, async (committed, wages) => {
        const root = tempRoot();
        const household = createHousehold(root, "Busy Legacy", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: 2025,
          label: "Initial 2025",
          input: baseInput(2025, wages, "NC"),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);
        const staged = { ...created, label: "Pending Legacy", status: "filed" as const, updatedAt: CRASH_NOW, revision: 2 };
        stageHubCommitJournal(root, created.workspaceId, 2, staged);
        if (committed) {
          appendRevisionUnlocked(ref, {
            parent: 1,
            op: "edit",
            changes: [],
            input: baseInput(2025, wages + 10_000, "NC"),
            createdAt: CRASH_NOW,
          });
        }
        const expectedHead = committed ? 2 : 1;
        const bridge = await openBridge(root, created.workspaceId);
        const expectedBusy = { error: BUSY_ERROR, revision: expectedHead, conflict: false, busy: true, storage: false };

        await withFileLockAsync(join(root, HUB_LOCK_FILE), async () => {
          const patched = parseResult(
            await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              { workspace: created.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
              { root, now: () => LATER_NOW },
            ),
          );
          expect(patched.isError).toBe(true);
          expect(patched.body).toEqual(expectedBusy);

          const edited = parseResult(
            editWorkspace(
              created.workspaceId,
              { baseRevision: expectedHead, input: baseInput(2025, wages + 25_000, "CA") },
              root,
              () => LATER_NOW,
            ),
          );
          expect(edited.isError).toBe(true);
          expect(edited.body).toEqual(expectedBusy);

          const httpEdit = await raw(bridge, {
            method: "POST",
            path: "/v1/workspace/edit",
            headers: { ...auth(bridge), "Content-Type": "application/json" },
            body: JSON.stringify({ baseRevision: expectedHead, input: baseInput(2025, wages + 25_000, "CA") }),
          });
          expect(httpEdit.status).toBe(503);
          expect(httpEdit.headers["retry-after"]).toBe("1");
          expect(httpEdit.body).toEqual(expectedBusy);
          expect(readHead(ref)).toEqual({ ok: true, value: { head: expectedHead, redo: [] } });
        });

        expect(readHubIndexAt(root).returns.find((entry) => entry.workspaceId === created.workspaceId)).toEqual(
          committed ? staged : created,
        );

        stageHubCommitJournal(root, created.workspaceId, expectedHead + 1, { ...staged, revision: 3 }, "modern-commit-id");
        await withFileLockAsync(join(root, HUB_LOCK_FILE), async () => {
          const allowed = parseResult(
            await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              { workspace: created.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
              { root, now: () => LATER_NOW },
            ),
          );
          expect(allowed.isError).toBe(false);
          expect(allowed.body.revision).toBe(expectedHead + 1);
        });
      }),
      { numRuns: 6 },
    );
  });

  it("rejects same-year edits when saved workspace taxYear already disagrees with a readable hub index, and allows restoring hub taxYear", async () => {
    await fc.assert(
      fc.asyncProperty(yearPairArb, wagesArb, async ([hubYear, driftedYear], wages) => {
        const root = tempRoot();
        const household = createHousehold(root, "Drifted Home", NOW);
        const created = createHubReturn(root, {
          householdId: household.id,
          taxYear: hubYear,
          label: `TY ${hubYear}`,
          input: baseInput(hubYear, wages, "NC"),
          now: NOW,
        });
        const ref = hubWorkspaceRef(root, created.workspaceId);
        appendRevisionUnlocked(ref, {
          parent: 1,
          op: "edit",
          changes: [{ op: "edit", target: "taxYear" }],
          input: baseInput(driftedYear, wages, "NC"),
          createdAt: CRASH_NOW,
        });
        const bridge = await openBridge(root, created.workspaceId);

        const patched = parseResult(
          await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            { workspace: created.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
            { root, now: () => LATER_NOW },
          ),
        );
        expect(patched.isError).toBe(true);
        expect(patched.body).toEqual({ error: GUARD_ERROR, revision: 2 });

        const edited = parseResult(
          editWorkspace(
            created.workspaceId,
            { baseRevision: 2, input: baseInput(driftedYear, wages + 50_000, "CA") },
            root,
            () => LATER_NOW,
          ),
        );
        expect(edited.isError).toBe(true);
        expect(edited.body).toEqual({ error: GUARD_ERROR, revision: 2 });

        const httpEdit = await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/edit",
          headers: { ...auth(bridge), "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision: 2, input: baseInput(driftedYear, wages + 50_000, "CA") }),
        });
        expect(httpEdit.status).toBe(400);
        expect(httpEdit.body).toEqual({ error: GUARD_ERROR, revision: 2 });
        expect(readHead(ref)).toEqual({ ok: true, value: { head: 2, redo: [] } });

        const restored = parseResult(
          await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            { workspace: created.workspaceId, operations: [{ op: "set", field: "taxYear", value: hubYear }] },
            { root, now: () => LATER_NOW },
          ),
        );
        expect(restored.isError).toBe(false);
        expect(restored.body.revision).toBe(3);
      }),
      { numRuns: 8 },
    );
  });

  it("allows taxYear changes on standalone workspaces opened by ID under root even when hub-index.json is corrupt or hub recovery is busy", async () => {
    await fc.assert(
      fc.asyncProperty(
        standaloneIdArb,
        yearPairArb,
        wagesArb,
        fc.constantFrom("corrupt" as const, "busy" as const),
        async (standaloneId, [initialYear, targetYear], wages, fault) => {
          const root = tempRoot();
          const initial = baseInput(initialYear, wages, "NC");
          const opened = parseResult(
            await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: standaloneId, input: initial }, { root, now: () => NOW }),
          );
          expect(opened.isError).toBe(false);
          const bridge = await openBridge(root, standaloneId);

          const assertStandaloneYearEdits = async () => {
            const patched = parseResult(
              await dispatchWorkspaceTool(
                "taxharness_workspace_patch",
                { workspace: standaloneId, operations: [{ op: "set", field: "taxYear", value: targetYear }] },
                { root, now: () => LATER_NOW },
              ),
            );
            expect(patched.isError).toBe(false);
            expect(patched.body.revision).toBe(2);

            const edited = parseResult(
              editWorkspace(standaloneId, { baseRevision: 2, input: { ...initial, taxYear: initialYear } }, root, () => LATER_NOW),
            );
            expect(edited.isError).toBe(false);
            expect(edited.body.revision).toBe(3);

            const httpEdit = await raw(bridge, {
              method: "POST",
              path: "/v1/workspace/edit",
              headers: { ...auth(bridge), "Content-Type": "application/json" },
              body: JSON.stringify({ baseRevision: 3, input: { ...initial, taxYear: targetYear } }),
            });
            expect(httpEdit.status).toBe(200);
            expect(httpEdit.body.revision).toBe(4);
          };

          if (fault === "corrupt") {
            writeFileSync(join(root, HUB_INDEX_FILE), "{corrupt-json");
            await assertStandaloneYearEdits();
          } else {
            writeFileSync(join(root, HUB_COMMIT_JOURNAL_FILE), JSON.stringify({ schemaVersion: 1 }));
            await withFileLockAsync(join(root, HUB_LOCK_FILE), assertStandaloneYearEdits);
          }
        },
      ),
      { numRuns: 8 },
    );
  });
});
