import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { FiledPacketEvidenceTable } from "../../src/ui/amend/FiledPacketEvidenceTable.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { HubDiffPanel } from "../../src/ui/hub/HubDiffPanel.js";
import type { HubReturnRow } from "../../src/ui/hub/use-hub-workspaces.js";
import { GuidedReviewWorkspace } from "../../src/ui/review/GuidedReviewWorkspace.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import type { ReviewQueueItem } from "../../src/ui/review/review-queue.js";
import { PdfViewerProvider } from "../../src/ui/shared/pdf-viewer-context.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { TopbarMenu } from "../../src/ui/workbench/TopbarMenu.js";
import type { WorkspaceTab } from "../../src/ui/workbench/workspace-context.js";
import { axeWcag21AaViolations } from "../helpers/axe-wcag.js";
import { ReturnResultsHarness } from "../helpers/return-results-harness.js";

let activeWin: Window | null = null;

function setupDom() {
  const win = new Window({ url: "http://localhost:5173" });
  activeWin = win;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of [
    "window",
    "document",
    "navigator",
    "HTMLElement",
    "HTMLDetailsElement",
    "Element",
    "Node",
    "Event",
    "KeyboardEvent",
  ] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return { win, container, root };
}

afterEach(() => {
  vi.unstubAllGlobals();
  activeWin?.close();
  activeWin = null;
});

function makeHubRow(workspaceId: string, taxYear: number, label: string): HubReturnRow {
  return { workspaceId, householdId: "hh-1", label, taxYear, status: "draft", revision: 1, state: "workspace" };
}

describe("mobile and keyboard accessibility interactions", () => {
  it("restores focus to the TopbarMenu summary when Escape closes an open menu", async () => {
    const { container, root } = setupDom();
    try {
      await act(async () => {
        root.render(
          createElement(TopbarMenu, { hasReturn: true, persisted: false, onLoadSample: () => undefined, onClearRequest: () => undefined }),
        );
      });
      const details = container.querySelector<HTMLDetailsElement>("details.topbar-menu");
      const summary = details?.querySelector<HTMLElement>("summary");
      const button = details?.querySelector<HTMLButtonElement>("button");
      if (!details || !summary || !button) throw new Error("Missing TopbarMenu elements");
      details.open = true;
      button.focus();
      expect(document.activeElement).toBe(button);

      await act(async () => {
        button.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect(details.open).toBe(false);
      expect(document.activeElement).toBe(summary);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("links review-queue-toggle aria-controls to the mounted ReviewQueueRail id with zero broken IDREFs", async () => {
    const { container, root } = setupDom();
    const baseW2 = SAMPLE_2025_INPUT.w2s![0]!;
    const taxInput = { ...SAMPLE_2025_INPUT, state: "NC" as const, w2s: [{ ...baseW2, ownerUncertain: true }] };
    const result = calculateReturn(taxInput);
    const openFindings = reviewFindingsForW2s(taxInput.w2s, []);
    const noop = () => undefined;

    function Harness() {
      const [tab, setTab] = useState<WorkspaceTab>("review");
      return createElement(ReturnResultsHarness, {
        taxInput,
        result,
        previousResult: null,
        readiness: null,
        openFindings,
        audit: [],
        importWarnings: [],
        totalCostUsd: 0,
        records: undefined,
        pdfs: undefined,
        priorSummary: null,
        reviewVersion: 0,
        onChange: noop,
        onOptionsChange: noop,
        onConfirmFinding: noop,
        onAudit: noop,
        active: true,
        tab,
        onTabChange: setTab,
        onJump: noop,
        queuedFileCount: 0,
        canProcessNow: false,
        onProcessNow: noop,
        onOpenDocuments: noop,
        onAddMissingFiles: noop,
      });
    }

    try {
      await act(async () => root.render(createElement(Harness)));
      const toggle = container.querySelector<HTMLButtonElement>(`[data-testid="review-queue-toggle"]`);
      if (!toggle) throw new Error("Missing review-queue-toggle");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.hasAttribute("aria-controls")).toBe(false);

      await act(async () => {
        toggle.click();
      });
      const controlledId = toggle.getAttribute("aria-controls");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const rail = container.querySelector<HTMLElement>(`[data-testid="review-queue-rail"]`);
      expect(typeof controlledId).toBe("string");
      expect(rail?.id).toBe(controlledId);

      await act(async () => {
        toggle.click();
      });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(toggle.hasAttribute("aria-controls")).toBe(false);
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("wraps HubDiffPanel comparison table inside .hub-table-wrap for narrow viewports", async () => {
    const { container, root } = setupDom();
    const row = makeHubRow("ws-2025", 2025, "2025 Return");
    const prior = makeHubRow("ws-2024", 2024, "2024 Return");
    const hub = {
      compareReturns: async () => ({
        changed: 1,
        lines: [{ key: "agi", label: "Adjusted gross income", beforeCents: 100_000, afterCents: 120_000, deltaCents: 20_000 }],
      }),
    } as unknown as Parameters<typeof HubDiffPanel>[0]["hub"];
    try {
      await act(async () => {
        root.render(createElement(HubDiffPanel, { row, siblings: [row, prior], hub, onClose: () => undefined }));
      });
      await act(async () => {
        await Promise.resolve();
      });
      const table = container.querySelector(".hub-table-wrap > table.hub-diff-table");
      expect(table?.className).toBe("hub-diff-table");
    } finally {
      await act(async () => root.unmount());
    }
  });

  it("passes axe-core WCAG 2.1 AA checks on ReviewQueueRail, NextActionBar, ReturnBar, GuidedReviewWorkspace, and FiledPacketEvidenceTable", async () => {
    const noop = () => undefined;
    const item: ReviewQueueItem = {
      id: "item-0",
      code: "MISSING_BASIS",
      category: "blocking",
      severityLabel: "Blocking",
      message: "Enter cost basis for lot 1",
    };
    const markup = renderToStaticMarkup(
      createElement(
        "div",
        null,
        createElement("h1", null, "Workbench"),
        createElement(ReturnBar, {
          state: "NC",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          loading: false,
          hasReturn: true,
          hasResult: true,
          exportMode: "ready",
          busy: null,
          draft: true,
          onOptionsChange: noop,
          onExport: noop,
          onExport8949: noop,
        }),
        createElement(NextActionBar, {
          queueItems: [item],
          readiness: null,
          queuedFileCount: 0,
          clueCount: 0,
          isReviewTab: true,
          railOpen: true,
          railId: "axe-rail",
          onAction: noop,
          onToggleGuidedReview: noop,
        }),
        createElement(
          PdfViewerProvider,
          null,
          createElement(GuidedReviewWorkspace, {
            visible: true,
            item,
            rail: createElement(ReviewQueueRail, {
              id: "axe-rail",
              items: [item],
              activeIndex: 0,
              onSelect: noop,
              onPrevious: noop,
              onNext: noop,
              onConfirmFinding: noop,
              onConfirmW2Owner: noop,
            }),
            onStep: () => false,
            onAccept: noop,
            onEdit: noop,
          }),
        ),
        createElement(FiledPacketEvidenceTable, {
          draft: {
            taxYear: 2025,
            confirmed: false,
            warnings: [],
            lines: [
              {
                form: "Form 1040",
                line: "1a",
                amountCents: 100_000,
                evidence: { page: 1, printedLabel: "Total amount from Form(s) W-2, box 1", legibility: "clear" },
              },
            ],
          },
          onChange: noop,
        }),
      ),
    );
    expect(await axeWcag21AaViolations(markup)).toEqual([]);
  });
});
