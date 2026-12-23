import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const NCDOR_2025_VITA_Q1: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "hoh",
  state: "NC",
  roundingMode: "wholeDollar",
  ncQualifyingChildCount: 1,
  w2s: [
    {
      id: "w2-practice",
      owner: "primary",
      employer: "Practice employer",
      box1WagesCents: d(34_425),
      box2FedWithheldCents: 0,
      state: "NC",
      box16StateWagesCents: d(34_425),
      box17StateWithheldCents: d(703),
    },
  ],
  form1099Ints: [{ id: "int-practice", payer: "Practice bank", box1InterestCents: d(53) }],
};

describe("2025 public VITA practice return: NCDOR Test Question 1 official lines", () => {
  it("matches the official federal Form 1040 lines 1a, 1z, 2b, 9, 11a, 12e, 14, and 15", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q1);

    expect(result.invariants).toEqual([]);
    expect(result.state).toMatchObject({ code: "NC", status: "calculated" });
    expect(result.federal.deductionUsed).toBe("standard");
    expect(result.federal.wagesCents).toBe(d(34_425));
    expect(result.federal.taxableInterestCents).toBe(d(53));
    expect(result.federal.totalIncomeCents).toBe(d(34_478));
    expect(result.federal.agiCents).toBe(d(34_478));
    expect(result.federal.deductionCents).toBe(d(23_625));
    expect(result.federal.qbiDeductionCents).toBe(0);
    expect(result.federal.taxableIncomeCents).toBe(d(10_853));
  });

  it("matches the official NC D-400 lines 6, 7, 8, 9, 11, 20a, 23, and 25", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q1);
    const ncLines = result.state.lines;
    expect(ncLines.find((line) => line.line === "6")?.amountCents).toBe(d(34_478));
    expect(ncLines.find((line) => line.line === "9")?.amountCents).toBe(0);
    expect(ncLines.find((line) => line.line === "11")?.amountCents).toBe(d(19_125));
    expect(result.state.withholdingCents).toBe(d(703));
    expect(result.state.estimatedPaymentsCents).toBe(0);
    expect(ncLines.find((line) => line.line === "20")?.amountCents).toBe(d(703));
  });

  it("matches the official NC D-400 lines 10a, 10b, 12a, 14, 15, and 28 before the optional fund contribution", () => {
    const result = calculateReturn(NCDOR_2025_VITA_Q1);

    expect(TaxReturnInputSchema.parse(NCDOR_2025_VITA_Q1).ncQualifyingChildCount).toBe(1);
    expect(result.state.taxableIncomeCents).toBe(d(12_853));
    expect(result.state.totalTaxCents).toBe(d(546));
    expect(result.state.refundCents - result.state.amountOwedCents).toBe(d(157));
    expect(calculateReturn({ ...NCDOR_2025_VITA_Q1, roundingMode: "cents" }).state.totalTaxCents).toBe(d(546.25));

    const ncLines = result.state.lines;
    expect(ncLines.find((line) => line.line === "10b")).toMatchObject({ amountCents: d(2_500) });
    expect(ncLines.find((line) => line.line === "12a")).toMatchObject({ amountCents: d(21_625) });
    expect(ncLines.find((line) => line.line === "14")).toMatchObject({ amountCents: d(12_853) });
    expect(ncLines.find((line) => line.line === "15")).toMatchObject({ amountCents: d(546) });
    expect(ncLines.find((line) => line.line === "28")).toMatchObject({ amountCents: d(157) });
    expect(ncLines.find((line) => line.line === "34")).toBeUndefined();
    expect(result.state.refundCents - d(10)).toBe(d(147));
  });
});
