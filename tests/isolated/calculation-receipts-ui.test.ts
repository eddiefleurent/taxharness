import { Window } from "happy-dom";
import { act, createElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { ReturnResultsHarness, type ReturnResultsHarnessProps } from "../helpers/return-results-harness.js";

const mounted: { win: Window; root: Root }[] = [];
const noop = () => undefined;

async function mount(element: ReactElement) {
  const win = new Window({ url: "http://localhost:5173/" });
  const globals = {
    window: win,
    document: win.document,
    navigator: win.navigator,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    HTMLButtonElement: win.HTMLButtonElement,
    HTMLDetailsElement: win.HTMLDetailsElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  for (const [key, value] of Object.entries(globals)) vi.stubGlobal(key, value);
  const { createRoot } = await import("react-dom/client");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ win, root });
  await act(async () => root.render(element));
  return container;
}

afterEach(async () => {
  for (const { root, win } of mounted.splice(0)) {
    await act(async () => root.unmount());
    await win.happyDOM.close();
  }
  vi.unstubAllGlobals();
});

function section(taxInput: TaxReturnInputDraft, withResult = true): ReturnResultsHarnessProps {
  const result = calculateReturn(taxInput);
  return {
    tab: "results",
    taxInput,
    result: withResult ? result : null,
    readiness: withResult ? filingReadiness(taxInput, result) : null,
    reviewVersion: 0,
    openFindings: [],
    audit: [],
    importWarnings: [],
    totalCostUsd: null,
    transferLines: [],
    onTabChange: noop,
    onJump: noop,
    onChange: noop,
    onOptionsChange: noop,
    onAddMissingFiles: noop,
    onConfirmFinding: noop,
    onAudit: noop,
  };
}

function receipt(container: HTMLElement, id: string): HTMLElement {
  const found = container.querySelector<HTMLElement>(`[data-testid="receipt-${id}"]`);
  if (!found) throw new Error(`Missing receipt ${id}`);
  return found;
}

function drawer(container: HTMLElement): HTMLDetailsElement {
  const found = container.querySelector<HTMLDetailsElement>('[data-testid="receipts-drawer"]');
  if (!found) throw new Error("Missing receipts drawer");
  return found;
}

function stepLines(card: HTMLElement): string[] {
  return [...card.querySelectorAll(".receipt-steps > li")].map((row) => row.textContent ?? "");
}

const wages = {
  id: "wage-1",
  employer: "Hidden Employer LLC",
  owner: "primary",
  box1WagesCents: 5_500_000,
  box2FedWithheldCents: 0,
} as const;

it("shows a collapsed drawer that opens to cited federal and state receipts without document identities", async () => {
  const container = await mount(
    createElement(
      ReturnResultsHarness,
      section({ taxYear: 2025, filingStatus: "mfs", state: "CA", k1ShortTermCapitalGainCents: -500_001, w2s: [{ ...wages, state: "CA" }] }),
    ),
  );
  const details = drawer(container);
  expect(details.open).toBe(false);
  expect(details.querySelector("summary")?.textContent).toContain("Show calculation math & IRS citations");

  const summary = details.querySelector("summary");
  if (!summary) throw new Error("Missing drawer summary");
  await act(async () => {
    summary.click();
  });
  expect(details.open).toBe(true);

  for (let i = 0; i < 100 && !container.querySelector('[data-testid="receipt-f1040.1z"]'); i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  const wageCard = receipt(container, "f1040.1z");
  expect(wageCard.textContent).toContain("Form 1040 · Line 1z");
  expect(wageCard.textContent).toContain("Total wages");
  expect(wageCard.textContent).toContain("$55,000.00");
  expect(wageCard.textContent).toContain("IRC §61(a)(1)");
  expect(wageCard.textContent).toContain("Statutory");

  const loss = receipt(container, "f1040.7");
  expect(loss.textContent).toContain("Line 7a");
  expect(loss.textContent).toContain("Worksheet-verified");
  expect(stepLines(loss)).toEqual([
    "Combined net short- and long-term capital gain or lossIRC § 1222-$5,000.01",
    "Capital loss limitIRC § 1211(b)$3,500.01",
    "Capital gain or lossIRC §§ 1211, 1222-$1,500.00",
  ]);
  expect(loss.querySelector(".receipt-step-statute")?.textContent).toBe("IRC § 1222");

  const state = receipt(container, "state.CA");
  expect(state.textContent).toContain("California income tax");
  expect(state.textContent).toContain("Estimate");
  expect(state.textContent).toContain("Residency: full-year resident.");

  const text = details.textContent ?? "";
  expect(text).not.toContain("Hidden Employer");
  expect(text).not.toContain("wage-1");
});

it("explains a taxable income floor and renders every receipt in the bundle", async () => {
  const container = await mount(
    createElement(
      ReturnResultsHarness,
      section({ taxYear: 2025, filingStatus: "single", state: "none", w2s: [{ ...wages, box1WagesCents: 1_000_000 }] }),
    ),
  );
  const details = drawer(container);
  expect(details.open).toBe(false);
  expect(details.querySelectorAll(".receipt")).toHaveLength(0);
  expect(details.querySelector('[data-testid="line-provenance-inspector"]')).toBeNull();

  const summary = details.querySelector("summary");
  if (!summary) throw new Error("Missing drawer summary");
  await act(async () => {
    summary.click();
  });
  expect(details.open).toBe(true);

  const taxable = receipt(container, "f1040.15");
  expect(stepLines(taxable)).toEqual([
    "Start with adjusted gross incomeIRC § 62$10,000.00",
    "Subtract total deductionsIRC § 63-$15,750.00",
    "Floor at zeroIRC § 63(a)$5,750.00",
    "Taxable incomeIRC § 63(a)–(b)$0.00",
  ]);
  expect(details.querySelectorAll(".receipt")).toHaveLength(8);
});

it("omits the drawer until a calculation result exists", async () => {
  const container = await mount(
    createElement(ReturnResultsHarness, section({ taxYear: 2025, filingStatus: "single", state: "none" }, false)),
  );
  expect(container.querySelector('[data-testid="receipts-drawer"]')).toBeNull();
});
