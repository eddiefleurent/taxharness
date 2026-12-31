import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { createApp } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { createHubSync, type HubSyncStatus } from "../../src/ui/hub/hub-sync.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { createHouseholdWithReturn, readHubReturnInput, updateHubReturn } from "../../src/workspace/hub.js";
import { actUntil } from "../helpers/act-settle.js";
import { mountStrict, setInputValue } from "../helpers/properties-ui-lifecycle-helpers.js";

const app = createApp();
const NOW = "2026-01-01T00:00:00.000Z";
const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

function serve(root: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("host", "127.0.0.1:8787");
  return Promise.resolve(app.fetch(new Request(`http://127.0.0.1:8787${path}`, { ...init, headers }), { TAXHARNESS_HUB_ROOT: root }));
}

function eventSourceFor(root: string, streams: Set<{ reconnect?: () => void }>) {
  return class {
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    private abort = new AbortController();
    private readonly path: string;
    constructor(path: string) {
      this.path = path;
      streams.add(this);
      void this.pump(path, this.abort.signal);
    }
    reconnect(): void {
      this.abort.abort();
      this.abort = new AbortController();
      void this.pump(this.path, this.abort.signal);
    }
    private async pump(path: string, signal: AbortSignal): Promise<void> {
      try {
        const response = await serve(root, path, { signal });
        const decoder = new TextDecoder();
        let pending = "";
        for await (const chunk of response.body ?? []) {
          pending += decoder.decode(chunk, { stream: true });
          const frames = pending.split("\n\n");
          pending = frames.pop() ?? "";
          for (const frame of frames) if (frame.startsWith("data: ")) this.onmessage?.({ data: frame.slice(6) });
        }
      } catch {
        return;
      }
    }
    close(): void {
      this.readyState = 2;
      this.abort.abort();
      streams.delete(this);
    }
  };
}

interface HubView {
  root: string;
  id: string;
  other: string;
  requests: string[];
  streams: Set<{ reconnect?: () => void }>;
  offline: { value: boolean };
  dom: Awaited<ReturnType<typeof mountStrict>>;
  button: (label: string) => HTMLButtonElement | null;
  click: (label: string) => Promise<void>;
  status: () => string | null;
  wages: () => HTMLInputElement;
  type: (value: string) => Promise<void>;
  stored: (id?: string) => { head: number; wages: unknown };
}

async function openHubReturn(): Promise<HubView> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ui-hub-sync-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const create = (label: string, wagesCents: number) =>
    createHouseholdWithReturn(root, {
      householdLabel: label,
      taxYear: 2025,
      label,
      input: {
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        roundingMode: "cents",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
      },
      now: NOW,
    }).entry.workspaceId;
  const id = create("Alpha", 6_000_000);
  const other = create("Beta", 1_000_000);
  const requests: string[] = [];
  const streams = new Set<{ reconnect?: () => void }>();
  const offline = { value: false };
  vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
    requests.push(`${init.method ?? "GET"} ${path}`);
    if (offline.value) throw new TypeError("offline");
    return serve(root, path, init);
  });
  vi.stubGlobal("EventSource", eventSourceFor(root, streams));
  const props = { startWithSample: false, focusUpload: false, onHome: () => undefined };
  const dom = await mountStrict(createElement(Workspace, props), "http://127.0.0.1:8787/");
  cleanups.push(() => dom.cleanup());
  const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) ?? null;
  const click = async (label: string) => {
    const target = await actUntil(() => button(label));
    await act(async () => target.click());
  };
  const wagesInput = () =>
    [...document.querySelectorAll("label.review-field")].find((el) => el.textContent?.includes("Box 1 wages"))?.querySelector("input") ??
    null;
  const wages = () => {
    const input = wagesInput();
    if (!input) throw new Error("Box 1 wages input not found");
    return input;
  };
  const view: HubView = {
    root,
    id,
    other,
    requests,
    streams,
    offline,
    dom,
    button,
    click,
    status: () => document.querySelector('[data-testid="hub-sync-status"]')?.textContent ?? null,
    wages,
    type: async (value) => {
      const input = wages();
      await act(async () => setInputValue(dom.win, input, value));
    },
    stored: (target = id) => {
      const read = readHubReturnInput(root, target);
      if (!read.ok) throw new Error(read.error);
      const w2s = read.value.input.w2s;
      return { head: read.value.head, wages: Array.isArray(w2s) ? w2s[0]?.box1WagesCents : undefined };
    },
  };
  await openFromDrawer(view, id);
  await click("2. Review");
  await actUntil(() => wagesInput());
  await actUntil(() => (streams.size === 1 ? true : null));
  return view;
}

async function openFromDrawer(view: HubView, id: string): Promise<void> {
  await view.click("Returns Hub");
  const row = await actUntil(() => document.querySelector(`[data-testid="hub-return-${id}"]`));
  const open = [...row.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Open");
  if (!open) throw new Error("Open button not found");
  await act(async () => open.click());
  await actUntil(() => (document.querySelector('[role="dialog"]') ? null : true));
}

async function mcpSetWages(view: HubView, wagesCents: number): Promise<void> {
  const operations = [{ op: "update", collection: "w2s", id: "w1", changes: { box1WagesCents: wagesCents } }];
  const result = await dispatchWorkspaceTool("taxharness_workspace_patch", { workspace: view.id, operations }, { root: view.root });
  if (result.isError) throw new Error(JSON.stringify(result.content));
}

const dollars = (input: HTMLInputElement) => Number(input.value.replaceAll(",", ""));
const patches = (view: HubView) => view.requests.filter((request) => request.startsWith("PATCH")).length;
const waitStatus = (view: HubView, label: string) => actUntil(() => (view.status()?.startsWith(label) ? true : null));
const conflictBanner = () => document.querySelector('[data-testid="hub-conflict"]');

async function makeConflict(view: HubView): Promise<void> {
  await view.type("61000");
  await mcpSetWages(view, 9_900_000);
  await actUntil(() => conflictBanner());
}

describe("Workbench auto-save to the active Hub return", () => {
  it("saves a burst of edits once, without the drawer, and drops the device-storage prompt", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    expect(view.status()).toBe("Saved");
    expect(document.querySelector('[data-testid="draft-opt-in"]')).toBeNull();
    for (const value of ["61000", "62000", "63000"]) await view.type(value);
    await actUntil(() => (view.status() === "Saving…" ? true : null));
    await waitStatus(view, "Saved");
    expect(view.stored()).toEqual({ head: 2, wages: 6_300_000 });
    expect(patches(view)).toBe(1);
  });

  it("saves pending edits to the return being left before opening another one", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    await view.type("64000");
    await openFromDrawer(view, view.other);
    expect(view.stored()).toEqual({ head: 2, wages: 6_400_000 });
    expect(view.stored(view.other)).toEqual({ head: 1, wages: 1_000_000 });
    expect(view.streams.size).toBe(1);
  });

  it("detaches when the sample return replaces the page, so the Hub copy is never overwritten", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    await view.click("Load Sample Return");
    await actUntil(() => document.querySelector('[data-testid="sample-replace-confirm"]'));
    await view.click("Load sample");
    await actUntil(() => (view.status() === null ? true : null));
    expect(view.streams.size).toBe(0);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(view.stored()).toEqual({ head: 1, wages: 6_000_000 });
    expect(patches(view)).toBe(0);
  });

  it("keeps edits and retries after the local server stops answering", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    view.offline.value = true;
    await view.type("65000");
    await waitStatus(view, "Not saved — retrying");
    expect(view.stored().head).toBe(1);
    view.offline.value = false;
    await waitStatus(view, "Saved");
    expect(view.stored()).toEqual({ head: 2, wages: 6_500_000 });
  }, 45_000);
});

describe("Workbench live sync from taxharness mcp", () => {
  it("loads an external revision while clean, without writing it back", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    await mcpSetWages(view, 7_700_000);
    await waitStatus(view, "Synced from MCP");
    await actUntil(() => (dollars(view.wages()) === 77_000 ? true : null));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(view.stored()).toEqual({ head: 2, wages: 7_700_000 });
    expect(patches(view)).toBe(0);
    expect(conflictBanner()).toBeNull();
    await view.type("78000");
    await waitStatus(view, "Saved");
    expect(view.stored()).toEqual({ head: 3, wages: 7_800_000 });
  });

  it("surfaces a conflict for unsaved edits, overwrites nothing, and Reload latest loads the Hub version", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    await makeConflict(view);
    expect(dollars(view.wages())).toBe(61_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(view.stored()).toEqual({ head: 2, wages: 9_900_000 });
    expect(view.status()).toContain("Conflict");
    await view.click("Reload latest");
    await actUntil(() => (conflictBanner() === null && dollars(view.wages()) === 99_000 ? true : null));
    expect(view.stored()).toEqual({ head: 2, wages: 9_900_000 });
  });

  it("Keep mine saves the local return as the newest revision", async () => {
    const view = await openHubReturn();
    await makeConflict(view);
    await view.click("Keep mine");
    await waitStatus(view, "Saved");
    expect(conflictBanner()).toBeNull();
    expect(view.stored()).toEqual({ head: 3, wages: 6_100_000 });
    expect(dollars(view.wages())).toBe(61_000);
  });

  it("Keep mine on a conflicted filed return persists local edits and clears the conflict", async () => {
    const view = await openHubReturn();
    updateHubReturn(view.root, view.id, 1, { status: "filed" }, NOW);
    await makeConflict(view);
    await view.click("Keep mine");
    await waitStatus(view, "Saved");
    expect(conflictBanner()).toBeNull();
    expect(view.stored()).toEqual({ head: 3, wages: 6_100_000 });
    expect(dollars(view.wages())).toBe(61_000);
  });

  it("refreshes active return metadata on remote metadata-only updates without wiping unsaved local edits", async () => {
    const view = await openHubReturn();
    vi.useFakeTimers();
    await view.type("62500");
    updateHubReturn(view.root, view.id, 1, { label: "Alpha Renamed", status: "ready" }, NOW);
    await actUntil(() => {
      const btn = document.querySelector('[data-testid="hub-drawer-open"]');
      return btn?.textContent?.includes("Alpha Renamed") ? btn : null;
    });
    expect(dollars(view.wages())).toBe(62_500);
    await actUntil(() => (view.status() === "Saving…" ? true : null));
    await waitStatus(view, "Saved");
    expect(view.stored()).toEqual({ head: 2, wages: 6_250_000 });
  });

  it("refreshes active return metadata on SSE reconnect after a rename while disconnected", async () => {
    const view = await openHubReturn();
    const [stream] = [...view.streams];
    if (!stream?.reconnect) throw new Error("Missing SSE reconnect handle");
    updateHubReturn(view.root, view.id, 1, { label: "Alpha Reconnected", status: "ready" }, NOW);
    await act(async () => {
      stream.reconnect?.();
    });
    await actUntil(() => {
      const btn = document.querySelector('[data-testid="hub-drawer-open"]');
      return btn?.textContent?.includes("Alpha Reconnected") ? btn : null;
    });
  });

  it("issues only one listing request when renaming the active return with the drawer open", async () => {
    const view = await openHubReturn();
    await view.click("Returns Hub");
    const row = await actUntil(() => document.querySelector(`[data-testid="hub-return-${view.id}"]`));
    const renameBtn = [...row.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Rename");
    if (!renameBtn) throw new Error("Rename button not found");
    await act(async () => renameBtn.click());
    const input = await actUntil(() => row.querySelector("input"));
    const saveBtn = [...row.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save name");
    if (!saveBtn) throw new Error("Save name button not found");
    await act(async () => setInputValue(view.dom.win, input, "Alpha Renamed Once"));
    const listingCountBefore = view.requests.filter((req) => req === "GET /api/hub/workspaces").length;
    await act(async () => saveBtn.click());
    await actUntil(() => (row.textContent?.includes("Alpha Renamed Once") ? true : null));
    await act(async () => {
      await Promise.resolve();
    });
    const listingCountAfter = view.requests.filter((req) => req === "GET /api/hub/workspaces").length;
    expect(listingCountAfter - listingCountBefore).toBe(1);
  });
});

describe("Hub sync controller", () => {
  it("never overwrites a revision this tab has not shown, and converges unless it reports a conflict", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const draft = (wages: number): TaxReturnInputDraft => ({
      taxYear: 2025,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wages, box2FedWithheldCents: 0 }],
    });
    const wagesOf = (input: TaxReturnInputDraft) => input.w2s?.[0]?.box1WagesCents ?? -1;
    const step = fc.record({ kind: fc.constantFrom("edit", "remote", "event", "tick", "flush", "lostReply"), ticks: fc.nat(3) });
    const tick = async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    };
    await fc.assert(
      fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 20 }), async (steps) => {
        const server = { head: 1, wages: 100 };
        let local = draft(100);
        const view: { status: HubSyncStatus } = { status: "saved" };
        let loseReply = false;
        let next = 1000;
        const shown = new Set([100]);
        const overwrittenUnseen: number[] = [];
        const sync = createHubSync({
          api: {
            read: async () => {
              await tick();
              return { kind: "read", head: server.head, input: draft(server.wages) };
            },
            save: async (_id, expectedHead, input) => {
              await tick();
              if (expectedHead !== server.head) return { kind: "conflict" };
              if (!shown.has(server.wages)) overwrittenUnseen.push(server.wages);
              server.head += 1;
              const committed = server.head;
              server.wages = wagesOf(input);
              const lost = loseReply;
              loseReply = false;
              await tick();
              return lost ? { kind: "failed" } : { kind: "saved", head: committed, adjusted: false };
            },
          },
          readLocal: () => local,
          commitPending: () => undefined,
          hasUncommitted: () => false,
          canSave: () => true,
          applyRemote: (input) => {
            local = input;
            shown.add(wagesOf(input));
          },
          onStatus: (value) => {
            view.status = value;
          },
          debounceMs: 0,
          retryMs: 0,
        });
        sync.attach({ workspaceId: "r", taxYear: 2025, head: 1 }, local);
        for (const { kind, ticks } of steps) {
          next += 1;
          if (kind === "edit") {
            local = draft(next);
            shown.add(next);
            sync.noteLocal();
          } else if (kind === "remote") Object.assign(server, { head: server.head + 1, wages: next });
          else if (kind === "event") sync.noteRemote(server.head);
          else if (kind === "flush") void sync.flush();
          else if (kind === "lostReply") loseReply = true;
          for (let count = 0; count < ticks; count++) await tick();
        }
        loseReply = false;
        sync.noteRemote(server.head);
        for (let round = 0; round < 30; round++) await tick();
        await sync.flush();
        if (view.status === "conflict") {
          expect(server.wages).not.toBe(wagesOf(local));
          shown.add(server.wages);
          await sync.keepMine();
        }
        expect(overwrittenUnseen).toEqual([]);
        expect(sync.hasUnsaved()).toBe(false);
        expect(server.wages).toBe(wagesOf(local));
        sync.detach();
      }),
      { numRuns: 300 },
    );
  }, 30_000);
});

it("persists undo to the original value while the first autosave is in flight", async () => {
  vi.useFakeTimers();
  const original: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single" };
  let local = original;
  const writes: TaxReturnInputDraft[] = [];
  const sync = createHubSync({
    api: {
      read: async () => ({ kind: "failed" }),
      save: async (_, head, input) => {
        writes.push(input);
        if (head === 1) {
          local = original;
          sync.noteLocal();
        }
        return { kind: "saved", head: head + 1, adjusted: false };
      },
    },
    readLocal: () => local,
    commitPending: () => undefined,
    hasUncommitted: () => false,
    canSave: () => true,
    applyRemote: () => undefined,
    onStatus: () => undefined,
    debounceMs: 600,
    retryMs: 2000,
  });
  try {
    sync.attach({ workspaceId: "r", taxYear: 2025, head: 1 }, original);
    local = { ...original, filingStatus: "mfj" };
    sync.noteLocal();
    await vi.advanceTimersByTimeAsync(1200);
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual(original);
    expect(sync.hasUnsaved()).toBe(false);
  } finally {
    sync.detach();
    vi.useRealTimers();
  }
});
