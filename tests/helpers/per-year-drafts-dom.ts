import { Window } from "happy-dom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";

export const OPTIONS_2025: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" };
export const OPTIONS_2024: ReturnOptions = { taxYear: 2024, filingStatus: "single", state: "NC", roundingMode: "cents" };

export const DRAFT_2025: TaxReturnInputDraft = {
  ...SAMPLE_2025_INPUT,
  taxYear: 2025,
  w2s: [
    {
      id: "w2-2025",
      owner: "primary",
      employer: "Alpha 2025 Corp",
      box1WagesCents: 120_000_00,
      box2FedWithheldCents: 21_000_00,
      state: "NC",
      box17StateWithheldCents: 5_000_00,
    },
  ],
  capitalLots: [],
};

export const DRAFT_2024: TaxReturnInputDraft = {
  ...SAMPLE_2025_INPUT,
  taxYear: 2024,
  filingStatus: "single",
  w2s: [
    {
      id: "w2-2024",
      owner: "primary",
      employer: "Beta 2024 LLC",
      box1WagesCents: 95_000_00,
      box2FedWithheldCents: 15_000_00,
      state: "NC",
      box17StateWithheldCents: 3_800_00,
    },
  ],
  capitalLots: [],
};

export interface DomHandle {
  win: Window;
  container: HTMLDivElement;
  root: Root;
}

const openHandles: DomHandle[] = [];

export function createDom(url = "http://localhost/"): DomHandle {
  const win = new Window({ url });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", win.localStorage);
  vi.stubGlobal("sessionStorage", win.sessionStorage);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("Event", win.Event);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
}

export async function cleanupDoms(): Promise<void> {
  while (openHandles.length > 0) {
    const handle = openHandles.pop();
    if (!handle) continue;
    await act(async () => handle.root.unmount());
    handle.win.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
}

export function stubApiFetch() {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
}

export async function waitFor(predicate: () => boolean, timeoutMs = 15_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

export function buttonByText(root: DomHandle["container"], text: string): HTMLButtonElement {
  const match = [...root.querySelectorAll("button")].find((button) => button.textContent?.trim() === text);
  if (!match) throw new Error(`Button not found: ${text}`);
  return match;
}

export function selectByLabel(root: DomHandle["container"], label: string): HTMLSelectElement {
  const match = [...root.querySelectorAll("select")].find((select) => select.getAttribute("aria-label") === label);
  if (!match) throw new Error(`Select not found: ${label}`);
  return match;
}

export function changeSelect(select: HTMLSelectElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new window.Event("change", { bubbles: true }));
}

export const BASE_WORKSPACE_PROPS = { startWithSample: false, focusUpload: false, onHome: () => undefined };

export function dispatchBeforeUnload(win: Window): { defaultPrevented: boolean } {
  const event = new win.Event("beforeunload", { cancelable: true });
  Object.defineProperty(event, "returnValue", { writable: true, value: undefined });
  win.dispatchEvent(event);
  return event;
}
