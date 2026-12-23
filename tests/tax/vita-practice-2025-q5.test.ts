import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const NCDOR_2025_VITA_Q5: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "mfj",
  state: "NC",
  roundingMode: "wholeDollar",
  ncQualifyingChildCount: 2,
  itemizedDeductionsCents: d(37_077),
  w2s: [
    {
      id: "w2-smith-primary",
      owner: "primary",
      employer: "Cisco Systems",
      box1WagesCents: d(105_000),
      box2FedWithheldCents: 0,
      state: "NC",
      box17StateWithheldCents: d(5_250),
    },
    {
      id: "w2-smith-spouse",
      owner: "spouse",
      employer: "Belk",
      box1WagesCents: d(20_000),
      box2FedWithheldCents: 0,
      state: "NC",
      box17StateWithheldCents: d(1_400),
    },
  ],
  form1099Ints: [{ id: "int-smith-truist", payer: "Truist Bank", box1InterestCents: d(300), box8TaxExemptInterestCents: d(150) }],
};

describe("2025 public VITA practice return: NCDOR Test Question 5 documented lines", () => {
  it("matches the official federal Form 1040 lines 1a, 1z, 2a, 2b, 9, 11a, 12e, 14, and 15", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q5);

    expect(result.invariants).toEqual([]);
    expect(result.state).toMatchObject({ code: "NC", status: "calculated" });
    expect(result.federal.deductionUsed).toBe("itemized");
    expect(result.federal.wagesCents).toBe(d(125_000));
    expect(result.federal.taxableInterestCents).toBe(d(300));
    expect(result.federal.taxExemptInterestCents).toBe(d(150));
    expect(result.federal.totalIncomeCents).toBe(d(125_300));
    expect(result.federal.agiCents).toBe(d(125_300));
    expect(result.federal.deductionCents).toBe(d(37_077));
    expect(result.federal.taxableIncomeCents).toBe(d(88_223));
  });

  it("matches the official NC D-400 line 6, line 10a count, line 10b, and the line 20a, 20b, and 23 withholding total", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q5);

    expect(TaxReturnInputSchema.parse(NCDOR_2025_VITA_Q5).ncQualifyingChildCount).toBe(2);
    expect(result.state.withholdingCents).toBe(d(6_650));
    expect(result.state.estimatedPaymentsCents).toBe(0);

    const ncLines = result.state.lines;
    expect(ncLines.find((line) => line.line === "6")).toMatchObject({ amountCents: d(125_300) });
    expect(ncLines.find((line) => line.line === "10b")).toMatchObject({ amountCents: d(1_000) });
    expect(ncLines.find((line) => line.line === "20")).toMatchObject({ amountCents: d(6_650) });
  });

  it("surfaces the Schedule A breakdown warning that bounds NC itemized deduction validation", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q5);

    expect(result.warnings.map((warning) => warning.code)).toContain("LUMP_SUM_ITEMIZED_DEDUCTIONS");
  });
});
