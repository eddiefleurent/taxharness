import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { StateLocalFields } from "../../src/ui/review/StateLocalFields.js";

const dollars = (value: number): number => value * 100;

let activeWindow: Window | null = null;
let activeRoot: Root | null = null;
let previousGlobals: {
  window: unknown;
  document: unknown;
  HTMLElement: unknown;
  HTMLInputElement: unknown;
  Event: unknown;
  actEnvironment: unknown;
} | null = null;

async function mountWithResult(initial: TaxReturnInputDraft) {
  const win = new Window({ url: "http://localhost/" });
  activeWindow = win;
  const g = globalThis as Record<string, unknown>;
  previousGlobals = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLInputElement: g.HTMLInputElement,
    Event: g.Event,
    actEnvironment: g.IS_REACT_ACT_ENVIRONMENT,
  };
  g.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: win.HTMLElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLInputElement", { value: win.HTMLInputElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Event", { value: win.Event, configurable: true, writable: true });
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as unknown as Element);
  activeRoot = root;

  let current = initial;
  const render = (draft: TaxReturnInputDraft) => {
    current = draft;
    if (!activeRoot) return;
    act(() => {
      root.render(
        createElement(StateLocalFields, {
          input: current,
          result: calculateReturn(current),
          onChange: (next) => {
            render(next);
          },
        }),
      );
    });
  };
  render(initial);
  return { container, window: win, getDraft: () => current };
}

function setInputValue(win: Window, input: ReturnType<Window["document"]["querySelector"]>, value: string) {
  if (!input) throw new Error("Expected input element to exist");
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
    input.dispatchEvent(new win.FocusEvent("focusout", { bubbles: true }));
  });
}

function clickControl(win: Window, el: ReturnType<Window["document"]["querySelector"]>) {
  if (!el || !(el instanceof win.HTMLElement)) throw new Error("Expected control element to exist");
  act(() => {
    el.click();
  });
}

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  activeWindow?.close();
  activeWindow = null;
  if (previousGlobals) {
    const g = globalThis as Record<string, unknown>;
    g.IS_REACT_ACT_ENVIRONMENT = previousGlobals.actEnvironment;
    Object.defineProperty(globalThis, "window", { value: previousGlobals.window, configurable: true, writable: true });
    Object.defineProperty(globalThis, "document", { value: previousGlobals.document, configurable: true, writable: true });
    Object.defineProperty(globalThis, "HTMLElement", { value: previousGlobals.HTMLElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, "HTMLInputElement", { value: previousGlobals.HTMLInputElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, "Event", { value: previousGlobals.Event, configurable: true, writable: true });
    previousGlobals = null;
  }
});

describe("StateLocalFields NY short-stay resident-period AGI controls", () => {
  it("collects resident-period NY AGI in the editor for the $10k wages / $2k taxable NYC short stay and clears readiness", async () => {
    const initial: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NY",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          state: "NY",
          box1WagesCents: dollars(10_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: dollars(10_000),
          box17StateWithheldCents: dollars(200),
          box19NycWithheldCents: dollars(100),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
    };
    const mounted = await mountWithResult(initial);

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    setInputValue(mounted.window, mounted.container.querySelector("#state-local-nyc-months"), "0");
    setInputValue(mounted.window, mounted.container.querySelector("#state-local-nyc-part-year-taxable-income"), "2000");

    const nyAgiInput = mounted.container.querySelector("#state-local-nyc-part-year-ny-agi");
    expect(nyAgiInput).not.toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain(
      "nycPartYearNyAgiCents",
    );
    expect(filingReadiness(mounted.getDraft(), calculateReturn(mounted.getDraft())).reasons.map((r) => r.code)).toEqual([
      "NY_PART_YEAR_LOCAL_INCOME_REQUIRED",
    ]);

    setInputValue(mounted.window, nyAgiInput, "2500");
    expect(mounted.getDraft().nyLocalResidency).toEqual({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(2_000),
      nycPartYearNyAgiCents: dollars(2_500),
    });
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')).toBeNull();
    const posRes = calculateReturn(mounted.getDraft());
    expect(filingReadiness(mounted.getDraft(), posRes).status).toBe("ready");
    expect(posRes.state.lines.find((l) => l.line === "70")?.amountCents).toBe(dollars(41));
    expect(posRes.state.lines.find((l) => l.line === "69")).toBeUndefined();

    setInputValue(mounted.window, nyAgiInput, "0");
    expect(mounted.getDraft().nyLocalResidency?.nycPartYearNyAgiCents).toBe(0);
    const zeroRes = calculateReturn(mounted.getDraft());
    expect(filingReadiness(mounted.getDraft(), zeroRes).status).toBe("ready");
    expect(zeroRes.state.lines.find((l) => l.line === "70")).toBeUndefined();

    setInputValue(mounted.window, nyAgiInput, "-500");
    expect(mounted.getDraft().nyLocalResidency?.nycPartYearNyAgiCents).toBe(-dollars(500));
    expect(filingReadiness(mounted.getDraft(), calculateReturn(mounted.getDraft())).status).toBe("ready");

    setInputValue(mounted.window, nyAgiInput, "");
    expect(mounted.getDraft().nyLocalResidency?.nycPartYearNyAgiCents).toBeUndefined();
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain(
      "nycPartYearNyAgiCents",
    );
    expect(filingReadiness(mounted.getDraft(), calculateReturn(mounted.getDraft())).reasons.map((r) => r.code)).toEqual([
      "NY_PART_YEAR_LOCAL_INCOME_REQUIRED",
    ]);

    setInputValue(mounted.window, nyAgiInput, "2500");
    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    expect(mounted.getDraft().nyLocalResidency).toBeUndefined();
  });

  it("collects resident-period federal AGI for refundable NYC child care credit and clears both AGI fields on toggle", async () => {
    const initial: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "wholeDollar",
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          state: "NY",
          box1WagesCents: dollars(20_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: dollars(20_000),
          box17StateWithheldCents: dollars(300),
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [
          {
            age: 2,
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            tin: "work_ssn",
            eicDetails: {
              qualifyingForEic: true,
              firstName: "Child",
              lastName: "Synthetic",
              ssn: "900-11-2201",
              birthYear: 2023,
              relationship: "Daughter",
              monthsInUs: 12,
              youngerChild: true,
            },
          },
        ],
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      dependentCareExpensesCents: dollars(3_000),
      dependentCareQualifyingPersons: 1,
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 0,
        nycPartYearTaxableIncomeCents: dollars(2_000),
        nycPartYearNyAgiCents: dollars(4_000),
      },
    };
    const mounted = await mountWithResult(initial);

    const fedAgiInput = mounted.container.querySelector("#state-local-nyc-part-year-federal-agi");
    expect(fedAgiInput).not.toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain(
      "nycPartYearFederalAgiCents",
    );

    setInputValue(mounted.window, fedAgiInput, "5000");
    expect(mounted.getDraft().nyLocalResidency?.nycPartYearFederalAgiCents).toBe(dollars(5_000));
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')).toBeNull();
    expect(filingReadiness(mounted.getDraft(), calculateReturn(mounted.getDraft())).status).toBe("ready");

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-resident"]'));
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycFullYearResident: true });
  });
});
