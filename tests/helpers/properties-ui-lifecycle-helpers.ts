import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vitest";

export interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}
export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}
export interface PendingFetch {
  url: string;
  init: RequestInit | undefined;
  signal: AbortSignal | undefined;
  resolve: (res: Response) => void;
  reject: (err: unknown) => void;
}
export function createControlledFetch() {
  const calls: PendingFetch[] = [];
  const fn = vi.fn<typeof fetch>((input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const d = deferred<Response>();
    calls.push({ url, init, signal: init?.signal ?? undefined, resolve: d.resolve, reject: d.reject });
    return d.promise;
  });
  vi.stubGlobal("fetch", fn);
  return { fn, calls };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
  render: (el: ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
  cleanup: () => Promise<void>;
}

export const activeSessions: DomSession[] = [];

export async function mountStrict(initial: ReactElement, url = "http://localhost:5173/"): Promise<DomSession> {
  const win = new Window({ url });
  const pendingFrames = new Map<number, ReturnType<typeof setTimeout>>();
  let nextFrameId = 1;
  let disposed = false;
  const cancelPendingFrames = () => {
    for (const timer of pendingFrames.values()) clearTimeout(timer);
    pendingFrames.clear();
  };
  const globals: Record<string, unknown> = {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    navigator: win.navigator,
    location: win.location,
    history: win.history,
    sessionStorage: win.sessionStorage,
    localStorage: win.localStorage,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLFormElement: win.HTMLFormElement,
    Element: win.Element,
    Node: win.Node,
    Text: win.Text,
    DocumentFragment: win.DocumentFragment,
    SVGElement: win.SVGElement,
    Event: win.Event,
    CustomEvent: win.CustomEvent,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: (cb: FrameRequestCallback) => {
      if (disposed) return 0;
      const id = nextFrameId++;
      const timer = setTimeout(() => {
        pendingFrames.delete(id);
        if (!disposed) cb(Date.now());
      }, 0);
      pendingFrames.set(id, timer);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      const timer = pendingFrames.get(id);
      if (timer !== undefined) {
        clearTimeout(timer);
        pendingFrames.delete(id);
      }
    },
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");

  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  let unmounted = false;

  const session: DomSession = {
    win,
    container: container as unknown as HTMLElement,
    root,
    render: async (el) => {
      await act(async () => {
        root.render(createElement(StrictMode, null, el));
      });
    },
    unmount: async () => {
      if (unmounted) return;
      unmounted = true;
      disposed = true;
      await act(async () => {
        cancelPendingFrames();
        await Promise.resolve();
        root.unmount();
        cancelPendingFrames();
        await Promise.resolve();
        await Promise.resolve();
      });
    },
    cleanup: async () => {
      const idx = activeSessions.indexOf(session);
      if (idx >= 0) activeSessions.splice(idx, 1);
      await session.unmount();
      cancelPendingFrames();
      await win.happyDOM.close();
    },
  };
  activeSessions.push(session);
  await session.render(initial);
  return session;
}

export function setInputValue(win: Window, input: Element, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new win.Event("input", { bubbles: true }) as unknown as Event);
  input.dispatchEvent(new win.Event("change", { bubbles: true }) as unknown as Event);
}

export function findButton(container: HTMLElement, label: string): HTMLButtonElement {
  const match = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes(label));
  if (!match) throw new Error(`Button containing "${label}" not found`);
  return match as HTMLButtonElement;
}

export async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

export let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
  while (activeSessions.length > 0) {
    await activeSessions.pop()!.cleanup();
  }
  expect(consoleErrorSpy).not.toHaveBeenCalled();
  consoleErrorSpy.mockRestore();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
