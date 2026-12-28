import { Window } from "happy-dom";
import { act, createElement, type ReactElement, StrictMode } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WORKBENCH_TITLE } from "../../src/ui/App.js";
import { Dialog } from "../../src/ui/components/primitives.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { actUntil } from "../helpers/act-settle.js";
import { renderPreloadedApp } from "../helpers/app-mount.js";

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
  cleanup: () => Promise<void>;
}

const sessions: DomSession[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function mountDom(element?: ReactElement, url = "http://localhost:5173/"): Promise<DomSession> {
  const win = new Window({ url });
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
    "KeyboardEvent",
    "MouseEvent",
    "File",
    "FormData",
    "URL",
    "Blob",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) {
    vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  }
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  const { createRoot } = await import("react-dom/client");
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  let unmounted = false;
  const session: DomSession = {
    win,
    container: container as unknown as HTMLElement,
    root,
    cleanup: async () => {
      const index = sessions.indexOf(session);
      if (index >= 0) sessions.splice(index, 1);
      if (!unmounted) {
        unmounted = true;
        await act(async () => root.unmount());
      }
      await win.happyDOM.close();
    },
  };
  sessions.push(session);
  if (element) await act(async () => root.render(createElement(StrictMode, null, element)));
  return session;
}

function buttonByText(scope: HTMLElement, label: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find(
    (btn) => btn.textContent?.trim() === label || btn.getAttribute("aria-label") === label,
  );
  if (!found) throw new Error(`Button "${label}" not found`);
  return found as HTMLButtonElement;
}

function pressKey(win: Window, key: string, options: { shiftKey?: boolean } = {}) {
  const event = new win.KeyboardEvent("keydown", { key, shiftKey: options.shiftKey ?? false, bubbles: true, cancelable: true });
  win.document.dispatchEvent(event);
}

afterEach(async () => {
  vi.useRealTimers();
  while (sessions.length > 0) await sessions.pop()!.cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workbench title and account-free mount", () => {
  it("renders the local workbench directly without an account request", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const dom = await mountDom();
    await renderPreloadedApp(dom.root, dom.container, { strictMode: true });
    expect(dom.win.document.title).toBe(WORKBENCH_TITLE);
    expect(dom.container.querySelector(".workspace")).not.toBeNull();
    expect(dom.container.querySelector(".landing")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Clear return ConfirmDialog", () => {
  it("focuses Cancel by default, has no auto-dismiss timer, traps Tab focus, restores trigger on cancel/Escape, and focuses workspace main on confirm", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(jsonResponse({ ok: true })));
    const dom = await mountDom(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));

    const clearTrigger = await actUntil(
      () =>
        [...dom.container.querySelectorAll("button")].find((btn) => btn.textContent?.trim() === "Clear return") as
          | HTMLButtonElement
          | undefined,
    );
    clearTrigger.focus();
    expect(dom.win.document.activeElement).toBe(clearTrigger);

    vi.useFakeTimers();
    await act(async () => {
      clearTrigger.click();
    });

    const dialog = dom.container.querySelector<HTMLElement>('[role="alertdialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-modal")).toBe("true");
    const titleId = dialog?.getAttribute("aria-labelledby") ?? "";
    const descriptionId = dialog?.getAttribute("aria-describedby") ?? "";
    expect(dom.win.document.getElementById(titleId)?.textContent).toBe("Clear current return?");
    expect(dom.win.document.getElementById(descriptionId)?.textContent).toContain("locally saved draft");

    const cancelButton = buttonByText(dialog!, "Cancel");
    const confirmButton = buttonByText(dialog!, "Clear return");
    expect(dom.win.document.activeElement).toBe(cancelButton);

    await act(async () => {
      vi.advanceTimersByTime(10_000);
    });
    expect(dom.container.querySelector('[role="alertdialog"]')).not.toBeNull();
    vi.useRealTimers();

    await act(async () => {
      pressKey(dom.win, "Tab", { shiftKey: true });
    });
    expect(dom.win.document.activeElement).toBe(confirmButton);

    await act(async () => {
      pressKey(dom.win, "Tab");
    });
    expect(dom.win.document.activeElement).toBe(cancelButton);

    await act(async () => {
      pressKey(dom.win, "Escape");
    });
    expect(dom.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dom.win.document.activeElement).toBe(clearTrigger);

    await act(async () => {
      clearTrigger.click();
    });
    const dialog2 = dom.container.querySelector<HTMLElement>('[role="alertdialog"]');
    await act(async () => {
      buttonByText(dialog2!, "Cancel").click();
    });
    expect(dom.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dom.win.document.activeElement).toBe(clearTrigger);

    await act(async () => {
      clearTrigger.click();
    });
    const dialog3 = dom.container.querySelector<HTMLElement>('[role="alertdialog"]');
    await act(async () => {
      buttonByText(dialog3!, "Clear return").click();
    });
    expect(dom.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dom.win.document.activeElement).toBe(dom.container.querySelector("main#main-content.workspace-main"));
    expect(dom.win.document.activeElement).not.toBe(dom.win.document.body);
  });
});

describe("AccountDeletion ConfirmDialog and Dialog defaults", () => {
  it("preserves default Dialog role, dismissibility, and first-input focus for existing modals", async () => {
    const onClose = vi.fn();
    const dom = await mountDom(
      createElement(
        Dialog,
        { open: true, onClose, labelledBy: "sample-dialog-title" },
        createElement("h2", { id: "sample-dialog-title" }, "Sample"),
        createElement("input", { type: "text", id: "sample-input" }),
      ),
    );

    const dialog = dom.container.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute("aria-describedby")).toBeNull();
    expect(dom.win.document.activeElement).toBe(dom.container.querySelector("#sample-input"));

    await act(async () => {
      pressKey(dom.win, "Escape");
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
