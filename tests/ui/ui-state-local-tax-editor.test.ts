import { Window } from "happy-dom";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { StateLocalFields } from "../../src/ui/review/StateLocalFields.js";
import { SCHEDULE_A_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import {
  FOREIGN_QDCG_ANCHOR,
  IA_SURTAX_ANCHOR,
  IN_COUNTY_ANCHOR,
  MCTMT_ZONE_ANCHOR,
  MD_COUNTY_ANCHOR,
  NYC_FULL_YEAR_RESIDENT_ANCHOR,
  OR_METRO_SHS_RESIDENT_ANCHOR,
  SCHEDULE_D_RATE_GAIN_ANCHOR,
  warningAnchor,
} from "../../src/ui/shared/review-targets.js";

const dollars = (value: number): number => value * 100;

function base(state: TaxReturnInputDraft["state"], overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: state ?? "NC",
        box1WagesCents: dollars(90_000),
        box2FedWithheldCents: dollars(25_000),
        box3SsWagesCents: dollars(90_000),
        box16StateWagesCents: dollars(90_000),
        box17StateWithheldCents: dollars(3_000),
      },
    ],
    ...overrides,
  };
}

function readiness(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  return { result, gate: filingReadiness(input, result) };
}

const reasonCodes = (input: TaxReturnInputDraft) => readiness(input).gate.reasons.map((reason) => reason.code);

describe("state and local tax blockers", () => {
  it("an MD county clears the MD local tax draft blocker to ready", () => {
    const initial = base("MD");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    const after = readiness({ ...initial, mdCounty: "Montgomery" });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    expect(after.gate.status).toBe("ready");
  });

  it("an IN county clears the IN county tax draft blocker to ready", () => {
    const initial = base("IN");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
    const after = readiness({ ...initial, inCounty: "Marion" });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("IN_COUNTY_INCOME_TAX_NOT_INCLUDED");
    expect(after.gate.status).toBe("ready");
  });

  it("an explicit IA surtax rate clears the IA local surtax draft blocker to ready", () => {
    const initial = base("IA");
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    const afterZero = readiness({ ...initial, iaSchoolDistrictSurtaxRate: 0 });
    expect(afterZero.gate.reasons.map((reason) => reason.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(afterZero.gate.status).toBe("ready");
    const afterEms = readiness({ ...initial, iaEmsSurtaxRate: 0.01 });
    expect(afterEms.gate.reasons.map((reason) => reason.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(afterEms.gate.status).toBe("ready");
  });

  it("an MCTMT zone clears the NY MCTMT zone review for self-employment income", () => {
    const initial = base("NY", { scheduleCNetProfitCents: dollars(80_000) });
    expect(readiness(initial).result.warnings.map((warning) => warning.code)).toContain("NY_MCTMT_ZONE_REVIEW");
    const after = readiness({ ...initial, mctmtZone: "none" });
    expect(after.result.warnings.map((warning) => warning.code)).not.toContain("NY_MCTMT_ZONE_REVIEW");
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("NY_MCTMT_NOT_CALCULATED");
  });

  it("confirming no Schedule D rate gain clears the Schedule D draft blocker to ready", () => {
    const initial = base("NC", { form4797Section1231GainCents: dollars(50_000) });
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    const after = readiness({ ...initial, scheduleDRateGainConfirmed: true });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    expect(after.gate.status).toBe("ready");
  });

  it("entering foreign qualified dividends clears the Form 1116 QDCG draft blocker to ready", () => {
    const initial = base("NC", {
      form1099Divs: [
        {
          id: "d1",
          payer: "Foreign Fund",
          box1aOrdinaryDividendsCents: dollars(25_000),
          box1bQualifiedDividendsCents: dollars(22_000),
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: dollars(500),
          foreignPassiveIncomeCents: dollars(25_000),
          exemptInterestDividendsCents: 0,
          box13SpecifiedPrivateActivityBondInterestCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
    });
    expect(readiness(initial).gate.status).toBe("draft");
    expect(reasonCodes(initial)).toContain("FTC_FORM_1116_QDCG_ADJUSTMENT");
    const after = readiness({ ...initial, foreignQualifiedDividendsAndLtcgCents: dollars(22_000) });
    expect(after.gate.reasons.map((reason) => reason.code)).not.toContain("FTC_FORM_1116_QDCG_ADJUSTMENT");
    expect(after.gate.status).toBe("ready");
  });

  it("resolves every state-local blocker code to its field anchor", () => {
    const input = base("MD");
    expect(warningAnchor("IA_LOCAL_SURTAX_NOT_INCLUDED", input)).toBe(IA_SURTAX_ANCHOR);
    expect(warningAnchor("MD_LOCAL_INCOME_TAX_NOT_INCLUDED", input)).toBe(MD_COUNTY_ANCHOR);
    expect(warningAnchor("IN_COUNTY_INCOME_TAX_NOT_INCLUDED", input)).toBe(IN_COUNTY_ANCHOR);
    expect(warningAnchor("NY_MCTMT_NOT_CALCULATED", input)).toBe(MCTMT_ZONE_ANCHOR);
    expect(warningAnchor("NY_MCTMT_ZONE_REVIEW", input)).toBe(MCTMT_ZONE_ANCHOR);
    expect(warningAnchor("NY_LOCAL_WITHHOLDING_UNSUPPORTED", input)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY", input)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("NY_PART_YEAR_LOCAL_INCOME_REQUIRED", input)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED", input)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT", input)).toBe(NYC_FULL_YEAR_RESIDENT_ANCHOR);
    expect(warningAnchor("OR_LOCAL_TAX_NOT_INCLUDED", input)).toBe(OR_METRO_SHS_RESIDENT_ANCHOR);
    expect(warningAnchor("FTC_FORM_1116_QDCG_ADJUSTMENT", input, { section: "review-section-tech" })).toBe(FOREIGN_QDCG_ANCHOR);
    expect(warningAnchor("SCHEDULE_D_RATE_GAIN_REVIEW", input)).toBe(SCHEDULE_D_RATE_GAIN_ANCHOR);
    expect(warningAnchor("ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH", input)).toBe("review-section-tech");
    expect(warningAnchor("ISO_EXERCISES_INCOMPLETE_PRICES", input)).toBe("review-section-tech");
    expect(warningAnchor("FORM_1098_SCHEDULE_A_MISMATCH", input)).toBe(SCHEDULE_A_ANCHOR);
    expect(warningAnchor("FORM_1099C_FORM_982_MISMATCH", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099C_MIXED_BANKRUPTCY_CODES", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_ADB_MISMATCH", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_MIXED_ILLNESS_STATUS", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_MIXED_PAYMENT_TYPE", input)).toBe("review-section-json-fields");
    expect(warningAnchor("FORM_1099_LTC_NONQUALIFIED_CONTRACT", input)).toBe("review-section-json-fields");
  });
});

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

async function mountStateLocalFields(initial: TaxReturnInputDraft) {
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
          onChange: (next) => {
            render(next);
          },
        }),
      );
    });
  };
  render(initial);
  return { container, window: win, getDraft: () => current, rerender: render };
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

describe("StateLocalFields Oregon PFA and NY local residency controls", () => {
  it("requires both Metro SHS and Multnomah PFA selections in the UI before clearing OR_LOCAL_TAX_NOT_INCLUDED", async () => {
    const initial = base("OR", {
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "OR",
          box1WagesCents: dollars(300_000),
          box2FedWithheldCents: dollars(70_000),
          box3SsWagesCents: dollars(176_100),
          box16StateWagesCents: dollars(300_000),
          box17StateWithheldCents: dollars(25_000),
        },
      ],
    });
    const mounted = await mountStateLocalFields(initial);
    expect(reasonCodes(mounted.getDraft())).toContain("OR_LOCAL_TAX_NOT_INCLUDED");

    const metroNo = mounted.container.querySelector('[data-testid="state-local-or-metro-shs"] input[value="no"]');
    clickControl(mounted.window, metroNo);
    expect(mounted.getDraft().orLocalResidency).toEqual({ metroShsResident: false });
    expect(reasonCodes(mounted.getDraft())).toContain("OR_LOCAL_TAX_NOT_INCLUDED");

    const pfaYes = mounted.container.querySelector('[data-testid="state-local-or-multnomah-pfa"] input[value="yes"]');
    clickControl(mounted.window, pfaYes);
    expect(mounted.getDraft().orLocalResidency).toEqual({ metroShsResident: false, multnomahPfaResident: true });
    const after = readiness(mounted.getDraft());
    expect(after.gate.reasons.map((r) => r.code)).not.toContain("OR_LOCAL_TAX_NOT_INCLUDED");
    expect(after.gate.status).toBe("ready");
    expect(after.result.state.localTaxCents).toBeGreaterThan(0);
  });

  it("exposes Yonkers full-year control, clears mutually exclusive part-year fields, and prunes empty nyLocalResidency", async () => {
    const initial = base("NY", {
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "NY",
          box1WagesCents: dollars(90_000),
          box2FedWithheldCents: dollars(25_000),
          box3SsWagesCents: dollars(90_000),
          box16StateWagesCents: dollars(90_000),
          box17StateWithheldCents: dollars(4_000),
          box19YonkersWithheldCents: dollars(800),
        },
      ],
    });
    const mounted = await mountStateLocalFields(initial);
    expect(reasonCodes(mounted.getDraft())).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-yonkers-part-year"]'));
    expect(mounted.getDraft().nyLocalResidency).toEqual({ yonkersPartYearResident: true });
    const yonkersMonths = mounted.container.querySelector("#state-local-yonkers-months");
    expect(yonkersMonths).not.toBeNull();
    setInputValue(mounted.window, yonkersMonths, "7");
    expect(mounted.getDraft().nyLocalResidency).toEqual({ yonkersPartYearResident: true, yonkersMonthsResident: 7 });

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-yonkers-resident"]'));
    expect(mounted.getDraft().nyLocalResidency).toEqual({ yonkersFullYearResident: true });
    expect(reasonCodes(mounted.getDraft())).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-yonkers-resident"]'));
    expect(mounted.getDraft().nyLocalResidency).toBeUndefined();
  });

  const NYC = { full: "nycFullYearResident", part: "nycPartYearResident", months: "nycMonthsResident", testId: "nyc" } as const;
  const YONKERS = {
    full: "yonkersFullYearResident",
    part: "yonkersPartYearResident",
    months: "yonkersMonthsResident",
    testId: "yonkers",
  } as const;
  const CONFLICT = "NY_DUPLICATE_FULL_YEAR_LOCAL_RESIDENCY";

  it.each([
    { name: "NYC then Yonkers", first: NYC, second: YONKERS },
    { name: "Yonkers then NYC", first: YONKERS, second: NYC },
  ])("replaces the contradictory city answer for one filer but keeps a part-year move: $name", async ({ first, second }) => {
    const mounted = await mountStateLocalFields(base("NY"));
    const click = (testId: string) =>
      clickControl(mounted.window, mounted.container.querySelector(`[data-testid="state-local-${testId}"]`));
    const expectResidency = (expected: TaxReturnInputDraft["nyLocalResidency"]) => {
      expect(mounted.getDraft().nyLocalResidency).toEqual(expected);
      expect(reasonCodes(mounted.getDraft())).not.toContain(CONFLICT);
    };

    click(`${first.testId}-resident`);
    click(`${second.testId}-part-year`);
    expectResidency({ [second.part]: true });

    click(`${first.testId}-part-year`);
    setInputValue(mounted.window, mounted.container.querySelector(`#state-local-${first.testId}-months`), "5");
    setInputValue(mounted.window, mounted.container.querySelector(`#state-local-${second.testId}-months`), "7");
    expectResidency({ [first.part]: true, [first.months]: 5, [second.part]: true, [second.months]: 7 });

    click(`${second.testId}-resident`);
    expectResidency({ [second.full]: true });
    click(`${first.testId}-resident`);
    expectResidency({ [first.full]: true });
  });

  it.each([
    { name: "NYC then Yonkers", first: NYC, second: YONKERS },
    { name: "Yonkers then NYC", first: YONKERS, second: NYC },
  ])("keeps differing spouse answers on a joint return and blocks filing: $name", async ({ first, second }) => {
    const mounted = await mountStateLocalFields(base("NY", { filingStatus: "mfj" }));
    const click = (testId: string) =>
      clickControl(mounted.window, mounted.container.querySelector(`[data-testid="state-local-${testId}"]`));
    click(`${first.testId}-resident`);
    click(`${second.testId}-part-year`);
    expect(mounted.getDraft().nyLocalResidency).toEqual({ [first.full]: true, [second.part]: true });
    expect(reasonCodes(mounted.getDraft())).toContain(CONFLICT);
    click(`${second.testId}-resident`);
    expect(mounted.getDraft().nyLocalResidency).toEqual({ [first.full]: true, [second.full]: true });
    expect(reasonCodes(mounted.getDraft())).toContain(CONFLICT);
  });

  it("shows part-year NY controls on part-year returns, validates month bounds 1-12, and clears NY_LOCAL_WITHHOLDING_UNSUPPORTED", async () => {
    const initial = base("NY", {
      partYearStates: [
        { state: "NY", residency: "part_year", apportionmentRatio: 0.5 },
        { state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "NY",
          box1WagesCents: dollars(90_000),
          box2FedWithheldCents: dollars(25_000),
          box3SsWagesCents: dollars(90_000),
          box16StateWagesCents: dollars(90_000),
          box17StateWithheldCents: dollars(4_000),
          box19NycWithheldCents: dollars(1_200),
        },
      ],
    });
    const mounted = await mountStateLocalFields(initial);
    expect(mounted.container.querySelector('[data-testid="state-local-nyc-resident"]')).toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-yonkers-resident"]')).toBeNull();
    expect(reasonCodes(mounted.getDraft())).toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycPartYearResident: true });
    expect(reasonCodes(mounted.getDraft())).not.toContain("NY_LOCAL_WITHHOLDING_UNSUPPORTED");

    const nycMonths = mounted.container.querySelector("#state-local-nyc-months");
    expect(nycMonths).not.toBeNull();
    for (const invalid of ["13", "6.5", "-1", "abc"]) {
      setInputValue(mounted.window, nycMonths, invalid);
      expect(mounted.getDraft().nyLocalResidency?.nycMonthsResident).toBeUndefined();
    }
    setInputValue(mounted.window, nycMonths, "6");
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycPartYearResident: true, nycMonthsResident: 6 });

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    expect(mounted.getDraft().nyLocalResidency).toBeUndefined();
  });

  it("hides full-year and part-year local checkboxes on NY nonresident returns while keeping mctmtZone available", async () => {
    const initial = base("NJ", {
      partYearStates: [
        { state: "NJ", residency: "full_year" },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.4 },
      ],
    });
    const mounted = await mountStateLocalFields(initial);
    expect(mounted.container.querySelector('[data-testid="state-local-mctmt-zone"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-nyc-resident"]')).toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-yonkers-resident"]')).toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]')).toBeNull();
    expect(mounted.container.querySelector('[data-testid="state-local-yonkers-part-year"]')).toBeNull();
  });

  it("blocks single filer with both part-year NYC and Yonkers missing or exceeding 12 months, clears on valid move, and re-blocks when cleared", async () => {
    const mounted = await mountStateLocalFields(base("NY"));
    const click = (testId: string) =>
      clickControl(mounted.window, mounted.container.querySelector(`[data-testid="state-local-${testId}"]`));
    const durationAlerts = () =>
      [...mounted.container.querySelectorAll('[data-testid="state-local-ny-duration-error"]')].map((el) => el.textContent ?? "");

    click("nyc-part-year");
    click("yonkers-part-year");
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycPartYearResident: true, yonkersPartYearResident: true });
    expect(mounted.container.textContent).not.toContain("(1–12, optional)");
    expect(durationAlerts()).toHaveLength(1);
    expect(readiness(mounted.getDraft()).gate.status).toBe("draft");
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED");

    setInputValue(mounted.window, mounted.container.querySelector("#state-local-nyc-months"), "5");
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED");

    setInputValue(mounted.window, mounted.container.querySelector("#state-local-yonkers-months"), "7");
    expect(durationAlerts()).toEqual([]);
    expect(readiness(mounted.getDraft()).gate.status).toBe("ready");

    setInputValue(mounted.window, mounted.container.querySelector("#state-local-nyc-months"), "7");
    expect(durationAlerts().some((text) => text.includes("14"))).toBe(true);
    expect(readiness(mounted.getDraft()).gate.status).toBe("draft");
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    setInputValue(mounted.window, mounted.container.querySelector("#state-local-yonkers-months"), "");
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycPartYearResident: true, nycMonthsResident: 7, yonkersPartYearResident: true });
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED");
    expect(reasonCodes(mounted.getDraft())).not.toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");
  });

  it("preserves joint over-12 part-year months with separate-IT-360.1 guidance, checks NY state residentMonths, and honors explicit Yonkers allocation", async () => {
    const joint = await mountStateLocalFields(
      base("NY", {
        filingStatus: "mfj",
        nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 7, yonkersPartYearResident: true, yonkersMonthsResident: 7 },
      }),
    );
    expect(joint.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain("Form IT-360.1");
    expect(reasonCodes(joint.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    joint.rerender(
      base("NY", {
        partYearStates: [
          { state: "NY", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6 },
          { state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6 },
        ],
        nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 4, yonkersPartYearResident: true, yonkersMonthsResident: 4 },
      }),
    );
    expect(joint.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain("(6)");
    expect(reasonCodes(joint.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    joint.rerender(base("NY", { nyLocalResidency: { yonkersPartYearResident: true, yonkersIncomePercentageBps: 5_000 } }));
    expect(joint.container.querySelector('[data-testid="state-local-ny-duration-error"]')).toBeNull();
    expect(readiness(joint.getDraft()).gate.status).toBe("ready");

    joint.rerender(
      base("NY", {
        partYearStates: [
          {
            state: "NJ",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-08-31",
            apportionmentRatio: 0.67,
            residentMonths: 8,
          },
          { state: "NY", residency: "part_year", startDate: "2025-09-01", endDate: "2025-12-31", apportionmentRatio: 0.33 },
        ],
        nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 8 },
      }),
    );
    expect(joint.container.querySelector('[data-testid="state-local-ny-duration-error"]')?.textContent).toContain(
      "2025-09-01 to 2025-12-31",
    );
    expect(reasonCodes(joint.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    setInputValue(joint.window, joint.container.querySelector("#state-local-nyc-months"), "4");
    expect(joint.container.querySelector('[data-testid="state-local-ny-duration-error"]')).toBeNull();
    expect(readiness(joint.getDraft()).gate.status).toBe("ready");
  });

  it("unblocks Sep 20-30 0-month NYC and Yonkers short stays in the UI with explicit resident-period income", async () => {
    const shortStay = base("NY", {
      partYearStates: [
        {
          state: "NJ",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-09-19",
          apportionmentRatio: 0.97,
          residentMonths: 9,
        },
        { state: "NY", residency: "part_year", startDate: "2025-09-20", endDate: "2025-09-30", apportionmentRatio: 0.03 },
      ],
    });
    const mounted = await mountStateLocalFields(shortStay);
    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED");

    const nycMonths = mounted.container.querySelector("#state-local-nyc-months");
    setInputValue(mounted.window, nycMonths, "1");
    expect(reasonCodes(mounted.getDraft())).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    setInputValue(mounted.window, nycMonths, "0");
    expect(mounted.getDraft().nyLocalResidency).toEqual({ nycPartYearResident: true, nycMonthsResident: 0 });
    expect(reasonCodes(mounted.getDraft())).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);

    const nycIncome = mounted.container.querySelector("#state-local-nyc-part-year-taxable-income");
    expect(nycIncome).not.toBeNull();
    setInputValue(mounted.window, nycIncome, "3600");
    expect(mounted.getDraft().nyLocalResidency).toEqual({
      nycPartYearResident: true,
      nycMonthsResident: 0,
      nycPartYearTaxableIncomeCents: dollars(3_600),
    });
    expect(mounted.container.querySelector('[data-testid="state-local-ny-duration-error"]')).toBeNull();
    const nycReady = readiness(mounted.getDraft());
    expect(nycReady.gate.status).toBe("ready");
    expect(nycReady.result.stateReturns?.find((r) => r.code === "NY")?.localTaxCents).toBeGreaterThan(0);

    setInputValue(mounted.window, nycIncome, "0");
    expect(readiness(mounted.getDraft()).gate.status).toBe("ready");

    setInputValue(mounted.window, nycIncome, "");
    expect(reasonCodes(mounted.getDraft())).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-nyc-part-year"]'));
    expect(mounted.getDraft().nyLocalResidency).toBeUndefined();

    clickControl(mounted.window, mounted.container.querySelector('[data-testid="state-local-yonkers-part-year"]'));
    setInputValue(mounted.window, mounted.container.querySelector("#state-local-yonkers-months"), "0");
    expect(reasonCodes(mounted.getDraft())).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    setInputValue(mounted.window, mounted.container.querySelector("#state-local-yonkers-part-year-net-tax"), "200");
    const yonkersReady = readiness(mounted.getDraft());
    expect(yonkersReady.gate.status).toBe("ready");
    expect(yonkersReady.result.stateReturns?.find((r) => r.code === "NY")?.localTaxCents).toBeGreaterThan(0);
  });
});
