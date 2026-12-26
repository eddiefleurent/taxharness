import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppProps } from "../../src/ui/App.js";
import { clearPreloadReloadGuard, PRELOAD_RELOAD_KEY, registerPreloadErrorRecovery } from "../../src/ui/chunk-recovery.js";
import { ErrorBoundary } from "../../src/ui/components/ErrorBoundary.js";
import { LazyBoundary, type LazyModuleLoader } from "../../src/ui/components/LazyBoundary.js";
import { WorkspaceBoundary } from "../../src/ui/LazyBoundaries.js";
import type { WorkspaceProps } from "../../src/ui/workbench/Workspace.js";

interface DomHandle {
  win: Window;
  container: ReturnType<Window["document"]["createElement"]>;
  root: Root;
}

const openHandles: DomHandle[] = [];

function createDom(url = "http://localhost/"): DomHandle {
  const win = new Window({ url });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("navigator", win.navigator);
  vi.stubGlobal("localStorage", win.localStorage);
  vi.stubGlobal("sessionStorage", win.sessionStorage);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("Element", win.Element);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as never);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
}

function stubApi() {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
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

function findButtonOrNull(container: DomHandle["container"], text: string) {
  return [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text) ?? null;
}

function findButton(container: DomHandle["container"], text: string): HTMLButtonElement {
  const match = findButtonOrNull(container, text);
  if (!match) throw new Error(`Missing button "${text}"`);
  return match as unknown as HTMLButtonElement;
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

describe("ErrorBoundary and LazyBoundary", () => {
  it("catches render errors without leaking internal details and resets via callback or resetKeys", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dom = createDom();
    let shouldThrow = true;

    function Fragile() {
      if (shouldThrow) throw new Error("SECRET_INTERNAL_CODE /src/ui/secret.tsx:42");
      return createElement("p", null, "Recovered content");
    }

    await act(async () => {
      dom.root.render(createElement(ErrorBoundary, { resetKeys: ["a"] }, createElement(Fragile)));
    });

    const alert = dom.container.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Something went wrong");
    expect(dom.container.textContent).not.toContain("SECRET_INTERNAL_CODE");
    expect(dom.container.textContent).not.toContain("/src/ui/secret.tsx");

    shouldThrow = false;
    await act(async () => {
      dom.root.render(createElement(ErrorBoundary, { resetKeys: ["b"] }, createElement(Fragile)));
    });
    expect(dom.container.textContent).toContain("Recovered content");
  });

  it("re-executes dynamic import on retry instead of reusing a rejected React.lazy promise", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dom = createDom();
    let calls = 0;
    const loader = () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("chunk failed"));
      return Promise.resolve({ default: () => createElement("p", null, "Loaded lazy module") });
    };

    await act(async () => {
      dom.root.render(
        createElement(LazyBoundary, {
          loader,
          componentProps: {},
          pendingFallback: createElement("span", null, "Loading"),
          errorFallback: ({ retry }) =>
            createElement("div", { role: "alert" }, createElement("button", { type: "button", onClick: retry }, "Retry module")),
        }),
      );
    });

    await waitFor(() => dom.container.querySelector('[role="alert"]') !== null);
    expect(calls).toBe(1);

    await act(async () => findButton(dom.container, "Retry module").click());
    await waitFor(() => dom.container.textContent?.includes("Loaded lazy module") ?? false);
    expect(calls).toBe(2);
  });
});

describe("stale-chunk preload error recovery", () => {
  it("reloads once, blocks automatic reloads after a post-reload error, and clears the guard only after a stable window", () => {
    const dom = createDom();
    const storage = dom.win.sessionStorage as unknown as Storage;
    let reloadCount = 0;
    let nowMs = 1_000;
    const timers: Array<{ callback: () => void; delayMs: number; cancelled: boolean }> = [];
    const register = () =>
      registerPreloadErrorRecovery({
        target: dom.win as unknown as Window,
        storage,
        reload: () => {
          reloadCount += 1;
        },
        now: () => nowMs,
        scheduleTimeout: (callback, delayMs) => {
          const timer = { callback, delayMs, cancelled: false };
          timers.push(timer);
          return timer;
        },
        cancelTimeout: (timer) => {
          (timer as { cancelled: boolean }).cancelled = true;
        },
      });
    const dispatchPreloadError = () => {
      const event = new dom.win.Event("vite:preloadError", { cancelable: true });
      dom.win.dispatchEvent(event);
      return event;
    };

    const unregisterFirst = register();
    const first = dispatchPreloadError();
    expect(first.defaultPrevented).toBe(true);
    expect(reloadCount).toBe(1);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("1000");

    const second = dispatchPreloadError();
    expect(second.defaultPrevented).toBe(false);
    expect(reloadCount).toBe(1);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("1000");
    unregisterFirst();

    nowMs = 2_000;
    const unregisterFailed = register();
    expect(timers).toHaveLength(1);
    expect(timers[0]?.delayMs).toBe(9_000);
    const afterFailedReload = dispatchPreloadError();
    expect(afterFailedReload.defaultPrevented).toBe(false);
    expect(reloadCount).toBe(1);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("1000:failed");
    expect(timers[0]?.cancelled).toBe(true);
    timers[0]?.callback();
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("1000:failed");
    unregisterFailed();

    clearPreloadReloadGuard(storage);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBeNull();

    nowMs = 20_000;
    const unregisterAttempt = register();
    expect(dispatchPreloadError().defaultPrevented).toBe(true);
    expect(reloadCount).toBe(2);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("20000");
    unregisterAttempt();

    nowMs = 29_000;
    const unregisterWindow = register();
    expect(timers).toHaveLength(2);
    expect(timers.at(-1)?.delayMs).toBe(1_000);
    expect(dispatchPreloadError().defaultPrevented).toBe(false);
    expect(reloadCount).toBe(2);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("20000:failed");
    expect(timers.at(-1)?.cancelled).toBe(true);
    timers.at(-1)?.callback();
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("20000:failed");
    unregisterWindow();

    clearPreloadReloadGuard(storage);
    nowMs = 40_000;
    const unregisterStableAttempt = register();
    expect(dispatchPreloadError().defaultPrevented).toBe(true);
    expect(reloadCount).toBe(3);
    unregisterStableAttempt();

    nowMs = 45_000;
    const unregisterStable = register();
    expect(timers).toHaveLength(3);
    expect(timers.at(-1)?.delayMs).toBe(5_000);
    timers.at(-1)?.callback();
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBeNull();
    expect(dispatchPreloadError().defaultPrevented).toBe(true);
    expect(reloadCount).toBe(4);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("45000");
    unregisterStable();

    nowMs = 60_000;
    const unregisterExpired = register();
    expect(timers).toHaveLength(3);
    expect(dispatchPreloadError().defaultPrevented).toBe(true);
    expect(reloadCount).toBe(5);
    expect(storage.getItem(PRELOAD_RELOAD_KEY)).toBe("60000");
    unregisterExpired();
  });

  it("does not reload or prevent default when storage is unavailable, throws, or fails read-back", () => {
    const dom = createDom();
    let reloadCount = 0;
    const reload = () => {
      reloadCount += 1;
    };
    const dispatchPreloadError = () => {
      const event = new dom.win.Event("vite:preloadError", { cancelable: true });
      dom.win.dispatchEvent(event);
      return event;
    };

    const unregisterNull = registerPreloadErrorRecovery({ target: dom.win as unknown as Window, storage: null, reload, now: () => 1000 });
    expect(dispatchPreloadError().defaultPrevented).toBe(false);
    expect(reloadCount).toBe(0);
    unregisterNull();

    const throwingStorage: Storage = {
      getItem: () => null,
      setItem: () => {
        const error = new Error("denied");
        error.name = "SecurityError";
        throw error;
      },
      removeItem: () => undefined,
      clear: () => undefined,
      key: () => null,
      length: 0,
    };
    const unregisterThrowing = registerPreloadErrorRecovery({
      target: dom.win as unknown as Window,
      storage: throwingStorage,
      reload,
      now: () => 2000,
    });
    expect(dispatchPreloadError().defaultPrevented).toBe(false);
    expect(reloadCount).toBe(0);
    unregisterThrowing();

    const unreadableStorage: Storage = { ...throwingStorage, setItem: () => undefined };
    const unregisterUnreadable = registerPreloadErrorRecovery({
      target: dom.win as unknown as Window,
      storage: unreadableStorage,
      reload,
      now: () => 3000,
    });
    expect(dispatchPreloadError().defaultPrevented).toBe(false);
    expect(reloadCount).toBe(0);
    unregisterUnreadable();
  });
});

describe("scoped lazy boundaries in App", () => {
  it("shows workspace recovery controls on Workspace chunk failure and recovers on retry", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubApi();
    const dom = createDom("http://localhost/");
    let workspaceCalls = 0;

    const props: AppProps = {
      lazyLoaders: {
        workspace: () => {
          workspaceCalls += 1;
          if (workspaceCalls === 1) return Promise.reject(new Error("aborted Workspace"));
          return import("../../src/ui/workbench/Workspace.js").then((m) => ({ default: m.Workspace }));
        },
      },
    };

    await act(async () => dom.root.render(createElement(App, props)));
    await waitFor(() => dom.container.textContent?.includes("Workspace unavailable") ?? false);

    expect(dom.container.querySelector('[role="alert"]')).not.toBeNull();
    expect(findButton(dom.container, "Retry loading workspace")).not.toBeNull();
    expect(findButton(dom.container, "Reload page")).not.toBeNull();
    expect(findButtonOrNull(dom.container, "Back to home")).toBeNull();

    await act(async () => findButton(dom.container, "Retry loading workspace").click());
    await waitFor(() => dom.container.querySelector(".workspace") !== null);
    expect(workspaceCalls).toBe(2);
  });

  it("resets the workspace boundary when the workspace becomes visible again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const dom = createDom("http://localhost/");
    let workspaceCalls = 0;
    const loader: LazyModuleLoader<WorkspaceProps> = () => {
      workspaceCalls += 1;
      if (workspaceCalls === 1) return Promise.reject(new Error("aborted Workspace"));
      return Promise.resolve({ default: () => createElement("p", null, "Workspace loaded after activation") });
    };
    const renderBoundary = (visible: boolean) =>
      createElement(WorkspaceBoundary, { visible, startWithSample: false, focusUpload: false, onHome: () => undefined, loader });

    await act(async () => dom.root.render(renderBoundary(false)));
    await waitFor(() => dom.container.textContent?.includes("Workspace unavailable") ?? false);
    expect(workspaceCalls).toBe(1);

    await act(async () => dom.root.render(renderBoundary(true)));
    await waitFor(() => dom.container.textContent?.includes("Workspace loaded after activation") ?? false);
    expect(workspaceCalls).toBe(2);
  });

  it("re-imports the LazyBoundaries chunk on retry when its loader rejects once", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    stubApi();
    const dom = createDom("http://localhost/");
    let boundaryCalls = 0;

    const props: AppProps = {
      lazyLoaders: {
        workspaceBoundary: () => {
          boundaryCalls += 1;
          if (boundaryCalls === 1) return Promise.reject(new Error("aborted LazyBoundaries"));
          return import("../../src/ui/LazyBoundaries.js").then((m) => ({ default: m.WorkspaceBoundary }));
        },
        workspace: () => import("../../src/ui/workbench/Workspace.js").then((m) => ({ default: m.Workspace })),
      },
    };

    await act(async () => dom.root.render(createElement(App, props)));
    await waitFor(() => dom.container.textContent?.includes("Workspace unavailable") ?? false);
    expect(boundaryCalls).toBe(1);
    expect(findButton(dom.container, "Reload page")).not.toBeNull();
    expect(findButtonOrNull(dom.container, "Back to home")).toBeNull();

    await act(async () => findButton(dom.container, "Retry loading workspace").click());
    await waitFor(() => dom.container.querySelector(".workspace") !== null);
    expect(boundaryCalls).toBe(2);
  });
});
