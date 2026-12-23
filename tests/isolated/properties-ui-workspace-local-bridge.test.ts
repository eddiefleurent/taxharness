import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stopActiveUiBridge } from "../../src/mcp/bridge/tools.js";
import { bridgeLaunchUrl, configuredUiOrigins, startUiBridge, type UiBridge } from "../../src/mcp/bridge/ui-bridge.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { headInput, NOW, ORIGIN } from "../helpers/mcp-ui-bridge.js";

const BASE_WORKSPACE_PROPS = { startWithSample: false, focusUpload: false, onHome: () => undefined };

async function waitFor(predicate: () => boolean, timeoutMs = 2500): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

function buttonByText(root: HTMLElement, text: string): HTMLButtonElement {
  const match = [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  if (!match) throw new Error(`Button not found: ${text}`);
  return match;
}

function selectByLabel(root: HTMLElement, label: string): HTMLSelectElement {
  const match = [...root.querySelectorAll("select")].find((select) => select.getAttribute("aria-label") === label);
  if (!match) throw new Error(`Select not found: ${label}`);
  return match;
}

function changeSelect(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
}

function dispatchBeforeUnload(win: Window): { defaultPrevented: boolean } {
  const event = new win.Event("beforeunload", { cancelable: true });
  Object.defineProperty(event, "returnValue", { writable: true, value: undefined });
  win.dispatchEvent(event);
  return event;
}

const roots: string[] = [];
const bridges: UiBridge[] = [];
const mounted: Array<{ win: Window; root: Root }> = [];

const LIVE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "NC",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w2-a", owner: "primary", employer: "Acme Corp", box1WagesCents: 16_000_000, box2FedWithheldCents: 2_400_000 }],
};

async function createLiveWorkspace(): Promise<{ root: string; id: string; bridge: UiBridge }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-ws-bridge-")));
  roots.push(root);
  const opened = await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "live", input: LIVE_INPUT }, { root, now: NOW });
  expect(opened.isError).toBeUndefined();
  const started = await startUiBridge({ workspace: "live", root, origins: configuredUiOrigins(""), now: NOW });
  if (!started.ok) throw new Error(started.error);
  bridges.push(started.bridge);
  return { root, id: "live", bridge: started.bridge };
}

function setInputValue(win: Window, input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function findBox1WagesInput(container: HTMLElement): HTMLInputElement {
  const labels = [...container.querySelectorAll("label.review-field")];
  const label = labels.find((el) => el.textContent?.includes("Box 1 wages"));
  const input = label?.querySelector("input");
  if (!input) throw new Error("Box 1 wages input not found");
  return input;
}

async function mountLiveWorkspace(bridge: UiBridge) {
  const win = new Window({ url: bridgeLaunchUrl(bridge, ORIGIN) });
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
    "HTMLTextAreaElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "KeyboardEvent",
    "CustomEvent",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ win, root });
  await act(async () => {
    root.render(createElement(Workspace, { ...BASE_WORKSPACE_PROPS, ownerId: "user-a", canAutoRestore: false }));
  });
  await waitFor(() => container.textContent?.includes('Live-linked to local workspace "live"') === true, 5000);
  await waitFor(() => [...container.querySelectorAll("button")].some((el) => el.textContent?.includes("2. Review")), 5000);
  return { win, container, root };
}

async function openReviewTab(container: HTMLElement) {
  const reviewTab = [...container.querySelectorAll("button")].find((el) => el.textContent?.includes("2. Review"));
  if (!reviewTab) throw new Error("Review tab not found");
  await act(async () => {
    reviewTab.click();
  });
  await waitFor(() => [...container.querySelectorAll("label.review-field")].some((el) => el.textContent?.includes("Box 1 wages")), 5000);
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await stopActiveUiBridge();
  for (const bridge of bridges.splice(0)) await bridge.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Workspace live-bridge unload flush and navigation guards", () => {
  it("does not warn on beforeunload or show browser draft opt-in for a clean live-linked Workspace", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);

    expect(dom.container.querySelector('[data-testid="draft-opt-in"]')).toBeNull();
    expect(dom.win.localStorage.length).toBe(0);

    const event = dispatchBeforeUnload(dom.win);
    expect(event.defaultPrevented).toBe(false);
  });

  it("flushes a debounced W-2 Box 1 quick-edit synchronously on immediate pagehide within 400ms", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);
    await openReviewTab(dom.container);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const box1Input = findBox1WagesInput(dom.container);
    await act(async () => {
      setInputValue(dom.win, box1Input, "199999.00");
    });

    let beforeUnload = { defaultPrevented: true };
    await act(async () => {
      beforeUnload = dispatchBeforeUnload(dom.win);
      dom.win.dispatchEvent(new dom.win.Event("pagehide"));
    });
    expect(beforeUnload.defaultPrevented).toBe(false);
    const keepaliveCall = fetchSpy.mock.calls.find(([url, init]) => String(url).endsWith("/v1/workspace/edit") && init?.keepalive === true);
    expect(keepaliveCall).not.toBeUndefined();

    let persistedWagesCents = 0;
    for (let tries = 0; tries < 40; tries += 1) {
      const { w2s } = await headInput(ws);
      persistedWagesCents = Array.isArray(w2s) ? w2s[0]?.box1WagesCents : 0;
      if (persistedWagesCents === 19_999_900) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    expect(persistedWagesCents).toBe(19_999_900);
    expect(dom.win.localStorage.length).toBe(0);
  });

  it("flushes a debounced quick-edit synchronously on hidden visibilitychange within 400ms", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);
    await openReviewTab(dom.container);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const box1Input = findBox1WagesInput(dom.container);
    await act(async () => {
      setInputValue(dom.win, box1Input, "175000.00");
    });

    await act(async () => {
      Object.defineProperty(dom.win.document, "visibilityState", { configurable: true, value: "hidden" });
      dom.win.document.dispatchEvent(new dom.win.Event("visibilitychange"));
    });

    const keepaliveCall = fetchSpy.mock.calls.find(([url, init]) => String(url).endsWith("/v1/workspace/edit") && init?.keepalive === true);
    expect(keepaliveCall).not.toBeUndefined();

    let persistedWagesCents = 0;
    for (let tries = 0; tries < 40; tries += 1) {
      const { w2s } = await headInput(ws);
      persistedWagesCents = Array.isArray(w2s) ? w2s[0]?.box1WagesCents : 0;
      if (persistedWagesCents === 17_500_000) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    expect(persistedWagesCents).toBe(17_500_000);
  });

  it("warns on beforeunload and year switch when a review field is edited to an invalid state", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);
    await openReviewTab(dom.container);

    const box1Input = findBox1WagesInput(dom.container);
    await act(async () => {
      setInputValue(dom.win, box1Input, "not-a-number");
    });
    expect(box1Input.getAttribute("aria-invalid")).toBe("true");

    const invalidEvent = dispatchBeforeUnload(dom.win);
    expect(invalidEvent.defaultPrevented).toBe(true);

    const yearSelect = selectByLabel(dom.container, "Tax year");
    await act(async () => {
      changeSelect(yearSelect, "2024");
    });
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    expect(yearSelect.value).toBe("2025");

    await act(async () => buttonByText(dom.container, "Cancel").click());
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === false);
  });

  it("warns on beforeunload and prompts on year switch when the bridge connection is lost", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);

    await ws.bridge.close();
    await waitFor(() => dom.container.textContent?.includes("no longer saved to the workspace") === true, 10_000);

    const lostEvent = dispatchBeforeUnload(dom.win);
    expect(lostEvent.defaultPrevented).toBe(true);

    const yearSelect = selectByLabel(dom.container, "Tax year");
    await act(async () => {
      changeSelect(yearSelect, "2024");
    });
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    expect(yearSelect.value).toBe("2025");
  }, 15_000);

  it("switches tax years cleanly without a false dialog on a clean live-linked Workspace", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);

    const yearSelect = selectByLabel(dom.container, "Tax year");
    await act(async () => {
      changeSelect(yearSelect, "2024");
    });

    await waitFor(() => yearSelect.value === "2024");
    expect(dom.container.textContent?.includes("Switch to 2024 return?")).toBe(false);
  });

  it("flushes a pending valid quick-edit before switching tax years on a live-linked Workspace", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);
    await openReviewTab(dom.container);

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const box1Input = findBox1WagesInput(dom.container);
    await act(async () => {
      setInputValue(dom.win, box1Input, "188888.00");
    });

    const yearSelect = selectByLabel(dom.container, "Tax year");
    await act(async () => {
      changeSelect(yearSelect, "2024");
    });

    await waitFor(() => yearSelect.value === "2024");
    expect(dom.container.textContent?.includes("Switch to 2024 return?")).toBe(false);

    const keepaliveCall = fetchSpy.mock.calls.find(([url, init]) => String(url).endsWith("/v1/workspace/edit") && init?.keepalive === true);
    expect(keepaliveCall).not.toBeUndefined();

    let persistedWagesCents = 0;
    for (let tries = 0; tries < 40; tries += 1) {
      const { w2s } = await headInput(ws);
      persistedWagesCents = Array.isArray(w2s) ? w2s[0]?.box1WagesCents : 0;
      if (persistedWagesCents === 18_888_800) break;
      await new Promise((resolveWait) => setTimeout(resolveWait, 50));
    }
    expect(persistedWagesCents).toBe(18_888_800);
  });

  it("still warns on beforeunload and prompts on year switch when local files are queued on a live-linked Workspace", async () => {
    const ws = await createLiveWorkspace();
    const dom = await mountLiveWorkspace(ws.bridge);

    const docsTab = [...dom.container.querySelectorAll("button")].find((el) => el.textContent?.includes("1. Documents"));
    if (!docsTab) throw new Error("Documents tab not found");
    await act(async () => {
      docsTab.click();
    });
    await waitFor(() => dom.container.querySelector(".dropzone") !== null, 5000);

    const file = new dom.win.File(["w2 csv"], "w2.csv", { type: "text/csv" });
    const dropEvent = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files: [file] } });
    await act(async () => {
      dom.container.querySelector(".dropzone")?.dispatchEvent(dropEvent);
    });
    await waitFor(() => dom.container.textContent?.includes("w2.csv") === true, 5000);

    const queuedEvent = dispatchBeforeUnload(dom.win);
    expect(queuedEvent.defaultPrevented).toBe(true);

    const yearSelect = selectByLabel(dom.container, "Tax year");
    await act(async () => {
      changeSelect(yearSelect, "2024");
    });
    await waitFor(() => dom.container.textContent?.includes("Switch to 2024 return?") === true);
    expect(yearSelect.value).toBe("2025");
  });
});
