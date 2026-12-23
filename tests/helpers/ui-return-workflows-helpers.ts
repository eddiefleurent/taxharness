import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

export interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
  render: (el: ReactElement) => Promise<void>;
  cleanup: () => Promise<void>;
}

export const sessions: DomSession[] = [];

export async function mountDom(el: ReactElement): Promise<DomSession> {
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
    "Element",
    "Node",
    "Text",
    "Event",
    "CustomEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const k of keys) vi.stubGlobal(k, k === "window" ? win : (win as unknown as Record<string, unknown>)[k]);
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  const { createRoot } = await import("react-dom/client");
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  let unmounted = false;
  const session: DomSession = {
    win,
    container: container as unknown as HTMLElement,
    root,
    render: async (next) => {
      await act(async () => root.render(createElement(StrictMode, null, next)));
    },
    cleanup: async () => {
      const idx = sessions.indexOf(session);
      if (idx >= 0) sessions.splice(idx, 1);
      if (!unmounted) {
        unmounted = true;
        await act(async () => root.unmount());
      }
      await win.happyDOM.close();
    },
  };
  sessions.push(session);
  await session.render(el);
  return session;
}

export function setValue(win: Window, el: Element, value: string, tag: "input" | "select" = "input") {
  const proto = tag === "select" ? win.HTMLSelectElement.prototype : win.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, value);
  el.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  el.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
}

export function buttonByText(container: HTMLElement, label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!found) throw new Error(`Button "${label}" not found`);
  return found as HTMLButtonElement;
}

export let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  while (sessions.length > 0) await sessions.pop()!.cleanup();
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
