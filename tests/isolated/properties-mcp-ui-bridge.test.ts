import { request as httpRequest, Server } from "node:http";
import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchUiBridgeTool } from "../../src/mcp/bridge/tools.js";
import { configuredUiOrigins, normalizeUiOrigin, startUiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { BRIDGE_CLASH_NOTICE, createBridgeClient, parseBridgeFragment } from "../../src/ui/workbench/local-bridge.js";
import type { WorkspaceOperation } from "../../src/workspace/patch.js";
import { mergeInputs } from "../../src/workspace/three-way-merge.js";
import {
  applied,
  auth,
  BASE,
  bridgeFor,
  canonicalSorted,
  cleanupBridges,
  headInput,
  ORIGIN,
  raw,
  refund,
  syncFor,
  workspace,
} from "../helpers/mcp-ui-bridge.js";

afterEach(cleanupBridges);

describe("UI bridge security fails closed", () => {
  it("returns an error without closing a server that never started listening", async () => {
    const ws = await workspace();
    const captured: Error[] = [];
    const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server) {
      queueMicrotask(() => this.emit("error", new Error("bind refused")));
      return this;
    });
    const close = vi.spyOn(Server.prototype, "close").mockImplementation(function (this: Server) {
      return this;
    });
    try {
      expect(await startUiBridge({ workspace: ws.id, root: ws.root, onError: (error) => captured.push(error) })).toEqual({
        ok: false,
        error: "Could not bind the UI bridge on 127.0.0.1.",
      });
      expect(close).not.toHaveBeenCalled();
      expect(captured).toEqual([]);
    } finally {
      listen.mockRestore();
      close.mockRestore();
    }
  });

  it("routes post-listen server errors to an injected onError sink with zero stderr writes, and falls back to stderr when omitted", async () => {
    const ws = await workspace();
    const servers: Server[] = [];
    const realListen = Server.prototype.listen;
    const listenSpy = vi.spyOn(Server.prototype, "listen").mockImplementation(function (this: Server, ...args: unknown[]) {
      servers.push(this);
      return realListen.apply(this, args as Parameters<Server["listen"]>);
    });
    const stderrWrites: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderrWrites.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    });
    const startedBridges: Array<{ close(): Promise<void> }> = [];
    try {
      const captured: Error[] = [];
      const withSink = await startUiBridge({
        workspace: ws.id,
        root: ws.root,
        origins: configuredUiOrigins(""),
        onError: (error) => captured.push(error),
      });
      expect(withSink.ok).toBe(true);
      if (!withSink.ok) return;
      startedBridges.push(withSink.bridge);
      const firstServer = servers[0];
      expect(firstServer instanceof Server).toBe(true);
      const simulated = new Error("simulated post-listen socket error");
      firstServer?.emit("error", simulated);
      expect(captured).toEqual([simulated]);
      expect(stderrWrites).toEqual([]);

      const withoutSink = await startUiBridge({ workspace: ws.id, root: ws.root, origins: configuredUiOrigins("") });
      expect(withoutSink.ok).toBe(true);
      if (!withoutSink.ok) return;
      startedBridges.push(withoutSink.bridge);
      const secondServer = servers[1];
      expect(secondServer instanceof Server).toBe(true);
      secondServer?.emit("error", new Error("default fallback error"));
      expect(stderrWrites).toEqual(["TaxHarness UI bridge server error.\n"]);
    } finally {
      for (const bridge of startedBridges) await bridge.close();
      stderrSpy.mockRestore();
      listenSpy.mockRestore();
    }
  });

  it("refuses every bind address other than 127.0.0.1 and binds only loopback", async () => {
    const ws = await workspace();
    for (const host of ["0.0.0.0", "::", "localhost", "192.168.1.10", "::1"]) {
      const started = await startUiBridge({ workspace: ws.id, root: ws.root, host });
      expect(started.ok, host).toBe(false);
    }
    const bridge = await bridgeFor(ws);
    expect(bridge.url).toBe(`http://127.0.0.1:${bridge.port}`);
    expect(bridge.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("rejects missing, wrong and smuggled tokens", async () => {
    const bridge = await bridgeFor(await workspace());
    const other = `${bridge.token.slice(0, -1)}${bridge.token.endsWith("A") ? "B" : "A"}`;
    const attempts: Array<Record<string, string>> = [
      {},
      { Authorization: `Bearer ${other}` },
      { Authorization: bridge.token },
      { Authorization: `bearer ${bridge.token}` },
      { Authorization: `Basic ${bridge.token}` },
      { Cookie: `token=${bridge.token}` },
    ];
    for (const headers of attempts) {
      const response = await raw(bridge, { headers });
      expect(response.status, JSON.stringify(headers)).toBe(401);
      expect(response.body.input).toBeUndefined();
    }
    expect((await raw(bridge, { path: `/v1/workspace?token=${bridge.token}` })).status).toBe(401);
    expect((await raw(bridge, { headers: auth(bridge) })).status).toBe(200);
  });

  it("enforces an exact loopback Origin allowlist with no wildcard CORS", async () => {
    const bridge = await bridgeFor(await workspace());
    for (const origin of [
      "https://evil.example",
      "null",
      "http://127.0.0.1:9999",
      "http://localhost.evil.example:5173",
      "https://127.0.0.1:5173",
    ]) {
      const response = await raw(bridge, { headers: { ...auth(bridge), Origin: origin } });
      expect(response.status, origin).toBe(403);
      expect(response.headers["access-control-allow-origin"]).toBeUndefined();
      const preflight = await raw(bridge, { method: "OPTIONS", headers: { Origin: origin, "Access-Control-Request-Method": "POST" } });
      expect(preflight.status, origin).toBe(403);
    }
    const ok = await raw(bridge, { headers: { ...auth(bridge), Origin: ORIGIN } });
    expect(ok.status).toBe(200);
    expect(ok.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(ok.headers["cache-control"]).toBe("no-store");
    const preflight = await raw(bridge, { method: "OPTIONS", headers: { Origin: ORIGIN, "Access-Control-Request-Method": "POST" } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(ORIGIN);
    expect(preflight.headers["access-control-allow-credentials"]).toBeUndefined();
    expect((await raw(bridge, { method: "OPTIONS" })).status).toBe(403);
  });

  it("rejects DNS-rebinding Host headers, bad content types, unknown routes and workspace switching", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    for (const host of ["evil.example", `evil.example:${bridge.port}`, `127.0.0.1:${bridge.port + 1}`, "127.0.0.1"]) {
      expect((await raw(bridge, { headers: { ...auth(bridge), Host: host } })).status, host).toBe(403);
    }
    const patch = JSON.stringify({ workspace: "elsewhere", operations: [{ op: "set", field: "state", value: "VA" }] });
    expect(
      (
        await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/patch",
          headers: { ...auth(bridge), "Content-Type": "text/plain" },
          body: patch,
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await raw(bridge, {
          method: "POST",
          path: "/v1/workspace/patch",
          headers: { ...auth(bridge), "Content-Type": "application/json" },
          body: "{",
        })
      ).status,
    ).toBe(400);
    const sized = (bytes: number) => JSON.stringify({ operations: [{ op: "set", field: "state", value: "x".repeat(bytes) }] });
    const post = (body: string) =>
      raw(bridge, { method: "POST", path: "/v1/workspace/patch", headers: { ...auth(bridge), "Content-Type": "application/json" }, body });
    expect((await post(sized(9 * 1024 * 1024))).status).toBe(400);
    const oversized = await post(sized(34 * 1024 * 1024)).then(
      (res) => res.status,
      (err: NodeJS.ErrnoException) => err.code ?? "error",
    );
    expect([413, "ECONNRESET", "EPIPE"]).toContain(oversized);
    expect((await raw(bridge, { path: "/v1/other", headers: auth(bridge) })).status).toBe(404);
    expect((await raw(bridge, { method: "POST", path: "/v1/workspace", headers: auth(bridge) })).status).toBe(405);
    const ok = await raw(bridge, {
      method: "POST",
      path: "/v1/workspace/patch",
      headers: { ...auth(bridge), "Content-Type": "application/json" },
      body: patch,
    });
    expect(ok.status).toBe(200);
    expect(ok.body.redoRevisions).toEqual([]);
    expect(Array.isArray(ok.body.history)).toBe(true);
    expect(ok.body.recordIds).toMatchObject({ w2s: ["w2-a", "w2-b"] });
    expect(String(ok.body.recordIdHint)).toContain("not array index");
    expect((await headInput(ws)).state).toBe("VA");
  });

  it("answers an oversized body with 413 straight away instead of draining it until the timeout", async () => {
    const bridge = await bridgeFor(await workspace());
    const started = Date.now();
    const outcome = await new Promise<number | string>((resolveOutcome) => {
      const req = httpRequest(
        {
          host: "127.0.0.1",
          port: bridge.port,
          method: "POST",
          path: "/v1/workspace/patch",
          headers: { Host: `127.0.0.1:${bridge.port}`, ...auth(bridge), "Content-Type": "application/json" },
        },
        (res) => {
          res.resume();
          resolveOutcome(res.statusCode ?? 0);
        },
      );
      req.on("error", (err: NodeJS.ErrnoException) => resolveOutcome(err.code ?? "error"));
      req.write(Buffer.alloc(40 * 1024 * 1024, 0x20));
    });
    expect([413, "ECONNRESET", "EPIPE"]).toContain(outcome);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 20_000);

  it("keeps the local folder path out of what the browser reads", async () => {
    const bridge = await bridgeFor(await workspace());
    const read = await raw(bridge, { headers: auth(bridge) });
    expect(read.status).toBe(200);
    expect(read.body.workspace).toBe("live");
    expect(read.body.path).toBeUndefined();
    expect(JSON.stringify(read.body)).not.toContain(bridge.dir);
  });

  it("only accepts loopback http origins and launch fragments", () => {
    expect(normalizeUiOrigin("http://127.0.0.1:5173")).toBe("http://127.0.0.1:5173");
    for (const bad of [
      "https://localhost:5173",
      "http://example.com",
      "http://127.0.0.1:5173/app",
      "http://user@127.0.0.1:5173",
      "*",
      "null",
    ])
      expect(normalizeUiOrigin(bad), bad).toBeNull();
    expect(configuredUiOrigins("http://example.com, http://127.0.0.1:3000")).toEqual([
      "http://127.0.0.1:8787",
      "http://localhost:8787",
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:3000",
    ]);
    const encode = (value: unknown) => `#taxharness-bridge=${Buffer.from(JSON.stringify(value)).toString("base64url")}`;
    const token = "A".repeat(43);
    expect(parseBridgeFragment(encode({ url: "http://127.0.0.1:4000", token, workspace: "live" }))).toEqual({
      url: "http://127.0.0.1:4000",
      token,
      workspace: "live",
    });
    for (const url of ["https://127.0.0.1:4000", "http://evil.example:4000", "http://127.0.0.1:4000/x", "http://127.0.0.1"])
      expect(parseBridgeFragment(encode({ url, token, workspace: "live" })), url).toBeNull();
    expect(parseBridgeFragment(encode({ url: "http://127.0.0.1:4000", token: "short", workspace: "live" }))).toBeNull();
    expect(parseBridgeFragment("#taxharness-bridge=%%%")).toBeNull();
  });

  it("starts through the MCP tool with a launch link the UI accepts, and stops cleanly", async () => {
    const ws = await workspace();
    const start = await dispatchUiBridgeTool("taxharness_ui_bridge_start", { workspace: ws.id, uiOrigin: ORIGIN }, ws.root);
    const started = JSON.parse(start.content[0]?.text ?? "{}") as Record<string, string>;
    expect(start.isError).toBeUndefined();
    const config = parseBridgeFragment(new URL(started.uiUrl!).hash);
    expect(config?.url).toBe(started.bridgeUrl);
    expect(new URL(started.uiUrl!).origin).toBe(ORIGIN);
    const bad = await dispatchUiBridgeTool("taxharness_ui_bridge_start", { workspace: ws.id, uiOrigin: "https://evil.example" }, ws.root);
    expect(bad.isError).toBe(true);
    const read = await createBridgeClient(config!).read();
    expect(read.changed && read.revision).toBe(1);
    const stop = await dispatchUiBridgeTool("taxharness_ui_bridge_stop", {}, ws.root);
    expect(JSON.parse(stop.content[0]?.text ?? "{}").stopped).toBe(true);
    await expect(createBridgeClient(config!).read()).rejects.toThrow();
  });
});

const cents = fc.integer({ min: 0, max: 20_000_000 });
const mcpOps = fc
  .record({
    wages: cents,
    interest: fc.array(cents, { maxLength: 2 }),
    employer: fc.option(fc.constantFrom("Alpha Inc", "Alpha LLC"), { nil: undefined }),
  })
  .map(({ wages, interest, employer }): WorkspaceOperation[] => [
    {
      op: "update",
      collection: "w2s",
      id: "w2-a",
      changes: { box1WagesCents: wages, box2FedWithheldCents: Math.min(400_000, wages), ...(employer ? { employer } : {}) },
    },
    ...interest.map(
      (amount, i): WorkspaceOperation => ({
        op: "add",
        collection: "form1099Ints",
        record: { id: `mcp-int-${i}`, payer: `Bank ${i}`, box1InterestCents: amount },
      }),
    ),
  ]);
const uiOps = fc
  .record({ withheld: fc.integer({ min: 0, max: 299_999 }), dividends: fc.array(cents, { maxLength: 2 }), dropB: fc.boolean() })
  .map(({ withheld, dividends, dropB }): WorkspaceOperation[] => [
    dropB
      ? { op: "remove", collection: "w2s", id: "w2-b" }
      : { op: "update", collection: "w2s", id: "w2-b", changes: { box2FedWithheldCents: withheld } },
    ...dividends.map(
      (amount, i): WorkspaceOperation => ({
        op: "add",
        collection: "form1099Divs",
        record: { id: `ui-div-${i}`, payer: `Fund ${i}`, box1aOrdinaryDividendsCents: amount },
      }),
    ),
  ]);

describe("UI edits and MCP patches converge", () => {
  it("lands on the same return whichever side writes first, and the UI sees the merged result", async () => {
    await fc.assert(
      fc.asyncProperty(mcpOps, uiOps, async (mcp, ui) => {
        const uiEdited = applied(BASE, ui);
        const mcpFirst = await workspace();
        const bridgeA = await bridgeFor(mcpFirst);
        const seenA: TaxReturnInputDraft[] = [];
        const errorsA: string[] = [];
        const syncA = syncFor(bridgeA, seenA, errorsA);
        await syncA.poll();
        await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace: mcpFirst.id, operations: mcp }, { root: mcpFirst.root });
        await syncA.pushLocal(uiEdited as unknown as TaxReturnInputDraft);
        const resultA = await headInput(mcpFirst);

        const uiFirst = await workspace();
        const bridgeB = await bridgeFor(uiFirst);
        const errorsB: string[] = [];
        const syncB = syncFor(bridgeB, [], errorsB);
        await syncB.poll();
        await syncB.pushLocal(uiEdited as unknown as TaxReturnInputDraft);
        await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace: uiFirst.id, operations: mcp }, { root: uiFirst.root });
        await syncB.poll();
        const resultB = await headInput(uiFirst);

        const oracle = applied(applied(BASE, mcp), ui);
        expect(errorsA).toEqual([]);
        expect(errorsB).toEqual([]);
        expect(canonicalSorted(resultA)).toEqual(canonicalSorted(oracle));
        expect(canonicalSorted(resultB)).toEqual(canonicalSorted(oracle));
        expect(refund(resultA)).toBe(refund(resultB));
        expect(canonicalSorted(seenA.at(-1))).toEqual(canonicalSorted(resultA));
        expect(syncA.revision()).toBe(3);
        await bridgeA.close();
        await bridgeB.close();
      }),
      { numRuns: 15 },
    );
  });

  it("rejects clashing edits to the same field without changing the workspace, then shows the UI the latest", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const errors: string[] = [];
    const notices: Array<string | null> = [];
    const sync = syncFor(bridge, seen, errors, undefined, notices);
    await sync.poll();
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws.id, operations: [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 6_000_000 } }] },
      { root: ws.root },
    );
    const before = await headInput(ws);
    const clash = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 7_000_000 } }]);
    await sync.pushLocal(clash as unknown as TaxReturnInputDraft);
    expect(await headInput(ws)).toEqual(before);
    expect(errors).toEqual([]);
    expect(notices).toEqual([BRIDGE_CLASH_NOTICE]);
    expect(canonicalSorted(seen.at(-1))).toEqual(canonicalSorted(before));
    expect(sync.revision()).toBe(2);
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws.id, operations: [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_300_000 } }] },
      { root: ws.root },
    );
    await sync.poll();
    expect(notices).toEqual([BRIDGE_CLASH_NOTICE, null]);
  });

  it("keeps an unsent browser edit when an agent patch lands first, and holds remote changes while the edit is invalid", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const sync = syncFor(bridge, seen, []);
    await sync.poll();
    const typed = applied(BASE, [{ op: "update", collection: "w2s", id: "w2-b", changes: { box1WagesCents: 3_500_000 } }]);
    sync.noteLocal({ ...typed, state: 12 } as unknown as TaxReturnInputDraft, false);
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws.id, operations: [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 6_000_000 } }] },
      { root: ws.root },
    );
    await sync.poll();
    expect(seen).toHaveLength(1);
    sync.noteLocal(typed as unknown as TaxReturnInputDraft, true);
    await sync.poll();
    const merged = await headInput(ws);
    const w2s = merged.w2s as Array<{ id: string; box1WagesCents: number }>;
    expect(w2s.map((w2) => w2.box1WagesCents)).toEqual([6_000_000, 3_500_000]);
    expect(canonicalSorted(seen.at(-1))).toEqual(canonicalSorted(merged));
  });

  it("does not create a revision when the UI pushes back what it was sent", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const seen: TaxReturnInputDraft[] = [];
    const sync = syncFor(bridge, seen, []);
    await sync.poll();
    await sync.pushLocal(seen[0]!);
    const response = await raw(bridge, {
      method: "POST",
      path: "/v1/workspace/edit",
      headers: { ...auth(bridge), "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 1, input: seen[0] }),
    });
    expect(response.status).toBe(200);
    expect(response.body.revision).toBe(1);
    expect(response.body.applied).toBe(0);
  });

  it("merges disjoint additions under missing optional objects and still reports leaf conflicts", () => {
    const merged = mergeInputs(
      { taxYear: 2025 },
      {
        taxYear: 2025,
        scheduleA: { mortgageInterestCents: 1_200_000 },
        federalDependentCredits: { qualifyingChildrenUnder17: 2 },
        hsa: { coverageType: "self_only" },
      },
      {
        taxYear: 2025,
        scheduleA: { charitableCashCents: 500_000 },
        federalDependentCredits: { otherDependents: 1 },
        hsa: { employerContributionsCents: 100_000 },
      },
    );
    expect(merged).toEqual({
      ok: true,
      input: {
        taxYear: 2025,
        scheduleA: { mortgageInterestCents: 1_200_000, charitableCashCents: 500_000 },
        federalDependentCredits: { qualifyingChildrenUnder17: 2, otherDependents: 1 },
        hsa: { coverageType: "self_only", employerContributionsCents: 100_000 },
      },
    });
    expect(
      mergeInputs(
        { taxYear: 2025 },
        { taxYear: 2025, scheduleA: { mortgageInterestCents: 1_200_000 } },
        { taxYear: 2025, scheduleA: { mortgageInterestCents: 900_000 } },
      ),
    ).toEqual({ ok: false, conflicts: ["scheduleA.mortgageInterestCents"] });
  });

  it("drops prototype keys when merging optional objects instead of mutating prototypes", () => {
    const ours: Record<string, unknown> = JSON.parse(
      '{"taxYear":2025,"hsa":{"__proto__":{"polluted":true},"constructor":{"polluted":true},"coverageType":"self_only"}}',
    );
    const theirs: Record<string, unknown> = JSON.parse('{"taxYear":2025,"hsa":{"employerContributionsCents":100000}}');
    const merged = mergeInputs({ taxYear: 2025 }, ours, theirs);
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    expect(Object.getPrototypeOf(merged.input)).toBe(Object.prototype);
    expect(Object.hasOwn(merged.input, "__proto__")).toBe(false);
    const hsa = merged.input.hsa;
    if (typeof hsa !== "object" || hsa === null || Array.isArray(hsa)) throw new Error("missing hsa");
    expect(Object.getPrototypeOf(hsa)).toBe(Object.prototype);
    expect(Object.hasOwn(hsa, "__proto__")).toBe(false);
    expect(Object.hasOwn(hsa, "constructor")).toBe(false);
    expect(hsa).toEqual({ coverageType: "self_only", employerContributionsCents: 100_000 });
    expect(Object.hasOwn(Object.prototype, "polluted")).toBe(false);
  });
});
