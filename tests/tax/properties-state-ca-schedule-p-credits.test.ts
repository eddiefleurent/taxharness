import { describe, expect, it } from "vitest";
import { CA_540_LINE_FIELDS } from "../../src/export/states/ca540-line-map.js";
import { mapCa540Fields } from "../../src/export/states/state-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

type CaFacts = Partial<TaxReturnInputDraft> & { wages: number; iso: number; dependents?: number; status?: "single" | "mfj" };

function caDraft({ wages, iso, dependents = 0, status = "single", ...extra }: CaFacts): TaxReturnInputDraft {
  const owners = status === "mfj" ? (["primary", "spouse"] as const) : (["primary"] as const);
  return {
    taxYear: 2025,
    filingStatus: status,
    state: "CA",
    roundingMode: "wholeDollar",
    isoBargainElementCents: iso * 100,
    w2s: owners.map((owner) => ({
      id: owner,
      owner,
      employer: "Synthetic Employer",
      box1WagesCents: (wages * 100) / owners.length,
      box2FedWithheldCents: 0,
      state: "CA",
      box16StateWagesCents: (wages * 100) / owners.length,
      box17StateWithheldCents: 0,
    })),
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: Array.from({ length: dependents }, () => ({ qualifyingChildUnder17: true, age: 7 })),
    },
    ...extra,
  };
}

const dollars = (state: StateReturnResult | undefined, id: string): number =>
  (state?.lines.find((row) => row.line === id)?.amountCents ?? 0) / 100;

function resident(facts: CaFacts): StateReturnResult {
  const result = calculateReturn(caDraft(facts));
  expect(result.invariants).toEqual([]);
  return result.state;
}

function halfYear540Nr(facts: CaFacts): StateReturnResult {
  const result = calculateReturn(caDraft({ ...facts, partYearStates: [{ state: "CA", residency: "part_year", apportionmentRatio: 0.5 }] }));
  expect(result.invariants).toEqual([]);
  const row = result.stateReturns?.find((entry) => entry.code === "CA");
  expect(row?.formName).toBe("Form 540NR");
  return row as StateReturnResult;
}

const CHILD_CARE = { dependentCareExpensesCents: 300_000, dependentCareQualifyingPersons: 1 } as const;

describe("California exemption credits under Schedule P", () => {
  it("leaves an AMT filer owing tentative minimum tax less full exemption credits in every published year", () => {
    for (const [taxYear, status, wages, iso, dependents, tentativeMinimumTax, exemptionCredits] of [
      [2022, "single", 120_000, 190_010, 0, 15_782, 140],
      [2023, "single", 120_000, 200_000, 0, 16_298, 144],
      [2024, "single", 120_000, 200_000, 0, 16_097, 149],
      [2025, "mfj", 200_000, 250_000, 0, 22_843, 306],
      [2025, "mfj", 200_000, 250_000, 2, 22_843, 1_256],
      [2025, "single", 260_000, 500_000, 1, 53_200, 580],
    ] as const) {
      const state = resident({ taxYear, status, wages, iso, dependents });
      expect(dollars(state, "61")).toBeGreaterThan(0);
      expect(dollars(state, "31") + dollars(state, "61")).toBe(tentativeMinimumTax);
      expect(dollars(state, "32")).toBe(exemptionCredits);
      expect(dollars(state, "64")).toBe(tentativeMinimumTax - exemptionCredits);
    }
  });

  it("never lets ISO income change exemption credits, and each exemption lowers tax by its printed Form 540 amount", () => {
    runProperty({
      name: "CA_SCHEDULE_P_EXEMPTION_CREDITS_OUTSIDE_TMT_LIMIT",
      runs: 40,
      baseSeed: 0xca_c1_2025,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj"] as const),
        wages: rng.int(50_000, 125_000) * 2,
        iso: rng.int(0, 600_000),
        dependents: rng.int(0, 4),
        senior: rng.bool(0.5),
      }),
      check: ({ status, wages, iso, dependents, senior }) => {
        const age = { primaryAge: senior ? 70 : 40 };
        const printedCredits = 153 * ((status === "mfj" ? 2 : 1) + (senior ? 1 : 0)) + 475 * dependents;
        const withIso = resident({ status, wages, iso, dependents, ...age });
        expect(dollars(withIso, "32")).toBe(printedCredits);
        expect(dollars(resident({ status, wages, iso: 0, dependents, ...age }), "32")).toBe(printedCredits);
        const fewer = resident({ status, wages, iso, primaryAge: 40 });
        expect(dollars(fewer, "64") - dollars(withIso, "64")).toBe(475 * dependents + (senior ? 153 : 0));
      },
    });
  });

  it("limits only the code 232 child care credit to Form 540 line 35 over tentative minimum tax", () => {
    for (const [iso, childCareCredit, amt, totalTax] of [
      [0, 204, 0, 887],
      [46_000, 204, 0, 887],
      [47_000, 158, 0, 933],
      [49_000, 18, 0, 1_073],
      [50_000, 0, 0, 1_091],
      [60_000, 0, 0, 1_091],
      [65_000, 0, 321, 1_412],
      [75_000, 0, 1_021, 2_112],
    ] as const) {
      const state = resident({ status: "mfj", wages: 90_000, iso, dependents: 1, ...CHILD_CARE });
      expect(["31", "32", "40", "61", "64"].map((id) => dollars(state, id))).toEqual([1_872, 781, childCareCredit, amt, totalTax]);
    }
  });

  it("starts the Form 540NR limit from line 42, after prorated exemption credits", () => {
    for (const [iso, childCareCredit] of [
      [0, 102],
      [45_000, 102],
      [55_000, 0],
      [75_000, 0],
    ] as const) {
      const row = halfYear540Nr({ status: "mfj", wages: 90_000, iso, dependents: 1, ...CHILD_CARE });
      expect(["37", "39", "41"].map((id) => dollars(row, id))).toEqual([935, 391, childCareCredit]);
      expect(dollars(row, "NR AMT") > 0).toBe(iso === 75_000);
      expect(row.totalTaxCents / 100).toBe(544 - childCareCredit + dollars(row, "NR AMT"));
    }
    runProperty({
      name: "CA_540NR_EXEMPTION_CREDITS_OUTSIDE_TMT_LIMIT",
      runs: 30,
      baseSeed: 0xca_c2_2025,
      generate: (rng) => ({ wages: rng.int(50_000, 125_000) * 2, iso: rng.int(0, 600_000), pairs: rng.int(1, 3) }),
      check: ({ wages, iso, pairs }) => {
        const none = halfYear540Nr({ wages, iso });
        const some = halfYear540Nr({ wages, iso, dependents: pairs * 2 });
        expect(dollars(some, "39") - dollars(none, "39")).toBe(475 * pairs);
        expect((none.totalTaxCents - some.totalTaxCents) / 100).toBe(475 * pairs);
      },
    });
  });

  it("enters the full exemption amount on line 32 and floors line 33 at zero when credits exceed tax, with AMT still due", () => {
    const facts: CaFacts = { wages: 30_000, iso: 200_000, dependents: 3 };
    const result = calculateReturn(caDraft(facts));
    expect(dollars(result.state, "31")).toBeLessThan(1_578);
    expect(dollars(result.state, "32")).toBe(1_578);
    expect(dollars(result.state, "64")).toBe(dollars(result.state, "61"));
    expect(dollars(result.state, "61")).toBe(9_608 - dollars(result.state, "31"));
    const { text } = mapCa540Fields(caDraft(facts), result.state, result);
    expect(text[CA_540_LINE_FIELDS.exemptionCredits]).toBe("1578");
    expect(text[CA_540_LINE_FIELDS.taxAfterExemptions]).toBe("0");
    expect(text[CA_540_LINE_FIELDS.taxLine35]).toBe("0");
  });
});
