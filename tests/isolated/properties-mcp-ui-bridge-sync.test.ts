import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, lstatSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { hostname } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startUiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import {
  BRIDGE_CLASH_NOTICE,
  BRIDGE_HELD_NOTICE,
  type BridgeClient,
  createBridgeClient,
  MAX_KEEPALIVE_BODY_BYTES,
} from "../../src/ui/workbench/local-bridge.js";
import { storeErrorFlags, WorkspaceConflictError, withFileLockAsync } from "../../src/workspace/lock.js";
import { applyOperations } from "../../src/workspace/patch.js";
import { moveHead, readHead, resolveWorkspaceRef } from "../../src/workspace/store.js";
import { mergeInputs } from "../../src/workspace/three-way-merge.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";
import {
  applied,
  auth,
  BASE,
  bridgeFor,
  cleanupBridges,
  countEdits,
  headInput,
  raw,
  syncFor,
  wages,
  workspace,
} from "../helpers/mcp-ui-bridge.js";

afterEach(cleanupBridges);

const draft = (value: Record<string, unknown>) => value as unknown as TaxReturnInputDraft;
const agentPatch = (ws: { root: string; id: string }, id: string, cents: number) =>
  dispatchWorkspaceTool(
    "taxharness_workspace_patch",
    { workspace: ws.id, operations: [{ op: "update", collection: "w2s", id, changes: { box1WagesCents: cents } }] },
    { root: ws.root },
  );

describe("browser sync keeps the user's edits", () => {
  it("keeps typing that happens while a merged edit is in flight, and sends it next", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    const third = applied(BASE, [
      { op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } },
      { op: "add", collection: "form1099Ints", record: { id: "int-ui", payer: "Bank", box1InterestCents: 12_300 } },
    ]);
    let sync: ReturnType<typeof syncFor> | null = null;
    const typeDuringFlight = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: (base, input) => {
        sync?.noteLocal(draft(third), true);
        expect(sync?.needsUnloadWarning()).toBe(true);
        return client.edit(base, input);
      },
    });
    sync = syncFor(bridge, seen, errors, typeDuringFlight);
    await sync.poll();
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } }])));
    expect(seen).toHaveLength(2);
    expect(wages(seen.at(-1) as unknown as Record<string, unknown>)).toEqual([6_000_000, 3_500_000]);
    await sync.poll();
    const head = await headInput(ws);
    expect(wages(head)).toEqual([6_000_000, 3_500_000]);
    expect((head.form1099Ints as Array<{ id: string }>).map((record) => record.id)).toEqual(["int-ui"]);
    expect(errors).toEqual([]);
  });

  it("drops a push of typing that a merged edit already rebased, so the agent change survives", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const typed = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_600_000 } }]);
    let sync: ReturnType<typeof syncFor> | null = null;
    let typedAt = -1;
    const typeDuringFlight = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: (base, input) => {
        if (typedAt < 0 && sync) {
          typedAt = sync.generation();
          sync.noteLocal(draft(typed), true, typedAt);
        }
        return client.edit(base, input);
      },
    });
    sync = syncFor(bridge, [], [], typeDuringFlight);
    await sync.poll();
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } }])));
    await sync.pushLocal(draft(typed), typedAt);
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([6_000_000, 3_600_000]);
  });

  it("keeps typing in the same field during a push without calling it a clash", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const errors: string[] = [];
    const notices: Array<string | null> = [];
    const typed = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_120_000 } }]);
    let sync: ReturnType<typeof syncFor> | null = null;
    const keepTyping = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: (base, input) => {
        sync?.noteLocal(draft(typed), true);
        return client.edit(base, input);
      },
    });
    sync = syncFor(bridge, [], errors, keepTyping, notices);
    await sync.poll();
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_100_000 } }])));
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_120_000]);
    expect(notices.filter((notice) => notice !== null)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("warns and shows the merged version when typing during a push clashes with an agent change", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const notices: Array<string | null> = [];
    const typed = applied(BASE, [
      { op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 5_500_000 } },
      { op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } },
    ]);
    let sync: ReturnType<typeof syncFor> | null = null;
    const keepTyping = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: (base, input) => {
        sync?.noteLocal(draft(typed), true);
        return client.edit(base, input);
      },
    });
    sync = syncFor(bridge, seen, [], keepTyping, notices);
    await sync.poll();
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } }])));
    expect(notices.at(-1)).toBe(BRIDGE_CLASH_NOTICE);
    expect(wages(seen.at(-1) as unknown as Record<string, unknown>)).toEqual([6_000_000, 3_500_000]);
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([6_000_000, 3_500_000]);
  });

  it("shows the workspace after a clash even when an undo has just put it back on the edit's base revision", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const notices: Array<string | null> = [];
    const undoAfterClash = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: async (base, input) => {
        const edit = await client.edit(base, input);
        if (!edit.ok && edit.clash) await dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws.id }, { root: ws.root });
        return edit;
      },
    });
    const sync = syncFor(bridge, seen, [], undoAfterClash, notices);
    await sync.poll();
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 5_500_000 } }])));
    expect(notices.at(-1)).toBe(BRIDGE_CLASH_NOTICE);
    expect(seen).toHaveLength(2);
    expect(wages(seen.at(-1) as unknown as Record<string, unknown>)).toEqual(wages(await headInput(ws)));
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_000_000]);
  });

  it("re-sends quietly when the workspace moved under the edit without a real clash", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const errors: string[] = [];
    const notices: Array<string | null> = [];
    let raced = false;
    const raceOnce = (client: BridgeClient): BridgeClient => ({
      ...client,
      edit: async (base, input) => {
        if (raced) return client.edit(base, input);
        raced = true;
        return { ok: false, conflict: true, clash: false, busy: false, error: "Workspace changed concurrently; read status and retry." };
      },
    });
    const sync = syncFor(bridge, [], errors, raceOnce, notices);
    await sync.poll();
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_200_000 } }])));
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_200_000]);
    expect(errors).toEqual([]);
    expect(notices.filter((notice) => notice !== null)).toEqual([]);
  });

  it("shows a server-rejected edit once, stops re-sending it, and keeps showing agent changes", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    const edits = countEdits();
    const sync = syncFor(bridge, seen, errors, edits.wrap);
    await sync.poll();
    await sync.pushLocal(draft({ ...BASE, notAField: true }));
    expect(sync.needsUnloadWarning()).toBe(true);
    await sync.poll();
    await sync.poll();
    expect(edits.count()).toBe(1);
    expect(errors).toHaveLength(1);
    await agentPatch(ws, "w2-a", 6_100_000);
    await sync.poll();
    expect(wages(seen.at(-1) as unknown as Record<string, unknown>)).toEqual([6_100_000, 3_000_000]);
  });

  it("holds an edit that does not calculate yet and says when the workspace has a newer change", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const notices: Array<string | null> = [];
    const sync = syncFor(bridge, seen, [], undefined, notices);
    await sync.poll();
    sync.noteLocal(draft({ ...BASE, filingStatus: "" }), false);
    await sync.poll();
    expect(notices.filter((notice) => notice !== null)).toEqual([]);
    await agentPatch(ws, "w2-a", 6_200_000);
    await sync.poll();
    await sync.poll();
    expect(seen).toHaveLength(1);
    expect(notices.filter((notice) => notice !== null)).toEqual([BRIDGE_HELD_NOTICE]);
  });

  it("drops a push that was made for a version the sync has since replaced", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const edits = countEdits();
    const sync = syncFor(bridge, [], [], edits.wrap);
    const before = sync.generation();
    await sync.poll();
    await sync.pushLocal(draft(applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 1 } }])), before);
    expect(edits.count()).toBe(0);
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_000_000]);
  });

  it("treats a held lock as busy, not a conflict, and retries the edit later", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const errors: string[] = [];
    const sync = syncFor(bridge, [], errors);
    await sync.poll();
    const lock = join(ws.root, ws.id, ".lock");
    writeFileSync(lock, "someone-else");
    const busy = await agentPatch(ws, "w2-a", 1);
    expect(JSON.parse(busy.content[0]?.text ?? "{}")).toMatchObject({ busy: true, conflict: false });
    const edited = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_700_000 } }]);
    const response = await raw(bridge, {
      method: "POST",
      path: "/v1/workspace/edit",
      headers: { ...auth(bridge), "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, input: edited }),
    });
    expect(response.status).toBe(503);
    await sync.pushLocal(draft(edited));
    expect(errors).toEqual([]);
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_000_000]);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_700_000]);
  });

  it("breaks a lock left by a dead or earlier process on this machine but waits on live or foreign ones", async () => {
    const ws = await workspace();
    const lock = join(ws.root, ws.id, ".lock");
    const host = hostname().replace(/\s/g, "_").slice(0, 64) || "unknown-host";
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const started = Math.round(Date.now() / 1000 - process.uptime());
    writeFileSync(lock, `another-machine ${dead} 0 ${randomUUID()}`);
    expect(JSON.parse((await agentPatch(ws, "w2-a", 5_050_000)).content[0]?.text ?? "{}")).toMatchObject({ busy: true });
    writeFileSync(lock, `${host} ${dead} 0 ${randomUUID()}`);
    expect((await agentPatch(ws, "w2-a", 5_100_000)).isError).toBeUndefined();
    expect(existsSync(lock)).toBe(false);
    expect(existsSync(`${lock}.break`)).toBe(false);
    const heldBusy = await withFileLockAsync(lock, () => agentPatch(ws, "w2-a", 5_150_000));
    expect(JSON.parse(heldBusy.content[0]?.text ?? "{}")).toMatchObject({ busy: true });
    writeFileSync(lock, `${host} ${process.pid} ${started - 3600} ${randomUUID()}`);
    expect((await agentPatch(ws, "w2-a", 5_150_000)).isError).toBeUndefined();
    expect(existsSync(lock)).toBe(false);
    writeFileSync(lock, "x".repeat(200));
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect((await agentPatch(ws, "w2-a", 5_175_000)).isError).toBeUndefined();
    writeFileSync(lock, `${host} ${process.ppid} ${Math.round(Date.now() / 1000)} ${randomUUID()}`);
    const busy = await agentPatch(ws, "w2-a", 5_200_000);
    expect(JSON.parse(busy.content[0]?.text ?? "{}")).toMatchObject({ busy: true });
    expect(existsSync(lock)).toBe(true);
    expect(wages(await headInput(ws))).toEqual([5_175_000, 3_000_000]);
  });

  it("fails closed on a lock file that is a dangling symlink instead of reporting a busy workspace", async () => {
    const ws = await workspace();
    const lock = join(ws.root, ws.id, ".lock");
    symlinkSync(join(ws.root, "missing-target"), lock);
    const result = await agentPatch(ws, "w2-a", 5_100_000);
    expect(result.isError).toBe(true);
    expect(JSON.parse(result.content[0]?.text ?? "{}")).toMatchObject({ error: "Symlink rejected inside the workspace.", busy: false });
    expect(lstatSync(lock).isSymbolicLink()).toBe(true);
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_000_000]);
  });

  it("refuses a stale undo or redo when the redo history changed under the same head", async () => {
    const ws = await workspace();
    const undo = () => dispatchWorkspaceTool("taxharness_workspace_undo", { workspace: ws.id }, { root: ws.root });
    await agentPatch(ws, "w2-a", 5_100_000);
    await undo();
    const ref = resolveWorkspaceRef(ws.id, ws.root);
    if (!ref.ok) throw new Error(ref.error);
    const stale = readHead(ref.value);
    if (!stale.ok) throw new Error(stale.error);
    await agentPatch(ws, "w2-a", 5_200_000);
    await undo();
    expect(() => moveHead(ref.value, stale.value, { head: 2, redo: [] })).toThrow(WorkspaceConflictError);
    const after = readHead(ref.value);
    expect(after.ok && after.value).toEqual({ head: 1, redo: [3] });
  });

  it("drops a collection that cannot be empty when its last record is removed", () => {
    const partYear = { ...BASE, partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }] };
    expect(TaxReturnInputSchema.safeParse(partYear).success).toBe(true);
    const removed = applyOperations(partYear, [{ op: "remove", collection: "partYearStates", index: 0 }]);
    if (!removed.ok) throw new Error("remove failed");
    expect("partYearStates" in removed.input).toBe(false);
    expect(TaxReturnInputSchema.safeParse(removed.input).success).toBe(true);
    const cleared = applyOperations(BASE, [
      { op: "remove", collection: "w2s", id: "w2-a" },
      { op: "remove", collection: "w2s", id: "w2-b" },
    ]);
    expect(cleared.ok && cleared.input.w2s).toEqual([]);
    expect(applyOperations(BASE, [{ op: "update", collection: "w2s", index: 1, changes: { box1WagesCents: 1 } }]).ok).toBe(false);
  });

  it("merges two first records added to a collection the base did not have yet", () => {
    const w2 = (id: string) => ({ id, owner: "primary", employer: id, box1WagesCents: 1, box2FedWithheldCents: 0 });
    const merged = mergeInputs({ taxYear: 2025 }, { taxYear: 2025, w2s: [w2("a")] }, { taxYear: 2025, w2s: [w2("b")] });
    expect(merged.ok && (merged.input.w2s as Array<{ id: string }>).map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("refuses a set with no value instead of clearing the field", async () => {
    const ws = await workspace();
    const result = await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws.id, operations: [{ op: "set", field: "filingStatus" }] },
      { root: ws.root },
    );
    expect(result.isError).toBe(true);
    expect((await headInput(ws)).filingStatus).toBe("single");
  });

  it("rejects duplicate collection IDs on /v1/workspace/edit without writing a revision", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const duplicateInput = { ...BASE, w2s: [BASE.w2s[0], { ...BASE.w2s[1], id: "w2-a" }] };
    const response = await raw(bridge, {
      method: "POST",
      path: "/v1/workspace/edit",
      headers: { ...auth(bridge), "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, input: duplicateInput }),
    });
    expect(response.status).toBe(400);
    expect(response.body.issues).toEqual([{ path: "w2s.1.id", message: expect.stringContaining('Duplicate id "[redacted]"') }]);
    const ref = resolveWorkspaceRef(ws.id, ws.root);
    if (!ref.ok) throw new Error(ref.error);
    expect(readHead(ref.value)).toEqual({ ok: true, value: { head: 1, redo: [] } });
  });

  it("flushes valid pending edits with keepalive, skips oversized payloads, and warns when dirty edits cannot flush", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const keepaliveCalls: Array<{ baseRevision: number; input: TaxReturnInputDraft }> = [];
    const wrap = (client: BridgeClient): BridgeClient => ({
      ...client,
      editKeepalive: (baseRevision, input) => {
        keepaliveCalls.push({ baseRevision, input });
        return client.editKeepalive(baseRevision, input);
      },
    });
    const sync = syncFor(bridge, [], [], wrap);
    await sync.poll();
    expect(sync.needsUnloadWarning()).toBe(false);
    expect(sync.flushUnload()).toBe(false);

    sync.noteLocal(draft({ ...BASE, filingStatus: "" }), false);
    expect(sync.needsUnloadWarning()).toBe(true);
    expect(sync.flushUnload()).toBe(false);
    expect(keepaliveCalls).toHaveLength(0);

    const edited = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_450_000 } }]);
    sync.noteLocal(draft(edited), true);
    expect(sync.needsUnloadWarning()).toBe(false);
    expect(sync.flushUnload()).toBe(true);
    expect(sync.flushUnload()).toBe(true);
    expect(keepaliveCalls).toHaveLength(1);
    for (let tries = 0; tries < 20 && wages(await headInput(ws))[1] !== 3_450_000; tries += 1) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    expect(wages(await headInput(ws))).toEqual([5_000_000, 3_450_000]);

    const hugeEmployer = "X".repeat(MAX_KEEPALIVE_BODY_BYTES);
    const oversized = { ...BASE, w2s: [{ ...BASE.w2s[0], employer: hugeEmployer }, BASE.w2s[1]] };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const client = createBridgeClient({ url: bridge.url, token: bridge.token, workspace: bridge.workspace });
    expect(client.editKeepalive(1, draft(oversized))).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();

    sync.noteLocal(draft(oversized), true);
    expect(sync.needsUnloadWarning()).toBe(true);
    expect(sync.flushUnload()).toBe(false);
  });

  it("resets HTTP 500 failure count on recovery and disconnects after three consecutive 500 edit failures", async ({ skip }) => {
    skip(process.getuid?.() === 0, "root ignores the read-only folder this test relies on");
    const diskFull = storeErrorFlags(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    expect(diskFull).toEqual({ conflict: false, busy: false, storage: true });
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    let lost = 0;
    const edits = countEdits();
    const sync = syncFor(bridge, seen, errors, edits.wrap, [], () => {
      lost += 1;
    });
    await sync.poll();
    const edited = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_800_000 } }]);
    const revisionsDir = join(ws.root, ws.id, "revisions");
    chmodSync(revisionsDir, 0o500);
    try {
      const response = await raw(bridge, {
        method: "POST",
        path: "/v1/workspace/edit",
        headers: { ...auth(bridge), "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: 1, input: edited }),
      });
      expect(response.status).toBe(500);
      expect(response.body.storage).toBe(true);
      await sync.pushLocal(draft(edited));
      await sync.poll();
      expect(errors).toEqual([]);
      expect(lost).toBe(0);
      expect(seen).toHaveLength(1);
    } finally {
      chmodSync(revisionsDir, 0o700);
    }
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.poll();
    expect(wages(await headInput(ws))).toEqual([6_000_000, 3_800_000]);
    const second = applied(await headInput(ws), [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_850_000 } }]);
    chmodSync(revisionsDir, 0o500);
    try {
      await sync.pushLocal(draft(second));
      await sync.poll();
      expect(lost).toBe(0);
      await sync.poll();
      expect(lost).toBe(1);
      const editsAtDisconnect = edits.count();
      await sync.poll();
      expect(edits.count()).toBe(editsAtDisconnect);
      expect(lost).toBe(1);
      expect(errors).toEqual([]);
    } finally {
      chmodSync(revisionsDir, 0o700);
    }
  });

  it("disconnects immediately and once on HTTP 401 unauthorized edit responses without retrying or calling onError", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    let lost = 0;
    const wrongToken = `${bridge.token.slice(0, -1)}${bridge.token.endsWith("A") ? "B" : "A"}`;
    const unauth = createBridgeClient({ url: bridge.url, token: wrongToken, workspace: bridge.workspace });
    const edited = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_900_000 } }]);
    expect(await unauth.edit(1, draft(edited))).toMatchObject({
      ok: false,
      unauthorized: true,
      rejected: false,
      retryable: false,
      status: 401,
    });
    const edits = countEdits(unauth.edit);
    const sync = syncFor(bridge, seen, errors, edits.wrap, [], () => {
      lost += 1;
    });
    await sync.poll();
    await Promise.all([sync.pushLocal(draft(edited)), sync.poll()]);
    expect(lost).toBe(1);
    expect(edits.count()).toBe(1);
    expect(errors).toEqual([]);
    await agentPatch(ws, "w2-a", 6_100_000);
    await sync.poll();
    expect(seen).toHaveLength(1);
    expect(edits.count()).toBe(1);
    expect(lost).toBe(1);
  });

  it("preserves temporarily invalid in-progress typing during rebase and syncs once valid", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    const notices: Array<string | null> = [];
    const firstEdit = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } }]);
    let sync: ReturnType<typeof syncFor> | null = null;
    let typedDuringFlight = false;
    sync = syncFor(
      bridge,
      seen,
      errors,
      (client) => ({
        ...client,
        edit: (base, input) => {
          if (!typedDuringFlight) {
            typedDuringFlight = true;
            sync?.noteLocal(draft({ ...firstEdit, state: "" }), false);
          }
          return client.edit(base, input);
        },
      }),
      notices,
    );
    await sync.poll();
    await agentPatch(ws, "w2-a", 6_000_000);
    await sync.pushLocal(draft(firstEdit));
    expect(notices.filter((notice) => notice !== null)).toEqual([]);
    expect(errors).toEqual([]);
    const rebased = seen.at(-1);
    if (rebased === undefined) throw new Error("missing rebased draft");
    expect(wages(rebased)).toEqual([6_000_000, 3_500_000]);
    expect(rebased.state).toBe("");
    await sync.poll();
    expect((await headInput(ws)).state).toBe("NC");
    sync.noteLocal(draft({ ...rebased, state: "VA" }), true);
    await sync.poll();
    const finalHead = await headInput(ws);
    expect(wages(finalHead)).toEqual([6_000_000, 3_500_000]);
    expect(finalHead.state).toBe("VA");
  });
});

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolvePort) => {
    const req = httpRequest({ host: "127.0.0.1", port, path: "/v1/workspace" }, (res) => {
      res.resume();
      resolvePort(true);
    });
    req.on("error", () => resolvePort(false));
    req.end();
  });
}

describe("bridge lifetime", () => {
  it("refuses port 80, which a browser link cannot carry", async () => {
    const ws = await workspace();
    const started = await startUiBridge({ workspace: ws.id, root: ws.root, port: 80 });
    expect(started.ok).toBe(false);
  });

  it("closes the bridge and exits when the MCP client closes stdin", async () => {
    const ws = await workspace();
    const child = spawn("bun", [MCP_LOCAL_SERVER], {
      cwd: process.cwd(),
      env: { ...process.env, TAXHARNESS_WORKSPACE_DIR: ws.root },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exited = new Promise<number | null>((resolveExit) => child.on("exit", (code) => resolveExit(code)));
    let stdout = "";
    const answered = new Promise<Record<string, unknown>>((resolveLine) => {
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
        const line = stdout.split("\n").find((item) => item.trim().length > 0);
        if (line && stdout.includes("\n")) resolveLine(JSON.parse(line) as Record<string, unknown>);
      });
    });
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "taxharness_ui_bridge_start", arguments: { workspace: ws.id } } })}\n`,
    );
    const response = await answered;
    const text = ((response.result as { content: Array<{ text: string }> }).content[0]?.text ?? "{}") as string;
    const port = Number(new URL(JSON.parse(text).bridgeUrl as string).port);
    expect(await portOpen(port)).toBe(true);
    child.stdin.end();
    expect(await exited).toBe(0);
    expect(await portOpen(port)).toBe(false);
  }, 20_000);
});
