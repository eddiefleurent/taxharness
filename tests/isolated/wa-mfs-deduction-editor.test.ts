import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MultiStateEditor } from "../../src/ui/review/MultiStateEditor.js";
import { openSectionAndFocus } from "../../src/ui/shared/anchor-focus.js";
import { WA_CAPITAL_GAINS_CONFIRMED_ANCHOR, WA_MFS_STANDARD_DEDUCTION_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";

let activeDom: { root: Root; window: Window } | null = null;

afterEach(() => {
  if (!activeDom) return;
  act(() => activeDom!.root.unmount());
  activeDom.window.close();
  activeDom = null;
  vi.unstubAllGlobals();
});

async function setupDom() {
  const window = new Window({ url: "https://taxharness.example/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Text",
    "Event",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? window : Reflect.get(window, key));
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  activeDom = { root, window };
  return { container, root, window };
}

describe("Washington MFS standard deduction review editor", () => {
  it("focuses the dedicated deduction input from WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED and clears the advisory when entered", async () => {
    const { container, root, window } = await setupDom();
    const initial: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      state: "WA",
      w2s: [],
      capitalLots: [
        { id: "l1", source: "1099-b", broker: "Broker", description: "Stock", term: "long", proceedsCents: 40_000_000, costBasisCents: 0 },
      ],
    };

    let latest = initial;
    let latestResult = calculateReturn(initial);

    function Harness() {
      const [input, setInput] = useState<TaxReturnInputDraft>(initial);
      latest = input;
      latestResult = calculateReturn(input);
      return createElement(MultiStateEditor, { input, result: latestResult, onChange: setInput });
    }

    act(() => {
      root.render(createElement(Harness));
    });

    const sharedAnchor = warningAnchor("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED", latest);
    expect(sharedAnchor).toBe(WA_MFS_STANDARD_DEDUCTION_ANCHOR);
    expect(warningAnchor("WA_CAPITAL_GAINS_EXCISE_TAX", latest)).toBe(WA_CAPITAL_GAINS_CONFIRMED_ANCHOR);
    expect(latestResult.warnings.map((w) => w.code)).toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
    expect(latestResult.warnings.map((w) => w.code)).toContain("WA_CAPITAL_GAINS_EXCISE_TAX");

    const confirmBox = container.querySelector<HTMLInputElement>('[data-testid="wa-capital-gains-confirmed"]');
    if (!confirmBox) throw new Error("missing WA confirmation checkbox");
    act(() => {
      confirmBox.click();
    });
    expect(latest.waCapitalGainsConfirmed).toBe(true);
    expect(latestResult.warnings.map((w) => w.code)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");
    expect(latestResult.warnings.map((w) => w.code)).toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
    expect(latestResult.state.totalTaxCents).toBe(1_827_000);

    act(() => {
      expect(openSectionAndFocus(sharedAnchor!)).toBe(true);
    });
    const shareInput = [...window.document.querySelectorAll("input")].find((el) => el.id === WA_MFS_STANDARD_DEDUCTION_ANCHOR);
    if (!shareInput) throw new Error("missing WA MFS deduction input");
    expect(window.document.activeElement).toBe(shareInput);

    const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
    act(() => {
      nativeSetter?.call(shareInput, "200000");
      shareInput.dispatchEvent(new window.Event("input", { bubbles: true }));
      shareInput.dispatchEvent(new window.Event("change", { bubbles: true }));
      shareInput.blur();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });

    expect(latest.waMfsStandardDeductionCents).toBe(20_000_000);
    expect(latestResult.warnings.map((w) => w.code)).not.toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
    expect(latestResult.state.lines.find((line) => line.line === "wa-deduction")?.amountCents).toBe(20_000_000);
    expect(latestResult.state.totalTaxCents).toBe(1_400_000);

    act(() => {
      nativeSetter?.call(shareInput, "");
      shareInput.dispatchEvent(new window.Event("input", { bubbles: true }));
      shareInput.dispatchEvent(new window.Event("change", { bubbles: true }));
      shareInput.blur();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });

    expect(latest.waMfsStandardDeductionCents).toBeUndefined();
    expect(latestResult.warnings.map((w) => w.code)).toContain("WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED");
    expect(latestResult.state.totalTaxCents).toBe(1_827_000);
  });
});
