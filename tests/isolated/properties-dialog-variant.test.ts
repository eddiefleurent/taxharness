import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmDialog } from "../../src/ui/components/ConfirmDialog.js";
import { Dialog } from "../../src/ui/components/Dialog.js";
import { HubDrawer } from "../../src/ui/hub/HubDrawer.js";
import { WorkpaperModal } from "../../src/ui/hub/WorkpaperModal.js";

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLSelectElement",
  "HTMLButtonElement",
  "HTMLFormElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
] as const;

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
  vi.unstubAllGlobals();
});

async function mountElement(element: ReactElement, url = "http://127.0.0.1:8787/") {
  const win = new Window({ url });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of GLOBALS) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal(
    "fetch",
    async () => new Response(JSON.stringify({ households: [] }), { status: 200, headers: { "Content-Type": "application/json" } }),
  );
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root: Root = createRoot(container);
  await act(async () => root.render(element));
  const unmount = async () => {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  };
  cleanups.push(unmount);
  return { win, container, unmount };
}

describe("Dialog drawer and modal variant properties", () => {
  it("applies drawer classes only for drawer variant while preserving accessibility and Escape semantics", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<undefined | "modal" | "drawer">(undefined, "modal", "drawer"),
        fc.constantFrom<"dialog" | "alertdialog">("dialog", "alertdialog"),
        fc.boolean(),
        fc.option(fc.constantFrom("hub-drawer-overlay", "custom-overlay"), { nil: undefined }),
        async (variant, role, dismissible, overlayClassName) => {
          const onClose = vi.fn();
          const titleId = "prop-dialog-title";
          const dom = await mountElement(
            createElement(
              Dialog,
              {
                open: true,
                onClose,
                labelledBy: titleId,
                role,
                dismissible,
                ...(variant !== undefined && { variant }),
                ...(overlayClassName !== undefined && { overlayClassName }),
              },
              createElement("h2", { id: titleId }, "Dialog title"),
              createElement("button", { type: "button" }, "Close"),
            ),
          );
          try {
            const overlay = dom.container.querySelector(".dialog-overlay");
            const panel = dom.container.querySelector(`[role="${role}"]`);
            expect(overlay).not.toBeNull();
            expect(panel).not.toBeNull();
            expect(panel?.getAttribute("aria-modal")).toBe("true");
            expect(panel?.getAttribute("aria-labelledby")).toBe(titleId);
            expect(panel?.classList.contains("dialog")).toBe(true);
            const isDrawer = variant === "drawer";
            expect(overlay?.classList.contains("dialog-overlay-drawer")).toBe(isDrawer);
            expect(panel?.classList.contains("dialog-drawer")).toBe(isDrawer);
            if (overlayClassName) {
              expect(overlay?.classList.contains(overlayClassName)).toBe(true);
            }
            await act(async () => {
              dom.win.document.dispatchEvent(new dom.win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
            });
            expect(onClose).toHaveBeenCalledTimes(dismissible ? 1 : 0);
          } finally {
            const cleanup = cleanups.pop();
            if (cleanup) await cleanup();
            vi.unstubAllGlobals();
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("mounts HubDrawer and WorkpaperModal inside the drawer Dialog variant and keeps ConfirmDialog as a centered modal", async () => {
    const hubDom = await mountElement(createElement(HubDrawer, { taxInput: null, onOpenReturn: () => undefined }));
    const hubOpen = hubDom.container.querySelector<HTMLButtonElement>('[data-testid="hub-drawer-open"]');
    expect(hubOpen).not.toBeNull();
    await act(async () => hubOpen?.click());
    const hubOverlay = hubDom.container.querySelector(".dialog-overlay");
    const hubPanel = hubDom.container.querySelector(".dialog");
    expect(hubOverlay?.classList.contains("dialog-overlay-drawer")).toBe(true);
    expect(hubOverlay?.classList.contains("hub-drawer-overlay")).toBe(true);
    expect(hubPanel?.classList.contains("dialog-drawer")).toBe(true);
    expect(hubPanel?.querySelector('[data-testid="hub-drawer"]')).not.toBeNull();
    const hubClose = hubPanel?.querySelector<HTMLButtonElement>(".hub-drawer-header button");
    expect(hubClose?.textContent?.trim()).toBe("Close");
    await act(async () => hubClose?.click());
    expect(hubDom.container.querySelector('[data-testid="hub-drawer"]')).toBeNull();

    const wpDom = await mountElement(createElement(WorkpaperModal, { activeReturn: null }));
    const wpOpen = wpDom.container.querySelector<HTMLButtonElement>('[data-testid="workpaper-open"]');
    expect(wpOpen).not.toBeNull();
    await act(async () => wpOpen?.click());
    const wpOverlay = wpDom.container.querySelector(".dialog-overlay");
    const wpPanel = wpDom.container.querySelector(".dialog");
    expect(wpOverlay?.classList.contains("dialog-overlay-drawer")).toBe(true);
    expect(wpOverlay?.classList.contains("hub-drawer-overlay")).toBe(true);
    expect(wpPanel?.classList.contains("dialog-drawer")).toBe(true);
    expect(wpPanel?.querySelector('[data-testid="workpaper-modal"]')).not.toBeNull();
    const wpClose = wpPanel?.querySelector<HTMLButtonElement>(".hub-drawer-header button");
    expect(wpClose?.textContent?.trim()).toBe("Close");
    await act(async () => wpClose?.click());
    expect(wpDom.container.querySelector('[data-testid="workpaper-modal"]')).toBeNull();

    const confirmDom = await mountElement(
      createElement(ConfirmDialog, {
        open: true,
        title: "Clear return",
        description: "Remove current draft?",
        confirmLabel: "Clear",
        onConfirm: () => undefined,
        onCancel: () => undefined,
      }),
    );
    const confirmOverlay = confirmDom.container.querySelector(".dialog-overlay");
    const confirmPanel = confirmDom.container.querySelector(".dialog");
    expect(confirmOverlay).not.toBeNull();
    expect(confirmPanel).not.toBeNull();
    expect(confirmOverlay?.classList.contains("dialog-overlay-drawer")).toBe(false);
    expect(confirmPanel?.classList.contains("dialog-drawer")).toBe(false);
  });
});
