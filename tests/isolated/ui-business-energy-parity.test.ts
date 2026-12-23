import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { TransferSheetTable } from "../../src/ui/review/TransferSheetTable.js";
import { formSteps } from "../../src/ui/shared/return-guide.js";

interface Mounted {
  win: Window;
  container: HTMLElement;
  root: Root;
}

const mounted: Mounted[] = [];

const BASE: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "cents" };

function stubWindow(win: Window) {
  const globals: Record<string, unknown> = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLSelectElement: win.HTMLSelectElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Text: win.Text,
    Event: win.Event,
    KeyboardEvent: win.KeyboardEvent,
    CustomEvent: win.CustomEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
}

async function mount(el: ReactElement): Promise<Mounted> {
  const win = new Window({ url: "http://localhost:5173/" });
  stubWindow(win);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ win, container, root });
  await act(async () => root.render(el));
  return mounted[mounted.length - 1]!;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function q<T = HTMLElement>(dom: Mounted, selector: string): T {
  const found = dom.container.querySelector(selector);
  if (!found) throw new Error(`Missing element: ${selector}`);
  return found as unknown as T;
}

async function click(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
}

describe("Step 4 wizard-screen view and form guide steps", () => {
  it("toggles the transfer sheet between IRS form and wizard screen views", async () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      state: "NC",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 1_000_000,
          state: "NC",
          box17StateWithheldCents: 200_000,
        },
      ],
    };
    const result = calculateReturn(input);
    const dom = await mount(createElement(TransferSheetTable, { lines: buildFilingTransferSheet(result), input, result }));
    expect(q(dom, '[aria-label="Transfer sheet"] table')).not.toBeNull();
    expect(dom.container.textContent).toContain("Form 1040");
    await click(q(dom, '[data-testid="sheet-view-wizard"]'));
    expect(q(dom, '[data-testid="sheet-view-wizard"]').getAttribute("aria-pressed")).toBe("true");
    const sections = buildFilingPlan(input, result).sections;
    for (const section of sections) expect(dom.container.textContent).toContain(section.title);
    expect(dom.container.querySelector('[aria-label="Transfer sheet"] table')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="sheet-progress"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="hide-zero-lines"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="sheet-section-filter"]')).not.toBeNull();
    expect(dom.container.querySelector('[data-testid="sheet-form-filter"]')).toBeNull();
    await click(q(dom, '[data-testid="sheet-view-form"]'));
    expect(dom.container.querySelector('[data-testid="sheet-progress"]')).not.toBeNull();
    const firstPill = q(dom, '[data-testid="sheet-form-filter"]');
    expect(firstPill.getAttribute("aria-pressed")).toBe("true");
  });

  it("adds Schedule E, Form 5695, Form 8958, Schedule R, Form 8863, Form 8962, and Form 8889 steps", () => {
    const input: TaxReturnInputDraft = {
      ...BASE,
      scheduleEProperties: [{ address: "123 Oak St", rentsReceivedCents: 120_000 }],
      form5695: { solarElectricCostCents: 1_000_000 },
      form8958: { spouseAllocationConfirmed: true },
      scheduleR: { primaryDisabled: true },
      form8863: { students: [] },
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 0 } },
      hsa: { coverage: "self", directContributionsCents: 200_000 },
    };
    const result = calculateReturn(input);
    const keys = formSteps(input, result).map((step) => step.key);
    for (const key of ["schedule-e", "form-5695", "form-8958", "schedule-r", "form-8863", "form-8962", "form-8889"]) {
      expect(keys).toContain(key);
    }
  });

  it("uses passive-activity wording when Schedule E has no rental properties or K-1s", () => {
    const input: TaxReturnInputDraft = { ...BASE, passiveActivities: [{ name: "Side royalty", currentIncomeOrLossCents: 50_000 }] };
    const result = calculateReturn(input);
    const step = formSteps(input, result).find((entry) => entry.key === "schedule-e");
    expect(step?.body).toContain("1 passive activity");
    expect(step?.body).not.toContain("0 rental properties");
  });
});
