import { describe, expect, it } from "vitest";
import { mapOr40NFields, mapOr40PFields, OR_40N_FIELDS, OR_40P_FIELDS } from "../../src/export/states/pynr-or-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type Residency = "part_year" | "nonresident";

function draft(residency: Residency, wageCents: number, extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "OR",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wageCents,
        box2FedWithheldCents: 0,
        state: "OR",
        box16StateWagesCents: Math.floor(wageCents / 2),
        box17StateWithheldCents: 0,
      },
    ],
    partYearStates: [
      { state: "OR", residency, startDate: "2025-01-01", endDate: "2025-06-30", residentDays: 181, apportionmentRatio: 0.5 },
    ],
    ...extra,
  };
}

function exportOr(residency: Residency, input: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(input);
  const result = calculateReturn(parsed);
  const state = result.stateReturns?.[0] ?? result.state!;
  const entry = parsed.partYearStates?.[0];
  const map = residency === "part_year" ? mapOr40PFields : mapOr40NFields;
  const fields = residency === "part_year" ? OR_40P_FIELDS : OR_40N_FIELDS;
  const text = map(parsed, state, result, entry).text;
  return {
    federal: result.federal,
    subtraction: Number(text[fields.federalTaxSubtraction]),
    standardDeduction: Number(text[fields.standardDeduction]),
  };
}

const dollars = (cents: number): number => Math.round(cents / 100);
const RESIDENCIES = ["part_year", "nonresident"] as const;

describe("OR-40-P and OR-40-N federal tax subtraction", () => {
  it("Property: a Roth excess-contribution tax leaves the printed subtraction and standard deduction unchanged", () => {
    runProperty({
      name: "OR PY/NR PDF subtraction ignores Roth excess-contribution tax",
      baseSeed: 0x0e_5329,
      runs: 30,
      generate: (rng) => ({
        residency: rng.pick(RESIDENCIES),
        wageCents: rng.int(d(30_000), d(60_000)),
        excessCents: rng.int(d(8_000), d(50_000)),
      }),
      check: ({ residency, wageCents, excessCents }) => {
        const baseline = exportOr(residency, draft(residency, wageCents));
        const penalized = exportOr(
          residency,
          draft(residency, wageCents, { form5329: { primaryRothIraExcess: { priorYearExcessCents: excessCents } } }),
        );
        expect(penalized.federal.totalTaxCents).toBeGreaterThan(baseline.federal.totalTaxCents);
        expect(baseline.federal.totalTaxCents).toBeLessThan(d(8_500));
        expect(penalized.subtraction).toBe(dollars(baseline.federal.totalTaxCents));
        expect(penalized.standardDeduction).toBe(baseline.standardDeduction);
      },
    });
  });

  it("nets refundable education credit out of the printed subtraction on both forms", () => {
    for (const residency of RESIDENCIES) {
      const { federal, subtraction } = exportOr(
        residency,
        draft(residency, d(50_000), {
          form5329: { primaryRothIraExcess: { priorYearExcessCents: d(57_000) } },
          form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: d(4_000) }] },
        }),
      );
      const excessTaxCents = d(3_000);
      const refundableAotcCents = d(1_000);
      expect(federal.educationRefundableCreditCents).toBe(refundableAotcCents);
      expect(subtraction).toBe(dollars(federal.totalTaxCents - excessTaxCents - refundableAotcCents));
    }
  });
});
