import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EngineWarning } from "../../src/tax/core/engine-warning.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { FEDERAL_WARNING_READINESS_POLICY } from "../../src/tax/core/warning-readiness-policy-federal.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateScheduleJ } from "../../src/tax/farm-schedule.js";
import { QuickEditInspector } from "../../src/ui/review/QuickEditInspector.js";
import { JSON_ONLY_FIELD_ANCHOR, jumpToAnchor, REVIEW_JUMP_MISSED_EVENT, warningAnchor } from "../../src/ui/shared/review-targets.js";

const UNMODELED_AND_NON_JOINT_BLOCKERS = [
  "IRA_SPOUSE_IGNORED_NON_JOINT",
  "QCD_SPOUSE_IGNORED_NON_JOINT",
  "FORM_8606_PART_III_ROTH_BASIS_REQUIRED",
  "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
  "FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026",
  "FORM_982_UNSUPPORTED_EXCLUSION",
  "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED",
  "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
  "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
  "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
  "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED",
  "TERRITORY_EXCLUSION_MAGI_CONFLICT",
] as const;

type BlockerCode = (typeof UNMODELED_AND_NON_JOINT_BLOCKERS)[number];

interface BlockerScenario {
  code: BlockerCode;
  input: TaxReturnInputDraft;
  emitWarning: (input: TaxReturnInputDraft) => EngineWarning | undefined;
}

const BASE_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  state: "none",
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Acme Corp", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_500_000 }],
};

const fromCalculateReturn =
  (code: BlockerCode) =>
  (input: TaxReturnInputDraft): EngineWarning | undefined =>
    calculateReturn(input).warnings.find((entry) => entry.code === code);

const SCENARIOS: readonly BlockerScenario[] = [
  {
    code: "IRA_SPOUSE_IGNORED_NON_JOINT",
    input: {
      ...BASE_INPUT,
      iraDeduction: { primary: { traditionalContributionCents: 300_000 }, spouse: { traditionalContributionCents: 200_000 } },
    },
    emitWarning: fromCalculateReturn("IRA_SPOUSE_IGNORED_NON_JOINT"),
  },
  {
    code: "QCD_SPOUSE_IGNORED_NON_JOINT",
    input: { ...BASE_INPUT, qcd: { spouse: { distributionCents: 250_000, age70HalfOrOlder: true } } },
    emitWarning: fromCalculateReturn("QCD_SPOUSE_IGNORED_NON_JOINT"),
  },
  {
    code: "FORM_8606_PART_III_ROTH_BASIS_REQUIRED",
    input: {
      ...BASE_INPUT,
      form1099Rs: [{ id: "r-roth", payer: "Custodian", owner: "primary", box1GrossDistributionCents: 500_000, box7DistributionCode: "J" }],
    },
    emitWarning: fromCalculateReturn("FORM_8606_PART_III_ROTH_BASIS_REQUIRED"),
  },
  {
    code: "FORM_982_ATTRIBUTE_REDUCTION_REVIEW",
    input: {
      ...BASE_INPUT,
      form982: {
        canceledDebtCents: 2_000_000,
        liabilitiesBeforeDischargeCents: 10_000_000,
        assetsFmvBeforeDischargeCents: 7_000_000,
        insolvency: true,
      },
    },
    emitWarning: fromCalculateReturn("FORM_982_ATTRIBUTE_REDUCTION_REVIEW"),
  },
  {
    code: "FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026",
    input: { ...BASE_INPUT, taxYear: 2026, form982: { canceledDebtCents: 2_000_000, qualifiedPrincipalResidence: true } },
    emitWarning: fromCalculateReturn("FORM_982_PRINCIPAL_RESIDENCE_EXPIRED_2026"),
  },
  {
    code: "FORM_982_UNSUPPORTED_EXCLUSION",
    input: { ...BASE_INPUT, form982: { canceledDebtCents: 2_000_000, qualifiedFarmIndebtedness: true } },
    emitWarning: fromCalculateReturn("FORM_982_UNSUPPORTED_EXCLUSION"),
  },
  {
    code: "FORM_6781_STRADDLE_ELECTION_UNSUPPORTED",
    input: {
      ...BASE_INPUT,
      form6781: { mixedStraddleElection: true, contracts: [{ description: "ES Futures", lossCents: 0, gainCents: 100_000 }] },
    },
    emitWarning: fromCalculateReturn("FORM_6781_STRADDLE_ELECTION_UNSUPPORTED"),
  },
  {
    code: "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
    input: {
      ...BASE_INPUT,
      form1099Rs: [
        { id: "r-spouse", payer: "Custodian", owner: "spouse", box1GrossDistributionCents: 500_000, box2aTaxableAmountCents: 500_000 },
      ],
    },
    emitWarning: fromCalculateReturn("SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN"),
  },
  {
    code: "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
    input: { ...BASE_INPUT, form5329: { spouseRmd: { requiredMinimumDistributionCents: 400_000, actualDistributionCents: 100_000 } } },
    emitWarning: fromCalculateReturn("SPOUSE_FORM_5329_ON_NON_JOINT_RETURN"),
  },
  {
    code: "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
    input: { ...BASE_INPUT, spouseForm8606: { priorBasisCents: 500_000 } },
    emitWarning: fromCalculateReturn("SPOUSE_FORM_8606_ON_NON_JOINT_RETURN"),
  },
  {
    code: "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED",
    input: {
      ...BASE_INPUT,
      taxYear: 2022,
      roundingMode: "cents",
      scheduleJ: {
        electedFarmIncomeCents: 5_000_000,
        baseYear1TaxableIncomeCents: 2_000_000,
        baseYear1TaxCents: 220_000,
        baseYear2TaxableIncomeCents: 2_000_000,
        baseYear2TaxCents: 220_000,
        baseYear3TaxableIncomeCents: 2_000_000,
        baseYear3TaxCents: 220_000,
      },
    },
    emitWarning: (input) => {
      const parsed = TaxReturnInputSchema.parse(input);
      const baseResult = calculateReturn(parsed);
      const syntheticParams = { ...taxParamsFor(2022, "single", false), taxYear: 2021 };
      const evaluated = calculateScheduleJ(
        parsed.scheduleJ,
        baseResult.federal.taxableIncomeCents,
        baseResult.federal.incomeTaxCents,
        syntheticParams,
        "cents",
        makeLineMath("cents"),
      );
      return evaluated?.warnings.find((entry) => entry.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED");
    },
  },
  {
    code: "TERRITORY_EXCLUSION_MAGI_CONFLICT",
    input: {
      ...BASE_INPUT,
      scheduleA: { possessionIncomeExclusionCents: 1_000_000 },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        form4563ExclusionCents: 400_000,
      },
    },
    emitWarning: fromCalculateReturn("TERRITORY_EXCLUSION_MAGI_CONFLICT"),
  },
];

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

describe("Unmodeled and non-joint blocker JSON inspector anchor properties", () => {
  it("routes all 12 non-confirmable federal blockers to json-inspector-text with review-target-highlight and zero missed jumps", async () => {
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

    expect(SCENARIOS.map((scenario) => scenario.code)).toEqual([...UNMODELED_AND_NON_JOINT_BLOCKERS]);

    for (const scenario of SCENARIOS) {
      expect(FEDERAL_WARNING_READINESS_POLICY[scenario.code]?.disposition, scenario.code).toBe("blocking");
      const warning = scenario.emitWarning(scenario.input);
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
});
