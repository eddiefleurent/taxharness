import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { d } from "../helpers/synthetic-household-builders.js";
import { householdById } from "../helpers/synthetic-household-catalog.js";

const clone = <T>(value: T): T => structuredClone(value);

const setWage = (box1: number, box5?: number) => {
  const input = clone(householdById("single-tx-table-ceiling-2025").input);
  const wage = input.w2s?.[0];
  if (!wage) throw new Error("missing wage");
  wage.box1WagesCents = box1;
  wage.box2FedWithheldCents = 0;
  if (box5 !== undefined) wage.box5MedicareWagesCents = box5;
  return input;
};

describe("synthetic household worksheet batch", () => {
  it("keeps the mixed MFS loss short-term after the long-term gain and the $1,500 cap", () => {
    const household = householdById("mfs-nc-mixed-loss-gain-2025");
    const result = calculateReturn(household.input);
    const fields = mapScheduleDFields(household.input, result);
    expect(fields.text[SCHEDULE_D_FIELDS.line1bGainLoss]).toBe("-10,000");
    expect(fields.text[SCHEDULE_D_FIELDS.line7NetShortTerm]).toBe("-10,000");
    expect(fields.text[SCHEDULE_D_FIELDS.line8bGainLoss]).toBe("6,000");
    expect(fields.text[SCHEDULE_D_FIELDS.line15NetLongTerm]).toBe("6,000");
    expect(fields.text[SCHEDULE_D_FIELDS.line16CombinedGainLoss]).toBe("-4,000");
    expect(fields.text[SCHEDULE_D_FIELDS.line21AllowableLoss]).toBe("1,500");
    expect(fields.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes]).toBe(false);
    expect(result.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(2_500));
    expect(result.federal.scheduleD.longTermCapitalLossCarryforwardCents).toBe(0);
    expect(result.federal.niitCents).toBe(0);
    expect(result.state.lines.find((line) => line.line === "6")?.amountCents).toBe(d(118_500));
  });

  it("carries the unused loss when Form 1040 line 15 would be negative and NC still taxes AGI", () => {
    const origin = householdById("single-nc-loss-floor-2025");
    const next = householdById("single-nc-loss-floor-2026");
    const result = calculateReturn(origin.input);
    expect(result.federal.taxableIncomeCents).toBe(0);
    expect(result.federal.incomeTaxCents).toBe(0);
    expect(result.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(5_250));
    expect(result.state.totalTaxCents).toBe(d(32));
    expect(next.input.priorShortTermLossCarryforwardCents).toBe(result.federal.scheduleD.shortTermCapitalLossCarryforwardCents);
    const consumed = calculateReturn(next.input);
    expect(consumed.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(2_250));
    expect(consumed.federal.incomeTaxCents).toBe(d(16_910));
    expect(consumed.state.totalTaxCents).toBe(d(4_160));
  });

  it("limits NIIT by the threshold excess while Additional Medicare uses Box 5", () => {
    const base = householdById("single-fl-niit-medicare-2025");
    const baseResult = calculateReturn(base.input);
    expect(baseResult.federal.additionalMedicareTaxCents).toBe(d(90));
    expect(baseResult.federal.niitCents).toBe(d(760));
    expect(baseResult.federal.ordinaryTaxCents).toBe(d(32_267));
    expect(baseResult.federal.preferentialTaxCents).toBe(d(6_000));

    const limitedByIncome = clone(base.input);
    const wage = limitedByIncome.w2s?.[0];
    const lot = limitedByIncome.capitalLots?.[0];
    if (!wage || !lot) throw new Error("missing wage or lot");
    wage.box1WagesCents = d(220_000);
    wage.box5MedicareWagesCents = d(220_000);
    lot.costBasisCents = d(40_000);
    const result = calculateReturn(limitedByIncome);
    expect(result.federal.agiCents).toBe(d(230_000));
    expect(result.federal.ordinaryTaxCents).toBe(d(42_423));
    expect(result.federal.preferentialTaxCents).toBe(d(1_500));
    expect(result.federal.incomeTaxCents).toBe(d(43_923));
    expect(result.federal.niitCents).toBe(d(380));
    expect(result.federal.additionalMedicareTaxCents).toBe(d(180));
    expect(result.federal.totalTaxCents).toBe(d(44_483));
  });

  it("uses the published tax table below $100,000 and the computation worksheet at $100,000", () => {
    const atCeiling = calculateReturn(householdById("single-tx-table-ceiling-2025").input);
    expect(atCeiling.federal.taxableIncomeCents).toBe(d(100_000));
    expect(atCeiling.federal.incomeTaxCents).toBe(d(16_914));

    const rowStart = calculateReturn(setWage(d(115_700)));
    const rowEnd = calculateReturn(setWage(d(115_749)));
    expect(rowStart.federal.taxableIncomeCents).toBe(d(99_950));
    expect(rowEnd.federal.taxableIncomeCents).toBe(d(99_999));
    expect(rowStart.federal.incomeTaxCents).toBe(d(16_909));
    expect(rowEnd.federal.incomeTaxCents).toBe(rowStart.federal.incomeTaxCents);

    const widthBefore = calculateReturn(setWage(d(18_725)));
    const widthAt = calculateReturn(setWage(d(18_750)));
    expect(widthBefore.federal.taxableIncomeCents).toBe(d(2_975));
    expect(widthBefore.federal.incomeTaxCents).toBe(d(299));
    expect(widthAt.federal.taxableIncomeCents).toBe(d(3_000));
    expect(widthAt.federal.incomeTaxCents).toBe(d(303));
  });

  it("holds the tax-table row flat across the 22 percent bracket and rounds the worksheet into that bracket", () => {
    const rowStart = calculateReturn(setWage(d(64_200)));
    const rowEnd = calculateReturn(setWage(d(64_249)));
    const nextRow = calculateReturn(setWage(d(64_250)));
    expect(rowStart.federal.taxableIncomeCents).toBe(d(48_450));
    expect(rowEnd.federal.taxableIncomeCents).toBe(d(48_499));
    expect(rowStart.federal.incomeTaxCents).toBe(d(5_579));
    expect(rowEnd.federal.incomeTaxCents).toBe(d(5_579));
    expect(nextRow.federal.taxableIncomeCents).toBe(d(48_500));
    expect(nextRow.federal.incomeTaxCents).toBe(d(5_590));

    const bracketTop = calculateReturn(setWage(d(119_100)));
    const oneDollar = calculateReturn(setWage(d(119_101)));
    const firstWholeDollar = calculateReturn(setWage(d(119_103)));
    expect(bracketTop.federal.taxableIncomeCents).toBe(d(103_350));
    expect(bracketTop.federal.incomeTaxCents).toBe(d(17_651));
    expect(oneDollar.federal.incomeTaxCents).toBe(d(17_651));
    expect(firstWholeDollar.federal.taxableIncomeCents).toBe(d(103_353));
    expect(firstWholeDollar.federal.incomeTaxCents).toBe(d(17_652));
  });

  it("uses the tax table inside the capital-gain worksheet when ordinary income is under $100,000", () => {
    const household = householdById("single-qdcg-table-2025");
    const result = calculateReturn(household.input);
    expect(result.federal.ordinaryTaxCents).toBe(d(5_567));
    expect(result.federal.preferentialTaxCents).toBe(d(150));
    expect(result.federal.incomeTaxCents).toBe(d(5_717));
    const fields = mapScheduleDFields(household.input, result);
    expect(fields.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes]).toBe(true);
    expect(mapForm1040Fields(household.input, result).text[FORM_1040_FIELDS.line16Tax]).toBe("5,717");
  });

  it("taxes the Georgia long-term gain at the flat rate while the federal worksheet uses 15 percent", () => {
    const household = householdById("single-ga-ltcg-2025");
    const result = calculateReturn(household.input);
    expect(result.federal.ordinaryTaxCents).toBe(d(13_455));
    expect(result.federal.preferentialTaxCents).toBe(d(3_000));
    expect(result.federal.incomeTaxCents).toBe(d(16_455));
    expect(result.state.taxableIncomeCents).toBe(d(108_000));
    expect(result.state.totalTaxCents).toBe(d(5_605));
    const wageOnly = calculateReturn(householdById("single-ga-wages-2025").input);
    expect(result.state.totalTaxCents).toBe(wageOnly.state.totalTaxCents);
    expect(result.federal.incomeTaxCents).toBeLessThan(wageOnly.federal.incomeTaxCents);
  });

  it("drops one NC child-deduction band without changing the federal tax-table row", () => {
    const base = householdById("hoh-nc-child-band-2025");
    const baseResult = calculateReturn(base.input);
    const over = clone(base.input);
    const wage = over.w2s?.[0];
    if (!wage) throw new Error("missing wage");
    wage.box1WagesCents = d(75_001);
    const result = calculateReturn(over);
    expect(baseResult.federal.incomeTaxCents).toBe(d(5_825));
    expect(result.federal.taxableIncomeCents).toBe(d(51_376));
    expect(result.federal.incomeTaxCents).toBe(baseResult.federal.incomeTaxCents);
    expect(baseResult.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(d(3_000));
    expect(result.state.lines.find((line) => line.line === "10b")?.amountCents).toBe(d(2_000));
    expect(result.state.totalTaxCents).toBe(d(2_290));
    expect(mapForm1040Fields(over, result).text[FORM_1040_FIELDS.line19ChildTaxCredit]).toBe("0");
  });

  it("subtracts Treasury interest on the NC return and keeps bank interest in both tax bases", () => {
    const household = householdById("single-nc-treasury-2025");
    const result = calculateReturn(household.input);
    expect(result.federal.taxableInterestCents).toBe(d(5_000));
    expect(result.federal.incomeTaxCents).toBe(d(17_867));
    expect(result.state.lines.find((line) => line.line === "9")?.amountCents).toBe(d(3_000));
    expect(result.state.taxableIncomeCents).toBe(d(104_250));
    expect(result.state.totalTaxCents).toBe(d(4_431));
  });
});
