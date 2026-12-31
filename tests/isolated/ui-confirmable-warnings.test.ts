import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { confirmReviewedWarning, toggleReviewedWarning, unconfirmReviewedWarning } from "../../src/ui/review/review-edits.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";
import { cleanReturn, confirmableFederalWarningCases, hardBlockingFederalWarningCases } from "../helpers/warning-readiness-fixtures.js";

function setupDom() {
  const win = new Window({ url: "http://localhost:5173/" });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLInputElement", win.HTMLInputElement);
  vi.stubGlobal("HTMLButtonElement", win.HTMLButtonElement);
  vi.stubGlobal("Event", win.Event);
  vi.stubGlobal("KeyboardEvent", win.KeyboardEvent);
  vi.stubGlobal("MouseEvent", win.MouseEvent);
  vi.stubGlobal("Node", win.Node);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  return win;
}

describe("inline confirmable warning controls", () => {
  it("marks all 6 confirmable warnings in filingReadiness with plain-language copy and never marks hard blockers", () => {
    for (const { code, draft } of confirmableFederalWarningCases()) {
      const result = calculateReturn(draft);
      const readiness = filingReadiness(draft, result);
      expect(readiness.status, code).toBe("draft");
      const reason = readiness.reasons.find((item) => item.code === code);
      const expectedLabel = warningReadinessPolicy(code)?.confirmLabel ?? "Confirm as accurate";
      expect(reason?.confirmable, code).toBe(true);
      expect(reason?.confirmLabel, code).toBe(expectedLabel);
      expect(expectedLabel.length, code).toBeGreaterThan(0);
      expect(reason?.confirmLabel, code).not.toContain("reviewedWarnings");
      expect(reason?.message, code).not.toContain("reviewedWarnings");
      for (const step of readiness.manualSteps) {
        expect(step.message, code).not.toContain("reviewedWarnings");
      }
    }

    for (const { code, draft } of hardBlockingFederalWarningCases()) {
      const result = calculateReturn(draft);
      const readiness = filingReadiness(draft, result);
      const reason = readiness.reasons.find((item) => item.code === code);
      expect(reason?.confirmable, code).toBeUndefined();
    }
  });

  it("maps confirmable readiness reasons onto buildReviewQueue items and moves confirmed warnings into confirmedWarnings", () => {
    for (const { code, draft } of confirmableFederalWarningCases()) {
      const result = calculateReturn(draft);
      const readiness = filingReadiness(draft, result);
      const queue = buildReviewQueue({ input: draft, result, readiness, openFindings: [], audit: [], importWarnings: [] });
      const item = queue.items.find((entry) => entry.code === code);
      expect(item?.category, code).toBe("blocking");
      expect(item?.confirmable, code).toBe(true);
      expect(item?.confirmWarningCode, code).toBe(code);
      const expectedLabel = warningReadinessPolicy(code)?.confirmLabel ?? "Confirm as accurate";
      expect(item?.confirmLabel, code).toBe(expectedLabel);
      expect(queue.confirmedWarnings, code).toEqual([]);

      const confirmedInput = toggleReviewedWarning(draft, code, true);
      const confirmedReadiness = filingReadiness(confirmedInput, result);
      const confirmedQueue = buildReviewQueue({
        input: confirmedInput,
        result,
        readiness: confirmedReadiness,
        openFindings: [],
        audit: [],
        importWarnings: [],
      });
      expect(confirmedReadiness.status, code).toBe("ready");
      expect(
        confirmedQueue.items.some((entry) => entry.code === code),
        code,
      ).toBe(false);
      expect(
        confirmedQueue.confirmedWarnings.map((entry) => entry.code),
        code,
      ).toEqual([code]);
    }
  });

  it("adds, deduplicates, guards, and omits reviewedWarnings cleanly via toggleReviewedWarning", () => {
    const base = cleanReturn();
    const once = toggleReviewedWarning(base, "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", true);
    expect(once.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);

    const twice = confirmReviewedWarning(once, "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
    expect(twice).toBe(once);
    expect(twice.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);

    const withSecond = toggleReviewedWarning(twice, "EQUITY_COMP_BASIS_MISMATCH", true);
    expect(withSecond.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", "EQUITY_COMP_BASIS_MISMATCH"]);

    const rejectedHardBlocker = confirmReviewedWarning(base, "CAPITAL_LOT_DATE_ORDER");
    expect(rejectedHardBlocker).toBe(base);
    expect(Object.hasOwn(rejectedHardBlocker, "reviewedWarnings")).toBe(false);

    const rejectedUnknown = confirmReviewedWarning(base, "NOT_A_REAL_CODE");
    expect(rejectedUnknown).toBe(base);

    const afterFirstRemoved = unconfirmReviewedWarning(withSecond, "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
    expect(afterFirstRemoved.reviewedWarnings).toEqual(["EQUITY_COMP_BASIS_MISMATCH"]);

    const afterAllRemoved = toggleReviewedWarning(afterFirstRemoved, "EQUITY_COMP_BASIS_MISMATCH", false);
    expect(Object.hasOwn(afterAllRemoved, "reviewedWarnings")).toBe(false);
  });

  it("renders inline confirmation controls in ReviewQueueRail and NextActionBar details for all 6 confirmable warnings and never for hard blockers", async () => {
    const win = setupDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const noop = () => undefined;

    try {
      for (const { code, draft } of confirmableFederalWarningCases()) {
        const result = calculateReturn(draft);
        const readiness = filingReadiness(draft, result);
        const queue = buildReviewQueue({ input: draft, result, readiness, openFindings: [], audit: [], importWarnings: [] });
        const confirmed: string[] = [];

        await act(async () => {
          root.render(
            createElement(
              "div",
              null,
              createElement(NextActionBar, {
                queueItems: queue.items,
                confirmedCount: queue.confirmedWarnings.length,
                readiness,
                queuedFileCount: 0,
                clueCount: 0,
                isReviewTab: true,
                railOpen: true,
                onAction: noop,
                onToggleGuidedReview: noop,
                onConfirmWarning: (confirmedCode) => confirmed.push(`bar:${confirmedCode}`),
              }),
              createElement(ReviewQueueRail, {
                items: queue.items,
                confirmedWarnings: queue.confirmedWarnings,
                activeIndex: 0,
                onSelect: noop,
                onPrevious: noop,
                onNext: noop,
                onConfirmFinding: noop,
                onConfirmWarning: (confirmedCode) => confirmed.push(`rail:${confirmedCode}`),
                onUnconfirmWarning: noop,
                onConfirmW2Owner: noop,
              }),
            ),
          );
        });

        expect(container.textContent ?? "", code).not.toContain("reviewedWarnings");
        const railBtn = container.querySelector(`[data-testid="review-queue-confirm-${code}"]`);
        const barBtn = container.querySelector(`[data-testid="next-action-confirm-${code}"]`);
        expect(railBtn, code).not.toBeNull();
        expect(barBtn, code).not.toBeNull();

        await act(async () => {
          if (railBtn instanceof win.HTMLButtonElement) railBtn.click();
          if (barBtn instanceof win.HTMLButtonElement) barBtn.click();
        });
        expect(confirmed, code).toEqual([`rail:${code}`, `bar:${code}`]);
      }

      const hardCase = hardBlockingFederalWarningCases()[0];
      expect(hardCase).not.toBeUndefined();
      if (hardCase) {
        const result = calculateReturn(hardCase.draft);
        const readiness = filingReadiness(hardCase.draft, result);
        const queue = buildReviewQueue({ input: hardCase.draft, result, readiness, openFindings: [], audit: [], importWarnings: [] });
        await act(async () => {
          root.render(
            createElement(
              "div",
              null,
              createElement(NextActionBar, {
                queueItems: queue.items,
                readiness,
                queuedFileCount: 0,
                clueCount: 0,
                isReviewTab: true,
                railOpen: true,
                onAction: noop,
                onToggleGuidedReview: noop,
                onConfirmWarning: noop,
              }),
              createElement(ReviewQueueRail, {
                items: queue.items,
                activeIndex: 0,
                onSelect: noop,
                onPrevious: noop,
                onNext: noop,
                onConfirmFinding: noop,
                onConfirmWarning: noop,
                onConfirmW2Owner: noop,
              }),
            ),
          );
        });
        expect(container.querySelector(`[data-testid="review-queue-confirm-${hardCase.code}"]`)).toBeNull();
        expect(container.querySelector(`[data-testid="next-action-confirm-${hardCase.code}"]`)).toBeNull();
      }
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });

  it("confirms via click and A shortcut, unlocks export gate, and restores draft status on Unconfirm or Undo", async () => {
    const win = setupDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const noop = () => undefined;

    const hsaCase = confirmableFederalWarningCases().find((item) => item.code === "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED");
    expect(hsaCase).not.toBeUndefined();
    const initialInput: TaxReturnInputDraft = hsaCase ? hsaCase.draft : cleanReturn();
    const history: TaxReturnInputDraft[] = [initialInput];
    let latestInput = initialInput;
    let latestReadiness = filingReadiness(initialInput, calculateReturn(initialInput));
    let triggerUndo: (() => void) | null = null;

    function Harness() {
      const [tab, setTab] = useState<WorkspaceTab>("review");
      const [taxInput, setTaxInput] = useState<TaxReturnInputDraft>(initialInput);
      const result = calculateReturn(taxInput);
      const readiness = filingReadiness(taxInput, result);
      latestInput = taxInput;
      latestReadiness = readiness;
      triggerUndo = () => {
        if (history.length > 1) {
          history.pop();
          const prev = history[history.length - 1];
          if (prev) setTaxInput(prev);
        }
      };
      return createElement(ReturnResultsHarness, {
        tab,
        onTabChange: setTab,
        taxInput,
        result,
        readiness,
        reviewVersion: 0,
        openFindings: [],
        audit: [],
        importWarnings: [],
        totalCostUsd: null,
        transferLines: [],
        onJump: noop,
        onChange: (next) => {
          history.push(next);
          setTaxInput(next);
        },
        onOptionsChange: noop,
        onAddMissingFiles: noop,
        onConfirmFinding: noop,
        onAudit: noop,
      });
    }

    try {
      await act(async () => root.render(createElement(Harness)));

      expect(container.querySelector('[data-testid="next-action-badge"]')?.textContent).toBe("Draft");
      expect(evaluateExportGate(latestInput, calculateReturn(latestInput)).ok).toBe(false);

      const toggleBtn = container.querySelector('[data-testid="review-queue-toggle"]');
      expect(toggleBtn).not.toBeNull();
      await act(async () => {
        if (toggleBtn instanceof win.HTMLButtonElement) toggleBtn.click();
      });

      const confirmBtn = container.querySelector('[data-testid="review-queue-confirm-FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]');
      expect(confirmBtn).not.toBeNull();
      await act(async () => {
        if (confirmBtn instanceof win.HTMLButtonElement) confirmBtn.click();
      });

      expect(latestInput.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
      expect(latestReadiness.status).toBe("ready");
      expect(evaluateExportGate(latestInput, calculateReturn(latestInput)).ok).toBe(true);
      expect(container.querySelector('[data-testid="next-action-badge"]')?.textContent).not.toBe("Draft");

      const confirmedSection = container.querySelector('[data-testid="confirmed-warnings-section"]');
      expect(confirmedSection).not.toBeNull();
      expect(confirmedSection?.textContent).toContain("Confirmed warnings (1)");
      expect(confirmedSection?.textContent).toContain("Form 1099-SA $0 qualified expenses confirmed");

      const unconfirmBtn = container.querySelector('[data-testid="review-queue-unconfirm-FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]');
      expect(unconfirmBtn).not.toBeNull();
      await act(async () => {
        if (unconfirmBtn instanceof win.HTMLButtonElement) unconfirmBtn.click();
      });

      expect(Object.hasOwn(latestInput, "reviewedWarnings")).toBe(false);
      expect(latestReadiness.status).toBe("draft");
      expect(evaluateExportGate(latestInput, calculateReturn(latestInput)).ok).toBe(false);
      expect(container.querySelector('[data-testid="next-action-badge"]')?.textContent).toBe("Draft");

      const queueContainer = container.querySelector(".document-workbench-queue");
      expect(queueContainer).not.toBeNull();
      await act(async () => {
        queueContainer?.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
      });

      expect(latestInput.reviewedWarnings).toEqual(["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED"]);
      expect(latestReadiness.status).toBe("ready");
      expect(container.querySelector('[data-testid="next-action-badge"]')?.textContent).not.toBe("Draft");

      await act(async () => {
        triggerUndo?.();
      });

      expect(Object.hasOwn(latestInput, "reviewedWarnings")).toBe(false);
      expect(latestReadiness.status).toBe("draft");
      expect(container.querySelector('[data-testid="next-action-badge"]')?.textContent).toBe("Draft");
    } finally {
      await act(async () => root.unmount());
      await win.happyDOM.close();
      vi.unstubAllGlobals();
    }
  });
});
