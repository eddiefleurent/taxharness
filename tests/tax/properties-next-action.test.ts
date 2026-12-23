import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { FilingReadiness } from "../../src/tax/index.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { deriveNextAction } from "../../src/ui/review/next-action.js";
import type { ReviewQueueCategory, ReviewQueueItem } from "../../src/ui/review/review-queue.js";

function makeItem(category: ReviewQueueCategory, index: number): ReviewQueueItem {
  return {
    id: `${category}-${index}`,
    category,
    severityLabel: category === "blocking" ? "Blocking" : "Notice",
    message: `${category} item ${index}`,
  };
}

const advisoryCategoryArb = fc.constantFrom<ReviewQueueCategory>("notice", "finding", "legibility", "import", "manual");

const readinessArb = fc.option(
  fc.record({
    status: fc.constantFrom<"draft" | "ready">("draft", "ready"),
    reasons: fc.array(
      fc.record({
        code: fc.constantFrom("W2_STATE_MISSING", "MISSING_FILING_STATUS", "STATE_SCOPE_FENCE"),
        message: fc.string({ minLength: 3, maxLength: 40 }),
      }),
      { maxLength: 4 },
    ),
    manualSteps: fc.constant([]),
  }) as fc.Arbitrary<FilingReadiness>,
  { nil: null },
);

const queueArb = fc
  .tuple(fc.integer({ min: 0, max: 5 }), fc.array(advisoryCategoryArb, { maxLength: 6 }))
  .map(([blockingCount, advisoryCats]) => [
    ...Array.from({ length: blockingCount }, (_, i) => makeItem("blocking", i)),
    ...advisoryCats.map((cat, i) => makeItem(cat, i)),
  ]);

describe("NextAction priority properties", () => {
  it("always returns exactly one well-formed NextAction for any combination of inputs", () => {
    fc.assert(
      fc.property(
        queueArb,
        readinessArb,
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (queueItems, readiness, queuedFileCount, clueCount) => {
          const action = deriveNextAction({ queueItems, readiness, queuedFileCount, clueCount });
          expect(["blocking", "import", "review", "ready"]).toContain(action.kind);
          expect(["Draft", "Review", "Ready"]).toContain(action.statusLabel);
          expect(action.headline.length).toBeGreaterThan(0);
          expect(action.ctaLabel.length).toBeGreaterThan(0);
          expect(Number.isInteger(action.count)).toBe(true);
          expect(action.count).toBeGreaterThanOrEqual(0);
        },
      ),
    );
  });

  it("blocking items or draft readiness always outrank queued files, clues, advisory notices, and ready", () => {
    fc.assert(
      fc.property(
        queueArb,
        readinessArb,
        fc.integer({ min: 0, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (queueItems, readiness, queuedFileCount, clueCount) => {
          const blockingCount = queueItems.filter((item) => item.category === "blocking").length;
          fc.pre(blockingCount > 0 || readiness?.status === "draft");
          const action = deriveNextAction({ queueItems, readiness, queuedFileCount, clueCount });
          expect(action.kind).toBe("blocking");
          expect(action.statusLabel).toBe("Draft");
          expect(action.count).toBe(blockingCount > 0 ? blockingCount : Math.max(readiness?.reasons.length ?? 0, 1));
        },
      ),
    );
  });

  it("queued files outrank clues, advisory notices, and ready when there are no blockers or draft readiness", () => {
    fc.assert(
      fc.property(
        fc.array(advisoryCategoryArb, { maxLength: 6 }).map((cats) => cats.map((c, i) => makeItem(c, i))),
        fc.constantFrom<FilingReadiness | null>(null, { status: "ready", reasons: [], manualSteps: [] }),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 10 }),
        (queueItems, readiness, queuedFileCount, clueCount) => {
          const action = deriveNextAction({ queueItems, readiness, queuedFileCount, clueCount });
          expect(action.kind).toBe("import");
          expect(action.statusLabel).toBe("Review");
          expect(action.count).toBe(queuedFileCount);
        },
      ),
    );
  });

  it("clues or advisory notices yield review when there are no blockers, draft readiness, or queued files", () => {
    fc.assert(
      fc.property(
        fc.array(advisoryCategoryArb, { maxLength: 6 }).map((cats) => cats.map((c, i) => makeItem(c, i))),
        fc.constantFrom<FilingReadiness | null>(null, { status: "ready", reasons: [], manualSteps: [] }),
        fc.integer({ min: 0, max: 10 }),
        (queueItems, readiness, clueCount) => {
          fc.pre(queueItems.length > 0 || clueCount > 0);
          const action = deriveNextAction({ queueItems, readiness, queuedFileCount: 0, clueCount });
          expect(action.kind).toBe("review");
          expect(action.statusLabel).toBe("Review");
          expect(action.count).toBe(queueItems.length + clueCount);
        },
      ),
    );
  });

  it("clean return with zero blockers, queued files, clues, and notices always yields ready", () => {
    fc.assert(
      fc.property(fc.constantFrom<FilingReadiness | null>(null, { status: "ready", reasons: [], manualSteps: [] }), (readiness) => {
        const action = deriveNextAction({ queueItems: [], readiness, queuedFileCount: 0, clueCount: 0 });
        expect(action.kind).toBe("ready");
        expect(action.statusLabel).toBe("Ready");
        expect(action.count).toBe(0);
      }),
    );
  });

  it("NextActionBar renders a single badge, headline, CTA, and conditional details/guided-review toggle", () => {
    const noop = () => undefined;
    const html = renderToStaticMarkup(
      createElement(NextActionBar, {
        queueItems: [makeItem("notice", 0)],
        readiness: { status: "draft", reasons: [{ code: "MISSING_FILING_STATUS", message: "Confirm filing status" }], manualSteps: [] },
        queuedFileCount: 2,
        clueCount: 3,
        isReviewTab: false,
        railOpen: false,
        onAction: noop,
        onToggleGuidedReview: noop,
      }),
    );
    expect(html).toContain('data-testid="next-action-bar"');
    expect(html).toContain('data-testid="next-action-badge">Draft</span>');
    expect(html).toContain('data-testid="next-action-details"');
    expect(html).toContain('data-testid="review-queue-toggle"');
    expect(html).toContain('data-testid="next-action-cta">Fix now</button>');
  });
});
