import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/index.js";

const makeInW2 = (wagesCents: number, stateWhCents: number, localWhCents: number) => ({
  id: "w-in",
  owner: "primary" as const,
  employer: "Indiana Employer",
  state: "IN" as const,
  box1WagesCents: wagesCents,
  box2FedWithheldCents: 0,
  box3SsWagesCents: 0,
  box7SocialSecurityTipsCents: 0,
  socialSecurityTaxWithheldCents: 0,
  box6MedicareWithheldCents: 0,
  box16StateWagesCents: wagesCents,
  box17StateWithheldCents: stateWhCents,
  box19LocalWithheldCents: localWhCents,
});

describe("Indiana Form IT-40RNR and IT-40PNR reciprocal county tax scenarios", () => {
  it("computes exact Marion County tax, local withholding settlement, and state withholding refund on Form IT-40RNR", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeInW2(10_000_000, 0, 200_000)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const result = calculateReturn(base);
    const ind = result.stateReturns!.find((r) => r.code === "IN")!;
    const oh = result.stateReturns!.find((r) => r.code === "OH")!;
    const summary = summarizeMultiStateReturns(result.stateReturns!);
    expect(ind.formName).toBe("Form IT-40RNR");
    expect(ind.taxableIncomeCents).toBe(0);
    expect(ind.localTaxCents).toBe(199_980);
    expect(ind.totalTaxCents).toBe(199_980);
    expect(ind.localWithholdingCents).toBe(200_000);
    expect(ind.ostcEligibleTaxCents).toBe(0);
    expect(ind.refundCents).toBe(20);
    expect(ind.amountOwedCents).toBe(0);
    expect(oh.otherStateTaxCreditCents).toBe(0);
    expect(summary.totalLocalTaxCents).toBe(199_980);
    expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
    expect(result.invariants).toEqual([]);

    const withStateWh = calculateReturn({ ...base, w2s: [makeInW2(10_000_000, 300_000, 200_000)] });
    const indWithStateWh = withStateWh.stateReturns!.find((r) => r.code === "IN")!;
    expect(indWithStateWh.formName).toBe("Form IT-40RNR");
    expect(indWithStateWh.totalTaxCents).toBe(199_980);
    expect(indWithStateWh.refundCents).toBe(300_020);
    expect(withStateWh.invariants).toEqual([]);
  });

  it("taxes only non-wage income for IN state tax while taxing all IN income for Marion County on Form IT-40PNR", () => {
    const mixed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      inNonresidentWorkCounty: "Marion",
      w2s: [makeInW2(10_000_000, 0, 200_000)],
      scheduleCNetProfitCents: 2_000_000,
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 12_000_000 },
      ],
    });
    const ind = mixed.stateReturns!.find((r) => r.code === "IN")!;
    const oh = mixed.stateReturns!.find((r) => r.code === "OH")!;
    const summary = summarizeMultiStateReturns(mixed.stateReturns!);
    expect(ind.formName).toBe("Form IT-40PNR (Schedule A)");
    expect(ind.localTaxCents).toBe(240_380);
    expect(ind.localWithholdingCents).toBe(200_000);
    expect(ind.ostcEligibleTaxCents).toBe(ind.totalTaxCents - 240_380);
    expect(ind.ostcEligibleTaxCents).toBeGreaterThan(0);
    expect(oh.otherStateTaxCreditCents).toBeLessThanOrEqual(ind.ostcEligibleTaxCents ?? 0);
    expect(ind.amountOwedCents).toBe(ind.totalTaxCents - 200_000);
    expect(summary.netBalanceCents).toBe(summary.totalRefundCents - summary.totalAmountOwedCents);
    expect(mixed.invariants).toEqual([]);
  });

  it("reports zero Indiana state and county tax when inNonresidentWorkCounty is omitted", () => {
    const noCounty = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "OH",
      w2s: [makeInW2(10_000_000, 300_000, 0)],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });
    const ind = noCounty.stateReturns!.find((r) => r.code === "IN")!;
    expect(ind.taxableIncomeCents).toBe(0);
    expect(ind.localTaxCents).toBe(0);
    expect(ind.totalTaxCents).toBe(0);
    expect(ind.refundCents).toBe(300_000);
    expect(noCounty.invariants).toEqual([]);
  });
});
