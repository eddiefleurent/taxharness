import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { FACT_PAGE_SIZE } from "../../src/ui/components/PaginatedFactList.js";
import InteractiveFormPreview from "../../src/ui/review/InteractiveFormPreview.js";
import { LineProvenanceInspector } from "../../src/ui/review/LineProvenanceInspector.js";
import {
  buildTraceIndex,
  mirrorGroups,
  mirrorPreviousValues,
  mirrorRowKey,
  mirrorTrace,
  traceForRow,
} from "../../src/ui/shared/form-preview-model.js";
import { ReturnResultsHarness, type ReturnResultsHarnessProps } from "../helpers/return-results-harness.js";

const mounted: { win: Window; root: Root }[] = [];
const noop = () => undefined;

function setupWindow() {
  const win = new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "HTMLDetailsElement",
    "HTMLTableRowElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "CustomEvent",
  ] as const;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of keys) vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  vi.stubGlobal("getComputedStyle", win.getComputedStyle.bind(win));
  return win;
}

async function mountElement(element: ReactElement) {
  const win = setupWindow();
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ win, root });
  await act(async () => root.render(element));
  return { win, container, root };
}

function makeLargeBrokerageInput(lotCount: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Synthetic Corp", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
    capitalLots: Array.from({ length: lotCount }, (_, index) => ({
      id: `lot-${index}`,
      source: "1099-b" as const,
      broker: index % 2 === 0 ? "Fidelity" : "Schwab",
      description: `EQ-${index}`,
      term: index % 2 === 0 ? ("long" as const) : ("short" as const),
      covered: true,
      dateAcquired: index % 2 === 0 ? "2022-03-10" : "2025-02-10",
      dateSold: "2025-09-15",
      proceedsCents: 150_000 + index,
      costBasisCents: 100_000,
      washSaleDisallowedCents: 0,
    })),
  };
}

function resultsProps(taxInput: TaxReturnInputDraft): ReturnResultsHarnessProps {
  const result = calculateReturn(taxInput);
  return {
    tab: "results",
    taxInput,
    result,
    readiness: filingReadiness(taxInput, result),
    reviewVersion: 0,
    openFindings: [],
    audit: [],
    importWarnings: [],
    totalCostUsd: null,
    transferLines: buildFilingTransferSheet(result),
    onTabChange: noop,
    onJump: noop,
    onChange: noop,
    onOptionsChange: noop,
    onAddMissingFiles: noop,
    onConfirmFinding: noop,
    onAudit: noop,
  };
}

afterEach(async () => {
  vi.useRealTimers();
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("lazy receipts, paginated provenance, and preview memoization", () => {
  it("mounts zero LineProvenanceInspector nodes while closed at 2,000 lots and stays under 50 ms", async () => {
    const warmup = resultsProps(makeLargeBrokerageInput(1));
    const input = makeLargeBrokerageInput(2000);
    const props = resultsProps(input);
    const win = setupWindow();
    const { createRoot } = await import("react-dom/client");
    const warmupContainer = document.createElement("div");
    document.body.appendChild(warmupContainer);
    const warmupRoot = createRoot(warmupContainer);
    await act(async () => warmupRoot.render(createElement(ReturnResultsHarness, warmup)));
    await act(async () => warmupRoot.unmount());

    const samplesMs: number[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const sampleContainer = document.createElement("div");
      document.body.appendChild(sampleContainer);
      const sampleRoot = createRoot(sampleContainer);
      const start = performance.now();
      await act(async () => sampleRoot.render(createElement(ReturnResultsHarness, props)));
      samplesMs.push(performance.now() - start);
      await act(async () => sampleRoot.unmount());
      sampleContainer.remove();
    }
    const elapsedMs = Math.min(...samplesMs);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ win, root });
    await act(async () => root.render(createElement(ReturnResultsHarness, props)));

    const drawer = container.querySelector<HTMLDetailsElement>('[data-testid="receipts-drawer"]');
    expect(drawer).not.toBeNull();
    expect(drawer?.open).toBe(false);
    expect(container.querySelector('[data-testid="line-provenance-inspector"]')).toBeNull();
    expect(container.querySelectorAll(".receipt")).toHaveLength(0);
    expect(elapsedMs).toBeLessThan(50);
  });

  it("paginates Form 1040 Line 7 given facts to 50 initial items with Show more in LineProvenanceInspector", async () => {
    const input = makeLargeBrokerageInput(2000);
    const result = calculateReturn(input);
    const { container } = await mountElement(createElement(LineProvenanceInspector, { input, result }));

    const line7 = container.querySelector<HTMLDetailsElement>('[data-testid="provenance-federal-Form 1040-7a"]');
    if (!line7) throw new Error("Missing Form 1040 line 7a");
    expect(line7.open).toBe(false);
    expect(line7.querySelector(".provenance-body")).toBeNull();

    const summary = line7.querySelector("summary");
    if (!summary) throw new Error("Missing line 7 summary");
    await act(async () => summary.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })));

    expect(line7.open).toBe(true);
    expect(line7.querySelectorAll('[data-section="given"] > li')).toHaveLength(FACT_PAGE_SIZE);
    expect(line7.querySelector('[data-testid="fact-pagination-count"]')?.textContent).toContain(`Showing ${FACT_PAGE_SIZE} of`);

    const showMore = [...line7.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Show more"));
    if (!showMore) throw new Error("Missing Show more button");
    await act(async () => showMore.click());

    expect(line7.querySelectorAll('[data-section="given"] > li')).toHaveLength(FACT_PAGE_SIZE * 2);
  });

  it("deduplicates TaxReturnInputSchema.safeParse, uses Map trace index, skips Form 8949 when inactive, and paginates TraceDetail facts", async () => {
    const input = makeLargeBrokerageInput(2000);
    const result = calculateReturn(input);
    const previousInput = makeLargeBrokerageInput(2000);
    const previousResult = calculateReturn(previousInput);
    const transferLines = buildFilingTransferSheet(result);

    const safeParseSpy = vi.spyOn(TaxReturnInputSchema, "safeParse");

    const { container } = await mountElement(
      createElement(
        "div",
        null,
        createElement(InteractiveFormPreview, { input, result, previousInput, previousResult, lines: transferLines }),
        createElement(LineProvenanceInspector, { input, result }),
      ),
    );

    const callsForInput = safeParseSpy.mock.calls.filter(([arg]) => arg === input);
    expect(callsForInput).toHaveLength(1);

    const preview = container.querySelector<HTMLElement>('[data-testid="interactive-form-preview"]');
    if (!preview) throw new Error("Missing InteractiveFormPreview");

    const options = [...preview.querySelectorAll(".form-preview-picker option")].map((option) => option.textContent);
    expect(options).toContain("Form 1040");
    expect(options).toContain("Form 8949");

    const line7Btn = [...preview.querySelectorAll<HTMLButtonElement>("tbody button")].find((btn) =>
      btn.textContent?.toLowerCase().includes("capital gain"),
    );
    if (!line7Btn) throw new Error("Missing Form 1040 Line 7 button");
    await act(async () => line7Btn.click());

    const traceCell = preview.querySelector<HTMLElement>(".form-preview-trace");
    if (!traceCell) throw new Error("Missing expanded trace cell");
    const firstSectionItems = traceCell.querySelectorAll("section:first-of-type ul > li");
    expect(firstSectionItems).toHaveLength(FACT_PAGE_SIZE);
    const showMore = [...traceCell.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Show more"));
    expect(showMore).not.toBeUndefined();

    const parsedInput = TaxReturnInputSchema.parse(input);
    const parsedPrev = TaxReturnInputSchema.parse(previousInput);
    const traces = mirrorTrace(parsedInput, result);
    const index = buildTraceIndex(traces);
    const row = { form: "Form 1040", line: "9", label: "Total income", amountCents: result.federal.totalIncomeCents };
    expect(traceForRow(row, index)).toBe(traceForRow(row, traces));

    const groupsWithout8949 = mirrorGroups(result, parsedInput, transferLines, { includeForm8949: false });
    expect(groupsWithout8949.find((g) => g.form === "Form 8949")?.entries).toEqual([]);

    const prevWithout8949 = mirrorPreviousValues(2025, parsedInput, previousResult, parsedPrev, { includeForm8949: false });
    const prevWith8949 = mirrorPreviousValues(2025, parsedInput, previousResult, parsedPrev, { includeForm8949: true });
    const f8949Row = mirrorGroups(result, parsedInput, transferLines).find((g) => g.form === "Form 8949")?.entries[0];
    if (!f8949Row) throw new Error("Missing Form 8949 entry");
    expect(prevWithout8949.has(mirrorRowKey(f8949Row))).toBe(false);
    expect(prevWith8949.has(mirrorRowKey(f8949Row))).toBe(true);
  });
});
