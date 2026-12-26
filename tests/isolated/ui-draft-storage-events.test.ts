import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import {
  DRAFT_CLEAR_MARKER,
  DRAFT_KEY,
  DRAFT_SCHEMA_VERSION,
  draftClearKeyForOwner,
  draftKeyForOwner,
} from "../../src/ui/draft/draft-keys.js";
import { clearDraft } from "../../src/ui/draft/draft-resume.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" };

const CUSTOM_DRAFT: TaxReturnInputDraft = {
  ...SAMPLE_2025_INPUT,
  w2s: [
    {
      id: "custom-w2",
      owner: "primary",
      employer: "Custom Corp",
      box1WagesCents: 111_000_00,
      box2FedWithheldCents: 20_000_00,
      state: "NC",
      box17StateWithheldCents: 4_500_00,
    },
  ],
  capitalLots: SAMPLE_2025_INPUT.capitalLots?.slice(0, 2) ?? [],
};

interface DomHandle {
  win: Window;
  container: ReturnType<Window["document"]["createElement"]>;
  root: Root;
}

const openHandles: DomHandle[] = [];

function createDom(url = "http://localhost/"): DomHandle {
  const win = new Window({ url });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", win.localStorage);
  vi.stubGlobal("sessionStorage", win.sessionStorage);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as never);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
}

function stubApiFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

async function flushUi(ms = 20): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  for (let elapsed = 0; elapsed < timeoutMs; elapsed += 20) {
    if (predicate()) return;
    await flushUi(20);
  }
  throw new Error("Timed out waiting for condition");
}

async function mountOwnerWorkspace(dom: DomHandle): Promise<void> {
  await act(async () =>
    dom.root.render(
      createElement(Workspace, {
        startWithSample: false,
        focusUpload: false,
        ownerId: "user-a",
        canAutoRestore: true,
        onHome: () => undefined,
      }),
    ),
  );
  await waitFor(() => dom.container.textContent?.includes("$111,000.00") ?? false);
}

function dispatchStorage(dom: DomHandle, key: string, newValue: string | null): void {
  const event = new dom.win.Event("storage");
  Object.defineProperties(event, { key: { value: key }, newValue: { value: newValue }, storageArea: { value: dom.win.localStorage } });
  dom.win.dispatchEvent(event);
}

function localStorageSnapshot(win: Window): Map<string, string | null> {
  const snapshot = new Map<string, string | null>();
  for (let index = 0; index < win.localStorage.length; index += 1) {
    const key = win.localStorage.key(index);
    if (key !== null) snapshot.set(key, win.localStorage.getItem(key));
  }
  return snapshot;
}

async function dispatchStorageChanges(dom: DomHandle, before: Map<string, string | null>): Promise<void> {
  const after = localStorageSnapshot(dom.win);
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const previous = before.get(key) ?? null;
    const next = after.get(key) ?? null;
    if (previous === next) continue;
    await act(async () => dispatchStorage(dom, key, next));
  }
}

afterEach(async () => {
  vi.useRealTimers();
  const handles = openHandles.splice(0);
  for (const handle of handles) {
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Cross-tab draft storage events", () => {
  it("keeps a future-schema own slot when another tab broadcasts it", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    await mountOwnerWorkspace(dom);

    const futureRaw = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION + 1,
      ownerId: "user-a",
      savedAt: "2026-03-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS },
    });
    dom.win.localStorage.setItem(draftKeyForOwner("user-a"), futureRaw);
    await act(async () => dispatchStorage(dom, draftKeyForOwner("user-a"), futureRaw));

    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(futureRaw);
  });

  it("honors its own owner-scoped clear tombstone and does not rewrite the cleared copy", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    await mountOwnerWorkspace(dom);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);

    const before = localStorageSnapshot(dom.win);
    clearDraft("user-a", dom.win.localStorage);
    await dispatchStorageChanges(dom, before);

    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
    expect(dom.win.localStorage.getItem(draftClearKeyForOwner("user-a"))).not.toBeNull();

    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
  });

  it("keeps another owner's slot and workspace byte-identical when a different owner clears", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    await mountOwnerWorkspace(dom);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    const rawB = JSON.stringify({
      schemaVersion: DRAFT_SCHEMA_VERSION,
      ownerId: "user-b",
      savedAt: "2026-03-01T00:00:00.000Z",
      isSample: false,
      draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS },
    });
    dom.win.localStorage.setItem(DRAFT_KEY, rawB);
    dom.win.localStorage.setItem(draftKeyForOwner("user-b"), rawB);
    const beforeA = dom.win.localStorage.getItem(draftKeyForOwner("user-a"));
    const before = localStorageSnapshot(dom.win);

    clearDraft("user-b", dom.win.localStorage);
    await dispatchStorageChanges(dom, before);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);

    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(beforeA);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-b"))).toBeNull();
    expect(dom.win.localStorage.getItem(DRAFT_KEY)).toBeNull();
    expect(dom.win.localStorage.getItem(draftClearKeyForOwner("user-b"))).not.toBeNull();
    expect(dom.container.textContent).toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).not.toBeNull();
  });

  it("leaves a corrupt legacy blob and another owner's slot untouched when that owner clears", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    dom.win.localStorage.setItem(DRAFT_KEY, "{not json");
    await mountOwnerWorkspace(dom);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    const beforeA = dom.win.localStorage.getItem(draftKeyForOwner("user-a"));
    const before = localStorageSnapshot(dom.win);

    clearDraft("user-b", dom.win.localStorage);
    await dispatchStorageChanges(dom, before);

    expect(dom.win.localStorage.getItem(DRAFT_KEY)).toBe("{not json");
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(beforeA);
    expect(dom.win.localStorage.getItem(draftClearKeyForOwner("user-b"))).not.toBeNull();
    expect(dom.container.textContent).toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).not.toBeNull();
  });

  it("resets in-memory state without deleting a live own slot when a bare legacy marker arrives", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    await mountOwnerWorkspace(dom);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    const beforeA = dom.win.localStorage.getItem(draftKeyForOwner("user-a"));

    dom.win.localStorage.setItem(DRAFT_KEY, DRAFT_CLEAR_MARKER);
    await act(async () => dispatchStorage(dom, DRAFT_KEY, DRAFT_CLEAR_MARKER));

    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(beforeA);
    expect(dom.win.localStorage.getItem(DRAFT_KEY)).toBe(DRAFT_CLEAR_MARKER);
  });
});
