import * as fc from "fast-check";
import { act, type ComponentType, createElement } from "react";
import { expect, it, vi } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { LazyBoundary, type LazyModuleLoader } from "../../src/ui/components/LazyBoundary.js";
import { WorkspaceLazyBoundary } from "../../src/ui/components/WorkspaceLazyBoundary.js";
import type DocumentWorkbench from "../../src/ui/review/DocumentWorkbench.js";
import { GuidedReviewWorkspace } from "../../src/ui/review/GuidedReviewWorkspace.js";
import TaxWaterfallChart from "../../src/ui/review/TaxWaterfallChart.js";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await Promise.resolve();
  }
}

async function mountDom() {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return { win, container, root };
}

async function closeDom(dom: Awaited<ReturnType<typeof mountDom>>) {
  await dom.win.happyDOM.close();
  vi.unstubAllGlobals();
}

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent?.trim() === text);
  if (!button) throw new Error(`Missing button: ${text}`);
  return button;
}

function blankInput() {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });
}

interface LabelProps {
  label: string;
}

it("reproduces a React act warning when LazyBoundary resolves a deferred chunk after unmount", async () => {
  const dom = await mountDom();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const deferred = createDeferred<{ default: ComponentType<LabelProps> }>();
    const loader: LazyModuleLoader<LabelProps> = () => deferred.promise;
    await act(async () => {
      dom.root.render(
        createElement(LazyBoundary<LabelProps>, {
          loader,
          componentProps: { label: "Late chunk" },
          pendingFallback: createElement("span", null, "Loading"),
          errorFallback: ({ retry }) => createElement("button", { type: "button", onClick: retry }, "Retry"),
        }),
      );
    });
    await act(async () => {
      dom.root.unmount();
    });
    deferred.resolve({ default: ({ label }: LabelProps) => createElement("p", null, label) });
    await flushMicrotasks();
    const messages = consoleError.mock.calls.map((args) => args.map(String).join(" "));
    expect(messages.some((message) => message.includes("suspended resource finished loading") && message.includes("act("))).toBe(true);
  } finally {
    consoleError.mockRestore();
    await closeDom(dom);
  }
});

it("drops post-unmount settlements with zero console.error and clears loader.cached on retry across randomized sequences", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom("resolve" as const, "reject" as const),
      fc.integer({ min: 1, max: 3 }),
      fc.boolean(),
      async (postUnmountOutcome, failuresBeforeSuccess, seedStaleCache) => {
        const dom = await mountDom();
        const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
          const pending = createDeferred<{ default: ComponentType<LabelProps> }>();
          const unmountLoader: LazyModuleLoader<LabelProps> = () => pending.promise;
          await act(async () => {
            dom.root.render(
              createElement(WorkspaceLazyBoundary<LabelProps>, {
                loader: unmountLoader,
                componentProps: { label: "unmounted" },
                pendingFallback: createElement("span", null, "Pending"),
                errorFallback: ({ retry }) => createElement("button", { type: "button", onClick: retry }, "Retry"),
              }),
            );
          });
          await act(async () => {
            dom.root.unmount();
          });
          if (postUnmountOutcome === "resolve") {
            pending.resolve({ default: ({ label }: { label: string }) => createElement("p", null, label) });
          } else {
            pending.reject(new Error("late chunk failure"));
          }
          await flushMicrotasks();
          expect(consoleError).toHaveBeenCalledTimes(0);
        } finally {
          consoleError.mockRestore();
          await closeDom(dom);
        }

        const retryDom = await mountDom();
        const retryConsoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
          let attempts = 0;
          const cacheObserved: Array<ComponentType<LabelProps> | undefined> = [];
          const staleComponent: ComponentType<LabelProps> = () => {
            throw new Error("stale cached component");
          };
          const goodComponent: ComponentType<LabelProps> = ({ label }) => createElement("p", { "data-testid": "loaded" }, label);
          const retryLoader: LazyModuleLoader<LabelProps> = () => {
            attempts += 1;
            cacheObserved.push(retryLoader.cached);
            if (attempts <= failuresBeforeSuccess) {
              return Promise.reject(new Error(`chunk failed attempt ${attempts}`));
            }
            return Promise.resolve({ default: goodComponent });
          };
          if (seedStaleCache) {
            retryLoader.cached = staleComponent;
          }
          await act(async () => {
            retryDom.root.render(
              createElement(WorkspaceLazyBoundary<LabelProps>, {
                loader: retryLoader,
                componentProps: { label: `ok-${failuresBeforeSuccess}` },
                pendingFallback: createElement("span", null, "Pending"),
                errorFallback: ({ retry }) => createElement("button", { type: "button", onClick: retry }, "Retry chunk"),
              }),
            );
          });
          if (seedStaleCache) {
            await vi.waitFor(() => buttonByText(retryDom.container, "Retry chunk"));
            await act(async () => {
              buttonByText(retryDom.container, "Retry chunk").click();
            });
            expect(retryLoader.cached).toBeUndefined();
          }
          for (let i = 0; i < failuresBeforeSuccess; i += 1) {
            await vi.waitFor(() => buttonByText(retryDom.container, "Retry chunk"));
            await act(async () => {
              buttonByText(retryDom.container, "Retry chunk").click();
            });
          }
          const loaded = await vi.waitFor(() => {
            const node = retryDom.container.querySelector('[data-testid="loaded"]');
            if (!node) throw new Error("Waiting for loaded component");
            return node;
          });
          expect(loaded.textContent).toBe(`ok-${failuresBeforeSuccess}`);
          expect(attempts).toBe(failuresBeforeSuccess + 1);
          expect(cacheObserved.every((entry) => entry === undefined)).toBe(true);
          expect(retryLoader.cached).toBe(goodComponent);
          if (!seedStaleCache) {
            expect(retryConsoleError).toHaveBeenCalledTimes(0);
          }
          await act(async () => {
            retryDom.root.unmount();
          });
        } finally {
          retryConsoleError.mockRestore();
          await closeDom(retryDom);
        }
      },
    ),
    { numRuns: 12, seed: 20270101 },
  );
});

it("produces zero console.error when ReturnResultsSection unmounts before waterfallLoader resolves and recovers on retry", async () => {
  const dom = await mountDom();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const { ReturnResultsHarness } = await import("../helpers/return-results-harness.js");
    const deferred = createDeferred<{ default: typeof TaxWaterfallChart }>();
    const waterfallLoader: LazyModuleLoader<Parameters<typeof TaxWaterfallChart>[0]> = () => deferred.promise;
    const input = blankInput();
    const noop = () => undefined;
    await act(async () => {
      dom.root.render(
        createElement(ReturnResultsHarness, {
          tab: "results",
          onTabChange: noop,
          taxInput: input,
          result: calculateReturn(input),
          readiness: null,
          reviewVersion: 0,
          openFindings: [],
          audit: [],
          importWarnings: [],
          totalCostUsd: null,
          transferLines: [],
          onJump: noop,
          onChange: noop,
          onOptionsChange: noop,
          onAddMissingFiles: noop,
          onConfirmFinding: noop,
          onAudit: noop,
          waterfallLoader,
        }),
      );
    });
    await act(async () => {
      dom.root.unmount();
    });
    deferred.resolve({ default: TaxWaterfallChart });
    await flushMicrotasks();
    expect(consoleError).toHaveBeenCalledTimes(0);
  } finally {
    consoleError.mockRestore();
    await closeDom(dom);
  }
});

it("produces zero console.error when GuidedReviewWorkspace unmounts before workbenchLoader resolves and retries after failure", async () => {
  const dom = await mountDom();
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    const deferred = createDeferred<{ default: typeof DocumentWorkbench }>();
    const workbenchLoader: LazyModuleLoader<Parameters<typeof DocumentWorkbench>[0]> = () => deferred.promise;
    const noop = () => undefined;
    const sampleItem = {
      id: "item-1",
      category: "finding" as const,
      severityLabel: "Review",
      message: "Check W-2 wages",
      sources: [],
      confirmable: false,
    };
    await act(async () => {
      dom.root.render(
        createElement(
          GuidedReviewWorkspace,
          {
            visible: true,
            item: sampleItem,
            rail: createElement("div", null, "Queue"),
            onStep: () => false,
            onAccept: noop,
            onEdit: noop,
            workbenchLoader,
          },
          createElement("div", null, "Editor"),
        ),
      );
    });
    await act(async () => {
      buttonByText(dom.container, "Open document workbench").click();
    });
    expect(dom.container.textContent).toContain("Opening source preview…");
    await act(async () => {
      dom.root.unmount();
    });
    deferred.resolve({ default: () => createElement("div", { "data-testid": "stub-workbench" }, "Loaded preview") });
    await flushMicrotasks();
    expect(consoleError).toHaveBeenCalledTimes(0);
  } finally {
    consoleError.mockRestore();
    await closeDom(dom);
  }

  const retryDom = await mountDom();
  const retryConsoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    let calls = 0;
    const stubWorkbench: typeof DocumentWorkbench = () => createElement("div", { "data-testid": "stub-workbench" }, "Recovered preview");
    const workbenchLoader: LazyModuleLoader<Parameters<typeof DocumentWorkbench>[0]> = () => {
      calls += 1;
      if (calls === 1) return Promise.reject(new Error("workbench chunk failed"));
      return Promise.resolve({ default: stubWorkbench });
    };
    const noop = () => undefined;
    const sampleItem = {
      id: "item-2",
      category: "finding" as const,
      severityLabel: "Review",
      message: "Check W-2 wages",
      sources: [],
      confirmable: false,
    };
    await act(async () => {
      retryDom.root.render(
        createElement(
          GuidedReviewWorkspace,
          {
            visible: true,
            item: sampleItem,
            rail: createElement("div", null, "Queue"),
            onStep: () => false,
            onAccept: noop,
            onEdit: noop,
            workbenchLoader,
          },
          createElement("div", null, "Editor"),
        ),
      );
    });
    await act(async () => {
      buttonByText(retryDom.container, "Open document workbench").click();
    });
    const retryButton = await vi.waitFor(() => buttonByText(retryDom.container, "Retry source preview"));
    await act(async () => {
      retryButton.click();
    });
    const recovered = await vi.waitFor(() => {
      const node = retryDom.container.querySelector('[data-testid="stub-workbench"]');
      if (!node) throw new Error("Waiting for recovered preview");
      return node;
    });
    expect(recovered.textContent).toBe("Recovered preview");
    expect(calls).toBe(2);
    expect(workbenchLoader.cached).toBe(stubWorkbench);
    expect(retryConsoleError).toHaveBeenCalledTimes(0);
    await act(async () => {
      retryDom.root.unmount();
    });
  } finally {
    retryConsoleError.mockRestore();
    await closeDom(retryDom);
  }
});
