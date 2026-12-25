import { describe, expect, it } from "vitest";
import { buildFilingPlan, evaluateReturn2026Readiness } from "../../src/export/index.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/client.js";
import { PRIORITY_OFFICIAL_STATE_PDF_CODES } from "../../src/tax/states/pdf-tier.js";

function evaluate(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const readiness = evaluateReturn2026Readiness(input, result);
  return { input, result, readiness, keys: readiness.requiredForms.map((entry) => entry.formKey) };
}

function w2(id: string, wagesCents: number, state?: "CA" | "OR" | "AR" | "ID" | "MD" | "NY" | "NJ") {
  return {
    id,
    owner: "primary" as const,
    employer: id,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: Math.trunc(wagesCents / 10),
    ...(state ? { state, box16StateWagesCents: wagesCents, box17StateWithheldCents: Math.trunc(wagesCents / 25) } : {}),
  };
}

function simpleW2(taxYear: 2025 | 2026): TaxReturnInputDraft {
  return { taxYear, filingStatus: "single", state: "TX", w2s: [w2("w2-tx", 9_500_000)] };
}

const SCHEDULE_C_RETURN: TaxReturnInputDraft = {
  taxYear: 2026,
  filingStatus: "single",
  state: "TX",
  scheduleCBusinesses: [{ id: "c-1", owner: "primary", businessName: "Studio", grossReceiptsCents: 9_000_000, suppliesCents: 500_000 }],
};

const FOREIGN_INVESTOR_RETURN: TaxReturnInputDraft = {
  taxYear: 2026,
  filingStatus: "single",
  state: "TX",
  w2s: [w2("w2-inv", 20_000_000)],
  foreignPassiveIncomeCents: 2_000_000,
  form1099Divs: [
    {
      id: "div-1",
      owner: "primary",
      payer: "Global Fund",
      box1aOrdinaryDividendsCents: 2_000_000,
      box1bQualifiedDividendsCents: 1_000_000,
      box7ForeignTaxPaidCents: 200_000,
    },
  ],
  capitalLots: [
    {
      id: "lot-1",
      source: "1099-b",
      broker: "Broker",
      description: "100 sh",
      dateAcquired: "2020-01-02",
      dateSold: "2026-03-04",
      proceedsCents: 3_000_000,
      costBasisCents: 1_000_000,
      term: "long",
    },
  ],
};

function stateReturnDraft(code: FilingStateCode, residency: "full_year" | "part_year" | "nonresident"): TaxReturnInputDraft {
  const wages = { ...w2("w2-st", 8_000_000), state: code, box16StateWagesCents: 8_000_000, box17StateWithheldCents: 100 };
  const partYearStates =
    residency === "full_year"
      ? undefined
      : [{ state: code, residency, stateSourceIncomeCents: 3_000_000, ...(residency === "part_year" ? { residentDays: 180 } : {}) }];
  return { taxYear: 2026, filingStatus: "single", state: code, ...(partYearStates ? { partYearStates } : {}), w2s: [wages] };
}

function otherStateCreditDraft(code: "CA" | "NY"): TaxReturnInputDraft {
  const away = code === "CA" ? "NY" : "NJ";
  return {
    taxYear: 2026,
    filingStatus: "single",
    state: code,
    partYearStates: [
      { state: code, residency: "full_year", apportionmentRatio: 1 },
      { state: away, residency: "nonresident", stateSourceIncomeCents: 8_000_000, doubleTaxedIncomeCents: 8_000_000 },
    ],
    w2s: [w2("w2-home", 12_000_000, code), w2("w2-away", 8_000_000, away)],
  };
}

const BLOCKING_PARAMS_BY_STATE = {
  OR: ["OR_KIDS_CREDIT_2026_ESTIMATE", "OR_TAX_TABLES_2026_ESTIMATE", "OR_WFHDC_2026_ESTIMATE"],
  AR: ["AR_ADDITIONAL_CREDIT_2026_ESTIMATE", "AR_LOW_INCOME_TABLE_2026_ESTIMATE", "AR_TAX_TABLES_2026_ESTIMATE"],
  CA: ["CA_CALEITC_YCTC_2026_ESTIMATE"],
  ID: ["ID_ZERO_TAX_THRESHOLD_2026_ESTIMATE"],
  MD: ["MD_CDCC_AGI_CAP_2026_ESTIMATE"],
  NY: ["NY_STAR_CREDIT_2026_ESTIMATE"],
} as const;

describe("per-return 2026 readiness", () => {
  it("requires only Form 1040 for a simple W-2 return in a no-income-tax state", () => {
    const { readiness, keys } = evaluate(simpleW2(2026));
    expect(keys).toEqual(["f1040"]);
    expect(readiness.missingOfficialForms).toEqual(["f1040"]);
    expect(readiness.usableFallback).toEqual({ federal: "transfer_sheet", states: [{ code: "TX", mode: "none" }] });
    expect(readiness.provisionalStateParams).toEqual([]);
    expect(readiness.officialPacketReady).toBe(false);
  });

  it("requires Schedule C, SE and the QBI form for a self-employed return", () => {
    const { keys } = evaluate(SCHEDULE_C_RETURN);
    expect(keys).toEqual(expect.arrayContaining(["f1040", "f1040s1", "f1040s2", "f1040sc", "f1040sse", "f8995"]));
    expect(keys).not.toContain("f1116");
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("requires Schedules B and D, Form 8949 and the foreign tax credit path for an investor", () => {
    const { keys } = evaluate(FOREIGN_INVESTOR_RETURN);
    expect(keys).toEqual(expect.arrayContaining(["f1040", "f1040sb", "f1040sd", "f8949", "f1040s3", "f1116"]));
    expect(keys).not.toContain("f1040sc");
  });

  it("requires Schedule B exactly when the filing plan asks to attach it", () => {
    for (const interestCents of [149_999, 150_000, 150_001, 400_000]) {
      const { input, result, keys } = evaluate({
        ...simpleW2(2026),
        form1099Ints: [{ id: "int-1", owner: "primary", payer: "Bank", box1InterestCents: interestCents }],
      });
      const planned = buildFilingPlan(input, result).paperPacket.requiredAttachments.some((line) => line.startsWith("Schedule B ("));
      expect(keys.includes("f1040sb"), `${interestCents}`).toBe(planned);
      expect(planned, `${interestCents}`).toBe(interestCents > 150_000);
    }
  });

  it("lists each state's own forms and worksheet fallback for a multistate return", () => {
    const { readiness, keys } = evaluate({
      taxYear: 2026,
      filingStatus: "single",
      state: "CA",
      partYearStates: [
        { state: "CA", residency: "part_year", residentDays: 180, stateSourceIncomeCents: 8_000_000 },
        { state: "OR", residency: "nonresident", stateSourceIncomeCents: 3_000_000 },
        { state: "AR", residency: "nonresident", stateSourceIncomeCents: 3_000_000 },
        { state: "ID", residency: "nonresident", stateSourceIncomeCents: 3_000_000 },
      ],
      w2s: [w2("w2-ca", 8_000_000, "CA"), w2("w2-or", 3_000_000, "OR"), w2("w2-ar", 3_000_000, "AR"), w2("w2-id", 3_000_000, "ID")],
    });
    expect(keys).toEqual(expect.arrayContaining(["ca_540nr", "or_40n", "ar_ar1000nr", "id_43"]));
    expect(keys).not.toContain("ca_540");
    expect(readiness.missingOfficialForms).toEqual(keys);
    expect(readiness.usableFallback.states).toEqual(["CA", "OR", "AR", "ID"].map((code) => ({ code, mode: "state_worksheet" })));
  });

  it("requires the same state forms the PDF registry fills, for every state and residency", () => {
    const codes = PRIORITY_OFFICIAL_STATE_PDF_CODES;
    expect(codes.length).toBeGreaterThan(30);
    const creditSchedulesSeen = new Set<string>();
    for (const code of codes) {
      for (const residency of ["full_year", "part_year", "nonresident"] as const) {
        const { input, result, readiness } = evaluate(stateReturnDraft(code, residency));
        const filled = planStatePdfExports(input, result).flatMap((plan) => plan.specs.map((spec) => spec.key));
        const required = readiness.requiredForms.filter((entry) => entry.jurisdiction !== "federal").map((entry) => entry.formKey);
        expect(required, `${code} ${residency}`).toEqual(filled);
        expect(filled.length, `${code} ${residency}`).toBeGreaterThan(0);
      }
    }
    for (const code of ["CA", "NY"] as const) {
      const { input, result, keys } = evaluate(otherStateCreditDraft(code));
      const filled: string[] = planStatePdfExports(input, result).flatMap((plan) => plan.specs.map((spec) => spec.key));
      expect(keys, code).toEqual(expect.arrayContaining(filled));
      for (const key of keys) if (key === "ca_540_s" || key === "ny_it112r") creditSchedulesSeen.add(key);
    }
    expect([...creditSchedulesSeen].sort()).toEqual(["ca_540_s", "ny_it112r"]);
  });

  it("surfaces exactly the blocking provisional parameters of each state", () => {
    for (const [code, expected] of Object.entries(BLOCKING_PARAMS_BY_STATE)) {
      const state = code === "OR" || code === "AR" || code === "CA" || code === "ID" || code === "MD" ? code : "NY";
      const { input, result } = evaluate({ taxYear: 2026, filingStatus: "single", state, w2s: [w2("w2-st", 7_000_000, state)] });
      const surfaced = buildFilingPlan(input, result).exportReadiness2026?.provisionalStateParams ?? [];
      expect(surfaced.map((param) => param.code).sort(), code).toEqual(expected);
    }
  });

  it("attaches the compact summary to 2026 filing plans and never claims an official packet", () => {
    for (const draft of [simpleW2(2026), SCHEDULE_C_RETURN, FOREIGN_INVESTOR_RETURN]) {
      const { input, result, readiness } = evaluate(draft);
      const { requiredForms, ...summary } = readiness;
      expect(requiredForms.length).toBeGreaterThan(0);
      const plan = buildFilingPlan(input, result);
      expect(plan.exportReadiness2026).toEqual(summary);
      expect(plan.exportReadiness2026?.officialPacketReady).toBe(false);
      expect(plan.paperPacket.supported).toBe(false);
    }
  });

  it("leaves 2025 filing plans without 2026 readiness and rejects evaluating them", () => {
    const input = TaxReturnInputSchema.parse(simpleW2(2025));
    const result = calculateReturn(input);
    expect(buildFilingPlan(input, result)).not.toHaveProperty("exportReadiness2026");
    expect(() => evaluateReturn2026Readiness(input, result)).toThrow("2026");
  });
});
