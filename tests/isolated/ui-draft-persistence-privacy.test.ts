import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { App } from "../../src/ui/App.js";
import { DEVICE_OWNER, DRAFT_KEY, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { readDraftEnvelope } from "../../src/ui/draft/draft-resume.js";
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
    if (vi.isFakeTimers()) {
      await vi.dynamicImportSettled();
      await vi.advanceTimersByTimeAsync(ms);
    } else {
      await new Promise((resolve) => setTimeout(resolve, ms));
    }
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  for (let elapsed = 0; elapsed < timeoutMs; elapsed += 20) {
    if (predicate()) return;
    await flushUi(20);
  }
  throw new Error("Timed out waiting for condition");
}

function buttonByText(container: DomHandle["container"], text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button "${text}"`);
  return found as unknown as HTMLButtonElement;
}

async function remountWorkspace(dom: DomHandle, props: Partial<Parameters<typeof Workspace>[0]>) {
  const index = openHandles.indexOf(dom);
  if (index >= 0) openHandles.splice(index, 1);
  await act(async () => dom.root.unmount());
  const root = createRoot(dom.container as never);
  openHandles.push({ win: dom.win, container: dom.container, root });
  await act(async () =>
    root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined, ...props })),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
});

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

describe("Explicit opt-in persistence and cross-tab revocation", () => {
  it("makes zero storage writes without opt-in and a reload renders an empty workspace", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => vi.dynamicImportSettled());
    expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="draft-unsaved-badge"]')?.textContent).toBe("Not saved on this device");

    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();

    await remountWorkspace(dom, { ownerId: "user-a", resumeRequested: true });
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.container.querySelector('[data-testid="resume-saved-draft"]')).toBeNull();
  });

  it("persists only after opt-in, restores for the same owner, and Clear saved return removes key and memory", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => vi.dynamicImportSettled());
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    await waitFor(() => dom.win.localStorage.getItem(draftKeyForOwner("user-a")) !== null);
    const stored = readDraftEnvelope("user-a", dom.win.localStorage);
    expect(stored?.ownerId).toBe("user-a");
    expect(stored?.isSample).toBe(false);
    expect(dom.container.querySelector('[data-testid="draft-saved-badge"]')?.textContent).toBe("Saved on this device");
    expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).toBeNull();

    await remountWorkspace(dom, { ownerId: "user-a", canAutoRestore: true });
    await waitFor(() => dom.container.querySelector(".tabs") !== null);
    await act(async () => vi.dynamicImportSettled());
    expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).toBeNull();

    await act(async () => buttonByText(dom.container, "Clear saved return").click());
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
    expect(dom.container.querySelector(".tabs")).toBeNull();
  });

  it("never restores account A's return for account B and preserves the envelope", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    const beforeA = dom.win.localStorage.getItem(draftKeyForOwner("user-a"));
    expect(beforeA).not.toBeNull();
    await act(async () => dom.root.render(createElement(App)));
    await flushUi(30);
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.container.textContent).not.toContain("111,000");
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBe(beforeA);
  });

  it("still restores the device draft when a corrupt legacy key is present", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: DEVICE_OWNER,
      isSample: false,
    });
    dom.win.localStorage.setItem(DRAFT_KEY, "{not json");

    await act(async () => dom.root.render(createElement(App)));
    await waitFor(() => dom.container.querySelector(".tabs") !== null);
    await act(async () => vi.dynamicImportSettled());

    expect(dom.container.querySelector('[data-testid="draft-saved-badge"]')?.textContent).toBe("Saved on this device");
    expect(readDraftEnvelope(DEVICE_OWNER, dom.win.localStorage)?.isSample).toBe(false);
    expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toContain("Custom Corp");
  });

  it("keeps Clear saved return for a device-owned draft while signed out", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: DEVICE_OWNER,
      isSample: false,
    });

    await act(async () => dom.root.render(createElement(App)));
    await waitFor(() => dom.container.querySelector(".tabs") !== null);
    await act(async () => vi.dynamicImportSettled());

    await act(async () => buttonByText(dom.container, "Clear saved return").click());
    expect(dom.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER))).toBeNull();
    expect(dom.container.querySelector(".tabs")).toBeNull();
  });

  it("ignores another owner's storage event without clearing the open draft", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    saveDraft(
      { taxInput: { ...CUSTOM_DRAFT, state: "none" }, options: OPTIONS, confirmations: {}, importWarnings: [] },
      dom.win.localStorage,
      { ownerId: "user-b", isSample: false },
    );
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

    const event = new dom.win.Event("storage");
    Object.defineProperties(event, {
      key: { value: draftKeyForOwner("user-b") },
      newValue: { value: null },
      storageArea: { value: dom.win.localStorage },
    });
    await act(async () => {
      dom.win.dispatchEvent(event);
    });

    expect(dom.container.querySelector(".tabs")).not.toBeNull();
    expect(dom.container.textContent).toContain("$111,000.00");
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).not.toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-b"))).not.toBeNull();
  });

  it("keeps an unsaved in-memory draft when the tab becomes visible again", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => vi.dynamicImportSettled());
    expect(dom.container.querySelector(".tabs")).not.toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();

    Object.defineProperty(dom.win.document, "visibilityState", { configurable: true, value: "visible" });
    await act(async () => {
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });

    expect(dom.container.querySelector(".tabs")).not.toBeNull();
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
  });

  it("drops the in-memory draft and cannot resurrect it when another tab clears storage", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => vi.dynamicImportSettled());
    await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
    expect(dom.container.querySelector(".tabs")).not.toBeNull();

    const event = new dom.win.Event("storage");
    Object.defineProperties(event, {
      key: { value: draftKeyForOwner("user-a") },
      newValue: { value: null },
      storageArea: { value: dom.win.localStorage },
    });
    await act(async () => {
      dom.win.dispatchEvent(event);
    });
    expect(dom.container.querySelector(".tabs")).toBeNull();

    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
  });

  it("removes a key already written in this tab when another tab broadcasts a clear", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).not.toBeNull();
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

    const event = new dom.win.Event("storage");
    Object.defineProperties(event, {
      key: { value: draftKeyForOwner("user-a") },
      newValue: { value: null },
      storageArea: { value: dom.win.localStorage },
    });
    await act(async () => {
      dom.win.dispatchEvent(event);
    });
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
  });

  it("does not persist when the opt-in prompt is declined", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId: "user-a", onHome: () => undefined })),
    );
    await act(async () => buttonByText(dom.container, "Start blank return").click());
    await act(async () => vi.dynamicImportSettled());
    await act(async () => buttonByText(dom.container, "Don't keep").click());
    expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).toBeNull();
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    expect(dom.win.localStorage.getItem(draftKeyForOwner("user-a"))).toBeNull();
    expect(dom.container.querySelector('[data-testid="draft-unsaved-badge"]')?.textContent).toBe("Not saved on this device");
  });

  it("clears the in-memory return when the authenticated owner changes", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    const renderAs = async (ownerId: string) => {
      await act(async () =>
        dom.root.render(
          createElement(Workspace, { startWithSample: false, focusUpload: false, ownerId, canAutoRestore: true, onHome: () => undefined }),
        ),
      );
    };
    await renderAs("user-a");
    await waitFor(() => dom.container.textContent?.includes("$111,000.00") ?? false);

    await renderAs("user-b");
    await waitFor(() => !dom.container.textContent?.includes("$111,000.00"));
    expect(dom.container.querySelector(".tabs")).toBeNull();

    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 50);
    const envelope = readDraftEnvelope("user-a", dom.win.localStorage);
    expect(envelope?.ownerId).toBe("user-a");
    expect(envelope?.draft.taxInput).not.toBeNull();
  });

  it("renders nothing for a signed-out visitor with a user-owned envelope until the owner signs in", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: "user-a",
      isSample: false,
    });
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined })),
    );
    await flushUi(30);
    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(dom.container.querySelector('[data-testid="resume-saved-draft"]')).toBeNull();
  });

  it("requires an explicit Resume before rendering a device-owned draft while signed out", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: DEVICE_OWNER,
      isSample: false,
    });
    await act(async () =>
      dom.root.render(createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined })),
    );
    await flushUi(30);
    expect(dom.container.textContent).not.toContain("$111,000.00");
    expect(dom.container.querySelector(".tabs")).toBeNull();
    const resume = dom.container.querySelector('[data-testid="resume-saved-draft"]');
    expect(resume).not.toBeNull();
    expect(resume?.textContent).not.toContain("2025");
    expect(resume?.textContent).not.toContain("111,000");

    await act(async () => buttonByText(dom.container, "Resume saved return").click());
    await waitFor(() => dom.container.textContent?.includes("$111,000.00") ?? false);
    expect(dom.container.querySelector(".tabs")).not.toBeNull();
  });

  it("labels a restored sample envelope as a sample, never as a saved return", async () => {
    stubApiFetch();
    const dom = createDom("http://localhost/");
    saveDraft({ taxInput: CUSTOM_DRAFT, options: OPTIONS, confirmations: {}, importWarnings: [] }, dom.win.localStorage, {
      ownerId: DEVICE_OWNER,
      isSample: true,
    });
    await act(async () => dom.root.render(createElement(App)));
    await flushUi(30);
    expect(dom.container.querySelector('[data-testid="sample-return-badge"]')?.textContent).toBe("Sample return");
    expect(dom.container.querySelector('[data-testid="draft-saved-badge"]')).toBeNull();
    expect(readDraftEnvelope(DEVICE_OWNER, dom.win.localStorage)?.isSample).toBe(true);
  });
});
