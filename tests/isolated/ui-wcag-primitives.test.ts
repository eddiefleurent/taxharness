import { Window } from "happy-dom";
import { act, createElement, type ReactElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { Dialog, Tabs } from "../../src/ui/components/primitives.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { TopbarMenu } from "../../src/ui/workbench/TopbarMenu.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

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
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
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

const SAMPLE_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "NC",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_100_000,
      state: "NC",
      box16StateWagesCents: 12_000_000,
      box17StateWithheldCents: 500_000,
    },
  ],
};

function pressKey(target: { dispatchEvent: (event: Event) => boolean }, key: string) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

describe("WCAG 2.2 accessible primitives", () => {
  it("keeps inactive panels unmounted in Tabs when unmountInactive is true", async () => {
    function Harness() {
      const [active, setActive] = useState<"a" | "b">("a");
      return createElement(Tabs<"a" | "b">, {
        idPrefix: "test",
        label: "Test tabs",
        activeId: active,
        onSelect: setActive,
        unmountInactive: true,
        items: [
          { id: "a", label: "Tab A", panel: createElement("p", { "data-testid": "panel-a" }, "Alpha") },
          { id: "b", label: "Tab B", panel: createElement("p", { "data-testid": "panel-b" }, "Beta") },
        ],
      });
    }

    const m = await mount(createElement(Harness));
    expect(m.container.querySelector('[data-testid="panel-a"]')).not.toBeNull();
    expect(m.container.querySelector('[data-testid="panel-b"]')).toBeNull();

    const tabs = [...m.container.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    tabs[0]?.focus();
    await act(async () => pressKey(tabs[0]!, "ArrowRight"));
    expect(m.container.querySelector('[data-testid="panel-a"]')).toBeNull();
    expect(m.container.querySelector('[data-testid="panel-b"]')).not.toBeNull();
  });

  it("renders ReturnResultsSection workspace switcher as role=tablist with keyboard navigation", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const transferLines = buildFilingTransferSheet(result);

    function Harness() {
      const [tab, setTab] = useState<WorkspaceTab>("results");
      return createElement(ReturnResultsHarness, {
        tab,
        onTabChange: setTab,
        taxInput: SAMPLE_INPUT,
        result,
        readiness: null,
        reviewVersion: 1,
        openFindings: [],
        audit: [],
        importWarnings: [],
        totalCostUsd: null,
        transferLines,
        onJump: () => undefined,
        onChange: () => undefined,
        onOptionsChange: () => undefined,
        onAddMissingFiles: () => undefined,
        onConfirmFinding: () => undefined,
        onAudit: () => undefined,
      });
    }

    const m = await mount(createElement(Harness));
    const list = m.container.querySelector('.tabs[role="tablist"]');
    expect(list).not.toBeNull();
    const tabs = [...(list?.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]') ?? [])];
    expect(tabs).toHaveLength(5);
    expect(tabs.map((t) => t.getAttribute("aria-selected"))).toEqual(["false", "false", "true", "false", "false"]);
    expect(tabs[4]?.textContent?.trim()).toBe("5. Plan");
    expect(m.container.querySelector(".review-editor")).toBeNull();

    tabs[2]?.focus();
    await act(async () => pressKey(tabs[2]!, "Home"));
    expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
    await act(async () => pressKey(tabs[0]!, "End"));
    expect(tabs[4]?.getAttribute("aria-selected")).toBe("true");
    await act(async () => pressKey(tabs[4]!, "ArrowLeft"));
    expect(tabs[3]?.getAttribute("aria-selected")).toBe("true");
  });

  it("restores focus to TopbarMenu summary when closing Dialog with Escape", async () => {
    function Harness() {
      const [open, setOpen] = useState(false);
      return createElement(
        "div",
        null,
        createElement("main", { tabIndex: -1 }),
        createElement(TopbarMenu, {
          hasReturn: true,
          persisted: false,
          onLoadSample: () => undefined,
          onClearRequest: () => setOpen(true),
        }),
        createElement(
          Dialog,
          { open, onClose: () => setOpen(false), labelledBy: "clear-title", role: "alertdialog" },
          createElement("h2", { id: "clear-title" }, "Clear return?"),
          createElement("button", { type: "button", onClick: () => setOpen(false) }, "Cancel"),
        ),
      );
    }

    const m = await mount(createElement(Harness));
    const details = m.container.querySelector<HTMLDetailsElement>('[data-testid="topbar-menu"]')!;
    const summary = details.querySelector<HTMLElement>('summary[aria-label="More actions"]')!;
    await act(async () => {
      details.open = true;
    });
    const clearBtn = [...details.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Clear return")!;
    clearBtn.focus();
    await act(async () => {
      clearBtn.click();
    });
    expect(m.container.querySelector('[role="alertdialog"]')).not.toBeNull();
    clearBtn.focus = () => undefined;

    await act(async () => pressKey(document, "Escape"));
    expect(m.container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(m.win.document.activeElement).toBe(summary);
  });

  it("wraps transfer-sheet checkboxes in padded .sheet-entered-target labels", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const lines = buildFilingTransferSheet(result);
    const m = await mount(createElement(TransferSheetTable, { lines }));
    const cells = [...m.container.querySelectorAll("tbody td.col-entered")];
    expect(cells.length).toBe(lines.length);
    for (const cell of cells) {
      const label = cell.querySelector("label.sheet-entered-target");
      expect(label).not.toBeNull();
      expect(label?.querySelector('input[type="checkbox"]')).not.toBeNull();
    }
  });
});
