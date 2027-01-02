import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FiledPacketEvidenceTable } from "../../src/ui/amend/FiledPacketEvidenceTable.js";
import { HubDiffPanel } from "../../src/ui/hub/HubDiffPanel.js";
import type { HubReturnRow } from "../../src/ui/hub/use-hub-workspaces.js";
import { GuidedReviewWorkspace } from "../../src/ui/review/GuidedReviewWorkspace.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import type { ReviewQueueItem } from "../../src/ui/review/review-queue.js";
import { PdfViewerProvider } from "../../src/ui/shared/pdf-viewer-context.js";

const noop = () => undefined;

function makeItem(index: number): ReviewQueueItem {
  return {
    id: `item-${index}`,
    code: `CODE_${index}`,
    category: index % 2 === 0 ? "blocking" : "notice",
    severityLabel: index % 2 === 0 ? "Blocking" : "Notice",
    message: `Check review item ${index}`,
  };
}

function makeHubRow(workspaceId: string, taxYear: number, label: string): HubReturnRow {
  return { workspaceId, householdId: "hh-1", label, taxYear, status: "draft", revision: 1, state: "workspace" };
}

describe("ReviewQueueRail and NextActionBar ARIA semantics", () => {
  it("clamps activeIndex, announces queue progress via polite live region, and uses semantic nav", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 12 }), fc.integer({ min: -5, max: 20 }), (count, activeIndex) => {
        const items = Array.from({ length: count }, (_, idx) => makeItem(idx));
        const expected = Math.min(Math.max(activeIndex, 0), count - 1);
        const railId = `queue-${count}`;
        const html = renderToStaticMarkup(
          createElement(ReviewQueueRail, {
            id: railId,
            items,
            activeIndex,
            onSelect: noop,
            onPrevious: noop,
            onNext: noop,
            onConfirmFinding: noop,
            onConfirmW2Owner: noop,
          }),
        );

        expect(html).toContain(`<aside id="${railId}" class="review-queue-rail"`);
        expect(html).toContain(
          `<h3 class="review-queue-rail-title" aria-live="polite" aria-atomic="true">Review Queue · ${expected + 1} of ${count}</h3>`,
        );
        expect(html).toContain(`<nav class="review-queue-rail-nav" aria-label="Review queue navigation">`);
        expect(html.match(/aria-current="true"/g)?.length).toBe(1);
        const prevMatch = html.match(/<button\b[^>]*data-testid="review-queue-prev"[^>]*>/)?.[0] ?? "";
        const nextMatch = html.match(/<button\b[^>]*data-testid="review-queue-next"[^>]*>/)?.[0] ?? "";
        expect(prevMatch.includes("disabled=")).toBe(count <= 1);
        expect(nextMatch.includes("disabled=")).toBe(count <= 1);
      }),
    );
  });

  it("exposes aria-expanded and conditional aria-controls on the guided review toggle", () => {
    const items = [makeItem(0)];
    const railId = "review-rail-test";
    const closedHtml = renderToStaticMarkup(
      createElement(NextActionBar, {
        queueItems: items,
        readiness: null,
        queuedFileCount: 0,
        clueCount: 0,
        isReviewTab: true,
        railOpen: false,
        railId,
        onAction: noop,
        onToggleGuidedReview: noop,
      }),
    );
    const closedToggle = closedHtml.match(/<button\b[^>]*data-testid="review-queue-toggle"[^>]*>/)?.[0] ?? "";
    expect(closedToggle).toContain(`aria-expanded="false"`);
    expect(closedToggle).not.toContain("aria-controls=");

    const openHtml = renderToStaticMarkup(
      createElement(NextActionBar, {
        queueItems: items,
        readiness: null,
        queuedFileCount: 0,
        clueCount: 0,
        isReviewTab: true,
        railOpen: true,
        railId,
        onAction: noop,
        onToggleGuidedReview: noop,
      }),
    );
    const openToggle = openHtml.match(/<button\b[^>]*data-testid="review-queue-toggle"[^>]*>/)?.[0] ?? "";
    expect(openToggle).toContain(`aria-expanded="true"`);
    expect(openToggle).toContain(`aria-controls="${railId}"`);

    const wrongTabHtml = renderToStaticMarkup(
      createElement(NextActionBar, {
        queueItems: items,
        readiness: null,
        queuedFileCount: 0,
        clueCount: 0,
        isReviewTab: false,
        railOpen: true,
        railId,
        onAction: noop,
        onToggleGuidedReview: noop,
      }),
    );
    const wrongTabToggle = wrongTabHtml.match(/<button\b[^>]*data-testid="review-queue-toggle"[^>]*>/)?.[0] ?? "";
    expect(wrongTabToggle).toContain(`aria-expanded="false"`);
    expect(wrongTabToggle).not.toContain("aria-controls=");
  });

  it("styles the guided review workbench toggle and omits dangling aria-controls while collapsed", () => {
    const html = renderToStaticMarkup(
      createElement(
        PdfViewerProvider,
        null,
        createElement(GuidedReviewWorkspace, {
          visible: true,
          item: makeItem(0),
          rail: createElement("aside", { "data-testid": "review-queue-rail" }),
          onStep: () => false,
          onAccept: noop,
          onEdit: noop,
        }),
      ),
    );
    const toggle = html.match(/<button\b[^>]*>Open document workbench<\/button>/)?.[0] ?? "";
    expect(toggle).toContain(`class="document-workbench-source-toggle"`);
    expect(toggle).toContain(`aria-expanded="false"`);
    expect(toggle).not.toContain("aria-controls=");
  });

  it("wraps mobile-overflow-prone tables in horizontal scroll containers", () => {
    const evidenceHtml = renderToStaticMarkup(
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
    );
    expect(evidenceHtml).toMatch(/<div class="filed-evidence-table-wrap"><table class="filed-evidence-table">/);

    const row = makeHubRow("ws-2025", 2025, "2025 Return");
    const prior = makeHubRow("ws-2024", 2024, "2024 Return");
    const hub = { compareReturns: async () => null } as unknown as Parameters<typeof HubDiffPanel>[0]["hub"];
    const diffHtml = renderToStaticMarkup(createElement(HubDiffPanel, { row, siblings: [row, prior], hub, onClose: noop }));
    expect(diffHtml).toContain(`class="hub-diff"`);
  });
});
