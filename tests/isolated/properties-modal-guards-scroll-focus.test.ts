import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LineProvenance } from "../../src/tax/index.js";
import { ConfirmDialog } from "../../src/ui/components/ConfirmDialog.js";
import { Dialog } from "../../src/ui/components/Dialog.js";
import { GlassboxInspectionDrawer } from "../../src/ui/components/GlassboxInspectionDrawer.js";
import { useHistoryShortcuts } from "../../src/ui/draft/use-history-shortcuts.js";
import { GuidedReviewWorkspace } from "../../src/ui/review/GuidedReviewWorkspace.js";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLButtonElement",
  "HTMLDetailsElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
] as const;

interface DomHarness {
  win: Window;
  container: HTMLElement;
  render: (element: ReactElement) => Promise<void>;
  unmount: () => Promise<void>;
  setMobileViewport: (matches: boolean) => Promise<void>;
}

const activeCleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of activeCleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function createDomHarness(initialMobile = false): Promise<DomHarness> {
  const win = new Window({ url: "http://localhost:5173/" });
  let mobileMatches = initialMobile;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();

  Object.defineProperty(win, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: query === "(max-width: 1023px)" ? mobileMatches : false,
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeListener: (listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    }),
  });

  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of DOM_GLOBALS) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  let unmounted = false;

  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(async () => root.unmount());
    await win.happyDOM.close();
  };
  activeCleanups.push(unmount);

  return {
    win,
    container,
    render: async (element: ReactElement) => {
      await act(async () => root.render(element));
    },
    unmount,
    setMobileViewport: async (matches: boolean) => {
      mobileMatches = matches;
      await act(async () => {
        for (const listener of listeners) {
          listener({ matches, media: "(max-width: 1023px)" } as MediaQueryListEvent);
        }
      });
    },
  };
}

function makeSampleTrace(): LineProvenance {
  return {
    form: "Form 1040",
    line: "11a",
    label: "Adjusted gross income",
    amountCents: 17_850_000,
    given: [],
    assumed: [],
    steps: [
      {
        id: "agi-step",
        ruleId: "form-1040-11a",
        statement: "Total income minus adjustments",
        amountCents: 17_850_000,
        citation: "Form 1040 line 11a",
        from: [],
      },
    ],
  };
}

function HistoryShortcutProbe({
  onUndo,
  onRedo,
  modalKind,
}: {
  onUndo: () => void;
  onRedo: () => void;
  modalKind: "none" | "closed-native" | "open-native" | "dialog" | "alertdialog";
}) {
  useHistoryShortcuts({ enabled: true, canUndo: true, canRedo: true, onUndo, onRedo });
  return createElement(
    "div",
    null,
    createElement("button", { type: "button", id: "bg-btn" }, "Background"),
    modalKind === "closed-native" ? createElement("dialog", { id: "native-closed" }, "Closed") : null,
    modalKind === "open-native" ? createElement("dialog", { id: "native-open", open: true }, "Open") : null,
    modalKind === "dialog"
      ? createElement(
          Dialog,
          { open: true, onClose: () => undefined, labelledBy: "dlg-title" },
          createElement("h2", { id: "dlg-title" }, "Dialog"),
          createElement("button", { type: "button" }, "Close"),
        )
      : null,
    modalKind === "alertdialog"
      ? createElement(ConfirmDialog, {
          open: true,
          title: "Clear current return?",
          description: "This removes your draft.",
          confirmLabel: "Clear return",
          onConfirm: () => undefined,
          onCancel: () => undefined,
        })
      : null,
  );
}

describe("Modal keyboard shortcut isolation properties", () => {
  it("blocks undo and redo shortcuts whenever any modal dialog, alertdialog, or open native dialog is active", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<"none" | "closed-native" | "open-native" | "dialog" | "alertdialog">(
          "none",
          "closed-native",
          "open-native",
          "dialog",
          "alertdialog",
        ),
        fc.constantFrom<"ctrl-z" | "meta-z" | "ctrl-y" | "meta-shift-z">("ctrl-z", "meta-z", "ctrl-y", "meta-shift-z"),
        async (modalKind, shortcut) => {
          const dom = await createDomHarness();
          const onUndo = vi.fn();
          const onRedo = vi.fn();
          try {
            await dom.render(createElement(HistoryShortcutProbe, { onUndo, onRedo, modalKind }));
            const eventInit =
              shortcut === "ctrl-z"
                ? { key: "z", ctrlKey: true }
                : shortcut === "meta-z"
                  ? { key: "z", metaKey: true }
                  : shortcut === "ctrl-y"
                    ? { key: "y", ctrlKey: true }
                    : { key: "z", metaKey: true, shiftKey: true };
            await act(async () => {
              dom.win.dispatchEvent(new dom.win.KeyboardEvent("keydown", { ...eventInit, bubbles: true, cancelable: true }));
            });
            const blocked = modalKind === "open-native" || modalKind === "dialog" || modalKind === "alertdialog";
            const isUndo = shortcut === "ctrl-z" || shortcut === "meta-z";
            expect(onUndo).toHaveBeenCalledTimes(blocked || !isUndo ? 0 : 1);
            expect(onRedo).toHaveBeenCalledTimes(blocked || isUndo ? 0 : 1);
          } finally {
            await dom.unmount();
            activeCleanups.pop();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  it("blocks GuidedReviewWorkspace single-key shortcuts while ConfirmDialog alertdialog is open", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), fc.constantFrom("a", "j", "k", "e"), async (confirmOpen, key) => {
        const dom = await createDomHarness();
        const onStep = vi.fn(() => true);
        const onAccept = vi.fn();
        const onConfirmWarning = vi.fn();
        const onEdit = vi.fn();
        try {
          await dom.render(
            createElement(
              "div",
              null,
              createElement(
                GuidedReviewWorkspace,
                {
                  visible: true,
                  item: {
                    id: "warn-1",
                    category: "notice",
                    severityLabel: "Warning",
                    message: "Verify wages",
                    confirmable: true,
                    confirmWarningCode: "W2_CHECK",
                    anchor: "review-w2-0",
                    sources: [],
                  },
                  rail: createElement("button", { type: "button", id: "queue-btn" }, "Queue item"),
                  onStep,
                  onAccept,
                  onConfirmWarning,
                  onEdit,
                },
                createElement("div", null, "Main review body"),
              ),
              createElement(ConfirmDialog, {
                open: confirmOpen,
                title: "Clear current return?",
                description: "Remove local draft?",
                confirmLabel: "Clear return",
                onConfirm: () => undefined,
                onCancel: () => undefined,
              }),
            ),
          );
          const target = confirmOpen
            ? (dom.container.querySelector<HTMLElement>('[role="alertdialog"] button') ??
              dom.container.querySelector<HTMLElement>("#queue-btn"))
            : dom.container.querySelector<HTMLElement>("#queue-btn");
          expect(target).not.toBeNull();
          await act(async () => {
            target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
          });
          if (confirmOpen) {
            expect(onConfirmWarning).toHaveBeenCalledTimes(0);
            expect(onAccept).toHaveBeenCalledTimes(0);
            expect(onStep).toHaveBeenCalledTimes(0);
            expect(onEdit).toHaveBeenCalledTimes(0);
          } else {
            expect(onConfirmWarning).toHaveBeenCalledTimes(key === "a" ? 1 : 0);
          }
        } finally {
          await dom.unmount();
          activeCleanups.pop();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 12 },
    );
  });
});

describe("Ref-counted body scroll lock properties", () => {
  it("keeps body scroll locked across stacked Dialog and ConfirmDialog until the last modal closes", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("", "auto", "scroll", "clip"), async (initialOverflow) => {
        const dom = await createDomHarness();
        try {
          dom.win.document.body.style.overflow = initialOverflow;
          const renderStack = (baseOpen: boolean, confirmOpen: boolean) =>
            dom.render(
              createElement(
                "div",
                null,
                createElement(
                  Dialog,
                  { open: baseOpen, onClose: () => undefined, labelledBy: "base-title" },
                  createElement("h2", { id: "base-title" }, "Base modal"),
                  createElement("button", { type: "button" }, "Base action"),
                ),
                createElement(ConfirmDialog, {
                  open: confirmOpen,
                  title: "Confirm action",
                  description: "Are you sure?",
                  confirmLabel: "Confirm",
                  onConfirm: () => undefined,
                  onCancel: () => undefined,
                }),
              ),
            );

          await renderStack(true, false);
          expect(dom.win.document.body.style.overflow).toBe("hidden");

          await renderStack(true, true);
          expect(dom.win.document.body.style.overflow).toBe("hidden");

          await renderStack(true, false);
          expect(dom.win.document.body.style.overflow).toBe("hidden");

          await renderStack(false, false);
          expect(dom.win.document.body.style.overflow).toBe(initialOverflow);
        } finally {
          await dom.unmount();
          activeCleanups.pop();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 8 },
    );
  });

  it("locks body overflow for mobile GlassboxInspectionDrawer and restores on close or resize to desktop", async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("", "auto", "scroll"), fc.boolean(), async (initialOverflow, startMobile) => {
        const dom = await createDomHarness(startMobile);
        const trace = makeSampleTrace();
        try {
          dom.win.document.body.style.overflow = initialOverflow;
          const renderDrawer = (drawerOpen: boolean, confirmOpen: boolean) =>
            dom.render(
              createElement(
                "div",
                null,
                drawerOpen
                  ? createElement(GlassboxInspectionDrawer, {
                      trace,
                      allTraces: [trace],
                      onClose: () => undefined,
                      onSelectTrace: () => undefined,
                      onEdit: () => undefined,
                    })
                  : null,
                createElement(ConfirmDialog, {
                  open: confirmOpen,
                  title: "Clear return",
                  description: "Remove draft?",
                  confirmLabel: "Clear",
                  onConfirm: () => undefined,
                  onCancel: () => undefined,
                }),
              ),
            );

          await renderDrawer(true, false);
          expect(dom.win.document.body.style.overflow).toBe(startMobile ? "hidden" : initialOverflow);

          if (startMobile) {
            await renderDrawer(true, true);
            expect(dom.win.document.body.style.overflow).toBe("hidden");
            await renderDrawer(true, false);
            expect(dom.win.document.body.style.overflow).toBe("hidden");
            await dom.setMobileViewport(false);
            expect(dom.win.document.body.style.overflow).toBe(initialOverflow);
            await dom.setMobileViewport(true);
            expect(dom.win.document.body.style.overflow).toBe("hidden");
          }

          await renderDrawer(false, false);
          expect(dom.win.document.body.style.overflow).toBe(initialOverflow);
        } finally {
          await dom.unmount();
          activeCleanups.pop();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 8 },
    );
  });
});

describe("Visible-focusable Tab focus trap properties", () => {
  it("includes summary elements and skips hidden, display:none, visibility:hidden, inert, and collapsed details descendants in Dialog", async () => {
    await fc.assert(
      fc.asyncProperty(fc.boolean(), async (detailsOpen) => {
        const dom = await createDomHarness();
        try {
          await dom.render(
            createElement(
              Dialog,
              { open: true, onClose: () => undefined, labelledBy: "focus-title" },
              createElement("h2", { id: "focus-title" }, "Focus trap"),
              createElement("button", { type: "button", id: "leading-hidden", hidden: true }, "Leading hidden"),
              createElement("button", { type: "button", id: "first-visible" }, "First visible"),
              createElement(
                "details",
                { open: detailsOpen },
                createElement("summary", { id: "disclosure-summary" }, "More details"),
                createElement("button", { type: "button", id: "details-inner-btn" }, "Inside details"),
              ),
              createElement("button", { type: "button", id: "display-none-btn", style: { display: "none" } }, "Display none"),
              createElement(
                "button",
                { type: "button", id: "visibility-hidden-btn", style: { visibility: "hidden" } },
                "Visibility hidden",
              ),
              createElement("div", { inert: true }, createElement("button", { type: "button", id: "inert-btn" }, "Inert button")),
              createElement("button", { type: "button", id: "trailing-hidden", hidden: true }, "Trailing hidden"),
            ),
          );

          const firstVisible = dom.container.querySelector<HTMLElement>("#first-visible");
          const summary = dom.container.querySelector<HTMLElement>("#disclosure-summary");
          const detailsInner = dom.container.querySelector<HTMLElement>("#details-inner-btn");
          const expectedLast = detailsOpen ? detailsInner : summary;

          expect(dom.win.document.activeElement).toBe(firstVisible);

          await act(async () => {
            dom.win.document.dispatchEvent(
              new dom.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
            );
          });
          expect(dom.win.document.activeElement).toBe(expectedLast);

          await act(async () => {
            dom.win.document.dispatchEvent(
              new dom.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: false, bubbles: true, cancelable: true }),
            );
          });
          expect(dom.win.document.activeElement).toBe(firstVisible);
        } finally {
          await dom.unmount();
          activeCleanups.pop();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 6 },
    );
  });

  it("includes summary and skips hidden controls when wrapping Tab focus in mobile GlassboxInspectionDrawer", async () => {
    const dom = await createDomHarness(true);
    const trace = makeSampleTrace();
    try {
      await dom.render(
        createElement(GlassboxInspectionDrawer, {
          trace,
          allTraces: [trace],
          onClose: () => undefined,
          onSelectTrace: () => undefined,
          onEdit: () => undefined,
        }),
      );
      const drawer = dom.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      expect(drawer).not.toBeNull();

      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.id = "drawer-summary";
      summary.textContent = "Extra provenance";
      const collapsedBtn = document.createElement("button");
      collapsedBtn.type = "button";
      collapsedBtn.id = "drawer-collapsed-btn";
      collapsedBtn.textContent = "Collapsed";
      details.appendChild(summary);
      details.appendChild(collapsedBtn);

      const trailingHidden = document.createElement("button");
      trailingHidden.type = "button";
      trailingHidden.id = "drawer-trailing-hidden";
      trailingHidden.hidden = true;
      trailingHidden.textContent = "Hidden";

      const displayNone = document.createElement("button");
      displayNone.type = "button";
      displayNone.id = "drawer-display-none";
      displayNone.style.display = "none";
      displayNone.textContent = "None";

      drawer?.appendChild(details);
      drawer?.appendChild(trailingHidden);
      drawer?.appendChild(displayNone);

      const closeBtn = drawer?.querySelector<HTMLElement>(".glassbox-drawer-close");
      expect(closeBtn).not.toBeNull();
      closeBtn?.focus();
      expect(dom.win.document.activeElement).toBe(closeBtn);

      await act(async () => {
        dom.win.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(dom.win.document.activeElement).toBe(summary);

      await act(async () => {
        dom.win.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Tab", shiftKey: false, bubbles: true, cancelable: true }));
      });
      expect(dom.win.document.activeElement).toBe(closeBtn);
    } finally {
      await dom.unmount();
      activeCleanups.pop();
      vi.unstubAllGlobals();
    }
  });
});
