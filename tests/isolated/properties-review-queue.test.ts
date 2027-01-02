import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FilingReadiness, filingReadiness } from "../../src/tax/index.js";
import { mergeServerReadiness } from "../../src/ui/draft/server-readiness.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { toggleReviewedWarning } from "../../src/ui/review/review-edits.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn, confirmableFederalWarningCases } from "../helpers/warning-readiness-fixtures.js";

const EXPECTED_SIDECAR_LABELS: Readonly<Record<string, string>> = {
  EXTRACTION_NEEDS_REVIEW: "Extraction findings reviewed",
  INGEST_WARNING: "Ingest warnings reviewed",
};

const UNISSUED_ENGINE_CONFIRMABLE_CODES = ["FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED", "EQUITY_COMP_BASIS_MISMATCH"] as const;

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
  it("surfaces confirmed sidecar warnings with policy labels and skips unissued engine, non-confirmable, and unknown codes", () => {
    const base = cleanReturn();
    const calculated = calculateReturn(base);

    runProperty({
      name: "sidecar confirmed warnings appear regardless of result presence while unissued engine warnings are excluded",
      runs: 40,
      baseSeed: 20270101,
      generate: (rng) => {
        const sidecarCodes = (["EXTRACTION_NEEDS_REVIEW", "INGEST_WARNING"] as const).filter(() => rng.bool());
        const unissuedEngineCodes = UNISSUED_ENGINE_CONFIRMABLE_CODES.filter(() => rng.bool());
        const noiseCodes = NON_CONFIRMABLE_OR_UNKNOWN_CODES.filter(() => rng.bool());
        return {
          sidecarCodes,
          unissuedEngineCodes,
          noiseCodes,
          reviewedWarnings: rng.shuffle([...noiseCodes, ...unissuedEngineCodes, ...sidecarCodes]),
          withResult: rng.bool(),
        };
      },
      check: ({ sidecarCodes, unissuedEngineCodes, noiseCodes, reviewedWarnings, withResult }) => {
        const input = reviewedWarnings.length > 0 ? { ...base, reviewedWarnings } : base;
        const result = withResult ? calculated : null;
        const queue = buildReviewQueue({
          input,
          result,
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
          expect(entry.canUnconfirm === false).toBe(entry.code === "INGEST_WARNING");
        }
        for (const badCode of [...noiseCodes, ...unissuedEngineCodes]) {
          expect(queue.confirmedWarnings.some((entry) => entry.code === badCode)).toBe(false);
        }
      },
    });
  });

  it("shows confirmed engine warning codes only when actually issued in result.warnings", () => {
    const cases = confirmableFederalWarningCases();

    runProperty({
      name: "confirmed engine warnings require matching result.warnings entry",
      runs: 30,
      baseSeed: 20270103,
      generate: (rng) => {
        const picked = cases[rng.int(0, cases.length - 1)];
        const mode = rng.int(0, 2);
        return { picked, mode };
      },
      check: ({ picked, mode }) => {
        if (!picked) return;
        const confirmed = toggleReviewedWarning(picked.draft, picked.code, true);
        const fullResult = calculateReturn(confirmed);
        const result =
          mode === 0
            ? null
            : mode === 1
              ? { ...fullResult, warnings: fullResult.warnings.filter((warning) => warning.code !== picked.code) }
              : fullResult;
        const queue = buildReviewQueue({
          input: confirmed,
          result,
          readiness: { status: "ready", reasons: [], manualSteps: [] },
          openFindings: [],
          audit: [],
          importWarnings: [],
        });
        const issued = result?.warnings.some((warning) => warning.code === picked.code) ?? false;
        expect(queue.confirmedWarnings.some((entry) => entry.code === picked.code)).toBe(issued);
      },
    });
  });

  it("renders Unconfirm for EXTRACTION_NEEDS_REVIEW but omits it for MCP-only confirmed INGEST_WARNING", async () => {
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
      expect(ingestBtn).toBeNull();

      await act(async () => {
        extractionBtn?.click();
      });

      expect(unconfirmed).toEqual(["EXTRACTION_NEEDS_REVIEW"]);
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

  it("jumps W2_CODE_W_HSA_COVERAGE_MISSING readiness blockers to HSA while linking the triggering W-2 PDF page", () => {
    const base = cleanReturn();
    const baseW2 = base.w2s?.[0];
    if (!baseW2) throw new Error("expected cleanReturn to include a W-2");
    const input = {
      ...base,
      w2s: [
        baseW2,
        { ...baseW2, id: "w2-code-w-page-2", employerName: "Second Employer", box12: [{ code: "W" as const, amountCents: 200_000 }] },
      ],
    };
    const result = calculateReturn(input);
    const readiness = filingReadiness(input, result);
    const records = {
      w2s: { 0: { uploadIndex: 0, physicalPage: 1 }, 1: { uploadIndex: 0, physicalPage: 2 } },
      form1099Ints: {},
      form1099Divs: {},
      capitalLots: {},
    };
    const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [], records });
    const item = queue.items.find((entry) => entry.code === "W2_CODE_W_HSA_COVERAGE_MISSING");
    expect(item?.category).toBe("blocking");
    expect(item?.anchor).toBe("review-section-breaks-hsa");
    expect(item?.sources).toEqual([{ uploadIndex: 0, physicalPage: 2 }]);
  });
});
