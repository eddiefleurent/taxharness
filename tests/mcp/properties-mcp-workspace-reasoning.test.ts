import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { syntheticHouseholds } from "../../scripts/dev/replay-parity.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

type DeltaChange = { field?: string; beforeCents?: number; afterCents?: number; deltaCents: number };

const roots: string[] = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

function payloadOf<T = Record<string, unknown>>(result: McpToolCallResult): T {
  return JSON.parse(result.content[0]?.text ?? "{}") as T;
}

function ok<T = Record<string, unknown>>(result: McpToolCallResult): T {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return payloadOf<T>(result);
}

function diff(before: unknown, after: unknown) {
  return ok(dispatchReasoningTool("taxharness_diff_returns", { before: { input: before }, after: { input: after } }));
}

describe("local reasoning over workspace revisions", () => {
  it("diffs two workspace revisions exactly like the same inputs passed inline", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-reasoning-")));
    roots.push(root);
    const input = syntheticHouseholds()[0]!.input as Record<string, unknown>;
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "r", input }, { root });
    expect(opened.isError).toBeUndefined();
    const patched = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      {
        workspace: "r",
        operations: [{ op: "add", collection: "form1099Ints", record: { id: "int-x", payer: "Bank", box1InterestCents: 250_000 } }],
      },
      { root },
    );
    expect(patched.isError).toBeUndefined();
    const status = payloadOf<{ input: unknown }>(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "r", includeInput: true }, { root }),
    );
    const local = ok(
      await dispatchLocalReasoningTool(
        "taxharness_diff_returns",
        { before: { workspace: "r", revision: 1 }, after: { workspace: "r" } },
        root,
      ),
    );
    expect(local).toEqual(diff(input, status.input));
    const explained = ok(await dispatchLocalReasoningTool("taxharness_explain_line", { workspace: "r", line: "2b" }, root));
    expect(explained).toEqual(ok(await dispatchLocalReasoningTool("taxharness_explain_line", { input: status.input, line: "2b" }, root)));
    const bad = await dispatchLocalReasoningTool(
      "taxharness_diff_returns",
      { before: { workspace: "r", revision: 9 }, after: { workspace: "r" } },
      root,
    );
    expect(bad.isError).toBe(true);
    const both = await dispatchLocalReasoningTool(
      "taxharness_diff_returns",
      { before: { workspace: "r", input }, after: { workspace: "r" } },
      root,
    );
    expect(both.isError).toBe(true);
  });

  it("exposes manualSteps in workspace status and obbbDeductionsCents in workspace patch delta", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-obbb-")));
    roots.push(root);
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w2-1", owner: "primary", employer: "E", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    };
    const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "obbb", input }, { root });
    expect(opened.isError).toBeUndefined();
    const patched = ok<{ delta: { federal: DeltaChange[] }; readiness: { manualStepCount: number } }>(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "obbb", operations: [{ op: "set", field: "obbbDeductions", value: { qualifiedTipsCents: 500_000 } }] },
        { root },
      ),
    );
    expect(patched.delta.federal).toContainEqual({
      field: "obbbDeductionsCents",
      beforeCents: 0,
      afterCents: 500_000,
      deltaCents: 500_000,
    });
    const status = ok<{ manualSteps: Array<{ code: string }> }>(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "obbb" }, { root }),
    );
    expect(patched.readiness.manualStepCount).toBe(status.manualSteps.length);
    expect(status.manualSteps.map((step) => step.code)).not.toContain("SCHEDULE_1A_LINE_13B");
    const autoLoan = ok<{ readiness: { manualStepCount: number } }>(
      await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        { workspace: "obbb", operations: [{ op: "set", field: "obbbDeductions", value: { qualifiedAutoLoanInterestCents: 100_000 } }] },
        { root },
      ),
    );
    const autoStatus = ok<{ manualSteps: Array<{ code: string }> }>(
      await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: "obbb" }, { root }),
    );
    expect(autoLoan.readiness.manualStepCount).toBe(autoStatus.manualSteps.length);
    expect(autoStatus.manualSteps.map((step) => step.code)).toContain("SCHEDULE_1A_VEHICLE_VIN");
  });
});
