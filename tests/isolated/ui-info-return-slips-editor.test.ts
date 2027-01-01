import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { removeAt } from "../../src/ui/review/editor-patch.js";
import { InfoReturnSlipsEditor } from "../../src/ui/review/InfoReturnSlipsEditor.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { ReviewQueueRail } from "../../src/ui/review/ReviewQueueRail.js";
import { buildReviewQueue } from "../../src/ui/review/review-queue.js";
import { DIV_SLIPS, E_SLIPS, G_SLIPS, INT_SLIPS, K_SLIPS, SA_SLIPS, SSA_SLIPS, W2G_SLIPS } from "../../src/ui/review/slip-configs.js";
import { fieldAnchorId, JSON_BACKED_REVIEW_ANCHORS, recordAnchorId } from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, REVIEW_JUMP_SUCCEEDED_EVENT } from "../../src/ui/shared/review-targets.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;
const WAGES = dollars(60_000);

const BASE: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  federalDependentCredits: { dependents: [] },
  w2s: [{ id: "w2-slips", owner: "primary", employer: "Example", box1WagesCents: WAGES, box2FedWithheldCents: dollars(6_000) }],
};

const GROUPS = ["form1099Ints", "form1099Divs", "form1099Gs", "form1099Ks", "form1099SAs", "form1098Es", "ssa1099s", "formW2Gs"] as const;

function withInterest(interest: number, withheld: number): TaxReturnInputDraft {
  const added = INT_SLIPS.write(BASE, [INT_SLIPS.create(0)]);
  const slip = INT_SLIPS.items(added)[0];
  if (!slip) throw new Error("expected a 1099-INT slip");
  const edited = INT_SLIPS.setMoney(
    INT_SLIPS.setMoney(INT_SLIPS.setPayer?.(slip, "Credit Union") ?? slip, "box1InterestCents", interest),
    "box4FedWithheldCents",
    withheld,
  );
  return INT_SLIPS.write(added, [edited]);
}

function withDividends(input: TaxReturnInputDraft, ordinary: number, qualified: number): TaxReturnInputDraft {
  const slip = DIV_SLIPS.create(0);
  return DIV_SLIPS.write(input, [
    DIV_SLIPS.setMoney(DIV_SLIPS.setMoney(slip, "box1aOrdinaryDividendsCents", ordinary), "box1bQualifiedDividendsCents", qualified),
  ]);
}

describe("info-return slip edits", () => {
  it("adds every slip kind with schema-valid defaults and drops emptied lists", () => {
    let input = BASE;
    input = INT_SLIPS.write(input, [INT_SLIPS.create(0)]);
    input = DIV_SLIPS.write(input, [DIV_SLIPS.create(0)]);
    input = G_SLIPS.write(input, [G_SLIPS.create(0)]);
    input = K_SLIPS.write(input, [K_SLIPS.create(0)]);
    input = SA_SLIPS.write(input, [SA_SLIPS.create(0)]);
    input = E_SLIPS.write(input, [E_SLIPS.create(0)]);
    input = SSA_SLIPS.write(input, [SSA_SLIPS.create(0)]);
    input = W2G_SLIPS.write(input, [W2G_SLIPS.create(0)]);
    expect(TaxReturnInputSchema.safeParse(input).success).toBe(true);
    for (const group of GROUPS) expect(input[group]).toHaveLength(1);
    const cleared = INT_SLIPS.write(input, removeAt(INT_SLIPS.items(input), 0));
    expect(cleared).not.toHaveProperty("form1099Ints");
    const gSlip = G_SLIPS.items(input)[0];
    if (!gSlip) throw new Error("expected a 1099-G slip");
    expect(G_SLIPS.setPayer?.(gSlip, "  ")).not.toHaveProperty("payerName");
    expect(G_SLIPS.setOwner(gSlip, "joint").owner).toBe("primary");
    const kSlip = K_SLIPS.items(input)[0];
    if (!kSlip) throw new Error("expected a 1099-K slip");
    expect(K_SLIPS.setFlag?.(kSlip, false)).not.toHaveProperty("isPersonalOrNonBusiness");
  });
});

describe("live slip recalculation", () => {
  it("moves interest, dividends, AGI and withholding by the slip amounts", () => {
    const base = calculateReturn(BASE).federal;
    const result = calculateReturn(withDividends(withInterest(dollars(1_000), dollars(100)), dollars(2_000), dollars(1_500))).federal;
    expect(result.taxableInterestCents).toBe(dollars(1_000));
    expect(result.ordinaryDividendsCents).toBe(dollars(2_000));
    expect(result.qualifiedDividendsCents).toBe(dollars(1_500));
    expect(result.agiCents - base.agiCents).toBe(dollars(3_000));
    expect(result.totalWithheldCents - base.totalWithheldCents).toBe(dollars(100));
  });

  it("Property: every cent of 1099-INT box 1 interest adds exactly one cent of AGI and never lowers tax", () => {
    runProperty({
      name: "1099-INT interest flows to AGI",
      runs: 25,
      baseSeed: 0x1099_0001,
      generate: (rng) => ({ interest: rng.int(0, dollars(50_000)), withheld: rng.int(0, dollars(500)) }),
      check: ({ interest, withheld }) => {
        const before = calculateReturn(BASE).federal;
        const after = calculateReturn(withInterest(interest, withheld)).federal;
        expect(after.agiCents - before.agiCents).toBe(interest);
        expect(after.totalWithheldCents - before.totalWithheldCents).toBe(withheld);
        expect(after.totalTaxCents).toBeGreaterThanOrEqual(before.totalTaxCents);
      },
    });
  });
});

describe("info-return slip editor rendering and routing", () => {
  it("renders group, record and field anchors once and stops routing slips to the JSON fallback", () => {
    const input = withDividends(withInterest(dollars(1_000), 0), dollars(500), 0);
    const result = calculateReturn(input);
    const inspector = renderToStaticMarkup(createElement(QuickEditInspector, { input, result, onChange: () => undefined }));
    for (const group of GROUPS) {
      expect(inspector.split(`id="review-group-${group}"`).length - 1).toBe(1);
      expect(JSON_BACKED_REVIEW_ANCHORS).not.toContain(`review-group-${group}`);
    }
    for (const id of [
      recordAnchorId("form1099Ints", 0),
      recordAnchorId("form1099Divs", 0),
      fieldAnchorId("form1099Ints", 0, "box1InterestCents"),
    ]) {
      expect(inspector.split(`id="${id}"`).length - 1).toBe(1);
    }
    expect(inspector).toContain(`data-testid="slip-form1099Ints-result" data-cents="${dollars(1_000)}"`);
    expect(inspector).toContain(`data-testid="slips-impact-agi" data-cents="${result.federal.agiCents}"`);
  });

  it("offers a joint owner only on joint returns and only for interest and dividends", () => {
    const single = renderToStaticMarkup(createElement(InfoReturnSlipsEditor, { input: withInterest(1, 0), onChange: () => undefined }));
    expect(single).not.toContain("Whose slip");
    const joint = G_SLIPS.write({ ...withInterest(1, 0), filingStatus: "mfj" }, [G_SLIPS.create(0)]);
    const html = renderToStaticMarkup(createElement(InfoReturnSlipsEditor, { input: joint, onChange: () => undefined }));
    expect(html.split("Whose slip").length - 1).toBe(2);
    expect(html.split("Both of us").length - 1).toBe(1);
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("focuses the Form 1099-K isPersonalOrNonBusiness checkbox directly when clicking its review link", async () => {
    let win: Window | null = null;
    let root: Root | null = null;
    try {
      vi.useFakeTimers();
      win = new Window({ url: "http://localhost:5173/" });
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
      const container = document.createElement("div");
      document.body.appendChild(container);
      root = createRoot(container);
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

      const input: TaxReturnInputDraft = {
        ...BASE,
        form1099Ks: [{ id: "k1", payerName: "Payment Processor", box1aGrossAmountCents: dollars(8_000) }],
      };
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      const queue = buildReviewQueue({ input, result, readiness, openFindings: [], audit: [], importWarnings: [] });
      const itemIndex = queue.items.findIndex((entry) => entry.code === "FORM_1099K_CLASSIFICATION_REVIEW");
      expect(itemIndex).toBeGreaterThanOrEqual(0);
      const item = queue.items[itemIndex];
      const expectedAnchor = fieldAnchorId("form1099Ks", 0, "isPersonalOrNonBusiness");
      expect(item?.anchor).toBe(expectedAnchor);

      const noop = () => undefined;
      await act(async () => {
        root?.render(
          createElement(
            "div",
            null,
            createElement(ReviewQueueRail, {
              items: queue.items,
              activeIndex: itemIndex,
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
            createElement(QuickEditInspector, { input, result, onChange: noop }),
          ),
        );
      });

      const fixButton = container.querySelector(`[data-testid="review-queue-fix-${itemIndex}"]`);
      expect(fixButton).not.toBeNull();
      await act(async () => {
        if (fixButton instanceof win!.HTMLButtonElement) fixButton.click();
        vi.advanceTimersByTime(400);
      });

      const checkbox = document.getElementById(expectedAnchor);
      expect(checkbox).not.toBeNull();
      expect(checkbox?.tagName).toBe("INPUT");
      expect(checkbox?.getAttribute("type")).toBe("checkbox");
      expect(document.activeElement).toBe(checkbox);
      expect(succeeded).toEqual([expectedAnchor]);
      expect(missed).toEqual([]);
    } finally {
      if (root) await act(async () => root?.unmount());
      if (win) await win.happyDOM.close();
      vi.clearAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});
