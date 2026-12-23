import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReturnBar, type ReturnBarProps } from "../../src/ui/review/ReturnBar.js";
import { UploadPanel, type UploadPanelProps } from "../../src/ui/upload/UploadPanel.js";
import { WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const entry = { win, container, root };
  mounted.push(entry);
  await act(async () => root.render(el));
  return entry;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function detailsOf(m: Mounted, selector: string): HTMLDetailsElement {
  const found = m.container.querySelector(selector);
  if (!(found instanceof HTMLDetailsElement)) throw new Error(`No details at ${selector}`);
  return found;
}

function button(m: Mounted, label: string): Element {
  const found = [...m.container.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`No button ${label}`);
  return found;
}

async function click(_m: Mounted, el: Element) {
  await act(async () => {
    el.dispatchEvent(new Event("click", { bubbles: true }));
  });
}

const noop = () => undefined;

function uploadProps(names: UploadPanelProps["names"]): UploadPanelProps {
  return {
    files: [],
    loading: false,
    names,
    focusUpload: false,
    compact: false,
    privacyConsent: false,
    onPrivacyConsentChange: noop,
    onNamesChange: noop,
    onAddFiles: noop,
    onRemoveFile: noop,
    onProcess: noop,
  };
}

function barProps(over: Partial<ReturnBarProps>): ReturnBarProps {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    loading: false,
    hasReturn: true,
    exportMode: "ready",
    busy: null,
    onOptionsChange: noop,
    onExport: noop,
    onExport8949: noop,
    ...over,
  };
}

const EMPTY_NAMES = { primary: "", spouse: "" };

describe("UploadPanel roster disclosure", () => {
  it("collapses the roster by default while keeping the inputs in the DOM", async () => {
    const m = await mount(createElement(UploadPanel, uploadProps(EMPTY_NAMES)));
    expect(detailsOf(m, ".roster-details").open).toBe(false);
    expect(m.container.querySelector(".roster-details summary")?.textContent).toBe("Advanced: W-2 owner names");
    for (const id of ["primary-names", "spouse-names"]) {
      expect(m.container.querySelector(`#${id}`)?.tagName).toBe("INPUT");
    }
    expect(m.container.querySelector(".dropzone-copy p")?.textContent).toContain("last year's 1040 text or carryforward JSON");
  });

  it.each(["primary", "spouse"] as const)("opens when the %s name is filled", async (field) => {
    const m = await mount(createElement(UploadPanel, uploadProps({ ...EMPTY_NAMES, [field]: "Jane Doe" })));
    expect(detailsOf(m, ".roster-details").open).toBe(true);
  });

  it("opens once a name arrives after mount", async () => {
    const m = await mount(createElement(UploadPanel, uploadProps(EMPTY_NAMES)));
    await act(async () => m.root.render(createElement(UploadPanel, uploadProps({ ...EMPTY_NAMES, spouse: "John Doe" }))));
    expect(detailsOf(m, ".roster-details").open).toBe(true);
  });
});

describe("ReturnBar rounding disclosure", () => {
  it.each([
    ["cents", "Rounding: Cents"],
    ["wholeDollar", "Rounding: Whole $"],
  ] as const)("labels %s mode in the compact summary", async (roundingMode, label) => {
    const m = await mount(createElement(ReturnBar, barProps({ roundingMode })));
    expect(m.container.querySelector(".control-advanced summary")?.textContent).toBe(label);
    expect(detailsOf(m, ".control-advanced").open).toBe(false);
  });

  it("reports the chosen rounding mode from the nested select", async () => {
    const changes: unknown[] = [];
    const m = await mount(createElement(ReturnBar, barProps({ onOptionsChange: (next) => changes.push(next) })));
    const select = m.container.querySelector('.control-advanced select[aria-label="Calculation mode"]');
    if (!(select instanceof HTMLSelectElement)) throw new Error("select missing");
    await act(async () => {
      select.value = "wholeDollar";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(changes).toEqual([{ roundingMode: "wholeDollar" }]);
  });
});

describe("WorkspaceHeader topbar-menu", () => {
  it("moves secondary actions into topbar-menu and closes the menu on click", async () => {
    const onLoadSample = vi.fn();
    const m = await mount(
      createElement(WorkspaceHeader, {
        state: "none",
        stateCalculated: false,
        hasReturn: true,
        persisted: true,
        onHome: noop,
        onLoadSample,
        onClear: noop,
        onClearSaved: noop,
        canUndo: true,
        canRedo: false,
        onUndo: noop,
        onRedo: noop,
        help: createElement("button", { type: "button" }, "Help"),
      }),
    );
    const menu = detailsOf(m, '[data-testid="topbar-menu"]');
    expect(menu.querySelector(":scope > summary")?.getAttribute("aria-label")).toBe("More actions");
    expect(menu.textContent).toContain("Load Sample Return");
    expect(menu.textContent).toContain("Clear saved return");
    expect(menu.textContent).toContain("Clear return");
    expect(m.container.querySelector(".topbar-actions > button")?.textContent).toBe("Undo");

    await act(async () => {
      menu.open = true;
    });
    expect(menu.open).toBe(true);
    await click(m, button(m, "Load Sample Return"));
    expect(onLoadSample).toHaveBeenCalledTimes(1);
    expect(menu.open).toBe(false);
  });
});
