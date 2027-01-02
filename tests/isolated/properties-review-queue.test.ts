import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingReadiness } from "../../src/tax/index.js";
import { mergeServerReadiness } from "../../src/ui/draft/server-readiness.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { toggleReviewedWarning } from "../../src/ui/review/review-edits.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const EXPECTED_SIDECAR_LABELS: Readonly<Record<string, string>> = {
  EXTRACTION_NEEDS_REVIEW: "Extraction findings reviewed",
  INGEST_WARNING: "Ingest warnings reviewed",
};

const NON_CONFIRMABLE_OR_UNKNOWN_CODES = [
  "CAPITAL_LOT_DATE_ORDER",
  "EXTRACTION_FAILED",
  "DISABILITY_PENSION_REVIEW",
  "UNKNOWN_SIDECAR_CODE",
] as const;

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

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("review queue sidecar confirmed warnings and message deduplication", () => {
  it("surfaces confirmed sidecar warnings with policy labels and skips non-confirmable or unknown codes", () => {
    const base = cleanReturn();
    const calculated = calculateReturn(base);

    runProperty({
      name: "sidecar confirmed warnings appear regardless of result presence",
      runs: 40,
      baseSeed: 20270101,
      generate: (rng) => {
        const sidecarCodes = (["EXTRACTION_NEEDS_REVIEW", "INGEST_WARNING"] as const).filter(() => rng.bool());
        const noiseCodes = NON_CONFIRMABLE_OR_UNKNOWN_CODES.filter(() => rng.bool());
        return { sidecarCodes, noiseCodes, reviewedWarnings: rng.shuffle([...noiseCodes, ...sidecarCodes]), withResult: rng.bool() };
      },
      check: ({ sidecarCodes, noiseCodes, reviewedWarnings, withResult }) => {
        const input = reviewedWarnings.length > 0 ? { ...base, reviewedWarnings } : base;
        const queue = buildReviewQueue({
          input,
          result: withResult ? calculated : null,
          readiness: { status: "ready", reasons: [], manualSteps: [] },
          openFindings: [],
          audit: [],
          importWarnings: [],
        });

        const expectedOrder = reviewedWarnings.filter((code) => code in EXPECTED_SIDECAR_LABELS);
        expect(queue.confirmedWarnings.map((entry) => entry.code)).toEqual(expectedOrder);
        expect(queue.confirmedWarnings.length).toBe(sidecarCodes.length);
        for (const entry of queue.confirmedWarnings) {
          expect(entry.label).toBe(EXPECTED_SIDECAR_LABELS[entry.code]);
          expect(entry.message.length).toBeGreaterThan(0);
        }
        for (const badCode of noiseCodes) {
          expect(queue.confirmedWarnings.some((entry) => entry.code === badCode)).toBe(false);
        }
      },
    });
  });

  it("renders Unconfirm controls in ReviewQueueRail for confirmed EXTRACTION_NEEDS_REVIEW and INGEST_WARNING", async () => {
    const win = setupDom();
    const { createRoot } = await import("react-dom/client");
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      const base = cleanReturn();
      const withExtraction = toggleReviewedWarning(base, "EXTRACTION_NEEDS_REVIEW", true);
      const input = toggleReviewedWarning(withExtraction, "INGEST_WARNING", true);
      const result = calculateReturn(input);
      const queue = buildReviewQueue({
        input,
        result,
        readiness: { status: "ready", reasons: [], manualSteps: [] },
        openFindings: [],
        audit: [],
        importWarnings: [],
      });

      expect(queue.confirmedWarnings.map((entry) => [entry.code, entry.label])).toEqual([
        ["EXTRACTION_NEEDS_REVIEW", "Extraction findings reviewed"],
        ["INGEST_WARNING", "Ingest warnings reviewed"],
      ]);

      const unconfirmed: string[] = [];
      const noop = () => undefined;

      await act(async () => {
        root.render(
          createElement(ReviewQueueRail, {
            items: queue.items,
            confirmedWarnings: queue.confirmedWarnings,
            activeIndex: 0,
            onSelect: noop,
            onPrevious: noop,
            onNext: noop,
            onConfirmFinding: noop,
            onUnconfirmWarning: (code) => {
              unconfirmed.push(code);
            },
            onConfirmW2Owner: noop,
          }),
        );
      });

      const section = container.querySelector('[data-testid="confirmed-warnings-section"]');
      expect(section?.textContent).toContain("Extraction findings reviewed");
      expect(section?.textContent).toContain("Ingest warnings reviewed");

      const extractionBtn = container.querySelector<HTMLButtonElement>('[data-testid="review-queue-unconfirm-EXTRACTION_NEEDS_REVIEW"]');
      const ingestBtn = container.querySelector<HTMLButtonElement>('[data-testid="review-queue-unconfirm-INGEST_WARNING"]');
      expect(extractionBtn).not.toBeNull();
      expect(ingestBtn).not.toBeNull();

      await act(async () => {
        extractionBtn?.click();
        ingestBtn?.click();
      });

      expect(unconfirmed).toEqual(["EXTRACTION_NEEDS_REVIEW", "INGEST_WARNING"]);
    } finally {
      await act(async () => {
        root.unmount();
      });
      await win.happyDOM.close();
    }
  });

  it("preserves distinct readiness reason messages sharing a code with unique IDs while collapsing identical duplicates", () => {
    const base = cleanReturn();
    const result = calculateReturn(base);

    runProperty({
      name: "distinct INGEST_WARNING messages all appear with unique IDs",
      runs: 40,
      baseSeed: 20270102,
      generate: (rng) => {
        const distinctCount = rng.int(2, 5);
        const distinctMessages = Array.from(
          { length: distinctCount },
          (_, index) => `File ${index + 1} (${rng.digits(4)}): skipped unsupported sheet.`,
        );
        const duplicatedMessages = [...distinctMessages, ...distinctMessages.filter(() => rng.bool())];
        return { distinctMessages, duplicatedMessages, viaMerge: rng.bool() };
      },
      check: ({ distinctMessages, duplicatedMessages, viaMerge }) => {
        const rawReadiness: FilingReadiness = {
          status: "draft",
          reasons: duplicatedMessages.map((message) => ({
            code: "INGEST_WARNING",
            message,
            confirmable: true,
            confirmLabel: "Confirm as reviewed",
          })),
          manualSteps: [
            {
              code: "INGEST_WARNING",
              message: "Review each persisted file-ingest warning and confirm once verified against your source documents.",
            },
          ],
        };
        const readiness = viaMerge ? mergeServerReadiness({ status: "ready", reasons: [], manualSteps: [] }, rawReadiness) : rawReadiness;
        const queue = buildReviewQueue({ input: base, result, readiness, openFindings: [], audit: [], importWarnings: [] });

        const ingestItems = queue.items.filter((item) => item.code === "INGEST_WARNING");
        expect(ingestItems.map((item) => item.message)).toEqual(distinctMessages);
        expect(new Set(ingestItems.map((item) => item.id)).size).toBe(distinctMessages.length);
        expect(ingestItems.every((item) => item.category === "blocking" && item.confirmable === true)).toBe(true);
        expect(queue.items.some((item) => item.category === "manual" && item.code === "INGEST_WARNING")).toBe(false);
      },
    });
  });
});
