import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { REVIEW_INPUT_DEBOUNCE_MS } from "../../src/ui/review/ReviewInputs.js";
import { factEditTarget } from "../../src/ui/shared/provenance-edit-targets.js";
import {
  CO_SOURCE_MODIFIED_AMTI_ANCHOR,
  JSON_ONLY_FIELD_ANCHOR,
  NC_SCHEDULE_S_ADDITIONS_ANCHOR,
  NYC_UNDER4_CARE_EXPENSES_ANCHOR,
  SC_OTHER_ADDITIONS_ANCHOR,
  SC_OTHER_SUBTRACTIONS_ANCHOR,
} from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, warningAnchor } from "../../src/ui/shared/review-targets.js";

let activeWindow: Window | null = null;
let activeRoot: Root | null = null;
let previousGlobals: {
  window: unknown;
  document: unknown;
  HTMLElement: unknown;
  HTMLDetailsElement: unknown;
  CustomEvent: unknown;
  actEnvironment: unknown;
} | null = null;

async function setupDom() {
  const win = new Window({ url: "http://localhost/" });
  activeWindow = win;
  const g = globalThis as Record<string, unknown>;
  previousGlobals = {
    window: g.window,
    document: g.document,
    HTMLElement: g.HTMLElement,
    HTMLDetailsElement: g.HTMLDetailsElement,
    CustomEvent: g.CustomEvent,
    actEnvironment: g.IS_REACT_ACT_ENVIRONMENT,
  };
  g.IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(globalThis, "window", { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: win.document, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: win.HTMLElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLDetailsElement", { value: win.HTMLDetailsElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "CustomEvent", { value: win.CustomEvent, configurable: true, writable: true });
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container as unknown as Element);
  activeRoot = root;
  return { container, root, window: win };
}

afterEach(() => {
  vi.useRealTimers();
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
    Object.defineProperty(globalThis, "HTMLDetailsElement", {
      value: previousGlobals.HTMLDetailsElement,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "CustomEvent", { value: previousGlobals.CustomEvent, configurable: true, writable: true });
    previousGlobals = null;
  }
});

function setNativeInputValue(win: Window, input: { dispatchEvent(event: unknown): boolean } | null, value: string): void {
  if (!input) throw new Error("expected input element");
  const proto = win.HTMLInputElement.prototype as unknown as Record<string, unknown>;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new win.Event("input", { bubbles: true }));
  input.dispatchEvent(new win.Event("change", { bubbles: true }));
}

function renderInspector(root: Root, input: TaxReturnInputDraft, onChange: (next: TaxReturnInputDraft) => void) {
  const result = calculateReturn(input);
  act(() => {
    root.render(createElement(QuickEditInspector, { input, result, onChange }));
  });
  return result;
}

const W2_PRIMARY = {
  id: "w1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 9_000_000,
  box2FedWithheldCents: 1_500_000,
};
const W2_BASE = [W2_PRIMARY];

describe("State warning controls and JSON fallback routing", () => {
  it("focuses deductions-dependentCareQualifyingPersons inside review-section-obbb for HI_CDCC_QUALIFYING_PERSONS_REQUIRED", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      missed.push(String((event as unknown as { detail?: { anchor?: string } }).detail?.anchor ?? ""));
    });

    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "HI",
      dependentCareExpensesCents: 300_000,
      w2s: W2_BASE,
    };
    let latest = draft;
    const result = renderInspector(root, draft, (next) => {
      latest = next;
    });
    const warning = result.warnings.find((entry) => entry.code === "HI_CDCC_QUALIFYING_PERSONS_REQUIRED");
    expect(warning?.code).toBe("HI_CDCC_QUALIFYING_PERSONS_REQUIRED");

    const anchor = warningAnchor("HI_CDCC_QUALIFYING_PERSONS_REQUIRED", draft, warning?.target) ?? "";
    expect(anchor).toBe("deductions-dependentCareQualifyingPersons");
    act(() => {
      expect(jumpToAnchor(anchor)).toBe(true);
    });
    const targetInput = window.document.getElementById("deductions-dependentCareQualifyingPersons");
    const obbbSection = window.document.getElementById("review-section-obbb");
    expect(targetInput).not.toBeNull();
    expect(targetInput !== null && obbbSection?.contains(targetInput)).toBe(true);
    expect(window.document.activeElement).toBe(targetInput);

    act(() => {
      setNativeInputValue(window, targetInput, "2");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(latest.dependentCareQualifyingPersons).toBe(2);
    expect(calculateReturn(latest).warnings.some((entry) => entry.code === "HI_CDCC_QUALIFYING_PERSONS_REQUIRED")).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("focuses and edits CO modified AMTI (including signed values) for CO_AMT_SOURCE_REQUIRED", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      missed.push(String((event as unknown as { detail?: { anchor?: string } }).detail?.anchor ?? ""));
    });

    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 15_000_000 },
        { state: "CO", residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", stateSourceIncomeCents: 15_000_000 },
      ],
      isoBargainElementCents: 30_000_000,
      w2s: [{ ...W2_PRIMARY, box1WagesCents: 30_000_000, box2FedWithheldCents: 5_000_000 }],
    };
    let latest = draft;
    const result = renderInspector(root, draft, (next) => {
      latest = next;
    });
    const warning = result.warnings.find((entry) => entry.code === "CO_AMT_SOURCE_REQUIRED");
    expect(warning?.code).toBe("CO_AMT_SOURCE_REQUIRED");

    const anchor = warningAnchor("CO_AMT_SOURCE_REQUIRED", draft, warning?.target) ?? "";
    expect(anchor).toBe(CO_SOURCE_MODIFIED_AMTI_ANCHOR);
    act(() => {
      expect(jumpToAnchor(anchor)).toBe(true);
    });
    const inputEl = window.document.getElementById(CO_SOURCE_MODIFIED_AMTI_ANCHOR);
    expect(inputEl).not.toBeNull();
    expect(window.document.activeElement).toBe(inputEl);

    act(() => {
      setNativeInputValue(window, inputEl, "-2500");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(latest.partYearStates?.[1]?.coSourceModifiedAmtiCents).toBe(-250_000);
    expect(calculateReturn(latest).warnings.some((entry) => entry.code === "CO_AMT_SOURCE_REQUIRED")).toBe(false);

    act(() => {
      setNativeInputValue(window, inputEl, "180000");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(latest.partYearStates?.[1]?.coSourceModifiedAmtiCents).toBe(18_000_000);
    expect(calculateReturn(latest).warnings.some((entry) => entry.code === "CO_AMT_SOURCE_REQUIRED")).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("focuses and edits NYC under-4 child care expenses for NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      missed.push(String((event as unknown as { detail?: { anchor?: string } }).detail?.anchor ?? ""));
    });

    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NY",
      nyLocalResidency: { nycFullYearResident: true },
      dependentCareExpensesCents: 400_000,
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: {
        dependents: [
          { qualifyingChildUnder17: true, age: 2, meetsCitizenshipRequirement: true, tin: "work_ssn" },
          { qualifyingChildUnder17: true, age: 6, meetsCitizenshipRequirement: true, tin: "work_ssn" },
        ],
      },
      w2s: [{ ...W2_PRIMARY, box1WagesCents: 2_400_000, box2FedWithheldCents: 200_000 }],
    };
    let latest = draft;
    const result = renderInspector(root, draft, (next) => {
      latest = next;
    });
    const warning = result.warnings.find((entry) => entry.code === "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED");
    expect(warning?.code).toBe("NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED");

    const anchor = warningAnchor("NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED", draft, warning?.target) ?? "";
    expect(anchor).toBe(NYC_UNDER4_CARE_EXPENSES_ANCHOR);
    act(() => {
      expect(jumpToAnchor(anchor)).toBe(true);
    });
    const inputEl = window.document.getElementById(NYC_UNDER4_CARE_EXPENSES_ANCHOR);
    expect(inputEl).not.toBeNull();
    expect(window.document.activeElement).toBe(inputEl);

    act(() => {
      setNativeInputValue(window, inputEl, "2500");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(latest.nyLocalResidency?.nycUnder4CareExpensesCents).toBe(250_000);
    expect(calculateReturn(latest).warnings.some((entry) => entry.code === "NY_NYC_CDCC_UNDER4_EXPENSES_REQUIRED")).toBe(false);
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("focuses and edits NC Schedule S additions and SC other additions/subtractions for Carolinas warnings", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      missed.push(String((event as unknown as { detail?: { anchor?: string } }).detail?.anchor ?? ""));
    });

    const ncDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NC",
      w2s: W2_BASE,
      form4562: {
        assets: [
          {
            description: "Server",
            activity: "scheduleE",
            placedInServiceDate: "2025-03-01",
            costBasisCents: 1_000_000,
            recoveryPeriodYears: 5,
            bonusEligible: true,
          },
        ],
      },
    };
    let ncLatest = ncDraft;
    const ncResult = renderInspector(root, ncDraft, (next) => {
      ncLatest = next;
    });
    const ncWarning = ncResult.warnings.find((entry) => entry.code === "NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
    expect(ncWarning?.code).toBe("NC_BONUS_DEPRECIATION_ADDBACK_REVIEW");
    const ncAnchor = warningAnchor("NC_BONUS_DEPRECIATION_ADDBACK_REVIEW", ncDraft, ncWarning?.target) ?? "";
    expect(ncAnchor).toBe(NC_SCHEDULE_S_ADDITIONS_ANCHOR);
    act(() => {
      expect(jumpToAnchor(ncAnchor)).toBe(true);
    });
    const ncInput = window.document.getElementById(NC_SCHEDULE_S_ADDITIONS_ANCHOR);
    expect(ncInput).not.toBeNull();
    expect(window.document.activeElement).toBe(ncInput);
    act(() => {
      setNativeInputValue(window, ncInput, "8500");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(ncLatest.ncScheduleSAdditionsCents).toBe(850_000);
    expect(calculateReturn(ncLatest).warnings.some((entry) => entry.code === "NC_BONUS_DEPRECIATION_ADDBACK_REVIEW")).toBe(false);

    const scDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "SC",
      w2s: W2_BASE,
      form4562: {
        assets: [
          {
            description: "Equipment",
            activity: "scheduleE",
            placedInServiceDate: "2025-04-01",
            costBasisCents: 1_000_000,
            recoveryPeriodYears: 5,
            bonusEligible: true,
          },
        ],
      },
      scheduleEProperties: [{ name: "Cabin", rentsReceivedCents: 1_200_000, expensesCents: 400_000 }],
    };
    let scLatest = scDraft;
    const scResult = renderInspector(root, scDraft, (next) => {
      scLatest = next;
    });
    expect(scResult.warnings.some((entry) => entry.code === "SC_BONUS_DEPRECIATION_ADDBACK_REVIEW")).toBe(true);
    expect(scResult.warnings.some((entry) => entry.code === "SC_OUT_OF_STATE_PROPERTY_REVIEW")).toBe(true);

    const scAddAnchor = warningAnchor("SC_BONUS_DEPRECIATION_ADDBACK_REVIEW", scDraft) ?? "";
    expect(scAddAnchor).toBe(SC_OTHER_ADDITIONS_ANCHOR);
    act(() => {
      expect(jumpToAnchor(scAddAnchor)).toBe(true);
    });
    const scAddInput = window.document.getElementById(SC_OTHER_ADDITIONS_ANCHOR);
    expect(scAddInput).not.toBeNull();
    expect(window.document.activeElement).toBe(scAddInput);
    act(() => {
      setNativeInputValue(window, scAddInput, "8000");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(scLatest.scOtherAdditionsCents).toBe(800_000);
    expect(calculateReturn(scLatest).warnings.some((entry) => entry.code === "SC_BONUS_DEPRECIATION_ADDBACK_REVIEW")).toBe(false);

    const scSubAnchor = warningAnchor("SC_OUT_OF_STATE_PROPERTY_REVIEW", scDraft) ?? "";
    expect(scSubAnchor).toBe(SC_OTHER_SUBTRACTIONS_ANCHOR);
    act(() => {
      expect(jumpToAnchor(scSubAnchor)).toBe(true);
    });
    const scSubInput = window.document.getElementById(SC_OTHER_SUBTRACTIONS_ANCHOR);
    expect(scSubInput).not.toBeNull();
    expect(window.document.activeElement).toBe(scSubInput);
    act(() => {
      setNativeInputValue(window, scSubInput, "6000");
      vi.advanceTimersByTime(REVIEW_INPUT_DEBOUNCE_MS + 50);
    });
    expect(scLatest.scOtherSubtractionsCents).toBe(600_000);
    expect(calculateReturn(scLatest).warnings.some((entry) => entry.code === "SC_OUT_OF_STATE_PROPERTY_REVIEW")).toBe(false);

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("routes unapplied state payment warnings and all five state payment/use-tax provenance targets to json-inspector-text", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      missed.push(String((event as unknown as { detail?: { anchor?: string } }).detail?.anchor ?? ""));
    });

    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NC",
      stateEstimatedPaymentsCents: { CA: 100_000 },
      stateExtensionPaymentsCents: { NJ: 50_000 },
      w2s: W2_BASE,
    };
    const result = renderInspector(root, draft, () => undefined);
    const jsonTextarea = window.document.getElementById("json-inspector-text");
    expect(jsonTextarea?.tagName).toBe("TEXTAREA");

    for (const code of ["STATE_ESTIMATED_PAYMENTS_NOT_APPLIED", "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED"] as const) {
      const warning = result.warnings.find((entry) => entry.code === code);
      expect(warning?.code, code).toBe(code);
      const anchor = warningAnchor(code, draft, warning?.target) ?? "";
      expect(anchor, code).toBe(JSON_ONLY_FIELD_ANCHOR);
      if (code === "STATE_PAYMENT_ADJUSTMENT_NOT_APPLIED") {
        expect(warning?.target?.section).toBe(JSON_ONLY_FIELD_ANCHOR);
      }
      act(() => {
        expect(jumpToAnchor(anchor), code).toBe(true);
      });
      expect(window.document.activeElement, code).toBe(jsonTextarea);
    }

    const paymentSources = [
      "input.ncEstimatedPaymentsCents",
      "input.stateEstimatedPaymentsCents",
      "input.statePriorYearAppliedCents",
      "input.stateExtensionPaymentsCents",
      "input.stateUseTaxCents",
    ] as const;
    for (const source of paymentSources) {
      const target = factEditTarget({ id: source, label: source, source, amountCents: 10_000 });
      expect(target?.anchor, source).toBe(JSON_ONLY_FIELD_ANCHOR);
      act(() => {
        expect(jumpToAnchor(target?.anchor ?? ""), source).toBe(true);
      });
      expect(window.document.activeElement, source).toBe(jsonTextarea);
    }

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("gates CO, NYC under-4, NC, and SC controls by state/condition and shows nonzero NC/SC values even when state is inactive", async () => {
    const { root, window } = await setupDom();

    const inactiveDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "CA",
      w2s: W2_BASE,
    };
    renderInspector(root, inactiveDraft, () => undefined);
    expect(window.document.getElementById(CO_SOURCE_MODIFIED_AMTI_ANCHOR)).toBeNull();
    expect(window.document.getElementById(NYC_UNDER4_CARE_EXPENSES_ANCHOR)).toBeNull();
    expect(window.document.getElementById(NC_SCHEDULE_S_ADDITIONS_ANCHOR)).toBeNull();
    expect(window.document.getElementById(SC_OTHER_ADDITIONS_ANCHOR)).toBeNull();
    expect(window.document.getElementById(SC_OTHER_SUBTRACTIONS_ANCHOR)).toBeNull();

    const nonzeroDraft: TaxReturnInputDraft = { ...inactiveDraft, ncScheduleSAdditionsCents: 100_000, scOtherSubtractionsCents: 50_000 };
    renderInspector(root, nonzeroDraft, () => undefined);
    expect(window.document.getElementById(NC_SCHEDULE_S_ADDITIONS_ANCHOR)).not.toBeNull();
    expect(window.document.getElementById(SC_OTHER_ADDITIONS_ANCHOR)).not.toBeNull();
    expect(window.document.getElementById(SC_OTHER_SUBTRACTIONS_ANCHOR)).not.toBeNull();
  });
});
