import * as fc from "fast-check";
import { act, createElement } from "react";
import { expect, it, vi } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import TaxWaterfallChart from "../../src/ui/review/TaxWaterfallChart.js";
import { buildTaxWaterfall } from "../../src/ui/review/tax-waterfall.js";

function example(wages: number, withheld: number, state: "none" | "NC" | "CA" = "none", useWholeDollars = false) {
  return calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      state,
      filingStatus: "single",
      roundingMode: useWholeDollars ? "wholeDollar" : "cents",
      w2s: [
        { id: "synthetic-w2", owner: "primary", employer: "Synthetic employer", box1WagesCents: wages, box2FedWithheldCents: withheld },
      ],
    }),
  ).federal;
}

it("conserves federal income and settlement in the displayed steps across federal and state returns", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 40_000_000 }),
      fc.integer({ min: 0, max: 8_000_000 }),
      fc.constantFrom("none" as const, "NC" as const, "CA" as const),
      fc.boolean(),
      (wages, withheld, state, rounded) => {
        const federal = example(wages, withheld, state, rounded);
        const [income, tax, settlement] = buildTaxWaterfall(federal);
        if (!income || !tax || !settlement) throw new Error("Missing waterfall stage");
        for (const { steps } of [income, tax, settlement]) {
          for (let i = 1; i < steps.length; i++) {
            const step = steps[i];
            if (step && step.tone !== "total") expect(step.start).toBe(steps[i - 1]?.end);
          }
        }
        expect(income.steps.at(-1)?.end).toBe(federal.taxableIncomeCents);
        expect(tax.steps.at(-1)?.end).toBe(federal.totalTaxCents);
        expect(settlement.steps.at(-1)?.end).toBe(federal.totalPaymentsCents - federal.totalTaxCents);
        expect(settlement.steps.at(-1)?.end).toBe(federal.refundOrOwedCents);
      },
    ),
    { numRuns: 80, seed: 2025 },
  );
});

it("explains why deductions cannot bring taxable income below zero", () => {
  const [income] = buildTaxWaterfall(example(100_000, 0));
  const floor = income?.steps.find((step) => step.label === "Taxable income floor");
  expect(floor?.start).toBeLessThan(0);
  expect(floor?.end).toBe(0);
});

async function renderResults(
  input: ReturnType<typeof TaxReturnInputSchema.parse>,
  waterfallLoader?: () => Promise<{ default: typeof TaxWaterfallChart }>,
) {
  const { Window } = await import("happy-dom");
  const win = new Window({ url: "http://localhost:5173" });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node", "Event"] as const) {
    vi.stubGlobal(key, key === "window" ? win : Reflect.get(win, key));
  }
  const { createRoot } = await import("react-dom/client");
  const { ReturnResultsHarness } = await import("../helpers/return-results-harness.js");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const onJump = vi.fn();
  const noop = () => undefined;
  await act(async () =>
    root.render(
      createElement(ReturnResultsHarness, {
        tab: "results",
        onTabChange: noop,
        taxInput: input,
        result: calculateReturn(input),
        readiness: null,
        reviewVersion: 0,
        openFindings: [],
        audit: [],
        importWarnings: [],
        totalCostUsd: null,
        transferLines: [],
        onJump,
        onChange: noop,
        onOptionsChange: noop,
        onAddMissingFiles: noop,
        onConfirmFinding: noop,
        onAudit: noop,
        ...(waterfallLoader ? { waterfallLoader } : {}),
      }),
    ),
  );
  return { win, container, root, onJump };
}

type Results = Awaited<ReturnType<typeof renderResults>>;

async function closeResults({ win, root }: Results) {
  await act(async () => root.unmount());
  await win.happyDOM.close();
  vi.unstubAllGlobals();
}

async function bar(container: HTMLElement, label: string) {
  return vi.waitFor(() => {
    const found = [...container.querySelectorAll<HTMLButtonElement>('[data-testid="tax-waterfall"] button')].find((button) =>
      button.textContent?.startsWith(label),
    );
    if (!found) throw new Error(`Missing waterfall bar: ${label}`);
    return found;
  });
}

function buttonIn(section: HTMLElement, label: string) {
  const button = [...section.querySelectorAll<HTMLButtonElement>("button")].find((item) => item.textContent === label);
  if (!button) throw new Error(`Missing button: ${label}`);
  return button;
}

const blank = () => TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });

it("puts editing and return actions next to the focused provenance line", async () => {
  const results = await renderResults(blank());
  try {
    const deductions = await bar(results.container, "Standard deduction");
    deductions.focus();
    await act(async () => deductions.click());
    const drawer = results.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
    if (!drawer) throw new Error("Missing Glassbox inspection drawer");
    expect(drawer.getAttribute("data-inspected-line")).toBe("12e");
    const edit = buttonIn(drawer, "Edit deductions in Review");
    await act(async () => edit.click());
    expect(results.onJump).toHaveBeenCalledWith("review-section-obbb");
    await act(async () => deductions.click());
    const reopened = results.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
    if (!reopened) throw new Error("Missing reopened Glassbox drawer");
    const close = reopened.querySelector<HTMLButtonElement>('button[aria-label="Close inspection drawer"]');
    if (!close) throw new Error("Missing close button");
    await act(async () => close.click());
    expect(document.activeElement).toBe(deductions);
  } finally {
    await closeResults(results);
  }
});

it("links 1099-only withholding to its source rather than W-2 wages", async () => {
  const input = TaxReturnInputSchema.parse({
    ...blank(),
    form1099Ints: [
      { id: "synthetic-int", owner: "primary", payer: "Synthetic bank", box1InterestCents: 80_000, box4FedWithheldCents: 10_000 },
    ],
  });
  const results = await renderResults(input);
  try {
    const withheld = await bar(results.container, "Federal withholding");
    await act(async () => withheld.click());
    const drawer = results.container.querySelector<HTMLElement>('[data-testid="glassbox-inspection-drawer"]');
    if (!drawer) throw new Error("Missing withholding drawer");
    expect(drawer.getAttribute("data-inspected-line")).toBe("25d");
    expect(drawer.textContent).not.toContain("Review W-2 withholding");
    await act(async () => buttonIn(drawer, "Review 1099-INT withholding").click());
    expect(results.onJump).toHaveBeenCalledWith("review-group-form1099Ints");
  } finally {
    await closeResults(results);
  }
});

it("keeps Results & Checks usable when the waterfall chunk fails and retries only the chart", async () => {
  const loader = vi.fn(async () => ({ default: TaxWaterfallChart })).mockRejectedValueOnce(new Error("Chart chunk unavailable"));
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const results = await renderResults(blank(), loader);
  try {
    const retry = await vi.waitFor(() => buttonIn(results.container, "Retry waterfall"));
    expect(results.container.querySelector('[data-testid="receipts-drawer"]')).not.toBeNull();
    await act(async () => retry.click());
    expect((await bar(results.container, "Standard deduction")).getAttribute("aria-pressed")).toBe("false");
    expect(loader).toHaveBeenCalledTimes(2);
  } finally {
    consoleError.mockRestore();
    await closeResults(results);
  }
});
