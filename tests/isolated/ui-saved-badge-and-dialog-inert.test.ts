import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.js";
import { Dialog } from "../../src/ui/components/Dialog.js";
import { DRAFT_KEY_PREFIX } from "../../src/ui/draft/draft-keys.js";
import { DRAFT_SAVE_DEBOUNCE_MS } from "../../src/ui/draft/use-debounced-draft-save.js";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "sessionStorage",
  "localStorage",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLDetailsElement",
  "HTMLSelectElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "CustomEvent",
  "File",
  "FormData",
  "URL",
  "Blob",
] as const;

interface DomHandle {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const openHandles: DomHandle[] = [];

function createDom(): DomHandle {
  const win = new Window({ url: "http://localhost/" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of DOM_GLOBALS) {
    vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  }
  const container = win.document.createElement("div") as unknown as HTMLElement;
  container.id = "root";
  win.document.body.appendChild(container as never);
  const root = createRoot(container as never);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}

function stubApiFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({ ok: true }));
}

async function flushUi(ms = 20): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await flushUi(20);
  }
  throw new Error("Timed out waiting for condition");
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  if (!found) throw new Error(`Missing button "${text}"`);
  return found as unknown as HTMLButtonElement;
}

function badge(dom: DomHandle, testId: string): Element | null {
  return dom.container.querySelector(`[data-testid="${testId}"]`);
}

function storedDraftKeys(dom: DomHandle): string[] {
  const keys: string[] = [];
  for (let index = 0; index < dom.win.localStorage.length; index += 1) {
    const key = dom.win.localStorage.key(index);
    if (key?.startsWith(DRAFT_KEY_PREFIX)) keys.push(key);
  }
  return keys;
}

async function keepBlankReturnOnDevice(dom: DomHandle): Promise<void> {
  await act(async () => dom.root.render(createElement(App)));
  await waitFor(() => dom.container.querySelector(".workspace") !== null);
  await act(async () => buttonByText(dom.container, "Start blank return").click());
  await waitFor(() =>
    [...dom.container.querySelectorAll("button")].some((b) => b.textContent?.includes("Keep this return on this device")),
  );
  await act(async () => buttonByText(dom.container, "Keep this return on this device").click());
}

afterEach(async () => {
  const handles = openHandles.splice(0);
  for (const handle of handles) {
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("saved badge honesty", () => {
  it("claims saved only after the draft is written to the device", async () => {
    stubApiFetch();
    const dom = createDom();
    await keepBlankReturnOnDevice(dom);

    expect(storedDraftKeys(dom)).toHaveLength(0);
    expect(badge(dom, "draft-saved-badge")).toBeNull();
    expect(badge(dom, "draft-unsaved-badge")).not.toBeNull();

    await waitFor(() => badge(dom, "draft-saved-badge") !== null, DRAFT_SAVE_DEBOUNCE_MS * 10);
    expect(storedDraftKeys(dom).length).toBeGreaterThan(0);
    expect(badge(dom, "draft-unsaved-badge")).toBeNull();
  });

  it("never claims saved when the device refuses the write", async () => {
    stubApiFetch();
    const dom = createDom();
    vi.spyOn(dom.win.Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    await keepBlankReturnOnDevice(dom);
    await flushUi(DRAFT_SAVE_DEBOUNCE_MS + 200);

    expect(storedDraftKeys(dom)).toHaveLength(0);
    expect(badge(dom, "draft-saved-badge")).toBeNull();
    expect(badge(dom, "draft-unsaved-badge")).not.toBeNull();
  });

  it("drops the saved claim once the saved return is cleared", async () => {
    stubApiFetch();
    const dom = createDom();
    await keepBlankReturnOnDevice(dom);
    await waitFor(() => badge(dom, "draft-saved-badge") !== null, DRAFT_SAVE_DEBOUNCE_MS * 10);

    await act(async () => (dom.container.querySelector('[data-testid="clear-saved-return"]') as unknown as HTMLElement).click());
    await waitFor(() => badge(dom, "draft-saved-badge") === null);
    expect(storedDraftKeys(dom)).toHaveLength(0);
  });
});

describe("Dialog background inertness", () => {
  function renderDialogs(dom: DomHandle, open: { outer: boolean; inner: boolean }) {
    return dom.root.render(
      createElement(
        "div",
        null,
        createElement("header", { "data-testid": "chrome" }, createElement("button", { type: "button" }, "Help")),
        createElement(
          "main",
          null,
          createElement(
            Dialog,
            { open: open.outer, onClose: () => undefined, labelledBy: "outer-title" },
            createElement("h2", { id: "outer-title" }, "Outer"),
          ),
          createElement(
            Dialog,
            { open: open.inner, onClose: () => undefined, labelledBy: "inner-title" },
            createElement("h2", { id: "inner-title" }, "Inner"),
          ),
        ),
      ),
    );
  }

  it("makes everything outside the dialog inert while open and restores it on close", async () => {
    const dom = createDom();
    await act(async () => renderDialogs(dom, { outer: false, inner: false }));
    const chrome = dom.container.querySelector('[data-testid="chrome"]') as unknown as HTMLElement;
    expect(chrome.hasAttribute("inert")).toBe(false);

    await act(async () => renderDialogs(dom, { outer: true, inner: false }));
    expect(chrome.hasAttribute("inert")).toBe(true);
    const dialog = dom.container.querySelector('[role="dialog"]') as unknown as HTMLElement;
    expect(dialog.closest("[inert]")).toBeNull();

    await act(async () => renderDialogs(dom, { outer: false, inner: false }));
    expect(chrome.hasAttribute("inert")).toBe(false);
  });

  it("keeps the background inert until the last of several open dialogs closes", async () => {
    const dom = createDom();
    await act(async () => renderDialogs(dom, { outer: true, inner: true }));
    const chrome = dom.container.querySelector('[data-testid="chrome"]') as unknown as HTMLElement;
    expect(chrome.hasAttribute("inert")).toBe(true);

    await act(async () => renderDialogs(dom, { outer: true, inner: false }));
    expect(chrome.hasAttribute("inert")).toBe(true);

    await act(async () => renderDialogs(dom, { outer: false, inner: false }));
    expect(chrome.hasAttribute("inert")).toBe(false);
  });
});
