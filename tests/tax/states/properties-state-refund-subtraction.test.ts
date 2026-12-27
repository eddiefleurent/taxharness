import { describe, expect, it } from "vitest";
import { DE_PIT_RES_FIELDS, mapDePitResFields, mapVtIn111Fields, VT_IN111_FIELDS } from "../../../src/export/states/de-vt-field-maps.js";
import { ID_40_FIELDS, mapId40Fields } from "../../../src/export/states/id-dc-mt-field-maps.js";
import { GA_500_FIELDS, mapGa500Fields } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { IN_IT40_FIELDS, mapInIt40Fields } from "../../../src/export/states/in-field-map.js";
import { KY_740_FIELDS, mapKy740Fields } from "../../../src/export/states/la-ky-or-field-maps.js";
import { MO_MO1040_FIELDS, mapMoMo1040Fields } from "../../../src/export/states/mo-field-map.js";
import { mapOk511Fields, OK_511_FIELDS } from "../../../src/export/states/ok-sc-wv-field-maps.js";
import { mapOr40Fields, OR_40_FIELDS } from "../../../src/export/states/or-field-map.js";
import { KS_K40_FIELDS, mapKsK40Fields, mapUtTc40Fields, UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import type { StateCode, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type Refund = { state?: string; dollars: number };

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const cents = (dollars: number) => dollars * 100;

function draft(taxYear: TaxYear, state: StateCode, wages: number, refunds: Refund[] = []): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: cents(wages), box2FedWithheldCents: 0 }],
    ...(refunds.length > 0 && {
      form1099Gs: refunds.map(({ dollars, ...issuer }, index) => ({
        id: `g${index}`,
        box2StateLocalRefundCents: cents(dollars),
        ...issuer,
      })),
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: cents(9_000),
      priorYearSaltCapCents: cents(10_000),
      priorYearItemizedExcessOverStandardCents: cents(9_000),
    }),
  };
}

const taxable = (input: TaxReturnInputDraft) => calculateReturn(input).state.taxableIncomeCents / 100;
const subtracted = (input: TaxReturnInputDraft) =>
  (calculateReturn(input).state.lines.find((row) => row.line === "REFUND-SUB")?.amountCents ?? 0) / 100;

const ALL_REFUND_STATES: readonly (readonly [StateCode, readonly TaxYear[]])[] = [
  ["ID", YEARS],
  ["IN", YEARS],
  ["KS", YEARS],
  ["KY", YEARS],
  ["MA", YEARS],
  ["ME", YEARS],
  ["MO", YEARS],
  ["MT", [2022, 2023]],
  ["NE", YEARS],
  ["NM", YEARS],
  ["OK", YEARS],
  ["UT", YEARS],
  ["VT", YEARS],
  ["WV", YEARS],
];

describe("states whose forms subtract every taxable state refund", () => {
  it("tax a return with a refund on the same income as a return without one", () => {
    runProperty({
      name: "STATE_REFUND_LEAVES_TAXABLE_INCOME_ALONE",
      runs: 140,
      baseSeed: 0x1099_0002,
      generate: (rng) => {
        const [state, years] = rng.pick(ALL_REFUND_STATES);
        return { state, taxYear: rng.pick(years), wages: rng.int(130_000, 200_000), refund: rng.int(1, 8_000) };
      },
      check: ({ state, taxYear, wages, refund }) => {
        const input = draft(taxYear, state, wages, [{ dollars: refund, state: "PA" }]);
        expect(calculateReturn(input).federal.agiCents).toBe(cents(wages + refund));
        expect(taxable(input)).toBe(taxable(draft(taxYear, state, wages)));
      },
    });
  });

  it("lists a $2,000 refund as its own line", () => {
    for (const [state, years] of ALL_REFUND_STATES) {
      if (state === "ME" || state === "VT") continue;
      expect(subtracted(draft(years[0] ?? 2025, state, 80_000, [{ dollars: 2_000 }])), state).toBe(2_000);
    }
  });

  it("keeps the refund out of Alabama income, where only the federal tax deduction still moves", () => {
    for (const taxYear of YEARS) {
      const agi = (input: TaxReturnInputDraft) => calculateReturn(input).state.lines.find((row) => row.line === "10")?.amountCents;
      expect(agi(draft(taxYear, "AL", 80_000, [{ dollars: 2_000 }]))).toBe(cents(80_000));
    }
  });

  it("leaves a refund taxed where the 2024 and later Montana forms have no line for it", () => {
    for (const taxYear of [2024, 2025, 2026] as const) {
      expect(taxable(draft(taxYear, "MT", 80_000, [{ dollars: 2_000 }]))).toBe(taxable(draft(taxYear, "MT", 82_000)));
    }
  });

  it("drops the refund from the all-income side of the Kansas and Nebraska nonresident percentages", () => {
    for (const state of ["KS", "NE"] as const) {
      const row = calculateReturn({
        ...draft(2025, "PA", 80_000, [{ dollars: 2_000, state: "PA" }]),
        partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: cents(20_000) }],
      }).stateReturns?.find((entry) => entry.code === state);
      expect(row && "apportionmentRatio" in row ? row.apportionmentRatio : undefined, state).toBe(0.25);
    }
  });
});

describe("states that treat their own refund and other states' refunds differently", () => {
  const share = (taxed: number, part: number, total: number) => Math.floor((2 * taxed * part + total) / (2 * total));

  it("subtracts only a Delaware or Oregon refund there, and only other states' refunds in Georgia", () => {
    runProperty({
      name: "STATE_REFUND_ISSUER_SHARE",
      runs: 90,
      baseSeed: 0x1099_0003,
      generate: (rng) => ({
        state: rng.pick(["DE", "OR", "GA"] as const),
        taxYear: rng.pick(YEARS),
        own: rng.int(0, 5_000),
        other: rng.int(1, 5_000),
      }),
      check: ({ state, taxYear, own, other }) => {
        const input = draft(taxYear, state, 100_000, [
          { dollars: own, state },
          { dollars: other, state: "PA" },
        ]);
        const taxed = Math.min(own + other, 9_000);
        expect(calculateReturn(input).federal.agiCents).toBe(cents(100_000 + taxed));
        const expected = share(taxed, state === "GA" ? other : own, own + other);
        expect(subtracted(input)).toBe(expected);
        expect(taxable(input)).toBe(taxable(draft(taxYear, state, 100_000 + taxed - expected)));
      },
    });
  });

  it("treats a refund with no state as the filing state's own on a single-state return", () => {
    for (const [state, amount] of [
      ["DE", 2_000],
      ["OR", 2_000],
      ["GA", 0],
    ] as const) {
      expect(subtracted(draft(2025, state, 100_000, [{ dollars: 2_000 }])), state).toBe(amount);
      expect(subtracted(draft(2025, state, 100_000, [{ dollars: 2_000, state }])), state).toBe(amount);
    }
  });

  it("gives a multistate filer no subtraction for a refund with no state", () => {
    for (const [state, incomeLine, subtractedIssuer] of [
      ["DE", "Worldwide", "DE"],
      ["OR", "34F", "OR"],
      ["GA", "Sch 3 8A", "PA"],
    ] as const) {
      const allIncome = (issuer: { state?: string }) =>
        calculateReturn({
          ...draft(2025, state, 100_000, [{ dollars: 2_000, ...issuer }]),
          partYearStates: [
            { state, residency: "part_year", residentDays: 181, stateSourceIncomeCents: cents(50_000) },
            { state: "PA", residency: "part_year", residentDays: 184, stateSourceIncomeCents: cents(50_000) },
          ],
        })
          .stateReturns?.find((entry) => entry.code === state)
          ?.lines.find((entry) => entry.line === incomeLine)?.amountCents;
      expect(allIncome({}), state).toBe(cents(102_000));
      expect(allIncome({ state: subtractedIssuer }), state).toBe(cents(100_000));
    }
  });
});

describe("the state PDFs print the refund on the subtraction line", () => {
  const cases = [
    ["UT", mapUtTc40Fields, UT_TC40_FIELDS.stateRefund, 2_000],
    ["KS", mapKsK40Fields, KS_K40_FIELDS.modifications, -2_000],
    ["MO", mapMoMo1040Fields, MO_MO1040_FIELDS.subtractionsY, 2_000],
    ["OK", mapOk511Fields, OK_511_FIELDS.schAIncomeTaxRefund13, 2_000],
    ["OK", mapOk511Fields, OK_511_FIELDS.subtractions, 2_000],
    ["KY", mapKy740Fields, KY_740_FIELDS.line8, 2_000],
    ["OR", mapOr40Fields, OR_40_FIELDS.orRefundSubtraction, 2_000],
    ["OR", mapOr40Fields, OR_40_FIELDS.otherSubtractionsAsc, 0],
    ["DE", mapDePitResFields, DE_PIT_RES_FIELDS.otherSubtractions, 2_000],
    ["DE", mapDePitResFields, DE_PIT_RES_FIELDS.pensionExclusions, 0],
    ["ID", mapId40Fields, ID_40_FIELDS.subtractions, 2_000],
    ["GA", mapGa500Fields, GA_500_FIELDS.adjustments, 0],
    ["IN", mapInIt40Fields, IN_IT40_FIELDS.deductions, 2_000],
    ["IN", mapInIt40Fields, IN_IT40_FIELDS.exemptions, 1_000],
    ["VT", mapVtIn111Fields, VT_IN111_FIELDS.vtAgiWithModifications, 80_000],
  ] as const;

  it.each(cases)("%s", (state, map, field, expected) => {
    const input = draft(2025, state, 80_000, [{ dollars: 2_000, state }]);
    const result = calculateReturn(input);
    expect(Number(map(input, result.state, result).text[field])).toBe(expected);
  });
});
