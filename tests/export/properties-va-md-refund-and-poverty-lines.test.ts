import { describe, expect, it } from "vitest";
import { MD_505_FIELDS, mapMd505Fields } from "../../src/export/states/az-md-pynr-field-maps.js";
import { MD_502_FIELDS, mapMd502Fields, md502FieldsForYear } from "../../src/export/states/md-502-field-map.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { mapVa760Fields, VA_760_FIELDS } from "../../src/export/states/state-field-maps.js";
import { reconcileStateReadback } from "../../src/export/states/state-reconcile.js";
import { mapVa760PyFields, mapVa763Fields, VA_760PY_FIELDS, VA_763_FIELDS } from "../../src/export/states/va-pynr-field-maps.js";
import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const returnWith = (extra: Partial<TaxReturnInputDraft>, wagesCents: number, state: "VA" | "MD"): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state,
  roundingMode: "wholeDollar",
  w2s: [
    { id: "w", owner: "primary", employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
  ],
  ...extra,
});

const refundOf = (cents: number): Partial<TaxReturnInputDraft> => ({
  form1099Gs: [{ id: "g", owner: "primary", box1UnemploymentCents: 0, box2StateLocalRefundCents: cents, box4FederalWithholdingCents: 0 }],
  priorYearStateRefundWorksheet: {
    itemizedDeductions: true,
    itemizedExcessOverStandardCents: 900_000,
    saltPaidCents: 800_000,
    saltCapCents: 1_000_000,
  },
});

const dollars = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

const stateRow = (input: TaxReturnInputDraft) => {
  const result = calculateReturn(input);
  return { result, row: result.stateReturns?.[0] ?? result.state };
};

describe("Virginia and Maryland PDF lines for state tax refunds and the poverty level credit", () => {
  it("writes the taxable state refund on VA 760, 763, and 760PY line 6", () => {
    const refund = refundOf(200_000);
    const full = returnWith(refund, 8_000_000, "VA");
    const fullResult = stateRow(full);
    const fullText = mapVa760Fields(full, fullResult.row, fullResult.result).text;
    expect(dollars(fullText, VA_760_FIELDS.stateRefund)).toBe(2_000);
    expect(dollars(fullText, VA_760_FIELDS.federalAgi) - 2_000).toBe(dollars(fullText, VA_760_FIELDS.vaAgi));

    const nonresident: StateResidency = { state: "VA", residency: "nonresident", stateSourceIncomeCents: 4_000_000 };
    const nr = returnWith({ ...refund, partYearStates: [nonresident] }, 8_000_000, "VA");
    const nrResult = stateRow(nr);
    const nrText = mapVa763Fields(nr, nrResult.row, nrResult.result, nonresident).text;
    expect(dollars(nrText, VA_763_FIELDS.stateRefund)).toBe(2_000);
    expect(dollars(nrText, VA_763_FIELDS.vagi)).toBe(80_000);

    const partYear: StateResidency = { state: "VA", residency: "part_year", stateSourceIncomeCents: 4_000_000, residentDays: 183 };
    const py = returnWith({ ...refund, partYearStates: [partYear] }, 8_000_000, "VA");
    const pyResult = stateRow(py);
    expect(dollars(mapVa760PyFields(py, pyResult.row, pyResult.result).text, VA_760PY_FIELDS.stateRefund)).toBe(2_000);
  });

  it.each([
    ["nonresident", VA_763_FIELDS.tax],
    ["part_year", VA_760PY_FIELDS.totalTax],
  ] as const)("reconciles a %s Virginia return whose line 23 credit follows the line 18 tax", (residency, taxField) => {
    const input = returnWith(
      {
        filingStatus: "hoh",
        earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        partYearStates: [
          { state: "VA", residency, stateSourceIncomeCents: 2_400_000, ...(residency === "part_year" ? { residentDays: 300 } : {}) },
        ],
      },
      2_800_000,
      "VA",
    );
    const result = calculateReturn(input);
    const [plan] = planStatePdfExports(input, result);
    const [spec] = plan?.specs ?? [];
    if (plan === undefined || spec === undefined) throw new Error("Missing Virginia PDF plan");
    const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
    const creditCents = plan.stateReturn.lines.find((row) => row.line === "23")?.amountCents ?? 0;
    expect(creditCents).toBeGreaterThan(0);
    expect(dollars(mapped.text, taxField) * 100 - creditCents).toBe(plan.stateReturn.totalTaxCents);
    expect(() => reconcileStateReadback(spec, mapped, input, plan.stateReturn, result, plan.residency)).not.toThrow();
  });

  it("foots Form 502 lines 8 through 15 and lines 22 through 27 for every year", () => {
    runProperty({
      name: "MD 502 subtraction and credit lines foot",
      runs: 60,
      baseSeed: 0x50_2000,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "mfj"] as const),
        wagesCents: rng.pick([rng.cents(4_000, 16_000), rng.cents(30_000, 120_000)]),
        spouseWagesCents: rng.cents(1_000, 20_000),
        refundCents: rng.pick([0, rng.cents(100, 4_000)]),
      }),
      check: ({ taxYear, filingStatus, wagesCents, spouseWagesCents, refundCents }) => {
        const base = returnWith({ taxYear, filingStatus, ...(refundCents > 0 ? refundOf(refundCents) : {}) }, wagesCents, "MD");
        const [primary] = base.w2s ?? [];
        if (primary === undefined) throw new Error("Missing wage statement");
        const input: TaxReturnInputDraft =
          filingStatus === "mfj"
            ? { ...base, w2s: [primary, { ...primary, id: "s", owner: "spouse", box1WagesCents: spouseWagesCents }] }
            : base;
        const { result, row } = stateRow(input);
        const { text } = mapMd502Fields(input, row, result);
        const fields = md502FieldsForYear(taxYear);
        const at = (field: keyof typeof MD_502_FIELDS) => dollars(text, fields[field]);
        expect(at("taxableRefunds")).toBe(Math.round(refundCents / 100));
        expect(at("taxableRefunds") + at("pensionExclusion") + at("otherSubtractions") + at("twoIncomeSubtraction")).toBe(
          at("subtractionsTotal"),
        );
        expect(at("eitcNonrefundable") + at("povertyCredit") + at("otherCredits")).toBe(at("totalCredits"));
        expect(at("stateTaxAfterCredits")).toBe(Math.max(0, at("bracketTax") + at("capitalGainSurtax") - at("totalCredits")));
      },
    });
  });

  it("writes the Form 502 line 23 and Form 505 line 33 poverty level credits before the tax after credits", () => {
    const resident = returnWith({}, 1_500_000, "MD");
    const residentResult = stateRow(resident);
    const residentText = mapMd502Fields(resident, residentResult.row, residentResult.result).text;
    expect(dollars(residentText, MD_502_FIELDS.povertyCredit)).toBe(750);
    expect(dollars(residentText, MD_502_FIELDS.stateTaxAfterCredits)).toBe(0);

    const nonresident: StateResidency = { state: "MD", residency: "nonresident", stateSourceIncomeCents: 1_500_000 };
    const input = returnWith({ partYearStates: [nonresident] }, 1_500_000, "MD");
    const { result, row } = stateRow(input);
    const { text } = mapMd505Fields(input, row, result);
    const at = (field: keyof typeof MD_505_FIELDS) => dollars(text, MD_505_FIELDS[field]);
    expect(at("povertyCredit33")).toBe(750);
    expect(at("totalTax32e")).toBe(at("tax32a") + at("surtax32b") + at("capGainTax32d"));
    expect(at("taxAfterCredits37")).toBe(Math.max(0, at("totalTax32e") - at("totalCredits36")));
    expect(at("totalTaxContributions43")).toBe(row.totalTaxCents / 100);
  });
});
