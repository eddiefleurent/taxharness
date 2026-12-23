import { Window } from "happy-dom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "../../src/ui/components/Dialog.js";

const DOM_GLOBALS = [
  "window",
  "document",
  "navigator",
  "location",
  "history",
  "sessionStorage",
  "localStorage",
  "HTMLElement",
  "HTMLButtonElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLDetailsElement",
  "HTMLSelectElement",
  "Element",
  "Node",
  "Event",
  "KeyboardEvent",
  "CustomEvent",
  "File",
  "FormData",
  "URL",
  "Blob",
] as const;

interface DomHandle {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const openHandles: DomHandle[] = [];

function createDom(url = "http://localhost/"): DomHandle {
  const win = new Window({ url });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of DOM_GLOBALS) {
    vi.stubGlobal(key, key === "window" ? win : (win as unknown as Record<string, unknown>)[key]);
  }
  const container = win.document.createElement("div") as unknown as HTMLElement;
  win.document.body.appendChild(container as never);
  const root = createRoot(container as never);
  const handle = { win, container, root };
  openHandles.push(handle);
  return handle;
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

describe("Dialog refuses to lock a hidden page", () => {
  it("leaves scroll unlocked when mounted inside an inert region", async () => {
    const dom = createDom("http://localhost/");
    const host = dom.win.document.createElement("div") as unknown as HTMLElement;
    host.setAttribute("inert", "");
    dom.win.document.body.appendChild(host as never);
    const root = createRoot(host as never);
    await act(async () => {
      root.render(
        createElement(
          Dialog,
          { open: true, onClose: () => undefined, labelledBy: "hidden-dialog-title" },
          createElement("h2", { id: "hidden-dialog-title" }, "Hidden"),
        ),
      );
    });

    expect(dom.win.document.body.style.overflow).toBe("");
    const hero = dom.win.document.createElement("button");
    hero.textContent = "Focusable";
    dom.win.document.body.appendChild(hero as never);
    hero.focus();
    const tab = new dom.win.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    hero.dispatchEvent(tab as never);
    expect(tab.defaultPrevented).toBe(false);
    expect(dom.win.document.body.style.overflow).toBe("");
    await act(async () => root.unmount());
  });
});
