import { readFile } from "node:fs/promises";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type { PageAuditRecord } from "../../src/pipeline/types.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { PriorYearReturnSummary } from "../../src/tax/prior-return-summary.js";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import * as pdfLayout from "../../src/ui/upload/pdf-layout.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";

async function readCssWithImports(url: URL): Promise<string> {
  const source = await readFile(url, "utf8");
  const lines = source.split("\n");
  const resolved = await Promise.all(
    lines.map((line) => {
      const match = line.match(/^@import\s+["']([^"']+)["'];\s*$/);
      return match?.[1] ? readCssWithImports(new URL(match[1], url)) : Promise.resolve(line);
    }),
  );
  return resolved.join("\n");
}

export const WORKSPACE_STYLESHEETS = Promise.all([
  readCssWithImports(new URL("../../src/ui/styles/base.css", import.meta.url)),
  readCssWithImports(new URL("../../src/ui/styles/recovery.css", import.meta.url)),
  readCssWithImports(new URL("../../src/ui/workbench/workspace.css", import.meta.url)),
]);

export interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

export const sessions: DomSession[] = [];

export async function mountDom(
  el: ReactElement,
  existing?: Window,
  viewport?: { width: number; height: number; withStyles?: boolean },
): Promise<DomSession> {
  const win =
    existing ?? new Window({ url: "http://localhost:5173/", ...(viewport ? { width: viewport.width, height: viewport.height } : {}) });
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
  if (viewport?.withStyles) {
    for (const css of await WORKSPACE_STYLESHEETS) {
      const style = document.createElement("style");
      style.textContent = css;
      document.head.appendChild(style);
    }
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const session: DomSession = { win, container, root };
  sessions.push(session);
  await act(async () => root.render(createElement(StrictMode, null, el)));
  return session;
}

export function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`${what} not found`);
  return value;
}

export function q<T extends HTMLElement = HTMLElement>(dom: DomSession, selector: string): T {
  return must(dom.container.querySelector<T>(selector), selector);
}

export function all<T extends HTMLElement = HTMLElement>(dom: DomSession, selector: string): T[] {
  return [...dom.container.querySelectorAll<T>(selector)];
}

export function has(dom: DomSession, selector: string): boolean {
  return dom.container.querySelector(selector) !== null;
}

export function buttonByText(dom: DomSession, label: string, scope: HTMLElement = dom.container): HTMLButtonElement {
  return must(
    [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim().includes(label)),
    `button "${label}"`,
  );
}

export function hasButton(dom: DomSession, label: string): boolean {
  return [...dom.container.querySelectorAll("button")].some((b) => b.textContent?.trim() === label);
}

export async function settle() {
  for (let round = 0; round < 4; round += 1)
    await act(async () => {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(5);
      else await new Promise((r) => setTimeout(r, 5));
    });
}

export async function settleUntil(done: () => boolean) {
  for (let round = 0; round < 300 && !done(); round += 1) {
    await act(async () => {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(10);
      else await new Promise((r) => setTimeout(r, 10));
    });
  }
}

export async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await settle();
}

export async function setValue(el: Element, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

export async function pressEscape(dom: DomSession) {
  await act(async () => {
    dom.win.document.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await settle();
}

export const fileOf = (name: string, text: string, type: string): File => new File([text], name, { type });

export async function drop(dom: DomSession, files: File[]) {
  if (dom.container.querySelector(".tabs")) await click(tabButton(dom, "1. Documents"));
  if (files.some((f) => /\.pdf$/i.test(f.name))) vi.spyOn(pdfLayout, "extractBrowserPdfLayoutPages").mockResolvedValue(["Form W-2 2025"]);
  const event = Object.assign(new Event("drop", { bubbles: true, cancelable: true }), { dataTransfer: { files } });
  await act(async () => void q(dom, ".dropzone").dispatchEvent(event));
  await settle();
}

export async function pickMissing(dom: DomSession, files: File[]) {
  const input = q<HTMLInputElement>(dom, 'input[aria-label="Add missing documents"]');
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

export const INGEST_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  roundingMode: "cents",
  state: "NC",
  w2s: [{ id: "w2-acme", owner: "primary", employer: "Acme Corp", box1WagesCents: 230_000_00, box2FedWithheldCents: 60_000_00 }],
};

export const PRIOR_SUMMARY: PriorYearReturnSummary = {
  source: "form_1040_text",
  priorTaxYear: 2024,
  filingStatus: "mfj",
  dependentCount: 2,
  agiCents: 182_500_00,
  totalTaxCents: 41_250_00,
  shortTermLossCarryforwardCents: 0,
  longTermLossCarryforwardCents: 0,
  qbiLossCarryforwardCents: 0,
  charitableCarryoverCents: 0,
  detectedPayers: ["Fidelity", "Chase"],
  hadBrokerage: true,
  hadBankInterest: true,
  hadSideGig: false,
  hadRetirement: false,
};

export function auditRecord(filename: string, formType: "w2" | "noise", skipReason?: "prior_year_1040"): PageAuditRecord {
  return {
    filename,
    pageIndex: 0,
    skippedAsNoise: formType === "noise",
    modelUsed: null,
    escalated: false,
    recordsExtracted: formType === "w2" ? 1 : 0,
    totalCostUsd: 0,
    ...(skipReason ? { skipReason } : {}),
    triage: { formType, formTypeConfidence: 1, route: formType === "noise" ? "skip" : "extract", model: "test", costUsd: null },
  } as PageAuditRecord;
}

export function ingestPayload(withPrior: boolean): unknown {
  return {
    taxInput: INGEST_INPUT,
    result: calculateReturn(INGEST_INPUT),
    recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
    importWarnings: [],
    totalCostUsd: 0,
    audit: withPrior ? [auditRecord("w2-acme.pdf", "w2"), auditRecord("prior-2024-1040.pdf", "noise", "prior_year_1040")] : [],
    ...(withPrior ? { priorReturnSummary: PRIOR_SUMMARY } : {}),
  };
}

export function stubNetwork(payloads: unknown[] = []): string[] {
  const calls: string[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === "/api/ingest") return payloads.length > 0 ? reply(payloads.shift()) : reply({ error: "no payload queued" }, 500);
    return reply({ error: "unexpected route" }, 404);
  });
  return calls;
}

export function workspaceEl(overrides: Partial<WorkspaceProps> = {}): ReactElement {
  const props: WorkspaceProps = { startWithSample: false, focusUpload: false, onHome: () => undefined, ...overrides };
  return createElement(Workspace, props);
}

export const mountWorkspace = (
  existing?: Window,
  viewport?: { width: number; height: number; withStyles?: boolean },
  overrides?: Partial<WorkspaceProps>,
) => mountDom(workspaceEl(overrides), existing, viewport);
export const activeTab = (dom: DomSession) => q(dom, ".tabs button.active").textContent ?? "";
export const tabButton = (dom: DomSession, label: string) =>
  must(
    all<HTMLButtonElement>(dom, ".tabs button").find((b) => b.textContent?.includes(label)),
    `tab ${label}`,
  );
export const field = (dom: DomSession, label: string) =>
  must(
    all(dom, ".review-field").find((l) => l.querySelector(".review-label")?.textContent === label),
    label,
  ).querySelector("input") as HTMLInputElement;
export const draftStored = (dom: DomSession) => dom.win.localStorage.getItem(draftKeyForOwner(DEVICE_OWNER));
export const ingestCalls = (calls: string[]) => calls.filter((url) => url === "/api/ingest").length;
export const federalBalance = (dom: DomSession) => q(dom, '[aria-label="Return summary"]').textContent ?? "";
export const progress = (dom: DomSession) => q(dom, '[data-testid="sheet-progress"]').textContent ?? "";
export const entryBoxes = (dom: DomSession) => all<HTMLInputElement>(dom, '.sheet-table input[type="checkbox"]');
export const checkedLabels = (dom: DomSession) =>
  entryBoxes(dom)
    .filter((box) => box.checked)
    .map((box) => box.getAttribute("aria-label"));
export const tile = (dom: DomSession, id: string) => q(dom, `[data-testid="radar-tile-${id}"]`);

export let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  vi.useRealTimers();
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  const open = sessions.splice(0);
  for (const session of open) await act(async () => session.root.unmount());
  for (const win of new Set(open.map((session) => session.win))) await win.happyDOM.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
