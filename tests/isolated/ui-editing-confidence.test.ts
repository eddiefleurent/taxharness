import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  createBlankReturnInput,
  createInitialReturnDocument,
  MAX_UNDO_HISTORY,
  reduceReturnDocument,
  returnDocumentView,
} from "../../src/ui/draft/return-state.js";
import { useHistoryShortcuts } from "../../src/ui/draft/use-history-shortcuts.js";
import { MoneyInput, OptionalAgeInput, REVIEW_INPUT_DEBOUNCE_MS, TextInput } from "../../src/ui/review/ReviewInputs.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { WorkspaceHeader, type WorkspaceHeaderProps } from "../../src/ui/workbench/WorkspaceChrome.js";

const options = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" } as const;
const blank = createBlankReturnInput(options);
const result = calculateReturn(blank);

async function setupDom() {
  const win = new Window({ url: "http://localhost/" });
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    FocusEvent: win.FocusEvent,
    KeyboardEvent: win.KeyboardEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return {
    win,
    container,
    root,
    async setInput(input: HTMLInputElement, value: string) {
      await act(async () => {
        Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set?.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    async cleanup() {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    },
  };
}

describe("editing confidence", () => {
  it("creates a valid blank return", () => {
    expect(TaxReturnInputSchema.safeParse(blank).success).toBe(true);
    expect(blank.w2s).toEqual([]);
    expect(blank.capitalLots).toEqual([]);
  });

  it("bounds history at 50, preserves reviewVersion on undo/redo, and resets on replace/clear", () => {
    let doc = createInitialReturnDocument({ taxInput: blank, result });
    for (let i = 1; i <= 55; i++) {
      doc = reduceReturnDocument(doc, {
        type: "apply_calculation",
        taxInput: { ...blank, fedEstimatedPaymentsCents: i * 100 },
        result: null,
      });
    }
    if (doc.kind !== "loaded") throw new Error("Expected loaded return");
    expect(MAX_UNDO_HISTORY).toBe(50);
    expect(doc.past).toHaveLength(50);
    expect(doc.previousResult).toBe(result);
    const versionBeforeUndo = doc.reviewVersion;
    doc = reduceReturnDocument(doc, { type: "set_result", result });
    expect(returnDocumentView(doc).previousResult).toBe(result);
    doc = reduceReturnDocument(doc, { type: "undo" });
    expect(doc.reviewVersion).toBe(versionBeforeUndo);
    expect(returnDocumentView(doc).taxInput?.fedEstimatedPaymentsCents).toBe(5400);
    expect(returnDocumentView(doc).canRedo).toBe(true);
    doc = reduceReturnDocument(doc, { type: "redo" });
    expect(doc.reviewVersion).toBe(versionBeforeUndo);
    expect(returnDocumentView(doc).taxInput?.fedEstimatedPaymentsCents).toBe(5500);
    doc = reduceReturnDocument(doc, { type: "undo" });
    doc = reduceReturnDocument(doc, { type: "apply_calculation", taxInput: { ...blank, fedEstimatedPaymentsCents: 9000 }, result: null });
    expect(returnDocumentView(doc).canRedo).toBe(false);
    doc = reduceReturnDocument(doc, { type: "replace", taxInput: blank, result });
    expect(doc.reviewVersion).toBe(versionBeforeUndo + 1);
    expect(returnDocumentView(doc).canUndo).toBe(false);
    expect(returnDocumentView(doc).previousResult).toBeNull();
    doc = reduceReturnDocument(doc, { type: "clear" });
    expect(doc.reviewVersion).toBe(versionBeforeUndo + 2);
    expect(returnDocumentView(doc).canUndo).toBe(false);
    expect(returnDocumentView(doc).previousResult).toBeNull();
  });

  it("renders meaningful balance deltas and a direct sticky summary strip", () => {
    const changed = { ...result, federal: { ...result.federal, refundOrOwedCents: result.federal.refundOrOwedCents + 500 } };
    const markup = renderToStaticMarkup(createElement(SummaryCards, { result: changed, previousResult: result }));
    expect(markup).not.toContain("summary-stack");
    expect(markup).toContain("summary-strip");
    expect(markup).toContain('data-testid="federal-delta"');
    expect(markup).toContain("$5.00 more refunded vs. last edit");
    expect(renderToStaticMarkup(createElement(SummaryCards, { result, previousResult: changed }))).toContain(
      "$5.00 less refunded vs. last edit",
    );
    const tiny = { ...result, federal: { ...result.federal, refundOrOwedCents: result.federal.refundOrOwedCents + 99 } };
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: tiny, previousResult: result }))).not.toContain("federal-delta");
    expect(renderToStaticMarkup(createElement(SummaryCards, { result, previousResult: null }))).not.toContain("federal-delta");
    const nc = calculateReturn({ ...blank, state: "NC" });
    const ncPaid = calculateReturn({ ...blank, state: "NC", ncEstimatedPaymentsCents: 1000 });
    const stateMarkup = renderToStaticMarkup(createElement(SummaryCards, { result: ncPaid, previousResult: nc }));
    expect(stateMarkup).toContain('data-testid="state-delta"');
    expect(stateMarkup).toContain("$10.00 more refunded vs. last edit");

    const caSameYearFedChanged = calculateReturn({ ...blank, state: "CA", fedEstimatedPaymentsCents: 2500 });
    const stateSwitchMarkup = renderToStaticMarkup(createElement(SummaryCards, { result: caSameYearFedChanged, previousResult: ncPaid }));
    expect(stateSwitchMarkup).not.toContain('data-testid="state-delta"');
    expect(stateSwitchMarkup).toContain('data-testid="federal-delta"');
    expect(stateSwitchMarkup).toContain("$25.00 more refunded vs. last edit");

    const nc2024 = calculateReturn({
      ...blank,
      taxYear: 2024,
      state: "NC",
      fedEstimatedPaymentsCents: 5000,
      ncEstimatedPaymentsCents: 3000,
    });
    const yearSwitchMarkup = renderToStaticMarkup(createElement(SummaryCards, { result: nc2024, previousResult: ncPaid }));
    expect(yearSwitchMarkup).not.toContain('data-testid="federal-delta"');
    expect(yearSwitchMarkup).not.toContain('data-testid="state-delta"');

    const tx = calculateReturn({ ...blank, state: "TX" });
    const comingSoon = { ...ncPaid, state: { ...ncPaid.state, status: "coming_soon" as const } };
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: tx, previousResult: ncPaid }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: ncPaid, previousResult: tx }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: comingSoon, previousResult: ncPaid }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: ncPaid, previousResult: comingSoon }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: ncPaid, previousResult: result }))).not.toContain(
      'data-testid="state-delta"',
    );

    const multiBase = calculateReturn({
      ...blank,
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
      ],
    });
    const multiPaidReordered = calculateReturn({
      ...blank,
      state: "CA",
      partYearStates: [
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
        { state: "CA", residency: "full_year" },
      ],
      stateEstimatedPaymentsCents: { NY: 1500 },
    });
    const multi2024 = calculateReturn({
      ...blank,
      taxYear: 2024,
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
      ],
      stateEstimatedPaymentsCents: { NY: 1500 },
    });
    const multiAdded = calculateReturn({
      ...blank,
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.3 },
        { state: "OR", residency: "nonresident", apportionmentRatio: 0.2 },
      ],
      stateEstimatedPaymentsCents: { OR: 1500 },
    });
    const multiSwapped = calculateReturn({
      ...blank,
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "OR", residency: "nonresident", apportionmentRatio: 0.3 },
      ],
      stateEstimatedPaymentsCents: { OR: 1500 },
    });

    expect(renderToStaticMarkup(createElement(SummaryCards, { result: multiBase, previousResult: ncPaid }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: ncPaid, previousResult: multiPaidReordered }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: multi2024, previousResult: multiBase }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: multiAdded, previousResult: multiBase }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: multiBase, previousResult: multiAdded }))).not.toContain(
      'data-testid="state-delta"',
    );
    expect(renderToStaticMarkup(createElement(SummaryCards, { result: multiSwapped, previousResult: multiBase }))).not.toContain(
      'data-testid="state-delta"',
    );

    const multiSameSetMarkup = renderToStaticMarkup(createElement(SummaryCards, { result: multiPaidReordered, previousResult: multiBase }));
    expect(multiSameSetMarkup).toContain('data-testid="state-delta"');
    expect(multiSameSetMarkup).toContain("$15.00 more refunded vs. last edit");
  });

  it("confirms clearing and exposes optional controls with shortcut tooltips", async () => {
    const dom = await setupDom();
    const onClear = vi.fn();
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const onStartBlank = vi.fn();
    const props: WorkspaceHeaderProps = {
      state: "none",
      stateCalculated: false,
      hasReturn: true,
      onHome: () => undefined,
      onLoadSample: () => undefined,
      onClear,
      canUndo: true,
      canRedo: true,
      onUndo,
      onRedo,
      onStartBlank,
      lastSavedAt: "now",
      persisted: true,
    };
    const render = async () => {
      await act(async () => dom.root.render(createElement(WorkspaceHeader, props)));
    };
    const findButton = (text: string) => [...dom.container.querySelectorAll("button")].find((item) => item.textContent?.trim() === text);
    const click = async (text: string) => {
      const button = findButton(text);
      if (!button) throw new Error(`Missing button: ${text}`);
      await act(async () => button.click());
    };
    try {
      await render();
      expect(dom.container.textContent).toContain("Saved on this device");
      expect(findButton("Undo")?.getAttribute("title")).toContain("Z");
      expect(findButton("Redo")?.getAttribute("title")).toContain("Y");
      await click("Undo");
      await click("Redo");
      expect(onUndo).toHaveBeenCalledOnce();
      expect(onRedo).toHaveBeenCalledOnce();
      await click("Clear return");
      expect(onClear).not.toHaveBeenCalled();
      await click("Cancel");
      await click("Clear return");
      const dialog = dom.container.querySelector('[role="alertdialog"]');
      if (!dialog) throw new Error("Missing clear confirmation dialog");
      const confirmBtn = [...dialog.querySelectorAll("button")].find((item) => item.textContent?.trim() === "Clear return") as
        | HTMLButtonElement
        | undefined;
      if (!confirmBtn) throw new Error("Missing confirm Clear return button");
      await act(async () => confirmBtn.click());
      expect(onClear).toHaveBeenCalledOnce();
      props.hasReturn = false;
      await render();
      await click("Start blank return");
      expect(onStartBlank).toHaveBeenCalledOnce();
    } finally {
      await dom.cleanup();
    }
  });

  it("coalesces rapid review input keystrokes and flushes on blur or Enter", async () => {
    vi.useFakeTimers();
    const dom = await setupDom();
    const onMoneyChange = vi.fn();
    const onTextChange = vi.fn();
    const onAgeChange = vi.fn();
    try {
      await act(async () => {
        dom.root.render(
          createElement(
            "div",
            null,
            createElement(MoneyInput, { label: "Estimated tax", value: 0, onChange: onMoneyChange }),
            createElement(TextInput, { label: "Employer", value: "Acme", onChange: onTextChange }),
            createElement(OptionalAgeInput, { label: "Age", value: 40, onChange: onAgeChange }),
          ),
        );
      });
      const inputs = [...dom.container.querySelectorAll("input")];
      const moneyInput = inputs[0]!;
      const textInput = inputs[1]!;
      const ageInput = inputs[2]!;

      await dom.setInput(moneyInput, "1");
      await dom.setInput(moneyInput, "12");
      await dom.setInput(moneyInput, "120");
      expect(moneyInput.value).toBe("120");
      expect(moneyInput.dataset.pendingCommit).toBe("true");
      expect(onMoneyChange).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS);
      });
      expect(onMoneyChange).toHaveBeenCalledTimes(1);
      expect(onMoneyChange).toHaveBeenCalledWith(12000);
      expect(moneyInput.dataset.pendingCommit).toBeUndefined();

      await dom.setInput(textInput, "Acme Corp");
      expect(onTextChange).not.toHaveBeenCalled();
      await act(async () => {
        textInput.dispatchEvent(new Event("focusout", { bubbles: true }));
      });
      expect(onTextChange).toHaveBeenCalledTimes(1);
      expect(onTextChange).toHaveBeenCalledWith("Acme Corp");

      await dom.setInput(ageInput, "42");
      expect(onAgeChange).not.toHaveBeenCalled();
      await act(async () => {
        ageInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(onAgeChange).toHaveBeenCalledTimes(1);
      expect(onAgeChange).toHaveBeenCalledWith(42);

      onMoneyChange.mockClear();
      await dom.setInput(moneyInput, "500");
      await act(async () => {
        dom.root.render(
          createElement(
            "div",
            null,
            createElement(MoneyInput, { label: "Estimated tax", value: 9900, onChange: onMoneyChange }),
            createElement(TextInput, { label: "Employer", value: "Acme Corp", onChange: onTextChange }),
            createElement(OptionalAgeInput, { label: "Age", value: 42, onChange: onAgeChange }),
          ),
        );
      });
      expect(moneyInput.value).toBe("99.00");
      await act(async () => {
        vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS);
      });
      expect(onMoneyChange).not.toHaveBeenCalled();

      await dom.setInput(moneyInput, "777");
      await act(async () => {
        dom.root.unmount();
      });
      expect(onMoneyChange).toHaveBeenCalledTimes(1);
      expect(onMoneyChange).toHaveBeenCalledWith(77700);
      await act(async () => {
        vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS);
      });
      expect(onMoneyChange).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      await dom.win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });

  it("handles Cmd/Ctrl+Z and redo shortcuts while respecting uncommitted drafts and preserving focus", async () => {
    vi.useFakeTimers();
    const dom = await setupDom();
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    function Harness() {
      const [amount, setAmount] = useState(1000);
      useHistoryShortcuts({
        enabled: true,
        canUndo: true,
        canRedo: true,
        onUndo: () => {
          onUndo();
          setAmount(1000);
        },
        onRedo: () => {
          onRedo();
          setAmount(2500);
        },
      });
      return createElement(
        "div",
        null,
        createElement(MoneyInput, { label: "Estimated", value: amount, onChange: (next) => setAmount(next ?? 0) }),
        createElement("textarea", { "aria-label": "Notes" }),
      );
    }

    try {
      await act(async () => {
        dom.root.render(createElement(Harness));
      });
      const input = dom.container.querySelector("input")!;
      const textarea = dom.container.querySelector("textarea")!;

      input.focus();
      await dom.setInput(input, "25.00");
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(onUndo).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS);
      });
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true }));
      });
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(input.value).toBe("10.00");
      expect(document.activeElement).toBe(input);

      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true, bubbles: true, cancelable: true }));
      });
      expect(onRedo).toHaveBeenCalledTimes(1);
      expect(input.value).toBe("25.00");
      expect(document.activeElement).toBe(input);

      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true, bubbles: true, cancelable: true }));
      });
      expect(onRedo).toHaveBeenCalledTimes(2);

      textarea.focus();
      await act(async () => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
      });
      expect(onUndo).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      await dom.cleanup();
    }
  });
});
