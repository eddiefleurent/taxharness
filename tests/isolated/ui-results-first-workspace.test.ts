import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";
import { serializeSnapshot } from "../../src/workspace/return-snapshot.js";
import { actUntil } from "../helpers/act-settle.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

async function mountDom(el: ReactElement, existing?: Window): Promise<DomSession> {
  const win = existing ?? new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "sessionStorage",
    "localStorage",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "KeyboardEvent",
    "CustomEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  await act(async () => root.render(createElement(StrictMode, null, el)));
  return session;
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`);
  return value;
}

function q<T extends HTMLElement = HTMLElement>(dom: DomSession, selector: string): T {
  return must(dom.container.querySelector<T>(selector), selector);
}

function buttonByText(dom: DomSession, label: string): HTMLButtonElement {
  return must(
    [...dom.container.querySelectorAll("button")].find((b) => b.textContent?.trim().includes(label)),
    `button "${label}"`,
  );
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

function workspaceProps(over: Partial<WorkspaceProps> = {}): WorkspaceProps {
  return { startWithSample: false, focusUpload: false, onHome: () => undefined, ...over };
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 })),
  );
});

afterEach(async () => {
  for (const { root, win } of sessions.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

describe("Results-first workspace and 4-step stepper", () => {
  it("renders UploadPanel and ReturnFileActions expanded when no return is loaded", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps()));
    await actUntil(() => dom.container.querySelector(".dropzone"));
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
    expect(q(dom, '[data-testid="upload-privacy-reassurance"]').tagName).toBe("P");
    expect(dom.container.querySelector('[data-testid="upload-privacy-notice"]')).toBeNull();
    expect(q(dom, '[data-testid="return-file-actions"]').tagName).toBe("SECTION");
  });

  it("shows results first (3. Results & Checks) and renders UploadPanel in Step 1 (1. Documents) after Load Sample Return", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps()));
    await actUntil(() => dom.container.querySelector(".dropzone"));
    await click(buttonByText(dom, "Load Sample Return"));
    await actUntil(() => dom.container.querySelector(".tabs"));

    expect(q(dom, ".return-bar.return-bar-compact").tagName).toBe("SECTION");
    expect(q(dom, '[data-testid="next-action-bar"]').tagName).toBe("SECTION");
    expect(q(dom, '[data-testid="next-action-headline"]').getAttribute("role")).toBe("status");
    expect(q(dom, ".grid").tagName).toBe("SECTION");
    expect(q(dom, ".tabs").getAttribute("role")).toBe("tablist");

    const resultsTab = buttonByText(dom, "3. Results & Checks");
    const docsTab = buttonByText(dom, "1. Documents");
    expect(resultsTab.getAttribute("aria-selected")).toBe("true");
    expect(docsTab.getAttribute("aria-selected")).toBe("false");
    expect(dom.container.querySelector(".dropzone")).toBeNull();
    expect(q(dom, '[data-testid="export-form-8949"]').getAttribute("aria-label")).toContain("Form 8949");

    await click(docsTab);
    await actUntil(() => dom.container.querySelector(".dropzone"));
    expect(docsTab.getAttribute("aria-selected")).toBe("true");
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
    expect(q(dom, '[data-testid="upload-privacy-reassurance"]').tagName).toBe("P");
    expect(dom.container.querySelector('[data-testid="upload-privacy-notice"]')).toBeNull();
    expect(q(dom, '[data-testid="return-file-actions"]').tagName).toBe("SECTION");
    expect(dom.container.querySelector('[data-testid="ingest-mode"]')).toBeNull();
  });

  it("opens Step 1 (1. Documents) when focusUpload is true on a loaded return", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps({ startWithSample: true, focusUpload: true })));
    await actUntil(() => dom.container.querySelector(".dropzone"));
    expect(buttonByText(dom, "1. Documents").getAttribute("aria-selected")).toBe("true");
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
  });

  it("switches to Step 1 (1. Documents) when files are dragged onto the window", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps({ startWithSample: true })));
    await actUntil(() => dom.container.querySelector(".tabs"));
    expect(buttonByText(dom, "1. Documents").getAttribute("aria-selected")).toBe("false");

    const dragEvent = new Event("dragenter", { bubbles: true });
    Object.defineProperty(dragEvent, "dataTransfer", { value: { types: ["Files"] }, configurable: true });
    await act(async () => {
      window.dispatchEvent(dragEvent);
    });
    await actUntil(() => dom.container.querySelector(".dropzone"));

    expect(buttonByText(dom, "1. Documents").getAttribute("aria-selected")).toBe("true");
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
  });

  it("switches to Step 1 (1. Documents) when QuickCheckPanel adds missing files and shows queued count", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps({ startWithSample: true })));
    await actUntil(() => dom.container.querySelector(".tabs"));
    expect(buttonByText(dom, "3. Results & Checks").getAttribute("aria-selected")).toBe("true");

    const input = q<HTMLInputElement>(dom, 'input[aria-label="Add missing documents"]');
    const file = new File(["1099"], "1099-int.pdf", { type: "application/pdf" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await actUntil(() => (buttonByText(dom, "1. Documents").getAttribute("aria-selected") === "true" ? true : null));

    const docsTab = buttonByText(dom, "1. Documents");
    expect(docsTab.getAttribute("aria-selected")).toBe("true");
    expect(docsTab.textContent).toContain("1 queued");
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
  });

  it("switches to Step 2 (2. Review) on snapshot restore", async () => {
    const dom = await mountDom(createElement(Workspace, workspaceProps({ startWithSample: true })));
    await actUntil(() => dom.container.querySelector(".tabs"));
    await click(buttonByText(dom, "1. Documents"));
    await actUntil(() => dom.container.querySelector('[data-testid="snapshot-file-input"]'));
    expect(buttonByText(dom, "1. Documents").getAttribute("aria-selected")).toBe("true");

    const options = { taxYear: 2025, filingStatus: "mfj", state: "OH", roundingMode: "cents" } as const;
    const saved = await serializeSnapshot({ options, taxInput: SAMPLE_2025_INPUT, confirmations: {}, importWarnings: [] });
    if (!saved.ok) throw new Error(saved.error);

    const input = q<HTMLInputElement>(dom, '[data-testid="snapshot-file-input"]');
    const file = new File([saved.value], "sample.taxharness.json", { type: "application/json" });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => {
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await actUntil(() => (buttonByText(dom, "2. Review").getAttribute("aria-selected") === "true" ? true : null));

    expect(buttonByText(dom, "2. Review").getAttribute("aria-selected")).toBe("true");
  });

  it("restores expanded upload panel when clearing the return", async () => {
    const win = new Window({ url: "http://localhost:5173/" });
    win.localStorage.removeItem(draftKeyForOwner(DEVICE_OWNER));
    const dom = await mountDom(createElement(Workspace, workspaceProps({ startWithSample: true })), win);
    await actUntil(() => dom.container.querySelector(".tabs"));
    expect(dom.container.querySelector(".dropzone")).toBeNull();

    await click(buttonByText(dom, "Clear return"));
    const clearDialog = await actUntil(() => dom.container.querySelector<HTMLElement>('[role="alertdialog"]'));
    const confirmClear = [...clearDialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Clear return")!;
    await click(confirmClear);
    await actUntil(() => dom.container.querySelector(".dropzone"));
    expect(dom.container.querySelector(".tabs")).toBeNull();
    expect(q(dom, ".dropzone").tagName).toBe("SECTION");
  });
});
