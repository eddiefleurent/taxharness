import { Window } from "happy-dom";
import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { jumpToAnchor } from "../../src/ui/shared/review-targets.js";
import { jsonPost } from "../helpers/hardening-harness.js";
import { setInputValue } from "../helpers/properties-ui-lifecycle-helpers.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const initialWindow = new Window();
vi.stubGlobal("window", initialWindow);
vi.stubGlobal("document", initialWindow.document);
const { cleanupDoms, createDom } = await import("../helpers/per-year-drafts-dom.js");
vi.unstubAllGlobals();
initialWindow.close();
afterEach(cleanupDoms);

it.each([
  ["W2_FED_WITHHOLDING_EXCEEDS_WAGES", "Box 2 federal income tax withheld", false],
  ["W2_BOX3_MISSING_WITH_SE_TAX", "Box 3 Social Security wages", true],
] as const)("focuses the flagged W-2 amount from the local API for %s", async (code, label, confirmable) => {
  const { root, win } = createDom();
  await runAsyncProperty({
    name: code,
    baseSeed: 812,
    runs: 8,
    generate: (rng) => ({ index: rng.int(1, 5), trailing: rng.int(0, 2) }),
    check: async ({ index, trailing }) => {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        scheduleCNetProfitCents: 500_000,
        w2s: Array.from({ length: index + trailing + 1 }, (_, i) => ({
          id: `w2-${i}`,
          employer: "Example Co",
          owner: "primary" as const,
          box1WagesCents: 100_000,
          box2FedWithheldCents: i === index && !confirmable ? 200_000 : 0,
          box3SsWagesCents: i === index && confirmable ? undefined : 100_000,
        })),
      };
      const response = await jsonPost("/api/calculate", JSON.stringify(input), {});
      expect(response.status).toBe(200);
      const result = (await response.json()) as TaxCalculationResult;
      const readiness = filingReadiness(input, result);
      const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
      const item = queue.items.find((entry) => entry.category === "blocking" && entry.code === code);
      expect(Boolean(item?.confirmable)).toBe(confirmable);
      await act(async () => root.render(createElement(QuickEditInspector, { input, result, onChange: () => undefined })));
      expect(jumpToAnchor(item!.anchor!)).toBe(true);
      const field = document.activeElement;
      expect(field?.tagName).toBe("INPUT");
      expect(field?.closest(".quick-edit-row")?.getAttribute("data-testid")).toBe(`quick-edit-w2-${index}`);
      expect(document.getElementById(field!.getAttribute("aria-labelledby")!)?.textContent).toContain(label);
      if (confirmable) {
        const amount = field as HTMLInputElement;
        await act(async () => setInputValue(win, amount, "1"));
        await act(async () => setInputValue(win, amount, ""));
        expect(amount.getAttribute("aria-invalid")).toBe("false");
      }
    },
  });
});
