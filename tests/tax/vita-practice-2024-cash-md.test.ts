import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const CASH_MD_2024_BEN_SMITH: TaxReturnInputDraft = {
  taxYear: 2024,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  w2s: [{ id: "w2-ben-smith", owner: "primary", employer: "Practice employer", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
  form1099Ints: [{ id: "int-ben-smith", payer: "Practice bank", box1InterestCents: d(10_000), box4FedWithheldCents: d(1_000) }],
};

describe("2024 public VITA practice return: CASH Campaign of Maryland Ben Smith official lines", () => {
  it("matches the official Form 1040 lines 1a, 1z, 2b, 9, 11, 12, 14, and 15", () => {
    const result = calculateReturn(CASH_MD_2024_BEN_SMITH);

    expect(result.invariants).toEqual([]);
    expect(result.federal.taxYear).toBe(2024);
    expect(result.federal.deductionUsed).toBe("standard");
    expect(result.federal.wagesCents).toBe(d(50_000));
    expect(result.federal.taxableInterestCents).toBe(d(10_000));
    expect(result.federal.totalIncomeCents).toBe(d(60_000));
    expect(result.federal.agiCents).toBe(d(60_000));
    expect(result.federal.deductionCents).toBe(d(14_600));
    expect(result.federal.qbiDeductionCents).toBe(0);
    expect(result.federal.taxableIncomeCents).toBe(d(45_400));
  });

  it("matches the official Form 1040 lines 16, 24, 25a, 25b, 25d, 33, 34, and 35a", () => {
    const parsed = TaxReturnInputSchema.parse(CASH_MD_2024_BEN_SMITH);
    expect(parsed.w2s[0]?.box2FedWithheldCents).toBe(d(5_000));
    expect(parsed.form1099Ints[0]?.box4FedWithheldCents).toBe(d(1_000));

    const result = calculateReturn(CASH_MD_2024_BEN_SMITH);

    expect(result.federal.ordinaryTaxCents).toBe(d(5_219));
    expect(result.federal.preferentialTaxCents).toBe(0);
    expect(result.federal.incomeTaxCents).toBe(d(5_219));
    expect(result.federal.foreignTaxCreditCents).toBe(0);
    expect(result.federal.excessSocialSecurityCreditCents).toBe(0);
    expect(result.federal.totalTaxCents).toBe(d(5_219));
    expect(result.federal.totalWithheldCents).toBe(d(6_000));
    expect(result.federal.estimatedPaymentsCents).toBe(0);
    expect(result.federal.totalPaymentsCents).toBe(d(6_000));
    expect(result.federal.refundOrOwedCents).toBe(d(781));
  });

  it("keeps the federal-only case free of invariants and state lines", () => {
    const result = calculateReturn(CASH_MD_2024_BEN_SMITH);

    expect(result.state).toMatchObject({ code: "none", status: "federal_only" });
    expect(result.state.lines).toEqual([]);
    expect(result.invariants).toEqual([]);
  });
});
