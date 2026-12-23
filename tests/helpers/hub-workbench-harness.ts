import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, vi } from "vitest";
import { createApp } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { Workspace, type WorkspaceProps } from "../../src/ui/workbench/Workspace.js";
import { createHouseholdWithReturn } from "../../src/workspace/hub.js";
import { actUntil } from "./act-settle.js";
import { mountDom, setValue } from "./ui-workspace-ux-e2e-helpers.js";

const app = createApp();
const ORIGIN = "http://127.0.0.1:8787";
const WAIT_MS = 5000;
const cleanups: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

export const HUB_RETURN: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
};

export function serveHub(root: string, path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("host", "127.0.0.1:8787");
  return Promise.resolve(app.fetch(new Request(`${ORIGIN}${path}`, { ...init, headers }), { TAXHARNESS_HUB_ROOT: root }));
}

export function hubEventSource(root: string, streams: Set<object>) {
  return class {
    readyState = 0;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    private readonly abort = new AbortController();
    constructor(path: string) {
      streams.add(this);
      void this.pump(path);
    }
    private async pump(path: string): Promise<void> {
      const response = await serveHub(root, path, { signal: this.abort.signal });
      const decoder = new TextDecoder();
      let pending = "";
      for await (const chunk of response.body ?? []) {
        pending += decoder.decode(chunk, { stream: true });
        const frames = pending.split("\n\n");
        pending = frames.pop() ?? "";
        for (const frame of frames) if (frame.startsWith("data: ")) this.onmessage?.({ data: frame.slice(6) });
      }
    }
    close(): void {
      this.readyState = 2;
      this.abort.abort();
      streams.delete(this);
    }
  };
}

export const byTestId = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(`[data-testid="${id}"]`);
const button = (label: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(label)) ?? null;

export async function press(find: () => HTMLElement | null): Promise<void> {
  const target = await actUntil(find, WAIT_MS);
  await act(async () => target.click());
}
export const pressButton = (label: string) => press(() => button(label));
export const pressInDialog = (label: string) =>
  press(() => {
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]');
    return dialog && button(label, dialog);
  });
export const waitFor = (ready: () => boolean) => actUntil(() => (ready() ? true : null), WAIT_MS);

export async function typeInto(testId: string, text: string): Promise<void> {
  await setValue(await actUntil(() => byTestId(testId), WAIT_MS), text);
}

export const wagesInput = () =>
  [...document.querySelectorAll("label.review-field")].find((el) => el.textContent?.includes("Box 1 wages"))?.querySelector("input") ??
  null;

export async function typeWages(text: string): Promise<void> {
  await pressButton("2. Review");
  await setValue(await actUntil(wagesInput, WAIT_MS), text);
}

export function createHubWorkbench() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-hub-workbench-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const streams = new Set<object>();
  const server = { offline: false };
  const win = new Window({ url: `${ORIGIN}/` });
  cleanups.push(() => win.happyDOM.close());
  let leave: () => Promise<void> = async () => undefined;
  cleanups.push(() => leave());
  const mount = async (props: Partial<WorkspaceProps> = {}) => {
    vi.stubGlobal("fetch", async (path: string, init: RequestInit = {}) => {
      requests.push(`${init.method ?? "GET"} ${path}`);
      if (server.offline) throw new TypeError("offline");
      return serveHub(root, path, init);
    });
    vi.stubGlobal("EventSource", hubEventSource(root, streams));
    const defaults = { startWithSample: false, focusUpload: false, canAutoRestore: true, onHome: () => undefined };
    const dom = await mountDom(createElement(Workspace, { ...defaults, ...props }), win);
    leave = async () => {
      leave = async () => undefined;
      await act(async () => dom.root.unmount());
      dom.container.remove();
    };
  };
  return {
    root,
    win,
    requests,
    streams,
    server,
    mount,
    async leavePage(): Promise<void> {
      await act(async () => win.dispatchEvent(new win.Event("pagehide")));
      await leave();
    },
    create: (label: string, input: TaxReturnInputDraft = HUB_RETURN) =>
      createHouseholdWithReturn(root, {
        householdLabel: label,
        taxYear: input.taxYear,
        label,
        input: { ...input },
        now: "2026-01-01T00:00:00.000Z",
      }).entry.workspaceId,
    async open(id: string): Promise<void> {
      await pressButton("Returns Hub");
      const row = await actUntil(() => byTestId(`hub-return-${id}`), WAIT_MS);
      await press(() => button("Open", row));
      await waitFor(() => document.querySelector('[role="dialog"]') === null);
    },
  };
}
