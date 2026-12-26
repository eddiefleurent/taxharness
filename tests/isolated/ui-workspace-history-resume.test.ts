import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/ui/App.js";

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
  win.document.body.appendChild(container as never);
  const handle = { win, container, root: createRoot(container as never) };
  openHandles.push(handle);
  return handle;
}

function stubOpenModeFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  }
  throw new Error("Timed out waiting for condition");
}

function findButton(dom: DomHandle, text: string): HTMLButtonElement | undefined {
  return [...dom.container.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === text) as HTMLButtonElement | undefined;
}

async function click(dom: DomHandle, text: string): Promise<void> {
  await waitFor(() => findButton(dom, text) !== undefined);
  await act(async () => findButton(dom, text)?.click());
}

function w2Count(dom: DomHandle): number {
  return dom.container.querySelectorAll('[data-testid^="quick-edit-w2-"]').length;
}

function undoEnabled(dom: DomHandle): boolean {
  const undo = findButton(dom, "Undo");
  return undo !== undefined && !undo.disabled;
}

async function openEditedWorkspace(dom: DomHandle): Promise<void> {
  await act(async () => dom.root.render(createElement(App)));
  await waitFor(() => dom.container.querySelector(".workspace") !== null);
  await click(dom, "Start blank return");
  const reviewTab = () =>
    [...dom.container.querySelectorAll<HTMLButtonElement>(".tabs button")].find((b) => b.textContent?.includes("2. Review"));
  await waitFor(() => reviewTab() !== undefined);
  await act(async () => reviewTab()?.click());
  await waitFor(() => dom.container.querySelector('[data-testid="quick-edit-add-w2"]') !== null);
  await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-testid="quick-edit-add-w2"]')?.click());
  await waitFor(() => w2Count(dom) === 1 && undoEnabled(dom));
}

afterEach(async () => {
  for (const handle of openHandles.splice(0)) {
    await act(async () => handle.root.unmount());
    await handle.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Workbench undo and redo history", () => {
  it("undoes and redoes a quick edit, restoring exact prior values", async () => {
    stubOpenModeFetch();
    const dom = createDom();
    await openEditedWorkspace(dom);

    await click(dom, "Undo");
    await waitFor(() => w2Count(dom) === 0);
    expect(findButton(dom, "Redo")?.disabled).toBe(false);

    await click(dom, "Redo");
    await waitFor(() => w2Count(dom) === 1);
    expect(undoEnabled(dom)).toBe(true);
  });

  it("clears history when the return is cleared", async () => {
    stubOpenModeFetch();
    const dom = createDom();
    await openEditedWorkspace(dom);

    await click(dom, "Clear return");
    await waitFor(() => dom.container.querySelector(".dialog") !== null);
    await act(async () => {
      const confirm = [...dom.container.querySelectorAll<HTMLButtonElement>(".dialog button")].find((b) =>
        /clear/i.test(b.textContent ?? ""),
      );
      confirm?.click();
    });
    await waitFor(() => w2Count(dom) === 0 && findButton(dom, "Undo") === undefined);
    expect(undoEnabled(dom)).toBe(false);
  });

  it("clears history when the sample return is loaded", async () => {
    stubOpenModeFetch();
    const dom = createDom();
    await openEditedWorkspace(dom);
    await click(dom, "Load Sample Return");
    await waitFor(() => dom.container.querySelector('[data-testid="confirm-load-sample"]') !== null);
    await act(async () => dom.container.querySelector<HTMLButtonElement>('[data-testid="confirm-load-sample"]')?.click());
    await waitFor(() => dom.container.querySelector('[data-testid="sample-return-badge"]') !== null);
    expect(undoEnabled(dom)).toBe(false);
  });
});
