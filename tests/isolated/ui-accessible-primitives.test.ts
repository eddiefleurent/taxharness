import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { PageAuditRecord } from "../../src/pipeline/ingest.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditTable } from "../../src/ui/review/AuditTable.js";
import { CrossCheckPanel } from "../../src/ui/review/CrossCheckPanel.js";
import { EFileGuide } from "../../src/ui/review/EFileGuide.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { QuickCheckPanel } from "../../src/ui/review/QuickCheckPanel.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";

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
  state: "CA",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 12_000_000,
      box2FedWithheldCents: 2_100_000,
      state: "CA",
      box16StateWagesCents: 12_000_000,
      box17StateWithheldCents: 600_000,
    },
  ],
  partYearStates: [
    { state: "CA", residency: "part_year", apportionmentRatio: 0.6 },
    { state: "NY", residency: "nonresident", apportionmentRatio: 0.4 },
  ],
};

function pressKey(target: Element, key: string) {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

describe("Tabs primitive and EFileGuide keyboard navigation", () => {
  it("supports roving tabIndex, ArrowLeft/ArrowRight/Home/End, mounted hidden panels, and named totals section", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const m = await mount(createElement(EFileGuide, { input: SAMPLE_INPUT, result }));

    const totals = m.container.querySelector('section.efile-figures[aria-label="TaxHarness totals"]');
    expect(totals?.tagName).toBe("SECTION");

    const tabs = [...m.container.querySelectorAll<HTMLButtonElement>('[role="tablist"][aria-label="Filing path"] [role="tab"]')];
    expect(tabs.map((tab) => tab.id)).toEqual(["efile-tab-freetaxusa", "efile-tab-cashapp", "efile-tab-desktop"]);
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["0", "-1", "-1"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false", "false"]);

    const panels = [...m.container.querySelectorAll<HTMLElement>('[role="tabpanel"]')];
    expect(panels).toHaveLength(3);
    for (const tab of tabs) {
      const controlsId = tab.getAttribute("aria-controls");
      expect(controlsId).toMatch(/^efile-panel-/);
      const controlled = m.container.querySelector(`#${controlsId}`);
      expect(controlled?.getAttribute("aria-labelledby")).toBe(tab.id);
    }
    expect(panels.map((panel) => panel.hidden)).toEqual([false, true, true]);

    tabs[0]!.focus();
    await act(async () => pressKey(tabs[0]!, "ArrowRight"));
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true", "false"]);
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(panels.map((panel) => panel.hidden)).toEqual([true, false, true]);
    expect(m.win.document.activeElement).toBe(tabs[1]);

    await act(async () => pressKey(tabs[1]!, "End"));
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(panels.map((panel) => panel.hidden)).toEqual([true, true, false]);
    expect(m.win.document.activeElement).toBe(tabs[2]);

    await act(async () => pressKey(tabs[2]!, "ArrowRight"));
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(m.win.document.activeElement).toBe(tabs[0]);

    await act(async () => pressKey(tabs[0]!, "ArrowLeft"));
    expect(tabs[2]!.getAttribute("aria-selected")).toBe("true");
    expect(m.win.document.activeElement).toBe(tabs[2]);

    await act(async () => pressKey(tabs[2]!, "Home"));
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    expect(m.win.document.activeElement).toBe(tabs[0]);
  });
});

describe("DataTable semantics across tax tables", () => {
  it("renders caption, colgroup span 4, column scopes, and row headers in TransferSheetTable", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const lines = buildFilingTransferSheet(result);
    const m = await mount(createElement(TransferSheetTable, { lines }));
    const table = m.container.querySelector("table.sheet-table");
    expect(table?.querySelector("caption")?.textContent).toBe("Transfer sheet");
    expect(table?.querySelector("colgroup")?.getAttribute("span")).toBe("4");
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBe(4);
    expect(table?.querySelectorAll('tbody tr.group-row th[scope="colgroup"]').length).toBeGreaterThan(0);
    expect(table?.querySelectorAll('tbody th[scope="row"]').length).toBe(lines.length);
  });

  it("renders caption, column scopes, and row headers in AuditTable", async () => {
    const audit: PageAuditRecord[] = [
      {
        filename: "w2.pdf",
        pageIndex: 0,
        triage: { formType: "w2", formTypeConfidence: 0.98, route: "extract", model: "mock-model", costUsd: 0.0002 },
        skippedAsNoise: false,
        escalated: false,
        modelUsed: "mock-model",
        recordsExtracted: 1,
        totalCostUsd: 0.0012,
      },
    ];
    const m = await mount(createElement(AuditTable, { audit, totalCostUsd: 0.0012 }));
    const table = m.container.querySelector("table");
    expect(table?.querySelector("caption")?.textContent).toBe("Document processing log");
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBe(5);
    expect(table?.textContent).toContain("Records");
    expect(table?.textContent).not.toContain("mock-model");
    expect(table?.querySelector('tbody th[scope="row"]')?.textContent).toContain("w2.pdf");
  });

  it("renders caption, column scopes, and row headers in CrossCheckPanel", async () => {
    const result = calculateReturn(SAMPLE_INPUT);
    const m = await mount(createElement(CrossCheckPanel, { result }));
    const table = m.container.querySelector('[data-testid="cross-check-table"]');
    expect(table?.querySelector("caption")?.textContent).toBe("TaxHarness versus filed Form 1040");
    expect(table?.querySelectorAll('thead th[scope="col"]').length).toBe(5);
    expect(table?.querySelectorAll('tbody th[scope="row"]').length).toBeGreaterThan(0);
  });
});

describe("heading levels and stable Remind me toggle", () => {
  it("renders NextActionBar status landmark and QuickCheckPanel h2 headings and keeps Remind me label stable", async () => {
    const item = { id: "finding-f1", category: "finding" as const, severityLabel: "Scan finding", message: "Check W-2 count" };
    const barMount = await mount(
      createElement(NextActionBar, {
        queueItems: [item],
        readiness: null,
        queuedFileCount: 0,
        clueCount: 0,
        isReviewTab: false,
        railOpen: false,
        onAction: () => undefined,
        onToggleGuidedReview: () => undefined,
      }),
    );
    const section = barMount.container.querySelector('section[aria-label="Next action"]');
    expect(section).not.toBeNull();
    const status = section?.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("1 notice to review");

    const result = calculateReturn(SAMPLE_INPUT);
    const qcMount = await mount(
      createElement(QuickCheckPanel, {
        input: SAMPLE_INPUT,
        result,
        onChange: () => undefined,
        onOptionsChange: () => undefined,
        onJumpToReview: () => undefined,
        onContinueToSheet: () => undefined,
        onAddMissingFiles: () => undefined,
      }),
    );
    const headings = [...qcMount.container.querySelectorAll("h2")].map((el) => el.textContent);
    expect(headings).toEqual(["Confirm Basics & Household", "Clues & Missing-Docs Radar", "Worth Checking for Your Income"]);
    expect(qcMount.container.querySelectorAll("h3")).toHaveLength(0);

    const bankTile = qcMount.container.querySelector('[data-testid="radar-tile-bank_interest"]');
    const remindBtn = [...(bankTile?.querySelectorAll("button") ?? [])].find((btn) => btn.textContent === "Remind me");
    expect(remindBtn?.getAttribute("aria-label")).toBe("Remind me about Bank Interest");
    expect(remindBtn?.getAttribute("aria-pressed")).toBe("false");
    await act(async () => remindBtn!.click());
    expect(remindBtn?.textContent).toBe("Remind me");
    expect(remindBtn?.getAttribute("aria-label")).toBe("Remind me about Bank Interest");
    expect(remindBtn?.getAttribute("aria-pressed")).toBe("true");
  });
});
