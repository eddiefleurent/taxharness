import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { WorkspaceHeader } from "../../src/ui/workbench/WorkspaceChrome.js";

describe("UI Button primitives in review queue controls", () => {
  it("renders ReviewQueueRail navigation and owner confirmation actions with shared Button classes", () => {
    const noop = () => undefined;
    const baseW2 = SAMPLE_2025_INPUT.w2s![0]!;
    const input: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      state: "NC",
      w2s: [{ ...baseW2, state: "", box17StateWithheldCents: 250_000, ownerUncertain: true }],
    };
    const { items } = buildReviewQueue({
      input,
      result: calculateReturn(input),
      readiness: null,
      openFindings: reviewFindingsForW2s(input.w2s, []),
      audit: [],
      importWarnings: [],
    });
    const html = renderToStaticMarkup(
      createElement(ReviewQueueRail, {
        items,
        activeIndex: 0,
        onSelect: noop,
        onPrevious: noop,
        onNext: noop,
        onConfirmFinding: noop,
        onConfirmW2Owner: noop,
      }),
    );

    expect(html).toContain('data-testid="review-queue-rail"');
    expect(html).toContain('class="btn btn-outline btn-sm" data-testid="review-queue-prev"');
    expect(html).toContain('class="btn btn-outline btn-sm" data-testid="review-queue-next"');
    expect(html).toMatch(/class="btn btn-outline btn-sm" aria-label="Confirm as primary:[^"]*">Confirm as primary<\/button>/);
    expect(html).toMatch(/class="btn btn-outline btn-sm" aria-label="Confirm as spouse:[^"]*">Confirm as spouse<\/button>/);
  });

  it("renders WorkspaceHeader Saved locally indicator with shared Badge neutral tone and role status", () => {
    const html = renderToStaticMarkup(
      createElement(WorkspaceHeader, {
        state: "NC",
        stateCalculated: true,
        hasReturn: true,
        onHome: () => undefined,
        onLoadSample: () => undefined,
        onClear: () => undefined,
        lastSavedAt: "2026-12-08T17:00:00Z",
        persisted: true,
      }),
    );

    const saved = html.match(/<span\b[^>]*\bdata-testid="draft-saved-badge"[^>]*>Saved on this device<\/span>/)?.[0];
    if (!saved) throw new Error("Missing saved-draft status");
    const classes = saved.match(/\bclass="([^"]*)"/)?.[1]?.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["badge", "badge-neutral", "workspace-draft-status"]));
    expect(saved).toContain('role="status"');
    expect(saved).toMatch(/\baria-label="Saved on this device at [^"]+"/);
  });

  it("renders SummaryCards positive and negative delta pills with shared Badge tones", () => {
    const baseResult = calculateReturn(SAMPLE_2025_INPUT);
    const higherWithholding = calculateReturn({
      ...SAMPLE_2025_INPUT,
      w2s: SAMPLE_2025_INPUT.w2s!.map((w2, index) =>
        index === 0 ? { ...w2, box2FedWithheldCents: w2.box2FedWithheldCents + 50_000 } : w2,
      ),
    });

    const positiveHtml = renderToStaticMarkup(createElement(SummaryCards, { result: higherWithholding, previousResult: baseResult }));
    expect(positiveHtml).toContain('class="badge badge-success summary-delta" data-testid="federal-delta"');

    const negativeHtml = renderToStaticMarkup(createElement(SummaryCards, { result: baseResult, previousResult: higherWithholding }));
    expect(negativeHtml).toContain('class="badge badge-danger summary-delta" data-testid="federal-delta"');
  });
});
