import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { planTaxScenarios } from "../../src/tax/scenario-plan.js";
import {
  buildPlannerScenarios,
  defaultPlannerDraft,
  type PlannerDraftState,
  ScenarioPlannerPanel,
} from "../../src/ui/plan/ScenarioPlannerPanel.js";
import { formatCents, formatSignedCents } from "../../src/ui/shared/format-cents.js";
import { ReturnResultsSection } from "../../src/ui/workbench/ReturnResultsSection.js";
import {
  type ReturnDocumentValue,
  WorkbenchProviders,
  type WorkbenchUiValue,
  type WorkspaceTab,
} from "../../src/ui/workbench/workspace-context.js";
import { actUntil } from "../helpers/act-settle.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const STATES = ["none", "NC", "CA", "NY"] as const;
const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

interface DomSession {
  win: Window;
  container: HTMLElement;
  root: Root;
  restore: () => void;
}

const sessions: DomSession[] = [];

function setupDom(): DomSession {
  const win = new Window({ url: "http://localhost:5173/" });
  const keys = [
    "window",
    "document",
    "navigator",
    "location",
    "HTMLElement",
    "HTMLInputElement",
    "HTMLSelectElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Text",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "CustomEvent",
    "IS_REACT_ACT_ENVIRONMENT",
  ] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of keys) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value = key === "window" ? win : key === "IS_REACT_ACT_ENVIRONMENT" ? true : Reflect.get(win, key);
    Object.defineProperty(globalThis, key, { value, writable: true, configurable: true });
  }
  const container = win.document.createElement("div");
  win.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  const session: DomSession = {
    win,
    container: container as unknown as HTMLElement,
    root,
    restore: () => {
      for (const [key, desc] of saved.entries()) {
        if (desc) Object.defineProperty(globalThis, key, desc);
        else Reflect.deleteProperty(globalThis, key);
      }
    },
  };
  sessions.push(session);
  return session;
}

afterEach(async () => {
  const open = sessions.splice(0);
  for (const session of open) {
    await act(async () => {
      session.root.unmount();
    });
    session.restore();
    await session.win.happyDOM.close();
  }
});

interface PlannerCase {
  input: TaxReturnInputDraft;
  overrides: Partial<PlannerDraftState>;
  includeAllCliffs: boolean;
}

function genCase(rng: SeededRng): PlannerCase {
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(STATUSES);
  const state = rng.pick(STATES);
  const roundingMode = rng.pick(ROUNDING_MODES);
  const primaryWages = rng.int(2_000_000, 32_000_000);
  const spouseWages = filingStatus === "mfj" ? rng.int(0, 18_000_000) : 0;
  const hasDependents = rng.bool(0.45);
  const w2s: NonNullable<TaxReturnInputDraft["w2s"]> = [
    {
      id: "w2-primary",
      owner: "primary",
      employer: "Primary Co",
      box1WagesCents: primaryWages,
      box2FedWithheldCents: Math.floor(primaryWages / 5),
      ...(state !== "none" ? { state, box16StateWagesCents: primaryWages, box17StateWithheldCents: Math.floor(primaryWages / 25) } : {}),
    },
  ];
  if (spouseWages > 0) {
    w2s.push({
      id: "w2-spouse",
      owner: "spouse",
      employer: "Spouse Co",
      box1WagesCents: spouseWages,
      box2FedWithheldCents: Math.floor(spouseWages / 5),
      ...(state !== "none" ? { state, box16StateWagesCents: spouseWages, box17StateWithheldCents: Math.floor(spouseWages / 25) } : {}),
    });
  }
  const input: TaxReturnInputDraft = {
    taxYear,
    filingStatus,
    state,
    roundingMode,
    w2s,
    form1099Divs: rng.bool(0.4)
      ? [
          {
            id: "div-1",
            payer: "Index Fund",
            box1aOrdinaryDividendsCents: 600_000,
            box1bQualifiedDividendsCents: 500_000,
            box4FedWithheldCents: 0,
            owner: "primary",
          },
        ]
      : [],
    federalDependentCredits: hasDependents
      ? {
          primaryTin: "work_ssn",
          ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn", age: 8 }],
        }
      : { dependents: [] },
  };
  const overrides: Partial<PlannerDraftState> = {
    rothAmountCents: rng.pick([0, 500_000, 1_500_000, 3_000_000]),
    rothOwner: rng.pick(["primary", "spouse"] as const),
    retirementAmountCents: rng.pick([0, 400_000, 1_000_000]),
    retirementAccountType: rng.pick(["401k", "ira"] as const),
    retirementOwner: rng.pick(["primary", "spouse"] as const),
    hsaAmountCents: rng.pick([0, 200_000, 430_000]),
    hsaCoverage: rng.pick(["self", "family"] as const),
    hsaOwner: rng.pick(["primary", "spouse"] as const),
    capGainAmountCents: rng.pick([-300_000, 0, 800_000, 2_000_000]),
    capGainTerm: rng.pick(["long", "short"] as const),
    capGainOwner: rng.pick(["primary", "spouse", "joint"] as const),
    charityAmountCents: rng.pick([0, 500_000, 2_000_000]),
  };
  return { input, overrides, includeAllCliffs: rng.bool(0.35) };
}

function testIdText(markup: string, testId: string): string | null {
  const match = markup.match(new RegExp(`data-testid="${testId}"[^>]*>([^<]*)<`));
  return match?.[1]?.replace(/&amp;/g, "&").replace(/\s+/g, " ").trim() ?? null;
}

describe("Scenario Planner UI properties", () => {
  it("Property SP-UI-1: rendered baseline, scenario deltas, and MFS household breakdown match planTaxScenarios exactly", () => {
    runProperty<PlannerCase>({
      name: "scenario planner ui delta parity",
      runs: 25,
      baseSeed: 0x5c10_0001,
      generate: genCase,
      check: ({ input, overrides, includeAllCliffs }) => {
        const draft = defaultPlannerDraft(input, overrides);
        const specs = buildPlannerScenarios(input, draft);
        const oracle = planTaxScenarios(input, specs, { includeAllCliffs });
        const markup = renderToStaticMarkup(
          createElement(ScenarioPlannerPanel, { input, initialScenarios: overrides, defaultIncludeAllCliffs: includeAllCliffs }),
        );

        expect(testIdText(markup, "base-agi")).toBe(formatCents(oracle.base.agiCents));
        expect(testIdText(markup, "base-taxable-income")).toBe(formatCents(oracle.base.taxableIncomeCents));
        expect(testIdText(markup, "base-federal-tax")).toBe(formatCents(oracle.base.federalTaxCents));
        expect(testIdText(markup, "base-net-tax")).toBe(formatCents(oracle.base.netTaxCents));
        expect(testIdText(markup, "base-effective-rate")).toBe(`${(oracle.base.effectiveRateBps / 100).toFixed(2)}%`);

        const showStates =
          oracle.base.states.length > 0 || oracle.scenarios.some((s) => s.stateTaxCents !== 0 || s.stateTaxDeltaCents !== 0);
        if (showStates) {
          expect(testIdText(markup, "base-state-tax")).toBe(formatCents(oracle.base.stateTaxCents));
        }

        for (const outcome of oracle.scenarios) {
          const mfs = outcome.mfsHouseholdComparison;
          if (mfs) {
            expect(markup).toContain('data-testid="mfs-household-breakdown"');
            expect(testIdText(markup, `scenario-net-delta-${outcome.id}`)).toBe(formatSignedCents(mfs.combinedMfsNetTaxDeltaVsBaseCents));
            expect(testIdText(markup, "mfs-combined-gross")).toBe(formatCents(mfs.combinedMfsTotalTaxCents));
            expect(testIdText(markup, "mfs-gross-delta")).toBe(formatSignedCents(mfs.combinedMfsTaxDeltaVsBaseCents));
            expect(testIdText(markup, "mfs-combined-refundable")).toBe(formatCents(mfs.combinedMfsRefundableCreditsCents));
            expect(testIdText(markup, "mfs-combined-net")).toBe(formatCents(mfs.combinedMfsNetTaxCents));
            expect(testIdText(markup, "mfs-net-delta")).toBe(formatSignedCents(mfs.combinedMfsNetTaxDeltaVsBaseCents));
          } else {
            expect(testIdText(markup, `scenario-net-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.netTaxDeltaCents));
            expect(testIdText(markup, `scenario-fed-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.federalTaxDeltaCents));
            expect(testIdText(markup, `scenario-total-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.totalTaxDeltaCents));
            expect(testIdText(markup, `scenario-refund-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.refundOrOwedDeltaCents));
            expect(testIdText(markup, `scenario-agi-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.agiDeltaCents));
            if (showStates) {
              expect(testIdText(markup, `scenario-state-delta-${outcome.id}`)).toBe(formatSignedCents(outcome.stateTaxDeltaCents));
            }
          }
        }
        if (input.filingStatus !== "mfj") {
          expect(markup).not.toContain('data-testid="mfs-household-breakdown"');
        }
      },
    });
  });

  it("Property SP-UI-2: tax-cliff headroom bars render every cliff category and exact oracle distances", () => {
    runProperty<{ taxYear: 2025 | 2026; filingStatus: FilingStatus; wagesCents: number }>({
      name: "scenario planner cliff headroom bars",
      runs: 15,
      baseSeed: 0x5c10_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(STATUSES),
        wagesCents: rng.int(4_000_000, 45_000_000),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
        };
        const draft = defaultPlannerDraft(input);
        const oracle = planTaxScenarios(input, buildPlannerScenarios(input, draft), { includeAllCliffs: true });
        const markup = renderToStaticMarkup(createElement(ScenarioPlannerPanel, { input, defaultIncludeAllCliffs: true }));

        for (const group of ["ordinary", "ltcg", "niit", "irmaa", "salt", "ctc", "qbi"] as const) {
          expect(markup).toContain(`data-testid="cliff-group-${group}"`);
        }
        for (const cliff of oracle.base.cliffs) {
          expect(markup).toContain(`data-cliff-id="${cliff.id}"`);
          const headroom = testIdText(markup, `cliff-headroom-${cliff.id}`);
          expect(headroom).not.toBeNull();
          if (cliff.active) {
            expect(headroom).toContain(formatCents(Math.abs(cliff.distanceCents)));
          } else if (cliff.additionalIncomeToTriggerCents !== null) {
            expect(headroom).toContain(formatCents(cliff.additionalIncomeToTriggerCents));
          } else {
            expect(headroom).toContain(formatCents(cliff.distanceCents));
          }
        }
      },
    });
  });

  it("updates rendered deltas interactively to match planTaxScenarios when presets and cliff toggles change", async () => {
    const session = setupDom();
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Primary Co",
          box1WagesCents: 16_000_000,
          box2FedWithheldCents: 2_500_000,
          state: "NC",
          box16StateWagesCents: 16_000_000,
          box17StateWithheldCents: 650_000,
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "Spouse Co",
          box1WagesCents: 9_000_000,
          box2FedWithheldCents: 1_200_000,
          state: "NC",
          box16StateWagesCents: 9_000_000,
          box17StateWithheldCents: 350_000,
        },
      ],
    };

    await act(async () => {
      session.root.render(createElement(ScenarioPlannerPanel, { input }));
    });

    const rothCard = session.container.querySelector('[data-testid="scenario-card-roth"]');
    expect(rothCard).not.toBeNull();
    const preset25k = [...(rothCard?.querySelectorAll("button") ?? [])].find((btn) => btn.textContent?.trim() === "$25,000");
    expect(preset25k?.textContent?.trim()).toBe("$25,000");
    await act(async () => {
      preset25k?.click();
    });

    const capGainCard = session.container.querySelector('[data-testid="scenario-card-capgain"]');
    const lossPreset = [...(capGainCard?.querySelectorAll("button") ?? [])].find((btn) => btn.textContent?.trim() === "-$3,000");
    expect(lossPreset?.textContent?.trim()).toBe("-$3,000");
    await act(async () => {
      lossPreset?.click();
    });

    const toggleAll = session.container.querySelector<HTMLButtonElement>('[data-testid="toggle-all-cliffs"]');
    expect(toggleAll).not.toBeNull();
    await act(async () => {
      toggleAll?.click();
    });

    const expectedDraft = defaultPlannerDraft(input, { rothAmountCents: 2_500_000, capGainAmountCents: -300_000 });
    const oracle = planTaxScenarios(input, buildPlannerScenarios(input, expectedDraft), { includeAllCliffs: true });
    const rothOracle = oracle.scenarios.find((s) => s.id === "roth");
    const capGainOracle = oracle.scenarios.find((s) => s.id === "capgain");
    expect(session.container.querySelector('[data-testid="scenario-net-delta-roth"]')?.textContent?.trim()).toBe(
      formatSignedCents(rothOracle?.netTaxDeltaCents ?? 0),
    );
    expect(session.container.querySelector('[data-testid="scenario-net-delta-capgain"]')?.textContent?.trim()).toBe(
      formatSignedCents(capGainOracle?.netTaxDeltaCents ?? 0),
    );
    expect(session.container.querySelector('[data-testid="cliff-group-irmaa"]')).not.toBeNull();
  });

  it("loads the 5. Plan tab strictly on demand inside ReturnResultsSection via WorkspaceLazyBoundary", async () => {
    const session = setupDom();
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 12_000_000, box2FedWithheldCents: 2_000_000 }],
    };
    const result = calculateReturn(input);

    function Harness() {
      const [tab, setTab] = useState<WorkspaceTab>("results");
      const doc: ReturnDocumentValue = {
        taxInput: input,
        result,
        readiness: null,
        reviewVersion: 1,
        openFindings: [],
        audit: [],
        importWarnings: [],
        totalCostUsd: null,
        onChange: () => undefined,
        onOptionsChange: () => undefined,
        onConfirmFinding: () => undefined,
        onAudit: () => undefined,
      };
      const ui: WorkbenchUiValue = { tab, onTabChange: setTab, onJump: () => undefined, onAddMissingFiles: () => undefined };
      return createElement(WorkbenchProviders, { document: doc, ui }, createElement(ReturnResultsSection, {}));
    }

    await act(async () => {
      session.root.render(createElement(Harness));
    });

    const planTab = session.container.querySelector<HTMLButtonElement>("#workspace-tab-plan");
    expect(planTab?.textContent?.trim()).toBe("5. Plan");
    expect(session.container.querySelector('[data-testid="scenario-planner-panel"]')).toBeNull();

    await act(async () => {
      planTab?.click();
    });

    const panel = await actUntil(() => session.container.querySelector('[data-testid="scenario-planner-panel"]'));
    expect(panel).not.toBeNull();
    const oracle = planTaxScenarios(input, buildPlannerScenarios(input, defaultPlannerDraft(input)));
    expect(session.container.querySelector('[data-testid="base-net-tax"]')?.textContent?.trim()).toBe(formatCents(oracle.base.netTaxCents));
  });
});
