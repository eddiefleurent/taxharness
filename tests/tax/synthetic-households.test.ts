import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { type HouseholdOracle, householdById, SYNTHETIC_HOUSEHOLDS } from "../helpers/synthetic-household-catalog.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const clone = <T>(value: T): T => structuredClone(value);

const codes = (result: TaxCalculationResult): string[] => result.warnings.map((warning) => warning.code).sort();

const transferAmount = (result: TaxCalculationResult, form: string, line: string): number | undefined =>
  buildFilingTransferSheet(result).find((row) => row.form === form && row.line === line)?.amountCents;

const assertHousehold = (oracle: HouseholdOracle): TaxCalculationResult => {
  const result = calculateReturn(oracle.input);
  const mode = oracle.input.roundingMode ?? "cents";
  const fields = mapForm1040Fields(oracle.input, result);
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);

  const { allowableCapitalGainLossCents, shortTermCarryforwardCents, longTermCarryforwardCents, ...federal } = oracle.federal;
  expect(result.invariants).toEqual([]);
  expect(result.filingStatus).toBe(oracle.filingStatus);
  expect(result.federal).toMatchObject(federal);
  expect(result.federal.totalPaymentsCents - result.federal.totalTaxCents).toBe(result.federal.refundOrOwedCents);
  expect(result.federal.scheduleD.allowableCapitalGainLossCents).toBe(allowableCapitalGainLossCents);
  expect(result.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(shortTermCarryforwardCents);
  expect(result.federal.scheduleD.longTermCapitalLossCarryforwardCents).toBe(longTermCarryforwardCents);
  expect(result.state).toMatchObject({
    code: oracle.state.code,
    status: oracle.state.status,
    formName: oracle.state.formName,
    taxableIncomeCents: oracle.state.taxableIncomeCents,
    totalTaxCents: oracle.state.totalTaxCents,
    withholdingCents: oracle.state.withholdingCents,
    estimatedPaymentsCents: oracle.state.estimatedPaymentsCents,
    refundCents: oracle.state.refundCents,
    amountOwedCents: oracle.state.amountOwedCents,
  });
  expect(result.state.withholdingCents + result.state.estimatedPaymentsCents - result.state.totalTaxCents).toBe(
    result.state.refundCents - result.state.amountOwedCents,
  );
  for (const [line, amountCents] of oracle.state.lines) {
    expect(result.state.lines.find((row) => row.line === line)?.amountCents).toBe(amountCents);
  }
  expect(codes(result)).toEqual([...oracle.warningCodes].sort());
  if (oracle.ncZero) {
    expect(buildFilingTransferSheet(result).some((row) => row.form === "NC D-400")).toBe(false);
  } else {
    expect(result.state.lines.find((row) => row.line === "10b")?.amountCents).toBe(oracle.ncChildDeductionCents);
    expect(result.state.totalTaxCents).toBe(oracle.ncTaxCents);
    expect(result.state.estimatedPaymentsCents).toBe(oracle.state.estimatedPaymentsCents);
  }

  expect(fields.checkboxes[FORM_1040_FIELDS.filingStatusSingle]).toBe(oracle.filingStatus === "single");
  expect(fields.checkboxes[FORM_1040_FIELDS.filingStatusMfj]).toBe(oracle.filingStatus === "mfj");
  expect(fields.checkboxes[FORM_1040_FIELDS.filingStatusMfs]).toBe(oracle.filingStatus === "mfs");
  expect(fields.checkboxes[FORM_1040_FIELDS.filingStatusHoh]).toBe(oracle.filingStatus === "hoh");
  expect(fields.checkboxes[FORM_1040_FIELDS.filingStatusQss]).toBe(false);
  expect(fields.checkboxes[FORM_1040_FIELDS.digitalAssetsNo]).toBe(true);
  expect(fields.text[FORM_1040_FIELDS.line1aWages]).toBe(fmt(oracle.federal.wagesCents));
  expect(fields.text[FORM_1040_FIELDS.line7aCapitalGainLoss]).toBe(fmt(allowableCapitalGainLossCents));
  expect(fields.text[FORM_1040_FIELDS.line11aAgi]).toBe(fmt(oracle.federal.agiCents));
  expect(fields.text[FORM_1040_FIELDS.line12eDeduction]).toBe(fmt(oracle.federal.deductionCents));
  expect(fields.text[FORM_1040_FIELDS.line15TaxableIncome]).toBe(fmt(oracle.federal.taxableIncomeCents));
  expect(fields.text[FORM_1040_FIELDS.line16Tax]).toBe(fmt(oracle.federal.incomeTaxCents));
  expect(fields.text[FORM_1040_FIELDS.line19ChildTaxCredit]).toBe(fmt(0));
  expect(fields.text[FORM_1040_FIELDS.line23OtherTaxes]).toBe(fmt(oracle.federal.niitCents + oracle.federal.additionalMedicareTaxCents));
  expect(fields.text[FORM_1040_FIELDS.line24TotalTax]).toBe(fmt(oracle.federal.totalTaxCents));
  expect(fields.text[FORM_1040_FIELDS.line33TotalPayments]).toBe(fmt(oracle.federal.totalPaymentsCents));
  const balanceLine = oracle.federal.refundOrOwedCents >= 0 ? FORM_1040_FIELDS.line34Overpayment : FORM_1040_FIELDS.line37AmountOwed;
  expect(fields.text[balanceLine]).toBe(fmt(Math.abs(oracle.federal.refundOrOwedCents)));
  expect(transferAmount(result, "Form 1040", "15")).toBe(oracle.federal.taxableIncomeCents);
  expect(transferAmount(result, "Form 1040", oracle.taxYear >= 2026 ? "24c" : "24")).toBe(oracle.federal.totalTaxCents);
  expect(transferAmount(result, "Form 8960 / 8959", "NIIT")).toBe(oracle.federal.niitCents);
  expect(transferAmount(result, "Form 8960 / 8959", "Addl Med")).toBe(oracle.federal.additionalMedicareTaxCents);
  if (oracle.federal.excessSocialSecurityCreditCents > 0) {
    expect(fields.text[FORM_1040_FIELDS.line31Schedule3Payments]).toBe(fmt(oracle.federal.excessSocialSecurityCreditCents));
    expect(transferAmount(result, "Form 1040", "31")).toBe(oracle.federal.excessSocialSecurityCreditCents);
  }
  return result;
};

describe("synthetic household catalog", () => {
  it("covers four statuses, five residence classes, and three tax years", () => {
    expect(new Set(SYNTHETIC_HOUSEHOLDS.map((household) => household.id)).size).toBe(SYNTHETIC_HOUSEHOLDS.length);
    expect(new Set(SYNTHETIC_HOUSEHOLDS.map((household) => household.filingStatus))).toEqual(new Set(["single", "mfj", "hoh", "mfs"]));
    expect(new Set(SYNTHETIC_HOUSEHOLDS.map((household) => household.state.code))).toEqual(new Set(["TX", "NC", "none", "GA", "FL"]));
    expect(new Set(SYNTHETIC_HOUSEHOLDS.map((household) => household.taxYear))).toEqual(new Set([2024, 2025, 2026]));
  });

  it.each(SYNTHETIC_HOUSEHOLDS.map((household) => [household.id, household] as const))(
    "%s matches the hand-worked return and export fields",
    (_id, oracle) => {
      assertHousehold(oracle);
    },
  );

  it("reads Schedule D loss and gain lines for the capital households", () => {
    const loss = householdById("mfs-nc-short-term-loss-2025");
    const lossResult = calculateReturn(loss.input);
    const lossFields = mapScheduleDFields(loss.input, lossResult);
    expect(lossFields.text[SCHEDULE_D_FIELDS.line1bProceeds]).toBe("2,000");
    expect(lossFields.text[SCHEDULE_D_FIELDS.line1bBasis]).toBe("8,000");
    expect(lossFields.text[SCHEDULE_D_FIELDS.line1bGainLoss]).toBe("-6,000");
    expect(lossFields.text[SCHEDULE_D_FIELDS.line7NetShortTerm]).toBe("-6,000");
    expect(lossFields.text[SCHEDULE_D_FIELDS.line16CombinedGainLoss]).toBe("-6,000");
    expect(lossFields.text[SCHEDULE_D_FIELDS.line21AllowableLoss]).toBe("1,500");
    expect(transferAmount(lossResult, "Schedule D", "Carryfwd")).toBe(d(4_500));

    const gain = householdById("single-federal-ltcg-2025");
    const gainResult = calculateReturn(gain.input);
    const gainFields = mapScheduleDFields(gain.input, gainResult);
    expect(gainFields.text[SCHEDULE_D_FIELDS.line8bProceeds]).toBe("60,000");
    expect(gainFields.text[SCHEDULE_D_FIELDS.line8bBasis]).toBe("40,000");
    expect(gainFields.text[SCHEDULE_D_FIELDS.line8bGainLoss]).toBe("20,000");
    expect(gainFields.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe("20,000");
    expect(gainFields.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes]).toBe(true);
    expect(gainResult.federal.preferentialTaxCents).toBe(d(3_000));
    expect(gainResult.federal.ordinaryTaxCents).toBe(d(22_667));

    const carried = householdById("mfs-nc-loss-carryover-2026");
    const carriedFields = mapScheduleDFields(carried.input, calculateReturn(carried.input));
    expect(carriedFields.text[SCHEDULE_D_FIELDS.line6ShortTermCarryover]).toBe("4,500");
    expect(carriedFields.text[SCHEDULE_D_FIELDS.line7NetShortTerm]).toBe("-4,500");
    expect(lossResult.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(carried.input.priorShortTermLossCarryforwardCents);
  });

  it("matches the published 2025 IRS head-of-household tax-table row", () => {
    const input = clone(householdById("hoh-nc-two-children-2025").input);
    const wage = input.w2s?.[0];
    if (!wage) throw new Error("missing wage");
    wage.box1WagesCents = d(69_975);
    input.roundingMode = "wholeDollar";
    const result = calculateReturn(input);
    const irsTableTax = d(5_225);

    expect(result.federal.taxableIncomeCents).toBe(d(46_350));
    expect(result.federal.incomeTaxCents).toBe(irsTableTax);
  });

  it("drops the excess Social Security credit when the second job belongs to the spouse", () => {
    const base = householdById("mfj-nc-two-earner-oasdi-2025");
    const baseResult = calculateReturn(base.input);
    const swapped = clone(base.input);
    const jobB = swapped.w2s?.find((form) => form.id === "w2-b");
    if (!jobB) throw new Error("missing second job");
    jobB.owner = "spouse";
    const result = calculateReturn(swapped);

    expect(result.federal.incomeTaxCents).toBe(baseResult.federal.incomeTaxCents);
    expect(result.federal.excessSocialSecurityCreditCents).toBe(0);
    expect(result.federal.totalPaymentsCents).toBe(baseResult.federal.totalPaymentsCents - d(1_482));
    expect(result.federal.refundOrOwedCents).toBe(baseResult.federal.refundOrOwedCents - d(1_482));
    expect(result.state.totalTaxCents).toBe(baseResult.state.totalTaxCents);
    expect(result.state.withholdingCents).toBe(baseResult.state.withholdingCents);
    expect(codes(result)).toEqual([]);
  });

  it("keeps federal tax fixed while the NC child deduction follows the count", () => {
    const base = householdById("hoh-nc-two-children-2025");
    const federalTax = calculateReturn(base.input).federal.incomeTaxCents;
    const cases = [
      { count: 0, deduction: 0, tax: 216_219 },
      { count: 1, deduction: d(1_500), tax: 209_844 },
      { count: 2, deduction: d(3_000), tax: 203_469 },
    ] as const;
    for (const childCase of cases) {
      const input = clone(base.input);
      input.ncQualifyingChildCount = childCase.count;
      const result = calculateReturn(input);
      const fields = mapForm1040Fields(input, result);
      expect(result.federal.incomeTaxCents).toBe(federalTax);
      expect(result.federal.deductionCents).toBe(d(23_625));
      expect(fields.text[FORM_1040_FIELDS.line19ChildTaxCredit]).toBe("0.00");
      expect(result.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(childCase.deduction);
      expect(result.state.totalTaxCents).toBe(childCase.tax);
      expect(codes(result)).toEqual([]);
    }
  });

  it("uses itemized deductions only above the MFS standard deduction and leaves NC on its standard deduction", () => {
    const base = householdById("mfs-nc-short-term-loss-2025");
    const centsInput: TaxReturnInputDraft = { ...clone(base.input), roundingMode: "cents" };
    const atStandard = { ...clone(centsInput), itemizedDeductionsCents: d(15_750) };
    const oneDollarOver = { ...clone(centsInput), itemizedDeductionsCents: d(15_751) };
    const atResult = calculateReturn(atStandard);
    const overResult = calculateReturn(oneDollarOver);

    expect(atResult.federal.deductionUsed).toBe("standard");
    expect(atResult.federal.deductionCents).toBe(d(15_750));
    expect(atResult.federal.incomeTaxCents).toBe(d(19_907));
    expect(overResult.federal.deductionUsed).toBe("itemized");
    expect(overResult.federal.deductionCents).toBe(d(15_751));
    expect(overResult.federal.taxableIncomeCents).toBe(d(112_749));
    expect(overResult.federal.incomeTaxCents).toBe(1_990_676);
    expect(overResult.federal.incomeTaxCents).toBe(atResult.federal.incomeTaxCents - 24);
    expect(atResult.state.totalTaxCents).toBe(491_938);
    expect(overResult.state.totalTaxCents).toBe(atResult.state.totalTaxCents);
    expect(atResult.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(4_500));
    expect(overResult.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(4_500));
    expect(codes(atResult)).toEqual(["LUMP_SUM_ITEMIZED_DEDUCTIONS"]);
    expect(codes(calculateReturn(base.input))).toEqual([]);

    const itemized = { ...clone(base.input), itemizedDeductionsCents: d(20_000) };
    const itemizedResult = calculateReturn(itemized);
    expect(itemizedResult.federal.deductionUsed).toBe("itemized");
    expect(itemizedResult.federal.incomeTaxCents).toBe(d(18_887));
    expect(itemizedResult.federal.incomeTaxCents).toBe(calculateReturn(base.input).federal.incomeTaxCents - d(1_020));
    expect(itemizedResult.state.lines.find((line) => line.line === "11")?.amountCents).toBe(d(12_750));
    expect(itemizedResult.state.totalTaxCents).toBe(d(4_919));
    expect(codes(itemizedResult)).toEqual(["LUMP_SUM_ITEMIZED_DEDUCTIONS"]);
  });

  it("starts NIIT when the same long-term gain crosses the single threshold", () => {
    const base = householdById("single-federal-ltcg-2025");
    const baseResult = calculateReturn(base.input);
    const crossed = clone(base.input);
    const wage = crossed.w2s?.[0];
    if (!wage) throw new Error("missing wage");
    wage.box1WagesCents = d(190_000);
    const result = calculateReturn(crossed);

    expect(baseResult.federal.niitCents).toBe(0);
    expect(baseResult.federal.additionalMedicareTaxCents).toBe(0);
    expect(result.federal.preferentialTaxCents).toBe(baseResult.federal.preferentialTaxCents);
    expect(result.federal.ordinaryTaxCents).toBe(baseResult.federal.ordinaryTaxCents + d(12_000));
    expect(result.federal.incomeTaxCents).toBe(d(37_667));
    expect(result.federal.niitCents).toBe(d(380));
    expect(result.federal.additionalMedicareTaxCents).toBe(0);
    expect(result.federal.totalTaxCents).toBe(d(38_047));
    expect(result.state.status).toBe("federal_only");
    expect(mapForm1040Fields(crossed, result).text[FORM_1040_FIELDS.line23OtherTaxes]).toBe("380");
  });

  it("charges Additional Medicare Tax on the first dollar over the single threshold", () => {
    const base = householdById("single-fl-medicare-threshold-2025");
    const baseResult = calculateReturn(base.input);
    const cents = clone(base.input);
    cents.roundingMode = "cents";
    const wage = cents.w2s?.[0];
    if (!wage) throw new Error("missing wage");
    wage.box1WagesCents = d(200_100);
    const centsResult = calculateReturn(cents);
    const whole = clone(cents);
    whole.roundingMode = "wholeDollar";
    const wholeResult = calculateReturn(whole);

    expect(baseResult.federal.additionalMedicareTaxCents).toBe(0);
    expect(baseResult.federal.refundOrOwedCents).toBe(0);
    expect(centsResult.federal.incomeTaxCents).toBe(baseResult.federal.incomeTaxCents + d(24));
    expect(centsResult.federal.additionalMedicareTaxCents).toBe(90);
    expect(centsResult.federal.totalTaxCents).toBe(3_709_190);
    expect(centsResult.federal.refundOrOwedCents).toBe(-2_490);
    expect(wholeResult.federal.additionalMedicareTaxCents).toBe(d(1));
    expect(wholeResult.federal.totalTaxCents).toBe(d(37_092));
    expect(wholeResult.federal.refundOrOwedCents).toBe(d(-25));
    expect(centsResult.state.status).toBe("no_income_tax");
  });

  it("moves one dollar of long-term gain from 15 percent to 0 percent", () => {
    const edge: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "cents",
      w2s: [w2Edge(d(64_100))],
      capitalLots: [longGain(d(10_000))],
    };
    const below = clone(edge);
    const belowWage = below.w2s?.[0];
    if (!belowWage) throw new Error("missing wage");
    belowWage.box1WagesCents = d(64_099);
    const atEdge = calculateReturn(edge);
    const under = calculateReturn(below);

    expect(atEdge.federal.ordinaryTaxCents).toBe(556_350);
    expect(atEdge.federal.preferentialTaxCents).toBe(d(1_500));
    expect(atEdge.federal.incomeTaxCents).toBe(706_350);
    expect(under.federal.ordinaryTaxCents).toBe(556_338);
    expect(under.federal.preferentialTaxCents).toBe(149_985);
    expect(under.federal.incomeTaxCents).toBe(706_323);
    expect(atEdge.federal.incomeTaxCents - under.federal.incomeTaxCents).toBe(27);
    expect(atEdge.state.status).toBe("federal_only");
    expect(mapForm1040Fields(edge, atEdge).text[FORM_1040_FIELDS.line19ChildTaxCredit]).toBe("0.00");
  });

  it("withholds no credit for one employer and still withholds the wage-base excess from the return", () => {
    const input = clone(householdById("single-fl-medicare-threshold-2025").input);
    const wage = input.w2s?.[0];
    if (!wage) throw new Error("missing wage");
    wage.socialSecurityTaxWithheldCents = d(12_400);
    const result = calculateReturn(input);
    expect(result.federal.excessSocialSecurityCreditCents).toBe(0);
    expect(result.federal.totalTaxCents).toBe(d(37_067));
    expect(codes(result)).toEqual(["SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY"]);
    expect(mapForm1040Fields(input, result).text[FORM_1040_FIELDS.line31Schedule3Payments]).toBeUndefined();
  });

  it("excludes the spouse W-2 from the separate filer's tax, withholding, and exports", () => {
    const input = clone(householdById("mfs-nc-short-term-loss-2025").input);
    const spouse = {
      ...w2Edge(d(10_000), d(900), "NC", d(400)),
      id: "w2-spouse",
      owner: "spouse" as const,
      box5MedicareWagesCents: d(10_000),
      box6MedicareWithheldCents: d(145),
    };
    const combinedInput = { ...input, w2s: [...(input.w2s ?? []), spouse] };
    const baseline = calculateReturn(input);
    const separate = calculateReturn(combinedInput);

    expect(separate.federal.wagesCents).toBe(d(130_000));
    expect(separate.federal.additionalMedicareTaxCents).toBe(d(45));
    expect(separate.federal).toEqual(baseline.federal);
    expect(separate.state).toEqual(baseline.state);
    expect(codes(separate)).toEqual(["SPOUSE_INCOME_ON_NON_JOINT_RETURN"]);
    expect(mapForm1040Fields(combinedInput, separate)).toEqual(mapForm1040Fields(input, baseline));
    expect(buildFilingTransferSheet(separate)).toEqual(buildFilingTransferSheet(baseline));
  });

  it("records unsupported multistate, estimated-payment, and qualifying-person facts", () => {
    const ncResidentGaWage: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [w2Edge(d(120_000), d(15_000), "GA", d(5_000))],
    };
    const crossState = calculateReturn(ncResidentGaWage);
    expect(crossState.federal.totalTaxCents).toBe(d(17_867));
    expect(crossState.state.withholdingCents).toBe(0);
    expect(crossState.state.totalTaxCents).toBe(d(4_558));
    expect(crossState.state.refundCents - crossState.state.amountOwedCents).toBe(d(-4_558));
    expect(codes(crossState)).toEqual(["STATE_W2_STATE_MISMATCH"]);

    const georgiaEstimates = clone(householdById("single-ga-wages-2025").input);
    georgiaEstimates.ncEstimatedPaymentsCents = d(1_000);
    const georgia = calculateReturn(georgiaEstimates);
    const georgiaBase = calculateReturn(householdById("single-ga-wages-2025").input);
    expect(georgia.state.estimatedPaymentsCents).toBe(0);
    expect(georgia.state.amountOwedCents).toBe(georgiaBase.state.amountOwedCents);

    const hohWithoutChild = clone(householdById("hoh-nc-two-children-2025").input);
    hohWithoutChild.ncQualifyingChildCount = 0;
    const head = calculateReturn(hohWithoutChild);
    expect(head.filingStatus).toBe("hoh");
    expect(head.federal.deductionCents).toBe(d(23_625));
    expect(codes(head)).toEqual([]);
    expect(mapForm1040Fields(hohWithoutChild, head).text[FORM_1040_FIELDS.line19ChildTaxCredit]).toBe("0.00");
  });
});

function w2Edge(box1: number, box2 = 0, state = "", box17 = 0): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: "w2-edge",
    owner: "primary",
    employer: "Edge Employer",
    box1WagesCents: box1,
    box2FedWithheldCents: box2,
    state,
    box17StateWithheldCents: box17,
  };
}

function longGain(gain: number): NonNullable<TaxReturnInputDraft["capitalLots"]>[number] {
  return {
    id: "lt-edge",
    source: "1099-b",
    broker: "Synthetic Broker",
    description: "Long lot",
    term: "long",
    proceedsCents: gain,
    costBasisCents: 0,
  };
}
