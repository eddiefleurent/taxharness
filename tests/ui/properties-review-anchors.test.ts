import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { WARNING_READINESS_POLICY } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { NextActionBar } from "../../src/ui/review/NextActionBar.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { ReturnBar } from "../../src/ui/review/ReturnBar.js";
import { findAnchorElement } from "../../src/ui/shared/anchor-focus.js";
import {
  BLOCKER_FIELD_ANCHORS,
  jumpToAnchor,
  REVIEW_JUMP_MISSED_EVENT,
  UNREAD_PAGES_ANCHOR,
  WARNING_CODE_TARGETS,
  WARNING_PREFIX_TARGETS,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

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

const MAXIMAL_DRAFT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfs",
  roundingMode: "wholeDollar",
  state: "WA",
  partYearStates: [
    { state: "WA", residency: "full_year" },
    { state: "MD", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "IN", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "IA", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "NY", residency: "part_year", stateSourceIncomeCents: 100_000 },
    { state: "OR", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "NH", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "CO", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "NC", residency: "nonresident", stateSourceIncomeCents: 100_000 },
    { state: "SC", residency: "nonresident", stateSourceIncomeCents: 100_000 },
  ],
  nyLocalResidency: { nycPartYearResident: true },
  dependentCareExpensesCents: 300_000,
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme Corp",
      box1WagesCents: 9_000_000,
      box2FedWithheldCents: 1_500_000,
      box12: [{ code: "Q", amountCents: 500_000 }],
    },
  ],
  form8615: { unearnedIncomeCents: 400_000, parentTaxableIncomeCents: 10_000_000, parentFilingStatus: "single" },
  form8962: { familySize: 2, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 700_000, aptcCents: 200_000 } },
  form2210: { priorYearTaxCents: 1_200_000 },
  hsa: { coverage: "self" },
  carryoverLedger: {
    version: 1,
    sourceYear: 2024,
    provenance: "user_attested",
    reviewed: false,
    entries: [],
    expectedDocuments: [],
    warnings: [],
  },
  unreadPages: [{ document: 1, page: 2, reason: "invalid_json" }],
};

function renderWorkbench(root: Root, input: TaxReturnInputDraft) {
  act(() => {
    root.render(
      createElement(
        "div",
        null,
        createElement(ReturnBar, {
          taxYear: input.taxYear,
          filingStatus: input.filingStatus ?? "single",
          state: input.state ?? "none",
          roundingMode: input.roundingMode ?? "wholeDollar",
          loading: false,
          hasReturn: true,
          exportMode: "ready",
          busy: null,
          onOptionsChange: () => undefined,
          onExport: () => undefined,
          onExport8949: () => undefined,
        }),
        createElement(QuickEditInspector, { input, result: null, onChange: () => undefined }),
      ),
    );
  });
}

describe("Review anchor resolution properties", () => {
  it("resolves 100% of blocking and confirmable WARNING_READINESS_POLICY codes and registry anchors to rendered DOM elements", async () => {
    const { root, window } = await setupDom();
    renderWorkbench(root, MAXIMAL_DRAFT);

    const activePolicyCodes = Object.entries(WARNING_READINESS_POLICY)
      .filter(([, policy]) => policy.disposition === "blocking" || policy.disposition === "confirmable")
      .map(([code]) => code);
    expect(activePolicyCodes.length).toBeGreaterThanOrEqual(151);

    const unresolvedCodes: string[] = [];
    const deadPolicyAnchors: string[] = [];
    const duplicatePolicyAnchors: string[] = [];
    for (const code of activePolicyCodes) {
      const anchor = warningAnchor(code, MAXIMAL_DRAFT);
      if (!anchor) {
        unresolvedCodes.push(code);
        continue;
      }
      if (!findAnchorElement(anchor)) {
        deadPolicyAnchors.push(`${code} -> ${anchor}`);
      } else if (window.document.querySelectorAll(`[id="${anchor}"]`).length !== 1) {
        duplicatePolicyAnchors.push(`${code} -> ${anchor}`);
      }
    }
    expect(unresolvedCodes).toEqual([]);
    expect(deadPolicyAnchors).toEqual([]);
    expect(duplicatePolicyAnchors).toEqual([]);

    const allRegistryAnchors = new Set<string>([
      ...Object.values(WARNING_CODE_TARGETS),
      ...WARNING_PREFIX_TARGETS.map(([, anchor]) => anchor),
      ...Object.values(BLOCKER_FIELD_ANCHORS),
      UNREAD_PAGES_ANCHOR,
    ]);
    const deadRegistryAnchors = [...allRegistryAnchors].filter((anchor) => !findAnchorElement(anchor)).sort();
    expect(deadRegistryAnchors).toEqual([]);
  });

  it("resolves all previously dead src/tax/ target.section emissions without firing REVIEW_JUMP_MISSED_EVENT", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    renderWorkbench(root, MAXIMAL_DRAFT);

    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      const detail = (event as unknown as { detail?: { anchor?: string } }).detail;
      missed.push(String(detail?.anchor ?? ""));
    });

    const scenarios: readonly { code: string; expectedSection: string; expectedContainedId?: string; input: TaxReturnInputDraft }[] = [
      {
        code: "DEPENDENT_AGE_CONTRADICTS_UNDER_17",
        expectedSection: "review-section-dependents",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: {
            dependents: [{ qualifyingChildUnder17: true, age: 19, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
        },
      },
      {
        code: "HOH_NO_QUALIFYING_PERSON",
        expectedSection: "review-section-dependents",
        input: {
          taxYear: 2025,
          filingStatus: "hoh",
          roundingMode: "wholeDollar",
          state: "none",
          federalDependentCredits: { dependents: [] },
        },
      },
      {
        code: "EXTRACTION_FAILED",
        expectedSection: "review-unread-pages",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          unreadPages: [{ document: 1, page: 1, reason: "invalid_json" }],
        },
      },
      {
        code: "PARALLEL_INPUT_OVERLAP_REVIEW",
        expectedSection: "review-section-obbb",
        expectedContainedId: "deductions-employerDependentCareBenefitsCents",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          employerDependentCareBenefitsCents: 100_000,
          w2s: [
            {
              id: "w-care",
              owner: "primary",
              employer: "Co",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box10DependentCareBenefitsCents: 100_000,
            },
          ],
        },
      },
      {
        code: "FORM_8962_MFJ_FAMILY_SIZE_INVALID",
        expectedSection: "review-section-advanced-forms",
        input: {
          taxYear: 2025,
          filingStatus: "mfj",
          roundingMode: "wholeDollar",
          state: "none",
          form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 500_000, slcspCents: 600_000, aptcCents: 100_000 } },
        },
      },
      {
        code: "FORM_8962_ANNUAL_MONTHS_MISMATCH",
        expectedSection: "review-section-advanced-forms",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          form8962: {
            familySize: 1,
            annual: { enrollmentPremiumsCents: 900_000, slcspCents: 900_000, aptcCents: 100_000 },
            months: [{ enrollmentPremiumsCents: 50_000, slcspCents: 60_000, aptcCents: 10_000 }],
          },
        },
      },
      {
        code: "FORM_2210_ESTIMATED_PAYMENTS_MISMATCH",
        expectedSection: "review-section-tech",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          fedEstimatedPaymentsCents: 400_000,
          form2210: { priorYearTaxCents: 1_000_000, quarterlyEstimatedPaymentsCents: [50_000, 50_000, 50_000, 50_000] },
        },
      },
      {
        code: "STATE_WITHHOLDING_ON_FEDERAL_ONLY_RETURN",
        expectedSection: "review-section-multistate",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          w2s: [
            {
              id: "w-st",
              owner: "primary",
              employer: "Co",
              state: "NC",
              box1WagesCents: 5_000_000,
              box2FedWithheldCents: 500_000,
              box16StateWagesCents: 5_000_000,
              box17StateWithheldCents: 200_000,
            },
          ],
        },
      },
    ];

    for (const scenario of scenarios) {
      const result = calculateReturn(scenario.input);
      const warning = result.warnings.find((entry) => entry.code === scenario.code);
      expect(warning?.code).toBe(scenario.code);
      const targetSection = warning?.target?.section ?? "";
      expect(targetSection).toBe(scenario.expectedSection);
      expect(findAnchorElement(targetSection)).not.toBeNull();
      if (scenario.expectedContainedId) {
        expect(findAnchorElement(targetSection)?.querySelector(`#${scenario.expectedContainedId}`)).not.toBeNull();
      }
      const resolved = warningAnchor(scenario.code, scenario.input, warning?.target) ?? "";
      expect(resolved.length).toBeGreaterThan(0);
      expect(findAnchorElement(resolved)).not.toBeNull();
      act(() => {
        expect(jumpToAnchor(targetSection)).toBe(true);
        expect(jumpToAnchor(resolved)).toBe(true);
      });
    }

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("clears NextActionBar jumpNotice on a successful jump, leaving the Review tab, or clicking dismiss", async () => {
    vi.useFakeTimers();
    const { container, root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });

    const renderBar = (isReviewTab: boolean) => {
      act(() => {
        root.render(
          createElement(
            "div",
            null,
            createElement("div", { id: "review-section-dependents", tabIndex: -1 }),
            createElement(NextActionBar, {
              queueItems: [],
              readiness: null,
              queuedFileCount: 0,
              clueCount: 0,
              isReviewTab,
              railOpen: false,
              onAction: () => undefined,
              onToggleGuidedReview: () => undefined,
            }),
          ),
        );
      });
    };

    const triggerMissedJump = async () => {
      act(() => {
        expect(jumpToAnchor("review-field-nonexistent-0-missing")).toBe(false);
      });
      await act(async () => {
        vi.advanceTimersByTime(350);
      });
      expect(container.querySelector('[data-testid="review-queue-jump-status"]')).not.toBeNull();
    };

    renderBar(true);
    await triggerMissedJump();
    act(() => {
      expect(jumpToAnchor("review-section-dependents")).toBe(true);
    });
    expect(container.querySelector('[data-testid="review-queue-jump-status"]')).toBeNull();

    await triggerMissedJump();
    renderBar(false);
    expect(container.querySelector('[data-testid="review-queue-jump-status"]')).toBeNull();

    renderBar(true);
    await triggerMissedJump();
    const dismissButton = container.querySelector('[data-testid="review-queue-jump-dismiss"]') as unknown as { click(): void } | null;
    expect(dismissButton).not.toBeNull();
    act(() => {
      dismissButton?.click();
    });
    expect(container.querySelector('[data-testid="review-queue-jump-status"]')).toBeNull();
  });

  it("routes all 1099-C and 1099-LTC warnings to the editable JSON inspector textarea instead of Tax Breaks", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });
    renderWorkbench(root, MAXIMAL_DRAFT);

    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      const detail = (event as unknown as { detail?: { anchor?: string } }).detail;
      missed.push(String(detail?.anchor ?? ""));
    });

    const jsonTextarea = window.document.getElementById("json-inspector-text");
    const jsonInspectorSection = window.document.getElementById("json-inspector");
    const taxBreaksSection = window.document.getElementById("review-section-breaks");
    expect(jsonTextarea?.tagName).toBe("TEXTAREA");
    expect(jsonInspectorSection).not.toBeNull();
    expect(taxBreaksSection).not.toBeNull();

    const baseScenarioInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
    };

    const scenarios: readonly { code: string; input: TaxReturnInputDraft }[] = [
      {
        code: "FORM_1099C_FORM_982_MISMATCH",
        input: {
          ...baseScenarioInput,
          form982: { canceledDebtCents: 1_500_000 },
          form1099Cs: [
            {
              creditor: "Bank A",
              box2AmountOfDebtDischargedCents: 1_000_000,
              box3InterestIncludedCents: 0,
              box5PersonallyLiable: true,
              box7FairMarketValueOfPropertyCents: 0,
            },
          ],
        },
      },
      {
        code: "FORM_1099C_MIXED_BANKRUPTCY_CODES",
        input: {
          ...baseScenarioInput,
          form1099Cs: [
            {
              creditor: "Bank A",
              box2AmountOfDebtDischargedCents: 1_000_000,
              box3InterestIncludedCents: 0,
              box5PersonallyLiable: true,
              box6IdentifiableEventCode: "A",
              box7FairMarketValueOfPropertyCents: 0,
            },
            {
              creditor: "Bank B",
              box2AmountOfDebtDischargedCents: 500_000,
              box3InterestIncludedCents: 0,
              box5PersonallyLiable: true,
              box6IdentifiableEventCode: "G",
              box7FairMarketValueOfPropertyCents: 0,
            },
          ],
        },
      },
      {
        code: "FORM_1099_LTC_ADB_MISMATCH",
        input: {
          ...baseScenarioInput,
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: 1_500_000,
            grossLtcPaymentsCents: 1_500_000,
            qualifiedLtcPaymentsCents: 1_500_000,
            acceleratedDeathBenefitsCents: 0,
            illnessStatus: "chronically_ill",
            form1099LtcReceived: true,
          },
          form1099Ltcs: [
            {
              payer: "Insurer A",
              box1GrossLtcBenefitsCents: 1_000_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: false,
              box3ReimbursedAmount: false,
              box4QualifiedContract: true,
              box5ChronicallyIll: true,
              box5TerminallyIll: false,
            },
          ],
        },
      },
      {
        code: "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
        input: {
          ...baseScenarioInput,
          form1099Ltcs: [
            {
              payer: "Insurer A",
              box1GrossLtcBenefitsCents: 1_000_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: false,
              box3ReimbursedAmount: false,
              box4QualifiedContract: false,
              box5ChronicallyIll: true,
              box5TerminallyIll: false,
            },
          ],
        },
      },
      {
        code: "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
        input: {
          ...baseScenarioInput,
          form1099Ltcs: [
            {
              payer: "Insurer A",
              box1GrossLtcBenefitsCents: 1_000_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: false,
              box3ReimbursedAmount: false,
              box4QualifiedContract: true,
              box5ChronicallyIll: true,
              box5TerminallyIll: false,
            },
            {
              payer: "Insurer B",
              box1GrossLtcBenefitsCents: 500_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: false,
              box3ReimbursedAmount: false,
              box4QualifiedContract: true,
              box5ChronicallyIll: false,
              box5TerminallyIll: true,
            },
          ],
        },
      },
      {
        code: "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
        input: {
          ...baseScenarioInput,
          form1099Ltcs: [
            {
              payer: "Insurer A",
              box1GrossLtcBenefitsCents: 1_000_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: true,
              box3ReimbursedAmount: false,
              box4QualifiedContract: true,
              box5ChronicallyIll: true,
              box5TerminallyIll: false,
            },
            {
              payer: "Insurer B",
              box1GrossLtcBenefitsCents: 500_000,
              box2AcceleratedDeathBenefitsCents: 0,
              box3PerDiem: false,
              box3ReimbursedAmount: true,
              box4QualifiedContract: true,
              box5ChronicallyIll: true,
              box5TerminallyIll: false,
            },
          ],
        },
      },
    ];

    for (const scenario of scenarios) {
      const result = calculateReturn(scenario.input);
      const warning = result.warnings.find((entry) => entry.code === scenario.code);
      expect(warning?.code, scenario.code).toBe(scenario.code);
      const anchor = warningAnchor(scenario.code, scenario.input, warning?.target);
      expect(anchor, scenario.code).toBe("review-section-json-fields");
      expect(anchor, scenario.code).not.toBe("review-section-breaks");
      act(() => {
        expect(jumpToAnchor(anchor ?? ""), scenario.code).toBe(true);
      });
      expect(window.document.activeElement, scenario.code).toBe(jsonTextarea);
      expect(jsonInspectorSection?.classList.contains("review-target-highlight"), scenario.code).toBe(true);
      expect(taxBreaksSection?.classList.contains("review-target-highlight"), scenario.code).toBe(false);
    }

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });
});
