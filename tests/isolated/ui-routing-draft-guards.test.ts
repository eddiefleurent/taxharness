import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { App } from "../../src/ui/App.js";
import { DEVICE_OWNER, DRAFT_SCHEMA_VERSION, draftKeyForOwner, LEGACY_DRAFT_KEY } from "../../src/ui/draft/draft-keys.js";
import { loadDraft, saveDraft } from "../../src/ui/draft/draft-store.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "cents" };

const CUSTOM_DRAFT: TaxReturnInputDraft = {
  ...SAMPLE_2025_INPUT,
  w2s: [
    {
      id: "custom-w2",
      owner: "primary",
      employer: "Custom Corp",
      box1WagesCents: 111_000_00,
      box2FedWithheldCents: 20_000_00,
      state: "OH",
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
    if (vi.isFakeTimers()) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(ms);
    } else await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  for (let elapsed = 0; elapsed < timeoutMs; elapsed += 20) {
    if (predicate()) return;
    await flushUi(20);
  }
  throw new Error("Timed out waiting for condition");
}

function buttonByText(container: DomHandle["container"], text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button "${text}"`);
  return found as unknown as HTMLButtonElement;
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

describe("App draft restore and legacy draft purge", () => {
  it("auto-restores an opted-in device draft directly into the workbench", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, undefined, {
      ownerId: DEVICE_OWNER,
      isSample: false,
    });

    await act(async () => dom.root.render(createElement(App)));
    await waitFor(() => dom.container.querySelector(".workspace") !== null);
    await waitFor(() => dom.container.textContent.includes("$119,500.00"));
    expect(dom.container.textContent).toContain("Saved on this device");
    expect(dom.container.querySelector('[data-testid="resume-draft-card"]')).toBeNull();
    expect(dom.container.querySelector('[data-testid="sample-replace-confirm"]')).toBeNull();
  });

  it("purges the pre-owner-scoped plaintext draft when the workbench mounts", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    const plaintext = JSON.stringify({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] });
    dom.win.localStorage.setItem(LEGACY_DRAFT_KEY, plaintext);
    dom.win.sessionStorage.setItem(LEGACY_DRAFT_KEY, plaintext);

    await act(async () => dom.root.render(createElement(App)));
    await waitFor(() => dom.container.querySelector(".workspace") !== null);

    expect(dom.win.localStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
    expect(dom.win.sessionStorage.getItem(LEGACY_DRAFT_KEY)).toBeNull();
  });

  it.each([
    ["invalid JSON", "{not json"],
    [
      "missing required input fields",
      JSON.stringify({
        schemaVersion: DRAFT_SCHEMA_VERSION,
        ownerId: "user-a",
        savedAt: "2026-01-01T00:00:00.000Z",
        isSample: false,
        draft: { taxInput: {}, options: OPTIONS },
      }),
    ],
    [
      "unknown future schema version",
      JSON.stringify({
        schemaVersion: 99,
        ownerId: "user-a",
        savedAt: "2026-01-01T00:00:00.000Z",
        isSample: false,
        draft: { taxInput: CUSTOM_DRAFT, options: OPTIONS },
      }),
    ],
  ])("fails closed on %s in localStorage without deleting it or half-loading", async (_label, corrupt) => {
    const dom = createDom("http://localhost/");
    dom.win.localStorage.setItem(draftKeyForOwner("user-a"), corrupt);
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
    expect(dom.container.querySelector(".workspace")).not.toBeNull();
    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.textContent).not.toContain("Clear return");
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(corrupt);
  });
});

describe("Cross-tab draft revocation", () => {
  it("clears in-memory state and cancels the pending save after another tab signs out and removes the envelope", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    await waitFor(() => dom.win.localStorage.getItem(draftKeyForOwner("user-a")) !== null);
    await act(async () => buttonByText(dom.container, "2. Review").click());
    await waitFor(() => dom.container.querySelector('[data-testid="quick-edit-add-w2"]') !== null);
    await act(async () => buttonByText(dom.container, "Add W-2").click());
    await waitFor(() => dom.container.querySelector('[data-testid="quick-edit-w2-0"] .review-field input') !== null);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);

    const field = dom.container.querySelector('[data-testid="quick-edit-w2-0"] .review-field input') as unknown as HTMLInputElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.win.HTMLInputElement.prototype, "value")?.set?.call(field, "1234");
      field.dispatchEvent(new dom.win.Event("input", { bubbles: true }) as unknown as Event);
    });
    dom.win.localStorage.removeItem(draftKeyForOwner("user-a"));
    Object.defineProperty(dom.win.document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });

    expect(dom.container.querySelector(".tabs")).toBeNull();
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
  });

  it("does not clear in-memory state because another owner's envelope exists", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    await waitFor(() => dom.win.localStorage.getItem(draftKeyForOwner("user-a")) !== null);

    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-b",
      isSample: false,
    });
    Object.defineProperty(dom.win.document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });

    expect(dom.container.querySelector(".tabs")).not.toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).not.toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-b"))).not.toBeNull();
  });
});

describe("Sample overwrite guard and storage failure resilience", () => {
  it("guards Load Sample Return on mount and from header, preserving draft on Keep my draft", async () => {
    vi.useFakeTimers();
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] });

    await act(async () =>
      dom.root.render(
        createElement(Workspace, { startWithSample: true, focusUpload: false, resumeRequested: true, onHome: () => undefined }),
      ),
    );

    const prompt = dom.container.querySelector('[data-testid="sample-replace-confirm"]');
    expect(prompt).not.toBeNull();
    expect(prompt!.textContent).toContain("Replace your saved draft with the sample return?");
    await waitFor(() => dom.container.textContent?.includes("$111,000.00") ?? false);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DRAFT_SAVE_DEBOUNCE_MS + 50);
    });
    expect(loadDraft()?.taxInput).toEqual(CUSTOM_DRAFT);

    await act(async () => buttonByText(dom.container, "Keep my draft").click());
    expect(dom.container.querySelector('[data-testid="sample-replace-confirm"]')).toBeNull();
    expect(loadDraft()?.taxInput).toEqual(CUSTOM_DRAFT);

    await act(async () => buttonByText(dom.container, "Load Sample Return").click());
    expect(dom.container.querySelector('[data-testid="sample-replace-confirm"]')).not.toBeNull();

    await act(async () => buttonByText(dom.container, "Load sample").click());
    await waitFor(() => dom.container.textContent?.includes("$168,500.00") ?? false);
    expect(dom.container.querySelector('[data-testid="sample-replace-confirm"]')).toBeNull();
  });

  it("falls back to in-memory editing with a visible notice when localStorage.setItem throws", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    vi.spyOn(dom.win.localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });

    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined })),
    );

    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    await waitFor(() => dom.container.querySelector('[data-testid="storage-unavailable-notice"]') !== null, 2000);
    expect(dom.container.querySelector('[data-testid="storage-unavailable-notice"]')!.textContent).toContain(
      "Browser storage is unavailable",
    );
    expect(dom.container.textContent).toContain("Clear return");
  });
});
