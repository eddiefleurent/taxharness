import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEVICE_OWNER, draftKeyForOwner } from "../../src/ui/draft/draft-keys.js";
import { saveDraft } from "../../src/ui/draft/draft-store.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const sessions: DomSession[] = [];

async function mountWorkspace(el: ReactElement): Promise<DomSession> {
  const win = new Window({ url: "http://localhost:5173/" });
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
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as never);
  const session: DomSession = { win, container: container as unknown as HTMLElement, root };
  sessions.push(session);
  await act(async () => root.render(el));
  return session;
}

function stubNetwork(): string[] {
  const calls: string[] = [];
  const reply = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = String(input);
    calls.push(url);
    return reply({ error: "unexpected_route" }, 404);
  });
  return calls;
}

async function settle(ms = 10): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((button) => button.textContent?.includes(text));
  if (!found) throw new Error(`Missing button "${text}"`);
  return found as unknown as HTMLButtonElement;
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
  });
  await settle();
}

async function selectValue(win: Window, selector: string, value: string): Promise<void> {
  const el = document.querySelector(selector) as unknown as HTMLSelectElement;
  if (!el) throw new Error(`Missing select ${selector}`);
  await act(async () => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

async function waitForFileInput(container: HTMLElement): Promise<HTMLInputElement> {
  for (let i = 0; i < 60; i++) {
    const found = container.querySelector<HTMLInputElement>('.dropzone input[type="file"][multiple]');
    if (found) return found;
    await settle();
  }
  throw new Error("Missing dropzone file input");
}

const workspaceEl = () => createElement(Workspace, { startWithSample: false, focusUpload: false, onHome: () => undefined });

let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(async () => {
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  for (const session of sessions.splice(0)) {
    await act(async () => session.root.unmount());
    await session.win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["local", "cross-tab", "owner", "resume"])(
  "leaving a return (%s) discards the pending file queue and upload consent",
  async (mode) => {
    const calls = stubNetwork();
    const { win, container, root } = await mountWorkspace(workspaceEl());
    await selectValue(win, 'select[aria-label="Filing status"]', "single");
    await selectValue(win, 'select[aria-label="State"]', "NC");
    await click(buttonByText(container, "Start blank return"));
    async function addPage() {
      if (!container.querySelector('.dropzone input[type="file"][multiple]')) {
        const docsTab = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "1. Documents");
        if (docsTab) await click(docsTab);
      }
      const input = await waitForFileInput(container);
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [new File(["synthetic"], "page.pdf", { type: "application/pdf" })],
      });
      await act(async () => {
        input.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
      });
      await settle();
    }
    await addPage();
    const consent = () => container.querySelector<HTMLInputElement>("#upload-privacy-consent")!;
    await click(consent());
    expect(consent().checked).toBe(true);
    if (mode === "resume") {
      const options = { taxYear: 2026, filingStatus: "mfj", state: "NC", roundingMode: "cents" } as const;
      saveDraft({ taxInput: { ...options, w2s: [] }, options, confirmations: {}, importWarnings: [] }, win.localStorage, {
        ownerId: DEVICE_OWNER,
        isSample: false,
      });
      await act(async () => {
        root.render(createElement(Workspace, { ...workspaceEl().props, resumeRequested: true, seedKey: 1 }));
      });
    } else if (mode === "cross-tab") {
      await act(async () => {
        win.dispatchEvent(new win.StorageEvent("storage", { key: draftKeyForOwner(DEVICE_OWNER) }));
      });
    } else if (mode === "owner") {
      await act(async () => {
        root.render(createElement(Workspace, { ...workspaceEl().props, ownerId: "next-user" }));
      });
    } else {
      await click(buttonByText(container, "Clear return"));
      await click(buttonByText(container.querySelector<HTMLElement>('[role="alertdialog"]')!, "Clear return"));
    }
    expect(container.textContent).not.toContain("page.pdf");
    await addPage();
    expect(consent().checked).toBe(false);
    expect(calls.filter((url) => url.includes("/ingest"))).toEqual([]);
  },
);
