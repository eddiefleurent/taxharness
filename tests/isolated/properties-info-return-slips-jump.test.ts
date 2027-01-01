import * as fc from "fast-check";
import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { InfoReturnSlipsEditor } from "../../src/ui/review/InfoReturnSlipsEditor.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { fieldAnchorId } from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, REVIEW_JUMP_SUCCEEDED_EVENT, warningAnchor } from "../../src/ui/shared/review-targets.js";

const CODE = "FORM_1099K_CLASSIFICATION_REVIEW";

interface GeneratedSlip {
  box1aDollars: number;
  flag: boolean | undefined;
}

const slipArb: fc.Arbitrary<GeneratedSlip> = fc.record({
  box1aDollars: fc.oneof({ weight: 1, arbitrary: fc.constant(0) }, { weight: 5, arbitrary: fc.integer({ min: 1, max: 9_000 }) }),
  flag: fc.oneof(fc.boolean(), fc.constant(undefined)),
});

const slipsArb: fc.Arbitrary<GeneratedSlip[]> = fc
  .array(slipArb, { minLength: 1, maxLength: 6 })
  .chain((rows) =>
    fc
      .integer({ min: 0, max: rows.length - 1 })
      .map((targetIndex) =>
        rows.map((row, index) =>
          index === targetIndex ? { box1aDollars: row.box1aDollars > 0 ? row.box1aDollars : 1, flag: false } : row,
        ),
      ),
  );

function makeInput(rows: readonly GeneratedSlip[]): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    form1099Ks: rows.map((row, index) => ({
      id: `k-${index}`,
      payerName: `Processor ${index + 1}`,
      box1aGrossAmountCents: row.box1aDollars * 100,
      ...(row.flag === undefined ? {} : { isPersonalOrNonBusiness: row.flag }),
    })),
  };
}

async function setupDom() {
  const win = new Window({ url: "http://localhost/" });
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLDetailsElement", win.HTMLDetailsElement);
  vi.stubGlobal("HTMLInputElement", win.HTMLInputElement);
  vi.stubGlobal("HTMLButtonElement", win.HTMLButtonElement);
  vi.stubGlobal("CustomEvent", win.CustomEvent);
  vi.stubGlobal("Event", win.Event);
  vi.stubGlobal("MouseEvent", win.MouseEvent);
  vi.stubGlobal("Node", win.Node);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.defineProperty(win, "setTimeout", { value: globalThis.setTimeout, configurable: true });
  const { createRoot } = await import("react-dom/client");
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  return { container, root, window: win };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Form 1099-K classification review jump properties", () => {
  it("property: every generated business 1099-K resolves to and focuses its exact checkbox anchor", async () => {
    vi.useFakeTimers();
    await fc.assert(
      fc.asyncProperty(slipsArb, async (rows) => {
        const input = makeInput(rows);
        const result = calculateReturn(input);
        const warnings = result.warnings.filter((warning) => warning.code === CODE);
        const targetedIndices = rows.flatMap((row, index) => (!row.flag && row.box1aDollars > 0 ? [index] : []));
        expect(warnings).toHaveLength(targetedIndices.length);
        const firstIndex = targetedIndices[0]!;
        const firstAnchor = fieldAnchorId("form1099Ks", firstIndex, "isPersonalOrNonBusiness");
        for (const index of targetedIndices) {
          const anchor = fieldAnchorId("form1099Ks", index, "isPersonalOrNonBusiness");
          const warning = warnings.find((entry) => entry.target?.group === "form1099Ks" && entry.target.index === index);
          expect(warning?.target).toEqual({ group: "form1099Ks", index, field: "isPersonalOrNonBusiness" });
          expect(warningAnchor(CODE, input, warning?.target)).toBe(anchor);
        }
        expect(warningAnchor(CODE, input)).toBe(firstAnchor);

        const readiness = filingReadiness(input, result);
        const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
        const queueIndex = queue.items.findIndex((item) => item.code === CODE);
        expect(queueIndex).toBeGreaterThanOrEqual(0);
        expect(queue.items[queueIndex]?.anchor).toBe(firstAnchor);

        const { container, root, window: win } = await setupDom();
        const missed: string[] = [];
        const succeeded: string[] = [];
        win.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
          const detail = (event as unknown as { detail?: { anchor?: string } }).detail;
          missed.push(String(detail?.anchor ?? ""));
        });
        win.addEventListener(REVIEW_JUMP_SUCCEEDED_EVENT, (event) => {
          const detail = (event as unknown as { detail?: { anchor?: string } }).detail;
          succeeded.push(String(detail?.anchor ?? ""));
        });
        const noop = () => undefined;
        try {
          await act(async () => {
            root.render(
              createElement(
                "div",
                null,
                createElement(ReviewQueueRail, {
                  items: queue.items,
                  activeIndex: queueIndex,
                  onSelect: (idx) => {
                    const anchor = queue.items[idx]?.anchor;
                    if (anchor) jumpToAnchor(anchor);
                  },
                  onPrevious: noop,
                  onNext: noop,
                  onConfirmFinding: noop,
                  onConfirmWarning: noop,
                  onConfirmW2Owner: noop,
                }),
                createElement(InfoReturnSlipsEditor, { input, result, onChange: noop }),
              ),
            );
          });

          for (let index = 0; index < rows.length; index += 1) {
            const id = fieldAnchorId("form1099Ks", index, "isPersonalOrNonBusiness");
            const checkbox = win.document.getElementById(id);
            expect(checkbox?.tagName).toBe("INPUT");
            expect(checkbox?.getAttribute("type")).toBe("checkbox");
            expect(win.document.querySelectorAll(`#${id}`)).toHaveLength(1);
          }

          const fixButton = container.querySelector(`[data-testid="review-queue-fix-${queueIndex}"]`) as unknown as {
            click(): void;
          } | null;
          expect(fixButton).not.toBeNull();
          act(() => {
            fixButton?.click();
          });
          expect(win.document.activeElement).toBe(win.document.getElementById(firstAnchor));

          for (const index of targetedIndices) {
            const anchor = fieldAnchorId("form1099Ks", index, "isPersonalOrNonBusiness");
            const checkbox = win.document.getElementById(anchor);
            expect(checkbox).not.toBeNull();
            act(() => {
              expect(jumpToAnchor(anchor)).toBe(true);
            });
            expect(win.document.activeElement).toBe(checkbox);
            expect(succeeded).toContain(anchor);
          }

          await act(async () => {
            vi.advanceTimersByTime(400);
          });
          expect(missed).toEqual([]);
        } finally {
          await act(async () => root.unmount());
          await win.happyDOM.close();
          vi.clearAllTimers();
          vi.unstubAllGlobals();
        }
      }),
      { numRuns: 10 },
    );
  });
});
