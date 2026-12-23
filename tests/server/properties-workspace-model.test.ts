import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { handleMcpMessage } from "../../src/mcp/core/server.js";
import { dispatchLocalReasoningTool } from "../../src/mcp/reasoning/reasoning.js";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { FINALIZING_LEASE_MS, readBatch, STAGED_BATCHES_DIR, writeBatchAtomic } from "../../src/mcp/submit/batch-store.js";
import { dispatchWorkspaceTool, resolveLocalToolArgs } from "../../src/mcp/workspace/tools.js";
import { LOCAL_COMPLEXITY_LIMITS } from "../../src/workspace/local-limits.js";
import { auth, BASE, bridgeFor, cleanupBridges, raw, workspace } from "../helpers/mcp-ui-bridge.js";
import {
  type Action,
  examples,
  explore,
  exploreProtocol,
  faults,
  head,
  initial,
  initialProtocol,
  isUnreadConfirmed,
  move,
  moveProtocol,
  type ProtocolAction,
  protocolExamples,
  protocolFaults,
  protocolHead,
} from "../helpers/workspace-model.js";

const protocolDirs: string[] = [];
afterEach(async () => {
  await cleanupBridges();
  for (const dir of protocolDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("checks all reachable serialized editor states through depth seven", () => {
  expect(explore(7)).toEqual({ states: 454, transitions: 1872, failure: null });
});

async function replay(trace: Action[]) {
  const ws = await workspace();
  const tool = async (op: string, args: Record<string, unknown> = {}) => {
    const result = await dispatchWorkspaceTool(`taxharness_workspace_${op}`, { workspace: ws.id, ...args }, { root: ws.root });
    return { error: result.isError === true, body: JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown> };
  };
  let bridge: Awaited<ReturnType<typeof bridgeFor>> | null = await bridgeFor(ws);
  const readBridge = async () => {
    if (!bridge) throw new Error("bridge offline");
    const result = await raw(bridge, { headers: auth(bridge) });
    expect(result.status).toBe(200);
    return result.body;
  };
  let s = initial;
  const wage = (revision: number) => BASE.w2s[0]!.box1WagesCents + revision - 1;
  expect((await readBridge()).revision).toBe(head(s));
  expect((await tool("status")).body.revision).toBe(head(s));
  for (const action of trace) {
    const t = move(s, action);
    if (action === "writeA" || action === "writeB") {
      const expectedRevision = action === "writeA" ? s.a : s.b;
      if (expectedRevision === null) throw new Error("no disconnected writes in replay");
      const operations = [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: wage(s.allocated + 1) } }];
      const args = { expectedRevision, operations };
      const conflict = expectedRevision !== head(s);
      if (action === "writeA") {
        const result = await tool("patch", args);
        expect(result.error).toBe(conflict);
        if (conflict) expect(result.body.conflict).toBe(true);
        expect(result.body.revision).toBe(head(t));
      } else {
        if (!bridge) throw new Error("bridge offline");
        const response = await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/patch",
          headers: { ...auth(bridge), "Content-Type": "application/json" },
          body: JSON.stringify(args),
        });
        expect(response.status).toBe(conflict ? 409 : 200);
        if (conflict) expect(response.body.conflict).toBe(true);
        expect(response.body.revision).toBe(head(t));
      }
    } else if (action === "undo" || action === "redo") {
      const result = await tool(action);
      expect(result.error).toBe(t.cursor === s.cursor);
      expect(result.body.revision).toBe(head(t));
    } else if (action === "stop") {
      await bridge?.close();
      bridge = null;
    } else if (action === "connect" && !bridge) {
      bridge = await bridgeFor(ws);
      expect((await readBridge()).revision).toBe(t.b);
    } else if (action === "readB" && bridge) {
      expect((await readBridge()).revision).toBe(t.b);
    }
    const status = await tool("status", { includeInput: true });
    if (action === "readA") expect(status.body.revision).toBe(t.a);
    expect(status.error).toBe(false);
    expect(status.body).toMatchObject({
      revision: head(t),
      canUndo: t.cursor > 0,
      canRedo: t.cursor < t.timeline.length - 1,
      redoRevisions: t.timeline.slice(t.cursor + 1),
      history: t.timeline
        .slice(0, t.cursor + 1)
        .reverse()
        .map((revision) => ({ revision })),
      input: { w2s: [{ id: "w2-a", box1WagesCents: wage(head(t)) }, BASE.w2s[1]] },
    });
    s = t;
  }
}

for (const [i, trace] of examples.entries()) {
  it(`replays paired editor schedule ${i}`, () => replay(trace));
}
for (const fault of faults) {
  it(`rejects model mutant ${fault} and replays its shortest schedule on real handlers`, async () => {
    const { failure } = explore(7, fault);
    if (!failure) throw new Error(`mutant survived: ${fault}`);
    await replay(failure.trace);
  });
}

it("rejects a stale stdio patch and retries only after refresh", () => replay(["writeB", "writeA", "readA", "writeA"]));

it("checks all reachable sidecar and staged-batch protocol states through depth five", () => {
  const explored = exploreProtocol(5);
  expect(explored.failure).toBeNull();
  expect(explored.states).toBeGreaterThan(50);
  expect(explored.transitions).toBeGreaterThan(200);
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("Expected JSON object");
  return parsed;
}

async function replayProtocol(trace: ProtocolAction[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-proto-model-")));
  protocolDirs.push(root);
  const wsId = "proto-ws";
  let nowMs = 1_700_000_000_000;
  const staged = createStagedSubmit({ root, now: () => nowMs });
  const tool = async (op: string, args: Record<string, unknown> = {}) => {
    const result = await dispatchWorkspaceTool(`taxharness_workspace_${op}`, { workspace: wsId, ...args }, { root });
    return { error: result.isError === true, body: parseJsonObject(result.content[0]?.text ?? "{}") };
  };
  const callMcp = async (name: string) => {
    if (name === "taxharness_check_gaps") {
      const res = await dispatchLocalReasoningTool(name, { workspace: wsId }, root);
      return { error: res.isError === true, body: parseJsonObject(res.content[0]?.text ?? "{}") };
    }
    const resolved = await resolveLocalToolArgs(name, { workspace: wsId }, root);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error(resolved.error);
    const rawResp: unknown = handleMcpMessage(
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: resolved.args } }),
      { complexityLimits: LOCAL_COMPLEXITY_LIMITS, localStdio: true },
    );
    if (!isRecord(rawResp) || !isRecord(rawResp.result) || !Array.isArray(rawResp.result.content)) {
      throw new Error(`Missing result for ${name}`);
    }
    const first = rawResp.result.content[0];
    const text = isRecord(first) && typeof first.text === "string" ? first.text : "{}";
    return { error: rawResp.result.isError === true, body: parseJsonObject(text) };
  };
  const openRes = await tool("open", {
    input: {
      ...BASE,
      state: "TX",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: BASE.w2s.map((w2, index) => (index === 0 ? { ...w2, box2FedWithheldCents: 1_200_000 } : w2)),
      unreadPages: [{ document: 1, page: 1, reason: "unverified_read" }],
    },
  });
  expect(openRes.error).toBe(false);

  let s = initialProtocol;
  let token: string | null = null;
  let lotCounter = 0;

  const baseW2Wages = BASE.w2s[0]?.box1WagesCents ?? 0;

  for (const action of trace) {
    const t = moveProtocol(s, action);
    if (action === "patch") {
      const res = await tool("patch", {
        expectedRevision: protocolHead(s),
        operations: [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: baseW2Wages + s.allocated } }],
      });
      expect(res.error).toBe(false);
      expect(res.body.revision).toBe(protocolHead(t));
    } else if (action === "confirm") {
      const stale = s.observed !== protocolHead(s);
      const alreadyConfirmed = isUnreadConfirmed(s);
      const res = await tool("confirm", { expectedRevision: s.observed, resolveUnreadPageIndices: [0] });
      expect(res.error).toBe(stale || alreadyConfirmed);
      if (stale) expect(res.body.conflict).toBe(true);
      if (!stale && !alreadyConfirmed) expect(res.body.revision).toBe(protocolHead(t));
    } else if (action === "undo" || action === "redo") {
      const res = await tool(action);
      expect(res.error).toBe(t.cursor === s.cursor);
      expect(res.body.revision).toBe(protocolHead(t));
    } else if (action === "batchStart" && s.batchState === "none") {
      lotCounter += 1;
      const docId = `taxharness-pdf-v1:1:${createHash("sha256").update(`proto-doc-${lotCounter}`).digest("hex")}`;
      const started = await staged.dispatch({ action: "start", documentId: docId, workspace: wsId, expectedRevision: s.observed });
      expect(started.isError).toBeFalsy();
      token = String(parseJsonObject(started.content[0]?.text ?? "{}").token);
      const appended = await staged.dispatch({
        action: "append",
        token,
        documents: [
          {
            documentId: docId,
            pageNumber: 1,
            taxYear: 2025,
            capitalLots: [
              {
                source: "1099-b",
                payerOrEmployerName: "Synthetic Broker",
                term: "short",
                covered: false,
                form8949Box: "B",
                description: `Lot ${lotCounter}`,
                proceeds: `${100 + lotCounter}.00`,
                basis: "50.00",
              },
            ],
          },
        ],
      });
      expect(appended.isError).toBeFalsy();
    } else if (action === "batchFinalizeStart" && token !== null) {
      if (s.batchState === "open") {
        const dir = join(root, STAGED_BATCHES_DIR);
        const batch = readBatch(dir, token);
        expect(batch).not.toBeNull();
        if (batch) {
          batch.finalizing = { id: "replay-lease", expiresAt: nowMs + FINALIZING_LEASE_MS };
          writeBatchAtomic(dir, batch);
        }
      } else if (s.batchState === "finalizing") {
        const overlap = await staged.dispatch({ action: "finalize", token });
        expect(overlap.isError).toBe(true);
        const body = parseJsonObject(overlap.content[0]?.text ?? "{}");
        expect(body.busy).toBe(true);
      }
    } else if (action === "batchFinalizeComplete" && token !== null && s.batchState === "finalizing") {
      nowMs += FINALIZING_LEASE_MS + 1;
      const fin = await staged.dispatch({ action: "finalize", token });
      const body = parseJsonObject(fin.content[0]?.text ?? "{}");
      const stale = s.batchExpectedRev !== null && s.batchExpectedRev !== protocolHead(s);
      expect(Boolean(fin.isError)).toBe(stale);
      if (stale) {
        expect(body.conflict).toBe(true);
      } else {
        expect(body.workspace).toBe(wsId);
        expect(body.revision).toBe(protocolHead(t));
      }
    } else if (action === "batchDiscard" && token !== null) {
      const disc = await staged.dispatch({ action: "discard", token });
      const body = parseJsonObject(disc.content[0]?.text ?? "{}");
      if (s.batchState === "finalizing") {
        expect(disc.isError).toBe(true);
        expect(body.busy).toBe(true);
      } else {
        expect(disc.isError).toBeFalsy();
        token = null;
      }
    }

    const status = await tool("status");
    expect(status.error).toBe(false);
    expect(status.body.revision).toBe(protocolHead(t));
    const calc = await callMcp("taxharness_calculate");
    expect(calc.error).toBe(false);
    const gaps = await callMcp("taxharness_check_gaps");
    expect(gaps.error).toBe(false);
    const expectedReadiness = isUnreadConfirmed(t) ? "ready" : "draft";
    expect(status.body.filingReadiness).toBe(expectedReadiness);
    expect(calc.body.filingReadiness).toBe(expectedReadiness);
    const queue = Array.isArray(gaps.body.reviewQueue) ? gaps.body.reviewQueue.filter(isRecord) : [];
    expect(queue.some((item) => item.category === "unread_page")).toBe(!isUnreadConfirmed(t));
    s = t;
  }
}

for (const [i, trace] of protocolExamples.entries()) {
  it(`replays sidecar and staged-batch protocol schedule ${i}`, () => replayProtocol(trace));
}
for (const fault of protocolFaults) {
  it(`rejects protocol mutant ${fault} and replays its shortest schedule on real handlers`, async () => {
    const { failure } = exploreProtocol(5, fault);
    if (!failure) throw new Error(`protocol mutant survived: ${fault}`);
    await replayProtocol(failure.trace);
  });
}
