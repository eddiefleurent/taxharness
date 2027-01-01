import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { configuredUiOrigins, startUiBridge, type UiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createHousehold, createHubReturn, patchHubReturn } from "../../src/workspace/hub.js";
import { auth, raw } from "../helpers/mcp-ui-bridge.js";

const NOW = "2026-05-01T00:00:00.000Z";
const GUARD_ERROR = "Cannot change taxYear on a hub-indexed workspace; create a new return instead.";
const SUPPORTED_YEARS = [2024, 2025, 2026] as const;

const roots: string[] = [];
const bridges: UiBridge[] = [];

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-edit-hub-year-")));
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

function readHubIndexRaw(root: string): string {
  return readFileSync(join(root, "hub-index.json"), "utf8");
}

const yearPairArb = fc
  .tuple(fc.constantFrom(...SUPPORTED_YEARS), fc.constantFrom(...SUPPORTED_YEARS))
  .filter(([initialYear, targetYear]) => initialYear !== targetYear);

const wagesArb = fc.integer({ min: 1_000_000, max: 15_000_000 });

async function readWorkspaceStatus(root: string, workspace: string): Promise<Record<string, unknown>> {
  const status = parseResult(await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root }));
  expect(status.isError).toBe(false);
  return status.body;
}

async function openBridge(root: string, workspace: string): Promise<UiBridge> {
  const started = await startUiBridge({ workspace, root, origins: configuredUiOrigins(""), now: () => NOW });
  if (!started.ok) throw new Error(started.error);
  bridges.push(started.bridge);
  return started.bridge;
}

describe("editWorkspace hub taxYear guard", () => {
  it("rejects mismatched taxYear on hub returns for both fast-path and 3-way merge direct edits and preserves subsequent patches", async () => {
    await fc.assert(
      fc.asyncProperty(yearPairArb, wagesArb, fc.boolean(), async ([initialYear, targetYear], wages, useThreeWayMerge) => {
        const root = tempRoot();
        const household = createHousehold(root, "Home", NOW);
        const initial = baseInput(initialYear, wages, "NC");
        const entry = createHubReturn(root, {
          householdId: household.id,
          taxYear: initialYear,
          label: `TY ${initialYear}`,
          input: initial,
          now: NOW,
        });

        let expectedRevision = 1;
        let expectedInput = initial;
        if (useThreeWayMerge) {
          const advance = parseResult(
            await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              { workspace: entry.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
              { root, now: () => NOW },
            ),
          );
          expect(advance.isError).toBe(false);
          expect(advance.body.revision).toBe(2);
          expectedRevision = 2;
          expectedInput = { ...initial, state: "CA" };
        }

        const indexBefore = readHubIndexRaw(root);
        const baseRevision = useThreeWayMerge ? 1 : expectedRevision;
        const candidateInput = useThreeWayMerge
          ? { ...initial, taxYear: targetYear, roundingMode: "cents" }
          : { ...expectedInput, taxYear: targetYear };

        const rejected = parseResult(editWorkspace(entry.workspaceId, { baseRevision, input: candidateInput }, root, () => NOW));
        expect(rejected.isError).toBe(true);
        expect(rejected.body).toEqual({ error: GUARD_ERROR, revision: expectedRevision });

        const afterRejectedStatus = await readWorkspaceStatus(root, entry.workspaceId);
        expect(afterRejectedStatus.revision).toBe(expectedRevision);
        expect(afterRejectedStatus.input).toEqual(expectedInput);
        expect(readHubIndexRaw(root)).toBe(indexBefore);

        const patched = parseResult(
          await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            { workspace: entry.workspaceId, expectedRevision, operations: [{ op: "set", field: "roundingMode", value: "cents" }] },
            { root, now: () => NOW },
          ),
        );
        expect(patched.isError).toBe(false);
        expect(patched.body.revision).toBe(expectedRevision + 1);

        const nextWages = wages + 50_000;
        const hubSaved = patchHubReturn(root, entry.workspaceId, {
          expectedRevision: entry.revision,
          input: {
            expectedHead: expectedRevision + 1,
            value: {
              ...expectedInput,
              roundingMode: "cents",
              w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: nextWages, box2FedWithheldCents: 100_000 }],
            },
          },
          now: NOW,
        });
        expect(hubSaved.head).toBe(expectedRevision + 2);
        expect(hubSaved.entry.taxYear).toBe(initialYear);
      }),
      { numRuns: 12 },
    );
  });

  it("maps rejected hub taxYear edits through POST /v1/workspace/edit to HTTP 400 on fast-path and 3-way merge paths", async () => {
    await fc.assert(
      fc.asyncProperty(yearPairArb, wagesArb, fc.boolean(), async ([initialYear, targetYear], wages, useThreeWayMerge) => {
        const root = tempRoot();
        const household = createHousehold(root, "Bridge Home", NOW);
        const initial = baseInput(initialYear, wages, "NC");
        const entry = createHubReturn(root, {
          householdId: household.id,
          taxYear: initialYear,
          label: `Bridge ${initialYear}`,
          input: initial,
          now: NOW,
        });

        let expectedRevision = 1;
        let expectedInput = initial;
        if (useThreeWayMerge) {
          const advance = parseResult(
            await dispatchWorkspaceTool(
              "taxharness_workspace_patch",
              { workspace: entry.workspaceId, operations: [{ op: "set", field: "state", value: "CA" }] },
              { root, now: () => NOW },
            ),
          );
          expect(advance.isError).toBe(false);
          expectedRevision = 2;
          expectedInput = { ...initial, state: "CA" };
        }

        const bridge = await openBridge(root, entry.workspaceId);
        const indexBefore = readHubIndexRaw(root);
        const baseRevision = useThreeWayMerge ? 1 : expectedRevision;
        const candidateInput = useThreeWayMerge
          ? { ...initial, taxYear: targetYear, roundingMode: "cents" }
          : { ...expectedInput, taxYear: targetYear };

        const response = await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/edit",
          headers: { ...auth(bridge), "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision, input: candidateInput }),
        });
        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: GUARD_ERROR, revision: expectedRevision });

        const statusAfter = await readWorkspaceStatus(root, entry.workspaceId);
        expect(statusAfter.revision).toBe(expectedRevision);
        expect(statusAfter.input).toEqual(expectedInput);
        expect(readHubIndexRaw(root)).toBe(indexBefore);

        const validResponse = await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/edit",
          headers: { ...auth(bridge), "Content-Type": "application/json" },
          body: JSON.stringify({ baseRevision, input: { ...initial, taxYear: initialYear, roundingMode: "cents" } }),
        });
        expect(validResponse.status).toBe(200);
        expect(validResponse.body.revision).toBe(expectedRevision + 1);

        const hubSaved = patchHubReturn(root, entry.workspaceId, {
          expectedRevision: entry.revision,
          input: { expectedHead: expectedRevision + 1, value: { ...expectedInput, roundingMode: "cents", state: "NC" } },
          now: NOW,
        });
        expect(hubSaved.head).toBe(expectedRevision + 2);
      }),
      { numRuns: 8 },
    );
  });

  it("still allows taxYear changes on standalone non-hub workspaces via direct editWorkspace and POST /v1/workspace/edit", async () => {
    await fc.assert(
      fc.asyncProperty(yearPairArb, wagesArb, fc.boolean(), async ([initialYear, targetYear], wages, viaBridge) => {
        const root = tempRoot();
        const standaloneId = "standalone-return";
        const initial = baseInput(initialYear, wages, "NC");
        const opened = parseResult(
          await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: standaloneId, input: initial }, { root, now: () => NOW }),
        );
        expect(opened.isError).toBe(false);

        const advance = parseResult(
          await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            { workspace: standaloneId, operations: [{ op: "set", field: "state", value: "CA" }] },
            { root, now: () => NOW },
          ),
        );
        expect(advance.isError).toBe(false);
        expect(advance.body.revision).toBe(2);

        const candidate = { ...initial, taxYear: targetYear, roundingMode: "cents" };
        if (viaBridge) {
          const bridge = await openBridge(root, standaloneId);
          const response = await raw(bridge, {
            method: "POST",
            path: "/v1/workspace/edit",
            headers: { ...auth(bridge), "Content-Type": "application/json" },
            body: JSON.stringify({ baseRevision: 1, input: candidate }),
          });
          expect(response.status).toBe(200);
          expect(response.body.revision).toBe(3);
        } else {
          const edited = parseResult(editWorkspace(standaloneId, { baseRevision: 1, input: candidate }, root, () => NOW));
          expect(edited.isError).toBe(false);
          expect(edited.body.revision).toBe(3);
        }

        const statusAfter = await readWorkspaceStatus(root, standaloneId);
        expect(statusAfter.revision).toBe(3);
        expect(statusAfter.input).toEqual({ ...initial, state: "CA", taxYear: targetYear, roundingMode: "cents" });
      }),
      { numRuns: 8 },
    );
  });
});
