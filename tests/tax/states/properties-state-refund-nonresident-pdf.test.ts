import { describe, expect, it } from "vitest";
import { MO_MO1040_FIELDS } from "../../../src/export/states/mo-field-map.js";
import { KY_740NP_FIELDS } from "../../../src/export/states/ne-ky-in-field-maps.js";
import { OK_511NR_FIELDS } from "../../../src/export/states/pynr-al-la-ok-field-maps.js";
import { ID_43_FIELDS } from "../../../src/export/states/pynr-hi-id-field-maps.js";
import { KS_S_PARTB_FIELDS, MO_NRI_FIELDS } from "../../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../../src/export/states/state-acroform-registry.js";
import { KS_K40_FIELDS, UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import type { TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const REFUND_STATES = ["AL", "DE", "GA", "ID", "IN", "KS", "KY", "MA", "ME", "MO", "MT", "NE", "NM", "OK", "OR", "UT", "VT", "WV"] as const;
type RefundState = (typeof REFUND_STATES)[number];

const cents = (dollars: number) => dollars * 100;

function nonresidentReturn(state: RefundState, wages: number, sourceWages: number, refund: number, municipal = 0) {
  const input: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: cents(wages),
        box2FedWithheldCents: 0,
        state,
        box16StateWagesCents: cents(sourceWages),
        box17StateWithheldCents: 0,
      },
    ],
    form1099Ints:
      municipal > 0 ? [{ id: "m", payer: "Synthetic City", box1InterestCents: 0, box8TaxExemptInterestCents: cents(municipal) }] : [],
    form1099Gs: [{ id: "g", state, box2StateLocalRefundCents: cents(refund) }],
    priorYearItemizedDeductions: true,
    priorYearSaltPaidCents: cents(9_000),
    priorYearSaltCapCents: cents(10_000),
    priorYearItemizedExcessOverStandardCents: cents(9_000),
    partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: cents(sourceWages) }],
  };
  const result = calculateReturn(input);
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === state);
  if (!plan) throw new Error(`missing ${state} plan`);
  const mapped = plan.specs.map((spec) => {
    const values = spec.mapFields(input, plan.stateReturn, result, plan.residency);
    reconcileStateReadback(spec, values, input, plan.stateReturn, result, plan.residency);
    return values;
  });
  const text: Record<string, string> = Object.assign({}, ...mapped.map((values) => values.text));
  return { text, warnings: mapped.flatMap((values) => values.warnings), taxCents: plan.stateReturn.totalTaxCents };
}

describe("nonresident PDFs divide by all-source income after the refund is subtracted", () => {
  const forms = [
    ["KS", KS_S_PARTB_FIELDS.b22KsAgi, KS_S_PARTB_FIELDS.b23AllocationPct, 4],
    ["MO", MO_NRI_FIELDS.totalAgiY, MO_NRI_FIELDS.moPercentY, 0],
    ["OK", OK_511NR_FIELDS.pctFed17b, OK_511NR_FIELDS.taxPct17, 2],
    ["ID", ID_43_FIELDS.adjustedIncome31A, ID_43_FIELDS.idahoPct38, 2],
  ] as const;

  it.each(forms)("%s", (state, totalField, percentField, decimals) => {
    runProperty({
      name: `${state} nonresident percentage after a state refund`,
      runs: 12,
      baseSeed: 5_600 + state.charCodeAt(0),
      generate: (rng) => ({ wages: rng.int(60_000, 140_000), share: rng.int(10, 90), refund: rng.int(500, 6_000) }),
      check: ({ wages, share, refund }) => {
        const source = Math.round((wages * share) / 100);
        const { text } = nonresidentReturn(state, wages, source, refund);
        expect(Number(text[totalField])).toBe(wages);
        expect(Math.abs(Number(text[percentField]) - (source / wages) * 100)).toBeLessThanOrEqual(0.51 / 10 ** decimals);
      },
    });
  });

  it.each(REFUND_STATES)("%s passes the strict export check with a refund", (state) => {
    expect(nonresidentReturn(state, 80_000, 20_000, 2_000).taxCents).toBeGreaterThan(0);
  });

  it("Kentucky keeps the refund in federal Column A and leaves it out of Kentucky Column B", () => {
    runProperty({
      name: "KY 740-NP lines 7, 8, 33 and 34 with a state refund",
      runs: 12,
      baseSeed: 5_740,
      generate: (rng) => ({ wages: rng.int(60_000, 140_000), share: rng.int(10, 90), refund: rng.int(500, 6_000) }),
      check: ({ wages, share, refund }) => {
        const source = Math.round((wages * share) / 100);
        const { text } = nonresidentReturn("KY", wages, source, refund);
        const F = KY_740NP_FIELDS;
        expect([text[F.federalAgi8], text[F.sectionB33A]].map(Number)).toEqual([wages + refund, wages + refund]);
        expect([text[F.kyAgi9], text[F.sectionB33B]].map(Number)).toEqual([source, source]);
        for (const percent of [text[F.percentage7], text[F.sectionB34]]) {
          expect(Math.abs(Number(percent) - (source / (wages + refund)) * 100)).toBeLessThanOrEqual(0.0051);
        }
      },
    });
  });

  it("Idaho tax on a nonresident does not change when only the refund is added", () => {
    for (const refund of [1_000, 2_000, 4_000]) {
      expect(nonresidentReturn("ID", 80_000, 20_000, refund).taxCents).toBe(cents(798));
    }
  });

  it("prints the refund as a subtraction even when a larger addition offsets it", () => {
    const missouri = nonresidentReturn("MO", 60_000, 20_000, 2_000, 5_000).text;
    const M = MO_MO1040_FIELDS;
    expect([M.additionsY, M.totalIncomeY, M.subtractionsY, M.moAgiY].map((field) => Number(missouri[field]))).toEqual([
      5_000, 67_000, 2_000, 65_000,
    ]);
    const idaho = nonresidentReturn("ID", 60_000, 20_000, 2_000, 5_000).text;
    const I = ID_43_FIELDS;
    expect([I.fedAgi28A, I.additions29A, I.subtractions30A, I.adjustedIncome31A].map((field) => Number(idaho[field]))).toEqual([
      62_000, 5_000, 2_000, 65_000,
    ]);
    expect(nonresidentReturn("OK", 100_000, 20_000, 2_000, 5_000).warnings.join()).toContain("$2000 in the federal column of Line 5");
  });

  it("prints the Missouri federal tax percentage for line 6 income after the refund", () => {
    const M = MO_MO1040_FIELDS;
    const bandOf = (income: number) => (income <= 25_000 ? 35 : income <= 50_000 ? 25 : income <= 100_000 ? 15 : income <= 125_000 ? 5 : 0);
    const worked = nonresidentReturn("MO", 97_000, 20_000, 2_000, 2_000).text;
    expect([worked[M.moAgiTotal], worked[M.fedTaxPct]]).toEqual(["99000", "15"]);
    runProperty({
      name: "MO-1040 line 12 percentage on nonresident returns",
      runs: 40,
      baseSeed: 5_812,
      generate: (rng) => ({ wages: rng.int(20_000, 130_000), refund: rng.int(500, 6_000), municipal: rng.int(0, 6_000) }),
      check: ({ wages, refund, municipal }) => {
        const { text } = nonresidentReturn("MO", wages, Math.round(wages / 4), refund, municipal);
        expect(Number(text[M.fedTaxPct])).toBe(bandOf(wages + municipal));
      },
    });
  });

  it("prints the refund on each form's subtraction line", () => {
    expect(nonresidentReturn("KS", 80_000, 20_000, 2_000).text[KS_K40_FIELDS.modifications]).toBe("-2000");
    expect(nonresidentReturn("ID", 80_000, 20_000, 2_000).text[ID_43_FIELDS.subtractions30A]).toBe("2000");
    expect(nonresidentReturn("UT", 80_000, 20_000, 2_000).text[UT_TC40_FIELDS.stateRefund]).toBe("2000");
    expect(nonresidentReturn("OK", 80_000, 20_000, 2_000).warnings.join()).toContain("$2000 in the federal column of Line 5");
  });
});
