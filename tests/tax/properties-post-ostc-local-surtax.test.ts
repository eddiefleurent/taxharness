import { describe, expect, it } from "vitest";
import { IA_126_FIELDS, mapIa126Fields, mapIa1040FieldsPyNr } from "../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { IA_1040_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { d } from "../../src/tax/core/index.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/apportionment.js";
import { IA_STATE_MODULE } from "../../src/tax/states/jurisdictions/ia.js";
import { NY_STATE_MODULE } from "../../src/tax/states/jurisdictions/ny.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

function w2(
  id: string,
  state: FilingStateCode,
  box1WagesCents: number,
  box16StateWagesCents = box1WagesCents,
  box17StateWithheldCents = Math.round(box16StateWagesCents * 0.05),
) {
  return {
    id,
    owner: "primary" as const,
    employer: `${state} Employer`,
    box1WagesCents,
    box2FedWithheldCents: Math.round(box1WagesCents * 0.18),
    state,
    box16StateWagesCents,
    box17StateWithheldCents,
  };
}

function lineAmount(lines: readonly { line: string; amountCents: number }[] | undefined, line: string): number {
  return lines?.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("Post-OSTC local surtax adjustment for Iowa and New York", () => {
  it("reduces Iowa full-year line 19, line 5, localTaxCents, totalTaxCents, and summary by exact surtax savings after IA 130 OSTC", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      iaSchoolDistrictCode: "1737",
      iaSchoolDistrictSurtaxRate: 0.1,
      w2s: [w2("w1", "IA", d(300_000), d(80_000)), w2("w2", "MN", 0, d(220_000))],
      partYearStates: [
        { state: "IA", residency: "full_year" },
        { state: "MN", residency: "nonresident", stateSourceIncomeCents: d(220_000) },
      ],
    };

    const baselineNoOstc = calculateReturn({ ...draft, w2s: [w2("w1", "IA", d(300_000), d(300_000))], partYearStates: undefined });
    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);

    const ia = result.stateReturns?.find((r) => r.code === "IA");
    if (!ia) throw new Error("missing IA state return");

    const preOstcStateTax = lineAmount(baselineNoOstc.state.lines, "4") - lineAmount(baselineNoOstc.state.lines, "4a");
    const preOstcSurtax = baselineNoOstc.state.localTaxCents ?? 0;
    const ostc = ia.otherStateTaxCreditCents;
    expect(ostc).toBeGreaterThan(d(7_000));

    const expectedPostOstcSurtax = Math.round(Math.max(0, preOstcStateTax - ostc) * 0.1);
    const expectedReduction = preOstcSurtax - expectedPostOstcSurtax;
    expect(expectedReduction).toBeGreaterThan(0);

    expect(lineAmount(ia.lines, "19")).toBe(expectedPostOstcSurtax);
    expect(ia.localTaxCents).toBe(expectedPostOstcSurtax);
    expect(lineAmount(ia.lines, "5")).toBe(baselineNoOstc.state.totalTaxCents - expectedReduction);
    expect(ia.totalTaxCents).toBe(ia.apportionedTaxBeforeCreditsCents - ostc - expectedReduction);
    expect(ia.localSurtaxOstcAdjustmentCents).toBe(expectedReduction);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalLocalTaxCents).toBe(
      (result.stateReturns ?? []).reduce((sum, r) => sum + (r.localTaxCents ?? 0), 0),
    );

    const receipt = buildCalculationReceipts(draft, result).receipts.find((r) => r.id === "state.IA");
    const surtaxStep = receipt?.steps.find((s) => s.label.includes("local surtax reduction"));
    expect(surtaxStep?.amountCents).toBe(-expectedReduction);
  });

  it("reduces Iowa full-year surtax by exactly $800 when $8,000 IA 130 OSTC applies at 10% surtax rate", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      iaSchoolDistrictCode: "1737",
      iaSchoolDistrictSurtaxRate: 0.1,
      w2s: [w2("w1", "IA", d(300_000))],
    };
    const single = calculateReturn(input);
    const preTax = lineAmount(single.state.lines, "4") - lineAmount(single.state.lines, "4a");
    const preSurtax = single.state.localTaxCents ?? 0;
    const adjusted = IA_STATE_MODULE.adjustAfterOtherStateCredit?.({
      input: TaxReturnInputSchema.parse(input),
      residency: "full_year",
      state: single.state,
      otherStateTaxCreditCents: d(8_000),
      ostcEligibleTaxCents: preTax,
      math: makeLineMath("cents"),
    });
    expect(adjusted?.deltaCents).toBe(d(800));
    expect(adjusted?.localTaxCents).toBe(preSurtax - d(800));
    expect(lineAmount(adjusted?.lines, "19")).toBe(preSurtax - d(800));
    expect(lineAmount(adjusted?.lines, "5")).toBe(single.state.totalTaxCents - d(800));
  });

  it("reduces Iowa part-year IA 126 line 19, localTaxCents, totalTaxCents, and receipt step after OSTC", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      iaSchoolDistrictCode: "1737",
      iaSchoolDistrictSurtaxRate: 0.1,
      iaEmsSurtaxRate: 0.01,
      w2s: [w2("w1", "IA", d(120_000), d(80_000)), w2("w2", "MN", d(80_000), d(100_000))],
      partYearStates: [
        { state: "IA", residency: "part_year", stateSourceIncomeCents: d(120_000) },
        { state: "MN", residency: "part_year", stateSourceIncomeCents: d(120_000) },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const ia = result.stateReturns?.find((r) => r.code === "IA");
    if (!ia) throw new Error("missing IA part-year state return");

    const apportionedStateTax = lineAmount(ia.lines, "Tax");
    const ostc = ia.otherStateTaxCreditCents;
    expect(ostc).toBeGreaterThan(0);

    const expectedPostOstcSurtax = Math.round(Math.max(0, apportionedStateTax - ostc) * 0.11);
    const preOstcSurtax = Math.round(apportionedStateTax * 0.11);
    const expectedReduction = preOstcSurtax - expectedPostOstcSurtax;
    expect(expectedReduction).toBeGreaterThan(0);

    expect(lineAmount(ia.lines, "19")).toBe(expectedPostOstcSurtax);
    expect(ia.localTaxCents).toBe(expectedPostOstcSurtax);
    expect(ia.localSurtaxOstcAdjustmentCents).toBe(expectedReduction);
    const pdf = mapIa1040FieldsPyNr(draft, ia, result).text;
    const cents = (field: string) => Number(pdf[field]) * 100 + Number(pdf[`${field} (cents)`]);
    expect(cents(IA_1040_FIELDS.balanceAfterPartYear)).toBe(apportionedStateTax);
    expect(cents(IA_1040_FIELDS.balanceAfterOtherState)).toBe(apportionedStateTax - ostc);
    expect(cents(IA_1040_FIELDS.totalStateLocal)).toBe(ia.totalTaxCents);
    const schedule = mapIa126Fields(draft, ia, result).text;
    const credit = IA_126_FIELDS.nonresidentCreditLine34;
    expect(Number(schedule[credit]) * 100 + Number(schedule[`${credit} (cents)`])).toBe(lineAmount(ia.lines, "Full") - apportionedStateTax);
    expect(ia.totalTaxCents).toBe(Math.max(0, apportionedStateTax - ostc) + expectedPostOstcSurtax);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalLocalTaxCents).toBe(
      (result.stateReturns ?? []).reduce((sum, r) => sum + (r.localTaxCents ?? 0), 0),
    );

    const receipt = buildCalculationReceipts(draft, result).receipts.find((r) => r.id === "state.IA");
    const surtaxStep = receipt?.steps.find((s) => s.label.includes("local surtax reduction"));
    expect(surtaxStep?.amountCents).toBe(-expectedReduction);
  });

  it("reduces New York part-year Form IT-360.1 Yonkers surcharge, localTaxCents, and totalTaxCents after IT-112-R OSTC without reducing NYC tax", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      nyLocalResidency: { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
      w2s: [w2("w1", "NY", d(150_000), d(150_000)), w2("w2", "NJ", d(150_000), d(150_000))],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: d(220_000) },
        { state: "NJ", residency: "nonresident", stateSourceIncomeCents: d(150_000) },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const ny = result.stateReturns?.find((r) => r.code === "NY");
    if (!ny) throw new Error("missing NY part-year state return");

    const ostc = ny.otherStateTaxCreditCents;
    expect(ostc).toBeGreaterThan(0);

    const baseTax = lineAmount(ny.lines, "44");
    const preYonkersTax = Math.round((Math.round(baseTax / 2) * 1_675) / 10_000);
    const expectedPostYonkers = Math.round((Math.round(Math.max(0, baseTax - ostc) / 2) * 1_675) / 10_000);
    const expectedReduction = preYonkersTax - expectedPostYonkers;
    expect(expectedReduction).toBeGreaterThan(0);

    expect(lineAmount(ny.lines, "360.1-yonkers")).toBe(expectedPostYonkers);
    expect(lineAmount(ny.lines, "360.1-total")).toBe(expectedPostYonkers);
    expect(ny.localTaxCents).toBe(expectedPostYonkers);
    expect(ny.localSurtaxOstcAdjustmentCents).toBe(expectedReduction);
    expect(ny.yonkersOstcAdjustmentCents).toBe(expectedReduction);
    expect(ny.totalTaxCents).toBe(ny.apportionedTaxBeforeCreditsCents - ostc - expectedReduction);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalLocalTaxCents).toBe(
      (result.stateReturns ?? []).reduce((sum, r) => sum + (r.localTaxCents ?? 0), 0),
    );

    const receipt = buildCalculationReceipts(draft, result).receipts.find((r) => r.id === "state.NY");
    const yonkersStep = receipt?.steps.find((s) => s.label.includes("Yonkers surcharge reduction"));
    expect(yonkersStep?.amountCents).toBe(-expectedReduction);

    const withNycToo: TaxReturnInputDraft = {
      ...draft,
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3, yonkersPartYearResident: true, yonkersMonthsResident: 6 },
    };
    const bothResult = calculateReturn(withNycToo);
    const nyBoth = bothResult.stateReturns?.find((r) => r.code === "NY");
    const nycOnlyResult = calculateReturn({ ...draft, nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 3 } });
    const nyNycOnly = nycOnlyResult.stateReturns?.find((r) => r.code === "NY");
    const nycTax = lineAmount(nyNycOnly?.lines, "360.1-nyc");
    expect(nycTax).toBeGreaterThan(0);
    expect(nyNycOnly?.localSurtaxOstcAdjustmentCents).toBeUndefined();
    expect(lineAmount(nyBoth?.lines, "360.1-nyc")).toBe(nycTax);
    const line71bSchoolCredit = 16_008;
    expect(nyNycOnly?.refundableCreditsCents).toBe(line71bSchoolCredit);
    const combinedYonkers = Math.round((Math.round((baseTax - ostc - line71bSchoolCredit) / 2) * 1_675) / 10_000);
    expect(lineAmount(nyBoth?.lines, "360.1-yonkers")).toBe(combinedYonkers);
    expect(lineAmount(nyBoth?.lines, "360.1-total")).toBe(nycTax + combinedYonkers);
    expect(nyBoth?.localTaxCents).toBe(nycTax + combinedYonkers);
  });

  it("reduces part-year Yonkers surcharge by $1,005 on a $6,000 IT-112-R OSTC and clamps at zero when OSTC exceeds base", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      nyLocalResidency: { yonkersPartYearResident: true, yonkersPartYearNetStateTaxCents: d(10_000) },
      w2s: [w2("w1", "NY", d(200_000))],
    };
    const single = calculateReturn(input);
    const statutoryLines = [
      { line: "360.1-nyc", label: "NYC", amountCents: d(2_000) },
      { line: "360.1-yonkers", label: "Yonkers", amountCents: d(1_675) },
      { line: "360.1-total", label: "Total", amountCents: d(3_675) },
    ];
    const baseStatutory = {
      formName: "Form IT-203",
      taxableIncomeCents: single.state.taxableIncomeCents,
      totalTaxCents: d(13_675),
      localTaxCents: d(3_675),
      lines: statutoryLines,
      paymentLines: { withholding: "62", estimated: "65", refund: "68", owed: "70" },
    };

    const res6k = NY_STATE_MODULE.adjustAfterOtherStateCredit?.({
      input: TaxReturnInputSchema.parse(input),
      residency: "part_year",
      state: single.state,
      statutory: baseStatutory,
      otherStateTaxCreditCents: d(6_000),
      ostcEligibleTaxCents: d(10_000),
      math: makeLineMath("cents"),
    });
    expect(res6k?.deltaCents).toBe(d(1_005));
    expect(lineAmount(res6k?.statutoryLines, "360.1-yonkers")).toBe(d(670));
    expect(lineAmount(res6k?.statutoryLines, "360.1-nyc")).toBe(d(2_000));
    expect(lineAmount(res6k?.statutoryLines, "360.1-total")).toBe(d(2_670));

    const resClamp = NY_STATE_MODULE.adjustAfterOtherStateCredit?.({
      input: TaxReturnInputSchema.parse(input),
      residency: "part_year",
      state: single.state,
      statutory: baseStatutory,
      otherStateTaxCreditCents: d(15_000),
      ostcEligibleTaxCents: d(10_000),
      math: makeLineMath("cents"),
    });
    expect(resClamp?.deltaCents).toBe(d(1_675));
    expect(lineAmount(resClamp?.statutoryLines, "360.1-yonkers")).toBe(0);
    expect(lineAmount(resClamp?.statutoryLines, "360.1-nyc")).toBe(d(2_000));
    expect(lineAmount(resClamp?.statutoryLines, "360.1-total")).toBe(d(2_000));
  });

  it("updates full-year New York Yonkers lines 55, 58, localTaxCents, totalTaxCents, and summary consistently without reducing MCTMT", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NY",
      nyLocalResidency: { yonkersFullYearResident: true, mctmtZone: "zone2" },
      w2s: [w2("w1", "NY", d(120_000), d(70_000)), w2("w2", "CA", 0, d(50_000))],
      scheduleCNetProfitCents: d(80_000),
      partYearStates: [
        { state: "NY", residency: "full_year" },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: d(50_000) },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const ny = result.stateReturns?.find((r) => r.code === "NY");
    if (!ny) throw new Error("missing NY full-year state return");

    const line46 = lineAmount(ny.lines, "46");
    const mctmt = lineAmount(ny.lines, "54b");
    expect(mctmt).toBeGreaterThan(0);
    const ostc = ny.otherStateTaxCreditCents;
    const preYonkers = Math.round((line46 * 1_675) / 10_000);
    const postYonkers = Math.round((Math.max(0, line46 - ostc) * 1_675) / 10_000);
    const expectedReduction = preYonkers - postYonkers;
    expect(expectedReduction).toBeGreaterThan(0);

    expect(lineAmount(ny.lines, "55")).toBe(postYonkers);
    expect(lineAmount(ny.lines, "58")).toBe(postYonkers + mctmt);
    expect(ny.localTaxCents).toBe(postYonkers + mctmt);
    expect(ny.localSurtaxOstcAdjustmentCents).toBe(expectedReduction);
    expect(ny.yonkersOstcAdjustmentCents).toBe(expectedReduction);
    expect(ny.totalTaxCents).toBe(ny.apportionedTaxBeforeCreditsCents - ostc - expectedReduction);
    expect(summarizeMultiStateReturns(result.stateReturns ?? []).totalLocalTaxCents).toBe(postYonkers + mctmt);
  });
});
