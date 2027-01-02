import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { WARNING_READINESS_POLICY } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { findAnchorElement } from "../../src/ui/shared/anchor-focus.js";
import {
  CO_SOURCE_MODIFIED_AMTI_ANCHOR,
  FILING_STATUS_ANCHOR,
  FORM_8958_ANCHOR,
  JSON_BACKED_REVIEW_ANCHORS,
  JSON_ONLY_FIELD_ANCHOR,
  QBI_ANCHOR,
  SCHEDULE_C_ANCHOR,
  WARNING_CODE_TARGETS,
} from "../../src/ui/shared/review-anchor-registry.js";
import { jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, UNREAD_PAGES_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";

const BUSINESS_AND_5329_BLOCKERS = [
  "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL",
  "QBI_AGGREGATION_DUPLICATE_TRADE",
  "QBI_AGGREGATION_IGNORED",
  "QBI_AGGREGATION_SSTB_REJECTED",
  "FORM_5329_DISASTER_MIXED_ELECT_OUT",
] as const;

type Business5329BlockerCode = (typeof BUSINESS_AND_5329_BLOCKERS)[number];

interface BlockerScenario {
  code: Business5329BlockerCode;
  input: TaxReturnInputDraft;
}

const BASE_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  state: "none",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
};

function qbiTrade(id: string, qbiCents: number, w2WagesCents: number, isSstb = false) {
  return { id, name: id, qbiCents, w2WagesCents, ubiaCents: 0, isSstb };
}

const SCENARIOS: readonly BlockerScenario[] = [
  {
    code: "SCHEDULE_C_SECOND_HALF_MILES_EXCEED_TOTAL",
    input: {
      ...BASE_INPUT,
      taxYear: 2022,
      scheduleCBusinesses: [
        {
          id: "biz-h2-miles",
          owner: "primary",
          businessName: "Delivery",
          grossReceiptsCents: 2_500_000,
          vehicleMethod: "standard_mileage",
          businessMiles: 1_000,
          businessMilesSecondHalf2022: 1_500,
        },
      ],
    },
  },
  {
    code: "QBI_AGGREGATION_DUPLICATE_TRADE",
    input: {
      ...BASE_INPUT,
      qbiTrades: [qbiTrade("t1", 4_000_000, 2_000_000), qbiTrade("t2", 4_000_000, 2_000_000), qbiTrade("t3", 4_000_000, 2_000_000)],
      qbiAggregations: [
        { id: "agg1", tradeIds: ["t1", "t2"] },
        { id: "agg2", tradeIds: ["t2", "t3"] },
      ],
    },
  },
  {
    code: "QBI_AGGREGATION_IGNORED",
    input: {
      ...BASE_INPUT,
      qbiTrades: [qbiTrade("t1", 5_000_000, 2_000_000)],
      qbiAggregations: [{ id: "agg1", tradeIds: ["t1", "missing"] }],
    },
  },
  {
    code: "QBI_AGGREGATION_SSTB_REJECTED",
    input: {
      ...BASE_INPUT,
      qbiTrades: [qbiTrade("t1", 5_000_000, 0, true), qbiTrade("t2", 5_000_000, 5_000_000)],
      qbiAggregations: [{ id: "agg2", tradeIds: ["t1", "t2"] }],
    },
  },
  {
    code: "FORM_5329_DISASTER_MIXED_ELECT_OUT",
    input: {
      ...BASE_INPUT,
      form1099Rs: [
        {
          id: "r-dis-a",
          payer: "Plan A",
          owner: "primary",
          box1GrossDistributionCents: 300_000,
          box2aTaxableAmountCents: 300_000,
          box7DistributionCode: "1",
          qualifiedDisasterRecoveryDistribution: true,
          electOutOfThreeYearDisasterSpread: true,
        },
        {
          id: "r-dis-b",
          payer: "Plan B",
          owner: "primary",
          box1GrossDistributionCents: 300_000,
          box2aTaxableAmountCents: 300_000,
          box7DistributionCode: "1",
          qualifiedDisasterRecoveryDistribution: true,
          electOutOfThreeYearDisasterSpread: false,
        },
      ],
    },
  },
];

const WORKBENCH_AND_CONDITIONAL_STRUCTURED_ANCHORS = new Set<string>([
  CO_SOURCE_MODIFIED_AMTI_ANCHOR,
  FILING_STATUS_ANCHOR,
  FORM_8958_ANCHOR,
  UNREAD_PAGES_ANCHOR,
  "review-group-form1099SAs",
  "review-section-carryover-ledger-reviewed",
  "review-section-state-refund-worksheet-itemizedDeductions",
  "review-section-state-local-foreignQualifiedDividendsAndLtcgCents",
  "review-section-state-local-iaSchoolDistrictSurtaxRate",
  "review-section-state-local-inCounty",
  "review-section-state-local-mctmtZone",
  "review-section-state-local-mdCounty",
  "review-section-state-local-metroShsResident",
  "review-section-state-local-nhExemptMunicipalInterestCents",
  "review-section-state-local-nycFullYearResident",
  "review-section-state-local-nycUnder4CareExpensesCents",
  "review-section-state-local-waCapitalGainsConfirmed",
]);

let activeWindow: Window | null = null;
let activeRoot: Root | null = null;

async function setupDom() {
  const win = new Window({ url: "http://localhost/" });
  activeWindow = win;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", win.document);
  vi.stubGlobal("HTMLElement", win.HTMLElement);
  vi.stubGlobal("HTMLDetailsElement", win.HTMLDetailsElement);
  vi.stubGlobal("CustomEvent", win.CustomEvent);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(container);
  activeRoot = root;
  return { root, window: win };
}

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  activeWindow?.close();
  activeWindow = null;
  vi.unstubAllGlobals();
});

describe("Business and Form 5329 blocker JSON inspector routing properties", () => {
  it("routes all five uneditable business and Form 5329 blockers to json-inspector-text with zero missed jumps", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });

    act(() => {
      root.render(createElement(QuickEditInspector, { input: BASE_INPUT, result: null, onChange: () => undefined }));
    });

    const missed: string[] = [];
    window.addEventListener(REVIEW_JUMP_MISSED_EVENT, (event) => {
      const detail = event instanceof window.CustomEvent ? event.detail : undefined;
      missed.push(String(detail?.anchor ?? ""));
    });

    const jsonTextarea = window.document.getElementById("json-inspector-text");
    const jsonInspectorSection = window.document.getElementById("json-inspector");
    expect(jsonTextarea?.tagName).toBe("TEXTAREA");
    expect(jsonInspectorSection).not.toBeNull();
    expect(WARNING_CODE_TARGETS.FORM_5329_DISASTER_MIXED_ELECT_OUT).toBe(JSON_ONLY_FIELD_ANCHOR);
    expect(SCENARIOS.map((scenario) => scenario.code)).toEqual([...BUSINESS_AND_5329_BLOCKERS]);

    for (const scenario of SCENARIOS) {
      expect(WARNING_READINESS_POLICY[scenario.code]?.disposition, scenario.code).toBe("blocking");
      const result = calculateReturn(scenario.input);
      const warning = result.warnings.find((entry) => entry.code === scenario.code);
      expect(warning?.code, scenario.code).toBe(scenario.code);

      const anchorWithTarget = warningAnchor(scenario.code, scenario.input, warning?.target);
      const anchorWithoutTarget = warningAnchor(scenario.code, scenario.input);
      expect(anchorWithTarget, scenario.code).toBe(JSON_ONLY_FIELD_ANCHOR);
      expect(anchorWithoutTarget, scenario.code).toBe(JSON_ONLY_FIELD_ANCHOR);

      if (jsonTextarea instanceof window.HTMLElement) jsonTextarea.blur();
      jsonInspectorSection?.classList.remove("review-target-highlight");

      act(() => {
        expect(jumpToAnchor(anchorWithTarget ?? ""), scenario.code).toBe(true);
      });
      expect(window.document.activeElement, scenario.code).toBe(jsonTextarea);
      expect(jsonInspectorSection?.classList.contains("review-target-highlight"), scenario.code).toBe(true);
    }

    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(missed).toEqual([]);
  });

  it("keeps structured editor jumps intact for SCHEDULE_C_ANCHOR, QBI_ANCHOR, and review-section-tech", async () => {
    vi.useFakeTimers();
    const { root, window } = await setupDom();
    Object.defineProperty(window, "setTimeout", { value: globalThis.setTimeout, configurable: true });

    act(() => {
      root.render(createElement(QuickEditInspector, { input: BASE_INPUT, result: null, onChange: () => undefined }));
    });

    const jsonInspectorSection = window.document.getElementById("json-inspector");
    const structuredChecks: readonly (readonly [string, string])[] = [
      ["STATUTORY_EMPLOYEE_SCHEDULE_C_REQUIRED", SCHEDULE_C_ANCHOR],
      ["FORM_8995_REQUIRED", QBI_ANCHOR],
      ["FORM_1099R_EARLY_DISTRIBUTION_PENALTY", "review-section-tech"],
    ];

    for (const [code, expectedAnchor] of structuredChecks) {
      const anchor = warningAnchor(code, BASE_INPUT);
      expect(anchor, code).toBe(expectedAnchor);
      const targetElement = window.document.getElementById(expectedAnchor);
      expect(targetElement, code).not.toBeNull();
      act(() => {
        expect(jumpToAnchor(anchor ?? ""), code).toBe(true);
      });
      expect(window.document.activeElement, code).toBe(targetElement);
      expect(targetElement?.classList.contains("review-target-highlight"), code).toBe(true);
      expect(jsonInspectorSection?.classList.contains("review-target-highlight"), code).toBe(false);
    }
  });

  it("guards that every non-confirmable blocking code resolves to an editable structured control or JSON_BACKED_REVIEW_ANCHORS", async () => {
    const { root } = await setupDom();
    const guardrailInput: TaxReturnInputDraft = {
      ...BASE_INPUT,
      filingStatus: "mfs",
      state: "CA",
      unreadPages: [{ document: 1, page: 1, reason: "invalid_json" }],
    };

    act(() => {
      root.render(createElement(QuickEditInspector, { input: guardrailInput, result: null, onChange: () => undefined }));
    });

    const jsonBackedAnchors = new Set<string>(JSON_BACKED_REVIEW_ANCHORS);
    const unresolved: string[] = [];
    const routedToUneditableQbi: string[] = [];

    for (const [code, policy] of Object.entries(WARNING_READINESS_POLICY)) {
      if (policy.disposition !== "blocking") continue;
      const anchor = warningAnchor(code, guardrailInput);
      if (!anchor) {
        unresolved.push(`${code}: <undefined>`);
        continue;
      }
      if (anchor === QBI_ANCHOR) {
        routedToUneditableQbi.push(code);
        continue;
      }
      if (jsonBackedAnchors.has(anchor)) continue;
      if (WORKBENCH_AND_CONDITIONAL_STRUCTURED_ANCHORS.has(anchor)) continue;
      const element = findAnchorElement(anchor);
      if (!element) {
        unresolved.push(`${code}: ${anchor}`);
      }
    }

    expect(routedToUneditableQbi).toEqual([]);
    expect(unresolved).toEqual([]);
  });
});
