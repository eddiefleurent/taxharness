import { Window } from "happy-dom";
import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildCalculationReceipts, buildReturnProvenance, calculateReturnWithState, form1040LineLabels } from "../../src/tax/index.js";
import { STATE_MODULES } from "../../src/tax/states/index.js";
import { AmendPanel } from "../../src/ui/amend/AmendPanel.js";
import { GlassboxInspectionDrawer } from "../../src/ui/components/GlassboxInspectionDrawer.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import TaxWaterfallChart from "../../src/ui/review/TaxWaterfallChart.js";
import { buildTaxWaterfall } from "../../src/ui/review/tax-waterfall.js";
import { mirrorGroups, mirrorTrace, traceForRow, traceRelations } from "../../src/ui/shared/form-preview-model.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { actUntil } from "../helpers/act-settle.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

function sample2025(overrides: Partial<TaxReturnInputDraft> = {}) {
  const input = TaxReturnInputSchema.parse({ ...SAMPLE_2025_INPUT, ...overrides });
  const result = calculateReturnWithState(input, (code) => STATE_MODULES[code]);
  return { input, result };
}

async function mountWorkspace(
  initialTab: WorkspaceTab = "results",
  overrides: Partial<TaxReturnInputDraft> = {},
  extraLines: readonly FilingLine[] = [],
) {
  const win = new Window({ url: "http://localhost:5173/workspace" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLSelectElement",
    "Element",
    "Node",
    "Event",
    "KeyboardEvent",
  ] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const { input, result } = sample2025(overrides);
  const onJump = vi.fn();
  const onTabChange = vi.fn();
  const noop = () => undefined;

  async function renderTab(tab: WorkspaceTab) {
    await act(async () =>
      root.render(
        createElement(ReturnResultsHarness, {
          tab,
          onTabChange,
          taxInput: input,
          result,
          readiness: null,
          reviewVersion: 0,
          openFindings: [],
          audit: [],
          importWarnings: [],
          totalCostUsd: null,
          transferLines: [...buildFilingTransferSheet(result), ...extraLines],
          onJump,
          onChange: noop,
          onOptionsChange: noop,
          onAddMissingFiles: noop,
          onConfirmFinding: noop,
          onAudit: noop,
          waterfallLoader: async () => ({ default: TaxWaterfallChart }),
        }),
      ),
    );
    await act(async () => vi.dynamicImportSettled());
  }

  await renderTab(initialTab);

  return {
    container,
    onJump,
    onTabChange,
    renderTab,
    async unmount() {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    },
  };
}

describe("Unified provenance graph and shared Glassbox inspection drawer", () => {
  it("resolves a non-empty LineProvenance trace for 100% of previewed rows on SAMPLE_2025_INPUT", () => {
    const { input, result } = sample2025();
    const groups = mirrorGroups(result, input);
    const traces = mirrorTrace(input, result);
    const rows = groups.flatMap((group) => group.entries);

    expect(rows.length).toBeGreaterThanOrEqual(35);
    const missing = rows.filter((row) => {
      const trace = traceForRow(row, traces);
      return !trace || trace.steps.length === 0;
    });
    expect(missing).toEqual([]);
  });

  it("uses canonical 2025+ Form 1040 line labels (7a, 11a, 12e, 13a) and 2024+ Schedule 2 AMT line 2 consistently across surfaces", () => {
    const earlier = { nonItemizerCharitable: null, scheduleOneA: "13b", totalTax: "24", otherPayments: "32" };
    expect(form1040LineLabels(2026)).toEqual({
      capitalGain: "7a",
      agi: "11a",
      deduction: "12e",
      nonItemizerCharitable: "12f",
      scheduleOneA: "13a",
      qbi: "13b",
      schedule2Amt: "2",
      totalTax: "24c",
      otherPayments: "32c",
    });
    expect(form1040LineLabels(2025)).toEqual({
      capitalGain: "7a",
      agi: "11a",
      deduction: "12e",
      ...earlier,
      qbi: "13a",
      schedule2Amt: "2",
    });
    expect(form1040LineLabels(2024)).toEqual({ capitalGain: "7", agi: "11", deduction: "12", ...earlier, qbi: "13", schedule2Amt: "2" });
    expect(form1040LineLabels(2023)).toEqual({ capitalGain: "7", agi: "11", deduction: "12", ...earlier, qbi: "13", schedule2Amt: "1" });

    const { input, result } = sample2025();
    const receipts = buildCalculationReceipts(input, result);
    const provenance = buildReturnProvenance(input, result);
    const sheet = buildFilingTransferSheet(result);
    const waterfallSteps = buildTaxWaterfall(result.federal).flatMap((section) => section.steps);

    expect(receipts.receipts.some((r) => r.form === "Form 1040" && r.line === "11a")).toBe(true);
    expect(receipts.receipts.some((r) => r.form === "Form 1040" && r.line === "12e")).toBe(true);
    expect(provenance.federal.some((l) => l.form === "Form 1040" && l.line === "7a")).toBe(true);
    expect(provenance.federal.some((l) => l.form === "Form 1040" && l.line === "11a")).toBe(true);
    expect(provenance.federal.some((l) => l.form === "Form 1040" && l.line === "12e")).toBe(true);
    expect(sheet.some((l) => l.form === "Form 1040" && l.line === "7a")).toBe(true);
    expect(sheet.some((l) => l.form === "Form 1040" && l.line === "11a")).toBe(true);
    expect(sheet.some((l) => l.form === "Form 1040" && l.line === "12e")).toBe(true);
    expect(waterfallSteps.some((s) => s.line === "12e")).toBe(true);
  });

  it("opens the shared drawer from SummaryCards, navigates linked lines, jumps to Review, and restores focus on Escape", async () => {
    const ws = await mountWorkspace("results");
    try {
      expect(ws.container.textContent).toContain("Form 1040 · line 11a");
      const agiInspect = ws.container.querySelector<HTMLButtonElement>('button[aria-label="Inspect Federal AGI (Form 1040 line 11a)"]');
      if (!agiInspect) throw new Error("Missing Federal AGI Inspect button");
      agiInspect.focus();
      await act(async () => agiInspect.click());

      const drawer = ws.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      if (!drawer) throw new Error("Missing Glassbox drawer after clicking SummaryCard Inspect");
      expect(drawer.tagName).toBe("ASIDE");
      expect(drawer.getAttribute("role")).toBeNull();
      expect(drawer.getAttribute("aria-modal")).toBeNull();
      expect(drawer.contains(document.activeElement)).toBe(true);
      expect(drawer.getAttribute("data-inspected-form")).toBe("Form 1040");
      expect(drawer.getAttribute("data-inspected-line")).toBe("11a");

      const affectedBtn = drawer.querySelector<HTMLButtonElement>('[data-section="affected"] button');
      if (!affectedBtn) throw new Error("Missing Affected line link inside drawer");
      await act(async () => affectedBtn.click());
      expect(drawer.getAttribute("data-inspected-line")).not.toBe("11a");

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(ws.container.querySelector('[data-testid="glassbox-inspection-drawer"]')).toBeNull();
      expect(document.activeElement).toBe(agiInspect);

      await act(async () => agiInspect.click());
      const reopenDrawer = ws.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      const editBtn = reopenDrawer?.querySelector<HTMLButtonElement>(".glassbox-edit-link, .glassbox-drawer-actions button");
      if (!editBtn) throw new Error("Missing Edit button in drawer");
      await act(async () => editBtn.click());
      expect(ws.onTabChange).toHaveBeenCalledWith("review");
      expect(ws.onJump).toHaveBeenCalled();
    } finally {
      await ws.unmount();
    }
  });

  it("opens the shared drawer from TaxWaterfallChart total bars and TransferSheetTable rows", async () => {
    const ws = await mountWorkspace("results");
    try {
      const totalIncomeBar = await vi.waitFor(() => {
        const btn = [...ws.container.querySelectorAll<HTMLButtonElement>('[data-testid="tax-waterfall"] button')].find((b) =>
          b.textContent?.startsWith("Total income"),
        );
        if (!btn) throw new Error("Missing Total income waterfall bar");
        return btn;
      });
      await act(async () => totalIncomeBar.click());
      const drawer = ws.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      expect(drawer?.getAttribute("data-inspected-line")).toBe("9");
      expect(drawer?.querySelectorAll(".glassbox-drawer-actions button").length).toBeGreaterThan(0);

      await ws.renderTab("file");
      const sheetInspect = await vi.waitFor(() => {
        const btn = ws.container.querySelector<HTMLButtonElement>(".sheet-inspect-btn");
        if (!btn) throw new Error("Missing TransferSheetTable inspect button");
        return btn;
      });
      await act(async () => sheetInspect.click());
      const sheetDrawer = ws.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      expect(sheetDrawer).not.toBeNull();
    } finally {
      await ws.unmount();
    }
  });

  it("links Schedule 1 lines 10 and 26 into Form 1040 lines 8, 10, and 11a", () => {
    const input = TaxReturnInputSchema.parse({ ...SAMPLE_2025_INPUT, scheduleCNetProfitCents: 2_500_000 });
    const result = calculateReturnWithState(input, (code) => STATE_MODULES[code]);
    const traces = mirrorTrace(input, result);
    const agi = traces.find((line) => line.form === "Form 1040" && line.line === "11a");
    const line8 = traces.find((line) => line.form === "Form 1040" && line.line === "8");
    const line10 = traces.find((line) => line.form === "Form 1040" && line.line === "10");
    if (!agi || !line8 || !line10) throw new Error("Missing expected Form 1040 lines 8, 10, or 11a");
    expect(traceRelations(line8, traces).upstream.some((line) => line.form === "Schedule 1" && line.line === "10")).toBe(true);
    expect(traceRelations(line10, traces).upstream.some((line) => line.form === "Schedule 1" && line.line === "26")).toBe(true);
    expect(traceRelations(agi, traces).upstream.some((line) => line.form === "Form 1040" && line.line === "10")).toBe(true);
  });

  it("omits inspect buttons for untraced TransferSheetTable rows and expands inline fallback in InteractiveFormPreview", async () => {
    const syntheticUntraced: FilingLine = { form: "Form 9999", line: "99", label: "Synthetic untraced entry", amountCents: 12_300 };
    const ws = await mountWorkspace("file", { isoBargainElementCents: 30_000_000 }, [syntheticUntraced]);
    try {
      const sheetTable = await actUntil(() => ws.container.querySelector(".sheet-table"));
      const untracedRows = [...sheetTable.querySelectorAll("tbody tr:not(.group-row)")].filter((tr) =>
        tr.querySelector('input[aria-label^="Mark Form 9999 line 99 "]'),
      );
      expect(untracedRows).toHaveLength(1);
      expect(untracedRows[0]?.querySelector("button.sheet-inspect-btn")).toBeNull();
      expect(untracedRows[0]?.querySelector("td:nth-child(3)")?.textContent).toContain("Synthetic untraced entry");

      const tracedSheetBtn = sheetTable.querySelector<HTMLButtonElement>("button.sheet-inspect-btn");
      if (!tracedSheetBtn) throw new Error("Missing traced TransferSheetTable button");
      await act(async () => tracedSheetBtn.click());
      expect(ws.container.querySelector('[data-testid="glassbox-inspection-drawer"]')).not.toBeNull();

      await ws.renderTab("results");
      const summary = [...ws.container.querySelectorAll("summary")].find(
        (node) => node.textContent === "Preview Form 1040, schedules and state returns",
      );
      if (!summary) throw new Error("Missing preview toggle");
      await act(async () => summary.click());
      await act(async () => vi.dynamicImportSettled());
      const preview = await actUntil(() => ws.container.querySelector('[data-testid="interactive-form-preview"]'));
      const select = preview.querySelector<HTMLSelectElement>(".form-preview-picker select");
      if (!select) throw new Error("Missing preview form picker");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set?.call(select, "Form 9999");
        select.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const untracedBtn = [...preview.querySelectorAll("tbody tr")]
        .find((tr) => tr.querySelector("td")?.textContent === "99")
        ?.querySelector("button");
      if (!untracedBtn) throw new Error("Missing Form 9999 line 99 preview button");
      await act(async () => untracedBtn.click());
      const fallback = preview.querySelector(".form-preview-trace");
      expect(fallback?.textContent).toContain("line-by-line trace isn’t available for this entry yet");
      expect(untracedBtn.getAttribute("aria-expanded")).toBe("true");
    } finally {
      await ws.unmount();
    }
  });

  it("uses modal dialog semantics, inert background, and Tab wrap below 1024px, and falls back to main on close", async () => {
    const ws = await mountWorkspace("results");
    try {
      const main = document.createElement("main");
      main.tabIndex = -1;
      document.body.appendChild(main);
      const originalMatchMedia = window.matchMedia;
      const mobileMatchMedia = (query: string) => ({
        matches: query === "(max-width: 1023px)",
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      });
      Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: mobileMatchMedia });

      try {
        const agiInspect = ws.container.querySelector<HTMLButtonElement>('button[aria-label="Inspect Federal AGI (Form 1040 line 11a)"]');
        if (!agiInspect) throw new Error("Missing Federal AGI Inspect button");
        await act(async () => agiInspect.click());

        const drawer = ws.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
        if (!drawer) throw new Error("Missing mobile Glassbox drawer");
        expect(drawer.tagName).toBe("DIV");
        expect(drawer.getAttribute("role")).toBe("dialog");
        expect(drawer.getAttribute("aria-modal")).toBe("true");
        expect(drawer.contains(document.activeElement)).toBe(true);
        expect(ws.container.querySelector(".workspace-glassbox-main")?.hasAttribute("inert")).toBe(true);
        expect(ws.container.querySelector(".glassbox-drawer-backdrop")?.hasAttribute("inert")).toBe(false);

        const focusable = Array.from(drawer.querySelectorAll<HTMLElement>("button:not([disabled])"));
        expect(focusable.length).toBeGreaterThanOrEqual(2);
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (!first || !last) throw new Error("Expected at least two focusable controls in mobile Glassbox drawer");
        last.focus();
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(first);

        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }));
        });
        expect(document.activeElement).toBe(last);

        agiInspect.remove();
        await act(async () => {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        });
        expect(ws.container.querySelector('[data-testid="glassbox-inspection-drawer"]')).toBeNull();
        expect(ws.container.querySelector(".workspace-glassbox-main")?.hasAttribute("inert")).toBe(false);
        expect(document.activeElement).toBe(main);
      } finally {
        Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: originalMatchMedia });
        main.remove();
      }
    } finally {
      await ws.unmount();
    }
  });

  it("supports Glassbox inspection on rendered Form 1040-X rows in AmendPanel", async () => {
    const win = new Window({ url: "http://localhost:5173/workspace" });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const key of [
      "window",
      "document",
      "navigator",
      "HTMLElement",
      "HTMLFormElement",
      "HTMLInputElement",
      "HTMLSelectElement",
      "HTMLTextAreaElement",
      "FormData",
      "Element",
      "Node",
      "Event",
      "KeyboardEvent",
    ] as const) {
      vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
    }
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const priorInput = TaxReturnInputSchema.parse({ ...SAMPLE_2025_INPUT });
    const correctedInput = TaxReturnInputSchema.parse({
      ...SAMPLE_2025_INPUT,
      w2s: [{ ...SAMPLE_2025_INPUT.w2s![0]!, box1WagesCents: SAMPLE_2025_INPUT.w2s![0]!.box1WagesCents + 500_000 }],
    });
    const correctedResult = calculateReturnWithState(correctedInput, (code) => STATE_MODULES[code]);
    try {
      await act(async () => root.render(createElement(AmendPanel, { input: correctedInput, result: correctedResult })));
      const form = container.querySelector<HTMLFormElement>("form");
      if (!form) throw new Error("Missing AmendPanel form");
      const setVal = (selector: string, value: string) => {
        const el = form.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
        if (!el) throw new Error(`Missing ${selector}`);
        el.value = value;
      };
      setVal('textarea[name="original"]', JSON.stringify(priorInput));
      setVal('select[name="adjusted"]', "no");
      setVal('input[name="paid"]', "0");
      setVal('input[name="overpayment"]', "0");
      setVal('select[name="reason"]', "income");
      setVal('input[name="state_paid_OH"]', "0");
      setVal('input[name="state_overpayment_OH"]', "0");
      const checkbox = form.querySelector<HTMLInputElement>('input[type="checkbox"]');
      if (!checkbox) throw new Error("Missing confirmation checkbox");
      await act(async () => checkbox.click());
      await act(async () => {
        form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      const correctedBtn = await actUntil(() =>
        container.querySelector<HTMLButtonElement>('button[aria-label="Inspect corrected Form 1040-X line 1"]'),
      );
      await act(async () => correctedBtn.click());
      const correctedDrawer = container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      expect(correctedDrawer?.dataset.inspectedForm).toBe("Form 1040");

      const priorBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Inspect prior Form 1040-X line 1"]');
      expect(priorBtn).not.toBeNull();
      await act(async () => priorBtn!.click());
      const priorDrawer = container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
      expect(priorDrawer?.dataset.inspectedForm).toBe("Form 1040");
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });

  it("keeps both W-2 withholding and IRC 1341 repayment credit visible in Given on Form 1040 line 33", async () => {
    const win = new Window({ url: "http://localhost:5173/workspace" });
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event", "KeyboardEvent"] as const) {
      vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
    }
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      stateCode: "TX",
      roundingMode: "wholeDollar",
      fedEstimatedPaymentsCents: 0,
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 120_000_00, box2FedWithheldCents: 18_000_00 }],
      irc1341Repayment: { repaidAmountCents: 12_000_00, priorYearTaxReductionCents: 4_000_00 },
    });
    const result = calculateReturnWithState(input, (code) => STATE_MODULES[code]);
    expect(result.federal.totalPaymentsCents).toBe(22_000_00);
    const traces = mirrorTrace(input, result);
    const line33 = traces.find((line) => line.form === "Form 1040" && line.line === "33");
    if (!line33) throw new Error("Missing Form 1040 line 33 trace");
    try {
      await act(async () =>
        root.render(
          createElement(GlassboxInspectionDrawer, {
            trace: line33,
            allTraces: traces,
            onClose: () => undefined,
            onSelectTrace: () => undefined,
            onEdit: () => undefined,
          }),
        ),
      );
      const given = container.querySelector('[data-section="given"]');
      expect(given?.textContent).toContain("IRC 1341 claim-of-right credit");
      expect(given?.textContent).toContain("$4,000");
      expect(given?.textContent).toContain("W-2 #1");
      expect(given?.textContent).toContain("$18,000");
      const rows = [...(given?.querySelectorAll(".glassbox-fact-row") ?? [])];
      expect(rows.filter((row) => row.textContent?.includes("IRC 1341 claim-of-right credit"))).toHaveLength(1);
      expect(
        rows.filter((row) => row.textContent?.includes("W-2 #1") && row.textContent?.includes("box 2 federal income tax withheld")),
      ).toHaveLength(1);
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });
});
