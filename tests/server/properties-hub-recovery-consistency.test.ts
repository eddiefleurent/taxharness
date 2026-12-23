import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseSnapshot, serializeSnapshot } from "../../src/workspace/return-snapshot.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const app = createApp();
const base = "/api/hub/workspaces";
const options = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "cents" } as const;
const entry = z.object({ entry: z.object({ workspaceId: z.string() }) });
const state = z.object({
  head: z.number(),
  input: TaxReturnInputSchema,
  checkoffs: z.record(z.string(), z.record(z.string(), z.string())),
});

async function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "hub-recovery-")));
  roots.push(dir);
  const root = join(dir, "workspaces");
  const request = (path: string, method = "GET", body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { TAXHARNESS_HUB_ROOT: root },
    );
  const input = {
    ...options,
    priorShortTermLossCarryforwardCents: 900000,
    w2s: [{ id: "w1", owner: "primary", employer: "Example", box1WagesCents: 7000000, box2FedWithheldCents: 0 }],
  };
  const created = await request(base, "POST", { householdLabel: "Example", label: "Home", taxYear: 2025, input });
  const workspace = entry.parse(await created.json()).entry.workspaceId;
  const path = `${base}/${workspace}`;
  const read = async () => state.parse(await (await request(path)).json());
  const check = (set: Record<string, string>) => request(path, "PATCH", { checkoffs: { provider: "paper", set, remove: [] } });
  return { root, request, workspace, path, read, check };
}

async function snapshot(input: ReturnType<typeof TaxReturnInputSchema.parse>) {
  const saved = await serializeSnapshot({ options, taxInput: input, confirmations: {}, importWarnings: [] }, new Date(0));
  if (!saved.ok) throw new Error(saved.error);
  return saved.value;
}

it("reconciles stale UI writes with MCP edits, then restores the original signed snapshot on undo", async () => {
  await fc.assert(
    fc.asyncProperty(fc.integer({ min: 8000000, max: 9000000 }), async (wages) => {
      const { root, request, workspace, path, read, check } = await fixture();
      const original = await read();
      const raw = await snapshot(original.input);
      expect(await parseSnapshot(raw)).toMatchObject({ ok: true });
      expect(await parseSnapshot(raw.replace("7000000", "7000001"))).toMatchObject({ ok: false });
      const operations = [{ op: "update", collection: "w2s", id: "w1", changes: { box1WagesCents: wages } }];
      const [patch, checked] = await Promise.all([
        dispatchWorkspaceTool("taxharness_workspace_patch", { workspace, operations }, { root }),
        check({ a: "v" }),
      ]);
      expect(patch.isError).toBeUndefined();
      expect(checked.status).toBe(200);
      const stale = await request(path, "PATCH", { input: { expectedHead: original.head, value: original.input } });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ latest: { head: 2 } });
      const latest = await read();
      expect(latest).toMatchObject({ head: 2, input: { w2s: [{ box1WagesCents: wages }] }, checkoffs: { paper: { a: "v" } } });
      const undo = await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace }, { root });
      expect(undo.isError).toBeUndefined();
      const restored = await read();
      expect(restored.head).toBe(original.head);
      expect(await snapshot(restored.input)).toBe(raw);
      expect(restored.checkoffs).toEqual(latest.checkoffs);
    }),
    { numRuns: 4 },
  );
});

it("emits scoped checkoff SSE and preserves all distinct rows when replacing one at capacity", async () => {
  const { request, path, read, check, workspace } = await fixture();
  const stream = await request(`${path}/events`);
  const reader = stream.body?.getReader();
  if (!reader) throw new Error("Missing stream");
  try {
    const rows = Object.fromEntries(Array.from({ length: 2000 }, (_, i) => [String(i), "a"]));
    expect((await check(rows)).status).toBe(200);
    const decoder = new TextDecoder();
    let frames = "";
    while (!frames.includes("checkoffs_changed")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Stream closed");
      frames += decoder.decode(chunk.value);
    }
    expect(frames).toContain(JSON.stringify({ type: "checkoffs_changed", workspaceId: workspace }));
    expect((await check({ "1999": "b" })).status).toBe(200);
    const latest = await read();
    expect(latest.head).toBe(1);
    expect(latest.checkoffs.paper).toEqual({ ...rows, "1999": "b" });
  } finally {
    await reader.cancel();
  }
});

it("reopens a rolled child with fresh checkoffs and unreviewed balances linked to its parent", async () => {
  const { request, path, workspace, check, read } = await fixture();
  await check({ row: "old" });
  const rolled = await request(`${path}/roll-forward`, "POST", {});
  expect(rolled.status).toBe(201);
  const child = entry.parse(await rolled.json()).entry.workspaceId;
  for (let i = 0; i < 2; i++) {
    const opened = await (await request(`${base}/${child}`)).json();
    expect(opened).toMatchObject({
      entry: { rolledForwardFrom: workspace },
      lineage: { kind: "rolled_forward", stale: false, parentId: workspace },
      input: { taxYear: 2026, priorShortTermLossCarryforwardCents: 600000, carryoverLedger: { sourceYear: 2025 } },
    });
    const { input, checkoffs } = state.parse(opened);
    expect(checkoffs).toEqual({});
    expect(calculateReturn(input).warnings).toContainEqual(expect.objectContaining({ code: "CARRYOVER_REVIEW" }));
  }
  expect((await read()).checkoffs).toEqual({ paper: { row: "old" } });
});
