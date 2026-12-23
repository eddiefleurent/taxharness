import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const base = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "wholeDollar",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme",
      box1WagesCents: 8_500_000,
      box2FedWithheldCents: 900_000,
      state: "CA",
      box16StateWagesCents: 8_500_000,
      box17StateWithheldCents: 400_000,
    },
  ],
} as const;

function run(extra: Record<string, unknown>) {
  const input = TaxReturnInputSchema.parse({ ...base, ...extra });
  const result = calculateReturn(input);
  return { input, result, codes: result.warnings.map((w) => w.code) };
}

const ny = { state: "NY", residency: "part_year", apportionmentRatio: 0.5 };
const ca = { state: "CA", residency: "full_year" };

describe("state versus partYearStates scope", () => {
  it("warns when state has W-2 evidence but is missing from partYearStates", () => {
    const { codes, result } = run({ state: "CA", partYearStates: [ny] });
    expect(codes).toContain("STATE_NOT_IN_PART_YEAR_STATES");
    expect(result.stateReturns?.map((s) => s.code)).toEqual(["NY"]);
    const message = result.warnings.find((w) => w.code === "STATE_NOT_IN_PART_YEAR_STATES")!.message;
    expect(message).toContain("CA");
    expect(message).toContain("NY");
  });

  it("stays silent when state is listed, absent, or has no matching W-2", () => {
    expect(run({ state: "CA", partYearStates: [ca, ny] }).codes).not.toContain("STATE_NOT_IN_PART_YEAR_STATES");
    expect(run({ state: "none", partYearStates: [ny] }).codes).not.toContain("STATE_NOT_IN_PART_YEAR_STATES");
    expect(run({ state: "CA" }).codes).not.toContain("STATE_NOT_IN_PART_YEAR_STATES");
    expect(run({ state: "NC", partYearStates: [ny] }).codes).not.toContain("STATE_NOT_IN_PART_YEAR_STATES");
  });

  it("keeps filing plan state count aligned with the states actually calculated", () => {
    const both = run({ state: "CA", partYearStates: [ca, ny] });
    const bothPlan = buildFilingPlan(both.input, both.result).options.find((o) => o.id === "freetaxusa")!;
    expect(both.result.stateReturns?.map((s) => s.code).sort()).toEqual(["CA", "NY"]);
    expect(bothPlan.estimatedCostUsd).toContain("2 states");

    const omitted = run({ state: "CA", partYearStates: [ny] });
    const omittedPlan = buildFilingPlan(omitted.input, omitted.result).options.find((o) => o.id === "freetaxusa")!;
    expect(omittedPlan.estimatedCostUsd).toContain("1 state:");
    expect(omittedPlan.estimatedCostUsd).toContain("NY");
  });
});
