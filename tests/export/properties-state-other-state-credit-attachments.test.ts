import { describe, expect, it } from "vitest";
import { planStatePdfExports, STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { PriorityOfficialStateCode } from "../../src/tax/states/client.js";

type Residency = "full_year" | "part_year" | "nonresident";

const EXPECTED_FORM: Record<PriorityOfficialStateCode, string> = {
  AL: "Schedule CR and Schedule OC",
  AR: "AR1000TC",
  AZ: "Form 309",
  CA: "Schedule S",
  CO: "DR 0104CR",
  DC: "Schedule U",
  DE: "PIT-RSS",
  GA: "Form 500 Line 18",
  HI: "Schedule CR",
  IA: "IA 130",
  ID: "Form 39R",
  IL: "Schedule CR",
  IN: "Schedule 6",
  KS: "K-40 Line 13",
  KY: "Schedule ITC",
  LA: "R-10606",
  MA: "Schedule OJC",
  MD: "502CR",
  ME: "Worksheet for Credit for Income Tax Paid to Other Jurisdictions",
  MI: "MI-1040 Line 18",
  MN: "Schedule M1CR",
  MO: "MO-CR",
  MS: "80-160",
  MT: "Schedule III",
  NC: "D-400TC",
  ND: "ND-1CR",
  NE: "Nebraska Schedule II",
  NJ: "Schedule NJ-COJ",
  NY: "IT-112-R",
  OH: "Schedule of Credits",
  OK: "511-TX",
  OR: "Schedule OR-ASC",
  PA: "Schedule G-L",
  RI: "Schedule II",
  UT: "TC-40S",
  VA: "Schedule OSC",
  VT: "IN-117",
  WI: "Schedule OS",
};

const PART_YEAR_FORM: Partial<Record<PriorityOfficialStateCode, string>> = {
  DE: "PIT-NNS",
  ID: "39NR",
  IN: "Schedule G",
  OR: "Schedule OR-ASC-NP",
};

const STATES = Object.keys(EXPECTED_FORM).filter((key): key is PriorityOfficialStateCode => key in STATE_ACROFORM_REGISTRY);

function exportWarnings(state: PriorityOfficialStateCode, residency: Residency, creditCents: number): string[] {
  const input: TaxReturnInputDraft = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 9_000_000,
        box2FedWithheldCents: 1_000_000,
        state,
        box16StateWagesCents: 9_000_000,
        box17StateWithheldCents: 300_000,
      },
    ],
    ...(residency === "full_year" ? {} : { partYearStates: [{ state, residency, apportionmentRatio: 0.5 }] }),
  });
  const result = calculateReturn(input);
  return planStatePdfExports(input, result).flatMap((plan) => {
    const credited = { ...plan.stateReturn, otherStateTaxCreditCents: creditCents };
    return plan.specs.flatMap((spec) => spec.mapFields(input, credited, result, plan.residency).warnings);
  });
}

const namesCreditForm = (warnings: readonly string[], form: string): string[] =>
  warnings.filter((warning) => warning.includes(form) && /other.state|another state|Schedule II/i.test(warning));

const attachmentWarnings = (warnings: readonly string[]): string[] =>
  warnings.filter((warning) => warning.includes("OTHER_STATE_CREDIT_ATTACHMENT_REQUIRED"));

describe("other-state tax credit attachment warnings on state exports", () => {
  it("covers every official state", () => {
    expect(Object.keys(STATE_ACROFORM_REGISTRY).sort()).toEqual(Object.keys(EXPECTED_FORM).sort());
    expect(STATES).toHaveLength(38);
  });

  for (const residency of ["full_year", "part_year", "nonresident"] as const) {
    it.each(STATES)(`names the official attachment for %s ${residency} exports with a credit`, (state) => {
      const warnings = exportWarnings(state, residency, 123_400);
      const form = (residency === "full_year" ? undefined : PART_YEAR_FORM[state]) ?? EXPECTED_FORM[state];
      expect(namesCreditForm(warnings, form)).not.toEqual([]);
      expect(attachmentWarnings(warnings).length).toBeLessThanOrEqual(1);
    });
  }

  it.each(STATES)("adds no attachment warning for %s without a credit", (state) => {
    expect(attachmentWarnings(exportWarnings(state, "full_year", 0))).toEqual([]);
  });

  it.each(["AL", "DC", "HI", "OH", "OK", "RI", "UT"] as const)("does not repeat the %s mapper's own schedule warning", (state) => {
    const warnings = exportWarnings(state, "full_year", 123_400);
    expect(attachmentWarnings(warnings)).toEqual([]);
    expect(namesCreditForm(warnings, EXPECTED_FORM[state])).toHaveLength(1);
  });
});
