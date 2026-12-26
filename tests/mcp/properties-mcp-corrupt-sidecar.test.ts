import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { handleMcpRequest } from "../../src/mcp/core/server.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchLocalInterview, dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { app } from "../../src/server/app.js";
import { listHub } from "../../src/workspace/hub.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { runProperty } from "../helpers/property-harness.js";

const WS = "corrupt-ws";
const dirs: string[] = [];

const ToolBody = z.looseObject({
  error: z.string().optional(),
  sidecarStatus: z.string().optional(),
  sidecarWarning: z.string().optional(),
  filingReadiness: z.string().optional(),
  blockingReasons: z.array(z.looseObject({ code: z.string(), message: z.string(), confirmable: z.boolean().optional() })).default([]),
});

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const parseBody = (result: { content: Array<{ text: string }> }) => ToolBody.parse(JSON.parse(result.content[0]?.text ?? "{}"));

const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "TX",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 6_000_000, box2FedWithheldCents: 600_000 }],
  federalDependentCredits: { dependents: [] },
};

const CORE_HYDRATED_TOOLS = [
  "taxharness_validate",
  "taxharness_calculate",
  "taxharness_filing_plan",
  "taxharness_txf",
  "taxharness_transfer_sheet",
] as const;

const CORRUPT_PAYLOADS = [
  "{not valid json",
  "[]",
  "null",
  JSON.stringify({ schemaVersion: 99 }),
  JSON.stringify({ schemaVersion: 1, unknownField: true }),
  JSON.stringify({ schemaVersion: 1, ingestWarnings: "not-an-array" }),
] as const;

async function setupWorkspace() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-corrupt-sidecar-")));
  dirs.push(root);
  const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: WS, input: BASE_INPUT }, { root });
  expect(opened.isError).not.toBe(true);
  const ref = resolveWorkspaceRef(WS, root);
  if (!ref.ok) throw new Error(ref.error);
  const outDir = join(root, "out");
  return { root, dir: ref.value.dir, sidecarPath: join(ref.value.dir, SIDECAR_FILE), outDir };
}

async function callCoreTool(name: string, root: string) {
  const resolved = await resolveLocalToolArgs(name, { workspace: WS }, root);
  if (!resolved.ok) return { isError: true, error: resolved.error };
  const response = handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: resolved.args } });
  const parsed = z
    .object({ result: z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })) }) })
    .parse(response);
  return { isError: parsed.result.isError === true, error: parseBody(parsed.result).error };
}

async function callFilingPacket(root: string, outDir: string) {
  const resolved = await resolveLocalToolArgs("taxharness_filing_packet", { workspace: WS, outputDir: outDir }, root);
  if (!resolved.ok) return { isError: true, error: resolved.error };
  const res = await dispatchLocalFilingPacket(resolved.args);
  return { isError: res.isError === true, error: parseBody(res).error };
}

describe("corrupt sidecar fails closed across workspace-backed MCP tools", () => {
  test("fails closed for every corrupt or schema-invalid sidecar payload and succeeds when missing", async () => {
    const clean = await setupWorkspace();
    expect(existsSync(clean.sidecarPath)).toBe(false);
    for (const tool of CORE_HYDRATED_TOOLS) {
      const outcome = await callCoreTool(tool, clean.root);
      expect(outcome.isError, tool).toBe(false);
    }
    const cleanPacket = await callFilingPacket(clean.root, join(clean.outDir, "clean"));
    expect(cleanPacket.isError).toBe(false);
    const cleanInterview = await dispatchLocalInterview({ workspace: WS }, clean.root);
    expect(cleanInterview.isError).not.toBe(true);
    const cleanGaps = await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: WS }, clean.root);
    expect(cleanGaps.isError).not.toBe(true);
    const cleanSnapshot = await dispatchWorkspaceTool(
      "taxharness_workspace_export_snapshot",
      { workspace: WS, outputPath: join(clean.root, "snap.json") },
      { root: clean.root },
    );
    expect(cleanSnapshot.isError).not.toBe(true);
    const cleanCarry = await dispatchWorkspaceTool(
      "taxharness_workspace_export_carryforward",
      { workspace: WS, outputPath: join(clean.root, "carry.json") },
      { root: clean.root },
    );
    expect(cleanCarry.isError).not.toBe(true);

    const sampled: string[] = [];
    runProperty({
      name: "corrupt sidecar payloads",
      runs: 8,
      baseSeed: 0x51deca2,
      generate: (rng) => rng.pick([...CORRUPT_PAYLOADS]),
      check: (payload) => {
        sampled.push(payload);
      },
    });
    const payloads = [...new Set([...CORRUPT_PAYLOADS, ...sampled])];

    for (const [index, payload] of payloads.entries()) {
      const ws = await setupWorkspace();
      writeFileSync(ws.sidecarPath, payload, { mode: 0o600 });

      for (const tool of CORE_HYDRATED_TOOLS) {
        const outcome = await callCoreTool(tool, ws.root);
        expect(outcome.isError, `${tool} on payload #${index}`).toBe(true);
        expect(String(outcome.error), tool).toContain("sidecar");
        expect(String(outcome.error), tool).toContain("repairSidecar");
      }

      const packet = await callFilingPacket(ws.root, join(ws.outDir, `p-${index}`));
      expect(packet.isError).toBe(true);
      expect(String(packet.error)).toContain("repairSidecar");

      const interview = await dispatchLocalInterview({ workspace: WS }, ws.root);
      expect(interview.isError).toBe(true);
      expect(String(parseBody(interview).error)).toContain("repairSidecar");

      const gaps = await dispatchLocalReasoningTool("taxharness_check_gaps", { workspace: WS }, ws.root);
      expect(gaps.isError).toBe(true);
      expect(String(parseBody(gaps).error)).toContain("repairSidecar");

      const snap = await dispatchWorkspaceTool(
        "taxharness_workspace_export_snapshot",
        { workspace: WS, outputPath: join(ws.root, `snap-${index}.json`) },
        { root: ws.root },
      );
      expect(snap.isError).toBe(true);
      expect(String(parseBody(snap).error)).toContain("repairSidecar");

      const carry = await dispatchWorkspaceTool(
        "taxharness_workspace_export_carryforward",
        { workspace: WS, outputPath: join(ws.root, `carry-${index}.json`) },
        { root: ws.root },
      );
      expect(carry.isError).toBe(true);
      expect(String(parseBody(carry).error)).toContain("repairSidecar");

      const status = await dispatchWorkspaceTool("taxharness_workspace_status", { workspace: WS }, { root: ws.root });
      expect(status.isError).not.toBe(true);
      const statusBody = parseBody(status);
      expect(statusBody.sidecarStatus).toBe("corrupt");
      expect(String(statusBody.sidecarWarning)).toContain("repairSidecar");
      expect(statusBody.filingReadiness).toBe("draft");
      expect(statusBody.blockingReasons.some((r) => r.code === "SIDECAR_CORRUPT" && r.confirmable === false)).toBe(true);
    }
  });
});

async function setupHubReturn() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-corrupt-hub-")));
  dirs.push(root);
  const created = await dispatchWorkspaceTool(
    "taxharness_hub_manage",
    { action: "create_return", householdLabel: "Household", taxYear: 2025, label: "2025", input: BASE_INPUT },
    { root },
  );
  expect(created.isError).not.toBe(true);
  const id = z.looseObject({ entry: z.looseObject({ workspaceId: z.string() }) }).parse(JSON.parse(created.content[0]?.text ?? "{}"))
    .entry.workspaceId;
  const ref = resolveWorkspaceRef(id, root);
  if (!ref.ok) throw new Error(ref.error);
  return { root, id, sidecarPath: join(ref.value.dir, SIDECAR_FILE) };
}

async function callLeakingRoutes(root: string, id: string) {
  const run = async (name: string, args: Record<string, unknown>) => (await dispatchWorkspaceTool(name, args, { root })).isError === true;
  const http = await app.request(
    `/api/hub/workspaces/${id}/workpaper`,
    {
      method: "POST",
      headers: { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" },
      body: JSON.stringify({ mode: "full" }),
    },
    { TAXHARNESS_HUB_ROOT: root },
  );
  return {
    workpaper: await run("taxharness_workspace_export_workpaper", { workspace: id, mode: "full", outputPath: join(root, "wp.zip") }),
    httpWorkpaper: http.status !== 200,
    openRollForward: await run("taxharness_workspace_open", { workspace: "next-open", rollForwardFrom: id }),
    toolRollForward: await run("taxharness_roll_forward", { workspace: "Next tool", rollForwardFrom: id }),
    hubRollForward: await run("taxharness_hub_manage", { action: "roll_forward", workspace: id }),
    hubAmendment: await run("taxharness_hub_manage", { action: "create_amendment", workspace: id }),
  };
}

describe("corrupt sidecar blocks workpaper export and derived returns", () => {
  it("allows every route without a sidecar and refuses each one without writing when it is corrupt", async () => {
    const clean = await setupHubReturn();
    const allowed = await callLeakingRoutes(clean.root, clean.id);
    expect(Object.entries(allowed).filter(([, failed]) => failed)).toEqual([]);

    for (const payload of CORRUPT_PAYLOADS) {
      const bad = await setupHubReturn();
      writeFileSync(bad.sidecarPath, payload, { mode: 0o600 });
      const refused = await callLeakingRoutes(bad.root, bad.id);
      expect(
        Object.entries(refused).filter(([, failed]) => !failed),
        payload,
      ).toEqual([]);
      expect(existsSync(join(bad.root, "wp.zip"))).toBe(false);
      expect(existsSync(join(bad.root, "next-open"))).toBe(false);
      expect(listHub(bad.root, { includeArchived: true }).households.flatMap((h) => h.returns)).toHaveLength(1);
    }
  });
});
