import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const four = (amount: number): [number, number, number, number] => [amount, amount, amount, amount];
const base = { taxYear: 2025, state: "none", filingStatus: "single", roundingMode: "cents" } as const;
const payments = { priorYearTaxCents: 40_000_00, priorYearAgiCents: 100_000_00, quarterlyEstimatedPaymentsCents: four(4500_00) };
const periodAgiCents = four(100_000_00);
const warning = "FORM_2210_SCHEDULE_AI_COMPONENTS_REQUIRED";
const wages = (amount: number) => [
  { id: "w", employer: "Company", owner: "primary" as const, box1WagesCents: amount, box3SsWagesCents: amount, box2FedWithheldCents: 0 },
];

function checkIncomplete(input: TaxReturnInputDraft) {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  expect(result.warnings.map((w) => w.code)).toContain(warning);
  const regular = calculateReturn({ ...input, form2210: payments }).federal.form2210;
  expect(result.federal.form2210?.installments).toEqual(regular?.installments);
  expect(result.federal.form2210?.safeHarborMet).toBe(regular?.safeHarborMet);
}

describe("Form 2210 Schedule AI missing inputs", () => {
  it.each([120_000_00, 140_000_00])("preserves regular underpayments for Schedule C profit %i", (scheduleCNetProfitCents) => {
    const input = {
      ...base,
      scheduleCNetProfitCents,
      form2210: {
        ...payments,
        quarterlyAnnualizedIncomeCents: [25_000_00, 50_000_00, 75_000_00, 110_000_00] as [number, number, number, number],
      },
    };
    checkIncomplete(input);
    expect(calculateReturn(input).federal.form2210?.safeHarborMet).toBe(false);
  });

  it.each([500_00, 8000_00])("carries qualified disaster loss %i to line 7", (qualifiedDisasterLossCents) => {
    const { federal } = calculateReturn({
      ...base,
      w2s: wages(100_000_00),
      qualifiedDisasterLossCents,
      form2210: { ...payments, scheduleAI: { periodAgiCents } },
    });
    expect(federal.deductionUsed).toBe("standard");
    const lines = federal.form2210?.scheduleAI?.lines;
    expect(lines?.line7StandardDeductionCents).toEqual(four(federal.deductionCents));
    expect(lines?.line13TaxableIncomeCents[3]).toBe(federal.taxableIncomeCents);
  });

  it.each([10_000_00, 12_000_00])("requires period wages for %i in SE earnings", (earnings) => {
    const scheduleAI = { periodAgiCents, periodNetSeEarningsCents: four(earnings), qbiDeductionCents: four(0) };
    const input = { ...base, w2s: wages(40_000_00), scheduleCNetProfitCents: 15_000_00, form2210: { ...payments, scheduleAI } };
    checkIncomplete(input);
    const complete = calculateReturn({
      ...input,
      form2210: { ...payments, scheduleAI: { ...scheduleAI, periodW2SocialSecurityWagesCents: four(40_000_00) } },
    });
    expect(complete.warnings.map((w) => w.code)).not.toContain(warning);
    expect(complete.federal.form2210?.scheduleAI?.lines?.line31RemainingSsLimitCents[0]).toBe(4025_00);
  });

  it.each(["itemizedDeductionsCents", "periodNetSeEarningsCents"] as const)("requires income with %s unless tax is supplied", (key) => {
    const form2210 = { ...payments, scheduleAI: { [key]: four(100_00) } };
    checkIncomplete({ ...base, form2210 });
    const supplied = calculateReturn({ ...base, form2210: { ...form2210, annualizedTaxCents: four(5000_00) } });
    expect(supplied.warnings.map((w) => w.code)).not.toContain(warning);
  });

  it.each([
    ["box2bUnrecap1250GainCents", "unrecapturedSection1250GainCents"],
    ["box2dCollectiblesGainCents", "rate28GainCents"],
  ] as const)("requires the period breakdown for %s", (box, key) => {
    const gain = 20_000_00;
    const scheduleAI = { periodAgiCents, netCapitalGainCents: four(gain) };
    const input = {
      ...base,
      w2s: wages(80_000_00),
      form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: gain, [box]: gain }],
      form2210: { ...payments, scheduleAI },
    };
    checkIncomplete(input);
    const complete = calculateReturn({ ...input, form2210: { ...payments, scheduleAI: { ...scheduleAI, [key]: four(gain) } } });
    expect(complete.warnings.map((w) => w.code)).not.toContain(warning);
    expect(complete.federal.form2210?.scheduleAI?.lines?.line14IncomeTaxCents[3]).toBeGreaterThan(
      calculateReturn(input).federal.form2210?.scheduleAI?.lines?.line14IncomeTaxCents[3] ?? 0,
    );
  });
});
