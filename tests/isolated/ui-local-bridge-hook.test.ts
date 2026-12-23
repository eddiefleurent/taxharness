import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeLaunchUrl } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { ReturnDocumentAction } from "../../src/ui/draft/return-state.js";
import { BRIDGE_LINK_STORAGE_KEY, forgetBridgeLink } from "../../src/ui/workbench/bridge-link-storage.js";
import { bridgeDraftPolicy, type LiveBridge, useLocalBridge } from "../../src/ui/workbench/use-local-bridge.js";
import { bridgeFor, cleanupBridges, headInput, ORIGIN, workspace } from "../helpers/mcp-ui-bridge.js";

const opened: Array<{ root: Root; win: Window }> = [];

afterEach(async () => {
  for (const { root, win } of opened.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await cleanupBridges();
});

interface Probe {
  live: LiveBridge | null;
  seen: TaxReturnInputDraft[];
  editLocally?: (input: TaxReturnInputDraft) => void;
  editValid?: (input: TaxReturnInputDraft) => void;
  current?: TaxReturnInputDraft | null;
  errors?: Array<string | null>;
}

const POLL_MS = 20;
const PUSH_DEBOUNCE_MS = 5;

function ProbeView({ probe }: { probe: Probe }) {
  const [taxInput, setTaxInput] = useState<TaxReturnInputDraft | null>(null);
  const [hasResult, setHasResult] = useState(true);
  probe.current = taxInput;
  probe.editLocally = (next) => {
    setHasResult(false);
    setTaxInput(next);
  };
  probe.editValid = (next) => {
    setHasResult(true);
    setTaxInput(next);
  };
  probe.live = useLocalBridge({
    pollMs: POLL_MS,
    pushDebounceMs: PUSH_DEBOUNCE_MS,
    taxInput,
    hasResult: taxInput !== null && hasResult,
    dispatchDoc: (action: ReturnDocumentAction) => {
      if (action.type === "replace") {
        setHasResult(true);
        setTaxInput(action.taxInput);
      }
    },
    applyCalculation: (next) => {
      probe.seen.push(next);
      setTaxInput(next);
    },
    calculateIntoDoc: (next) => probe.seen.push(next),
    setError: (message) => probe.errors?.push(message),
  });
  return null;
}

async function openAt(url: string, probe: Probe): Promise<Window> {
  const win = new Window({ url });
  for (const [key, value] of Object.entries({ window: win, document: win.document, IS_REACT_ACT_ENVIRONMENT: true }))
    vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  opened.push({ root, win });
  await act(async () => root.render(createElement(ProbeView, { probe })));
  return win;
}

async function remount(win: Window, probe: Probe): Promise<void> {
  const { createRoot } = await import("react-dom/client");
  const previous = opened.pop();
  if (previous) await act(async () => previous.root.unmount());
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  opened.push({ root, win });
  await act(async () => root.render(createElement(ProbeView, { probe })));
}

async function settle(ms: number): Promise<void> {
  await act(async () => new Promise((resolveWait) => setTimeout(resolveWait, ms)));
}

describe("live bridge hook", () => {
  it("accepts a bridge link on every loopback spelling of the page and ignores it elsewhere", async () => {
    const bridge = await bridgeFor(await workspace());
    for (const [page, linked] of [
      ["http://127.0.0.1:5173", true],
      ["http://localhost:5173", true],
      ["http://[::1]:5173", true],
      ["http://example.test:5173", false],
    ] as const) {
      const probe: Probe = { live: null, seen: [] };
      const win = await openAt(bridgeLaunchUrl(bridge, page), probe);
      expect(win.location.hash === "", page).toBe(linked);
      expect(probe.live !== null, page).toBe(linked);
      const current = opened.pop();
      if (current) await act(async () => current.root.unmount());
      await win.happyDOM.close();
      forgetBridgeLink();
    }
  });

  it("strips the token from the address, shows the link status, and stops syncing once the page replaces the return", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    expect(win.location.hash).toBe("");
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    expect(probe.seen).toHaveLength(1);
    expect(probe.live?.notice).toMatchObject({ tone: "info", text: expect.stringContaining("Live-linked") });
    expect(probe.live?.holdsWorkspaceReturn).toBe(true);
    await act(async () => probe.live?.unlink());
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: ws.id, operations: [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 6_000_000 } }] },
      { root: ws.root },
    );
    await settle(250);
    expect(probe.seen).toHaveLength(1);
    expect(probe.live?.notice.text).toContain("is off");
    expect(probe.live?.holdsWorkspaceReturn).toBe(false);
  });

  it("keeps the link through a reload of the same tab, and clears it when the account session ends", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    const reloaded: Probe = { live: null, seen: [] };
    await remount(win, reloaded);
    for (let tries = 0; tries < 30 && reloaded.seen.length === 0; tries += 1) await settle(100);
    expect(win.location.hash).toBe("");
    expect(reloaded.seen).toHaveLength(1);
    expect(reloaded.live?.notice.text).toContain("Live-linked");
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).not.toBeNull();
    forgetBridgeLink();
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).toBeNull();
    const after: Probe = { live: null, seen: [] };
    await remount(win, after);
    expect(after.live).toBeNull();
  });

  it("stops polling and says the link ended once the bridge goes away, without piling up errors", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [], errors: [] };
    await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    expect(probe.seen).toHaveLength(1);
    await bridge.close();
    for (let tries = 0; tries < 60 && !probe.live?.notice.text.includes("ended"); tries += 1) await settle(100);
    expect(probe.live?.notice).toMatchObject({ tone: "warning", text: expect.stringContaining("no longer saved") });
    expect(probe.live?.holdsWorkspaceReturn).toBe(true);
    expect(bridgeDraftPolicy(probe.live, { canAutoRestore: true })).toEqual({
      persist: false,
      canAutoRestore: false,
      discardOnRevoke: false,
    });
    await act(async () => probe.live?.unlink());
    expect(probe.live?.holdsWorkspaceReturn).toBe(false);
    expect(probe.errors?.filter((message) => message !== null)).toEqual([]);
  }, 15_000);

  it("keeps an unsynced edit when relinking is declined and opens the workspace when accepted", async () => {
    const ws = await workspace();
    const first = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [] };
    const win = await openAt(bridgeLaunchUrl(first, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    const originalLink = win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY);
    expect(probe.live?.holdsWorkspaceReturn).toBe(true);
    expect(probe.current?.filingStatus).toBe("single");
    await act(async () => {
      if (probe.current) probe.editLocally?.({ ...probe.current, filingStatus: "hoh" });
    });
    const confirm = vi.fn(() => false);
    Object.defineProperty(win, "confirm", { value: confirm });
    const nextWs = await workspace();
    await dispatchWorkspaceTool(
      "taxharness_workspace_patch",
      { workspace: nextWs.id, operations: [{ op: "update", collection: "w2s", id: "w2-a", changes: { box1WagesCents: 6_200_000 } }] },
      { root: nextWs.root },
    );
    const second = await bridgeFor(nextWs);
    const newHash = new URL(bridgeLaunchUrl(second, ORIGIN)).hash;
    await act(async () => {
      win.location.hash = newHash;
    });
    for (let tries = 0; tries < 30 && confirm.mock.calls.length === 0; tries += 1) await settle(100);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(win.location.hash).toBe("");
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).toBe(originalLink);
    expect(probe.seen).toHaveLength(1);
    expect(probe.current?.filingStatus).toBe("hoh");
    confirm.mockReturnValue(true);
    await act(async () => {
      win.location.hash = newHash;
    });
    for (let tries = 0; tries < 30 && probe.seen.length < 2; tries += 1) await settle(100);
    expect(win.location.hash).toBe("");
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).toBe(newHash);
    expect(probe.seen).toHaveLength(2);
    expect((probe.seen[1] as unknown as { w2s: Array<{ box1WagesCents: number }> }).w2s[0]?.box1WagesCents).toBe(6_200_000);
    expect(probe.live).toMatchObject({
      holdsWorkspaceReturn: true,
      notice: { tone: "info", text: expect.stringContaining("Live-linked") },
    });
  });

  it("ignores a bridge link outside a loopback page, so a non-loopback site keeps its own drafts", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const hash = new URL(bridgeLaunchUrl(bridge, ORIGIN)).hash;
    const probe: Probe = { live: null, seen: [] };
    await openAt(`https://taxharness.example/${hash}`, probe);
    await settle(250);
    expect(probe.live).toBeNull();
    expect(probe.seen).toEqual([]);
    expect(bridgeDraftPolicy(probe.live, { canAutoRestore: true })).toEqual({ persist: true, canAutoRestore: true, discardOnRevoke: true });
  });

  it("keeps autosave, draft restore and sign-out clearing on while every poll fails", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const url = bridgeLaunchUrl(bridge, ORIGIN);
    await bridge.close();
    const probe: Probe = { live: null, seen: [], errors: [] };
    const normal = { persist: true, canAutoRestore: true, discardOnRevoke: true };
    const policy = () => bridgeDraftPolicy(probe.live, { canAutoRestore: true });
    await openAt(url, probe);
    expect(probe.live?.holdsWorkspaceReturn).toBe(false);
    expect(policy()).toEqual(normal);
    await settle(250);
    expect(policy()).toEqual(normal);
    for (let tries = 0; tries < 60 && !probe.live?.notice.text.includes("ended"); tries += 1) await settle(100);
    expect(probe.live?.notice.text).toContain("ended");
    expect(policy()).toEqual(normal);
    expect(probe.seen).toEqual([]);
  }, 15_000);

  it("flushes a pending valid edit with keepalive on pagehide without waiting for the debounce timer", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    expect(bridgeDraftPolicy(probe.live, { canAutoRestore: true }).persist).toBe(false);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await act(async () => {
      if (probe.current) probe.editValid?.({ ...probe.current, filingStatus: "hoh" });
    });
    win.dispatchEvent(new win.Event("pagehide"));
    const keepaliveCall = fetchSpy.mock.calls.find(
      ([url, init]) => String(url).endsWith("/v1/workspace/edit") && (init as RequestInit | undefined)?.keepalive === true,
    );
    expect(keepaliveCall).not.toBeUndefined();
    for (let tries = 0; tries < 20 && (await headInput(ws)).filingStatus !== "hoh"; tries += 1) await settle(50);
    expect((await headInput(ws)).filingStatus).toBe("hoh");
  });

  it("flushes on hidden visibilitychange and warns on beforeunload only when a dirty edit cannot flush", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);

    const cleanEvent = new win.Event("beforeunload", { cancelable: true });
    win.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    await act(async () => {
      if (probe.current) probe.editLocally?.({ ...probe.current, filingStatus: "mfj" });
    });
    const invalidEvent = new win.Event("beforeunload", { cancelable: true });
    win.dispatchEvent(invalidEvent);
    expect(invalidEvent.defaultPrevented).toBe(true);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await act(async () => {
      if (probe.current) probe.editValid?.({ ...probe.current, filingStatus: "mfj" });
    });
    const validEvent = new win.Event("beforeunload", { cancelable: true });
    win.dispatchEvent(validEvent);
    expect(validEvent.defaultPrevented).toBe(false);

    Object.defineProperty(win.document, "visibilityState", { configurable: true, value: "hidden" });
    win.document.dispatchEvent(new win.Event("visibilitychange"));
    const keepaliveCall = fetchSpy.mock.calls.find(
      ([url, init]) => String(url).endsWith("/v1/workspace/edit") && (init as RequestInit | undefined)?.keepalive === true,
    );
    expect(keepaliveCall).not.toBeUndefined();
    for (let tries = 0; tries < 20 && (await headInput(ws)).filingStatus !== "mfj"; tries += 1) await settle(50);
    expect((await headInput(ws)).filingStatus).toBe("mfj");
  });

  it("disconnects immediately, clears storage, and stops polling on HTTP 401 edit errors", async () => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [], errors: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).not.toBeNull();

    const realFetch = globalThis.fetch;
    let editCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).endsWith("/v1/workspace/edit")) {
        editCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Unauthorized." }), { status: 401, headers: { "Content-Type": "application/json" } }),
        );
      }
      return realFetch(input, init);
    });

    await act(async () => {
      if (probe.current) probe.editValid?.({ ...probe.current, filingStatus: "hoh" });
    });
    for (let tries = 0; tries < 40 && !probe.live?.notice.text.includes("ended"); tries += 1) await settle(50);
    expect(probe.live?.notice).toMatchObject({ tone: "warning", text: expect.stringContaining("ended") });
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).toBeNull();
    expect(probe.current?.filingStatus).toBe("hoh");
    expect(editCalls).toBe(1);
    await settle(150);
    expect(editCalls).toBe(1);
    expect(probe.errors?.filter((message) => message !== null)).toEqual([]);
  });

  it.each([500, 503])("disconnects after three consecutive HTTP %i edit errors", async (status) => {
    const ws = await workspace();
    const bridge = await bridgeFor(ws);
    const probe: Probe = { live: null, seen: [], errors: [] };
    const win = await openAt(bridgeLaunchUrl(bridge, ORIGIN), probe);
    for (let tries = 0; tries < 30 && probe.seen.length === 0; tries += 1) await settle(100);
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).not.toBeNull();

    const realFetch = globalThis.fetch;
    let editCalls = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (String(input).endsWith("/v1/workspace/edit")) {
        editCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: "Workspace storage failed.", storage: true }), {
            status,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }
      return realFetch(input, init);
    });

    await act(async () => {
      if (probe.current) probe.editValid?.({ ...probe.current, filingStatus: "hoh" });
    });
    for (let tries = 0; tries < 40 && !probe.live?.notice.text.includes("ended"); tries += 1) await settle(50);
    expect(probe.live?.notice).toMatchObject({ tone: "warning", text: expect.stringContaining("ended") });
    expect(win.sessionStorage.getItem(BRIDGE_LINK_STORAGE_KEY)).toBeNull();
    expect(probe.current?.filingStatus).toBe("hoh");
    expect(editCalls).toBe(3);
    await settle(150);
    expect(editCalls).toBe(3);
    expect(probe.errors?.filter((message) => message !== null)).toEqual([]);
  });
});
