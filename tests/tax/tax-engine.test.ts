import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents, taxTableMidpointCents } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

describe("Federal 1040 (MFJ) + NC D-400 Tax Engine", () => {
  const w2 = (wagesDollars: number) => ({
    id: "w2-1",
    owner: "primary" as const,
    employer: "Acme",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
  });

  it("calculates 2025 MFJ with 2 W-2s, 1099-INT (US Treasury exempt from NC), 1099-DIV, 1099-B + crypto, and NIIT", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: d(160_000),
          box2FedWithheldCents: d(28_000),
          box3SsWagesCents: d(160_000),
          box5MedicareWagesCents: d(160_000),
          box6MedicareWithheldCents: d(2_320),
          state: "NC",
          box16StateWagesCents: d(160_000),
          box17StateWithheldCents: d(6_500),
        },
        {
          id: "w2-2",
          owner: "spouse",
          employer: "Beta LLC",
          box1WagesCents: d(110_000),
          box2FedWithheldCents: d(18_000),
          box3SsWagesCents: d(110_000),
          box5MedicareWagesCents: d(110_000),
          box6MedicareWithheldCents: d(1_595),
          state: "NC",
          box16StateWagesCents: d(110_000),
          box17StateWithheldCents: d(4_400),
        },
      ],
      form1099Ints: [
        {
          id: "int-1",
          payer: "TreasuryDirect",
          box1InterestCents: 0,
          box3UsTreasuryInterestCents: d(4_000),
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ],
      form1099Divs: [
        {
          id: "div-1",
          payer: "Fidelity",
          box1aOrdinaryDividendsCents: d(6_000),
          box1bQualifiedDividendsCents: d(4_500),
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          box7ForeignTaxPaidCents: d(150),
          usTreasuryDividendCents: d(1_000),
        },
      ],
      capitalLots: [
        {
          id: "lot-1",
          source: "1099-b",
          broker: "Fidelity",
          description: "VTI",
          term: "long",
          covered: true,
          proceedsCents: d(30_000),
          costBasisCents: d(20_000),
          washSaleDisallowedCents: 0,
        },
        {
          id: "lot-2",
          source: "crypto",
          broker: "Coinbase",
          description: "0.2 BTC",
          term: "short",
          covered: false,
          proceedsCents: d(12_000),
          costBasisCents: d(10_500),
          washSaleDisallowedCents: 0,
        },
      ],
      priorShortTermLossCarryforwardCents: 0,
      priorLongTermLossCarryforwardCents: 0,
      adjustmentsToIncomeCents: 0,
      itemizedDeductionsCents: 0,
      fedEstimatedPaymentsCents: 0,
      ncEstimatedPaymentsCents: 0,
    };

    const res = calculateReturn(input);
    expect(res.invariants).toEqual([]);

    expect(res.federal.agiCents).toBe(d(291_500));
    expect(res.federal.deductionUsed).toBe("standard");
    expect(res.federal.deductionCents).toBe(d(31_500));
    expect(res.federal.taxableIncomeCents).toBe(d(260_000));

    expect(res.federal.niitCents).toBe(d(817));
    expect(res.federal.additionalMedicareTaxCents).toBe(d(180));
    expect(res.federal.foreignTaxCreditCents).toBe(d(150));

    expect(res.state.lines.find((line) => line.line === "9")?.amountCents).toBe(d(5_000));
    expect(res.state.taxableIncomeCents).toBe(d(261_000));
    expect(res.state.totalTaxCents).toBe(d(11_092.5));
  });

  it("caps net capital losses at $3,000 and tracks carryforward + wash sales", () => {
    const res = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: d(120_000),
          box2FedWithheldCents: d(15_000),
          box3SsWagesCents: d(120_000),
          box5MedicareWagesCents: d(120_000),
          box6MedicareWithheldCents: d(1_740),
          state: "NC",
          box16StateWagesCents: d(120_000),
          box17StateWithheldCents: d(4_000),
        },
      ],
      form1099Ints: [],
      form1099Divs: [],
      capitalLots: [
        {
          id: "lot-loss",
          source: "1099-b",
          broker: "Schwab",
          description: "XYZ",
          term: "short",
          covered: true,
          proceedsCents: d(10_000),
          costBasisCents: d(20_000),
          washSaleDisallowedCents: d(2_000),
        },
      ],
      priorShortTermLossCarryforwardCents: 0,
      priorLongTermLossCarryforwardCents: 0,
      adjustmentsToIncomeCents: 0,
      itemizedDeductionsCents: 0,
      fedEstimatedPaymentsCents: 0,
      ncEstimatedPaymentsCents: 0,
    });

    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(-8_000));
    expect(res.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(-3_000));
    expect(res.federal.scheduleD.capitalLossCarryforwardCents).toBe(d(5_000));
    expect(res.federal.agiCents).toBe(d(117_000));
    expect(res.state.taxableIncomeCents).toBe(d(91_500));
    expect(res.state.totalTaxCents).toBe(Math.round(d(91_500) * 0.0399));
  });

  it("flags invariant violations when Box 1b exceeds Box 1a", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "NC",
      w2s: [],
      form1099Ints: [],
      form1099Divs: [
        {
          id: "bad-div",
          payer: "BrokenBroker",
          box1aOrdinaryDividendsCents: d(100),
          box1bQualifiedDividendsCents: d(250),
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          box7ForeignTaxPaidCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
      capitalLots: [],
      priorShortTermLossCarryforwardCents: 0,
      priorLongTermLossCarryforwardCents: 0,
      adjustmentsToIncomeCents: 0,
      itemizedDeductionsCents: 0,
      fedEstimatedPaymentsCents: 0,
      ncEstimatedPaymentsCents: 0,
    });

    expect(res.invariants.some((v) => v.code === "DIV_QUALIFIED_EXCEEDS_ORDINARY")).toBe(true);
  });

  it("applies the Form 8995 Section 199A dividend deduction (20% of Box 5) on 1040 line 13", () => {
    const res = calculateReturn({
      taxYear: 2025,
      state: "NC",
      w2s: [w2(100_000)],
      form1099Divs: [{ id: "reit", payer: "REIT Fund", box1aOrdinaryDividendsCents: d(1_000), section199aDividendsCents: d(1_000) }],
    });

    expect(res.federal.agiCents).toBe(d(101_000));
    expect(res.federal.qbiDeductionCents).toBe(d(200));
    expect(res.federal.taxableIncomeCents).toBe(d(69_300));
    expect(res.state.taxableIncomeCents).toBe(d(101_000 - 25_500));
  });

  it("caps the QBI deduction at 20% of (taxable income before QBI - net capital gain)", () => {
    const res = calculateReturn({
      taxYear: 2025,
      w2s: [w2(25_000)],
      form1099Divs: [
        { id: "reit", payer: "REIT Fund", box1aOrdinaryDividendsCents: d(10_000), section199aDividendsCents: d(10_000) },
        { id: "qual", payer: "Index Fund", box1aOrdinaryDividendsCents: d(8_000), box1bQualifiedDividendsCents: d(8_000) },
      ],
    });

    expect(res.federal.qbiDeductionCents).toBe(d(700));
    expect(res.federal.taxableIncomeCents).toBe(d(10_800));
  });

  it("flags Box 5 Section 199A dividends that exceed Box 1a", () => {
    const res = calculateReturn({
      taxYear: 2025,
      form1099Divs: [{ id: "bad", payer: "BrokenBroker", box1aOrdinaryDividendsCents: d(10), section199aDividendsCents: d(20) }],
    });
    expect(res.invariants.some((v) => v.code === "DIV_SECTION_199A_EXCEEDS_ORDINARY")).toBe(true);
  });

  it("reduces Form 8960 net investment income by the allowable capital loss (down to -$3,000)", () => {
    const res = calculateReturn({
      taxYear: 2025,
      w2s: [w2(300_000)],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(10_000) }],
      capitalLots: [
        {
          id: "loss",
          source: "1099-b",
          broker: "Broker",
          description: "XYZ",
          term: "short",
          proceedsCents: d(2_000),
          costBasisCents: d(10_000),
        },
      ],
    });

    expect(res.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(-3_000));
    expect(res.federal.niitCents).toBe(d(266));
  });

  it("floors Form 8960 net investment income at zero when the capital loss exceeds other NII", () => {
    const res = calculateReturn({
      taxYear: 2025,
      w2s: [w2(300_000)],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(1_000) }],
      capitalLots: [
        {
          id: "loss",
          source: "1099-b",
          broker: "Broker",
          description: "XYZ",
          term: "long",
          proceedsCents: d(1_000),
          costBasisCents: d(6_000),
        },
      ],
    });
    expect(res.federal.niitCents).toBe(0);
  });

  it("rounds to whole dollars IRS-style (half-up on magnitude, rejects non-integer cents)", () => {
    expect(roundToWholeDollarsCents(49)).toBe(0);
    expect(roundToWholeDollarsCents(50)).toBe(100);
    expect(roundToWholeDollarsCents(12_349)).toBe(12_300);
    expect(roundToWholeDollarsCents(12_350)).toBe(12_400);
    expect(roundToWholeDollarsCents(-64_049)).toBe(-64_000);
    expect(roundToWholeDollarsCents(-64_050)).toBe(-64_100);
    expect(roundToWholeDollarsCents(0)).toBe(0);
    expect(() => roundToWholeDollarsCents(32_149.9)).toThrow(RangeError);
    expect(() => roundToWholeDollarsCents(Number.NaN)).toThrow(RangeError);
    expect(() => roundToWholeDollarsCents(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => roundToWholeDollarsCents(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => roundToWholeDollarsCents(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
  });

  it("maps taxable income to IRS Tax Table row midpoints", () => {
    expect(taxTableMidpointCents(d(4))).toBe(0);
    expect(taxTableMidpointCents(d(12))).toBe(d(10));
    expect(taxTableMidpointCents(d(2_999))).toBe(d(2_987.5));
    expect(taxTableMidpointCents(d(3_000))).toBe(d(3_025));
    expect(taxTableMidpointCents(d(69_735))).toBe(d(69_725));
  });

  it("keeps exact cents by default and rounds every line in wholeDollar mode", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "NC",
      w2s: [{ ...w2(0), box1WagesCents: 10_000_040 }],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: 123_456 }],
    };

    const cents = calculateReturn(draft);
    expect(cents.federal.roundingMode).toBe("cents");
    expect(cents.federal.agiCents).toBe(10_123_496);
    expect(cents.federal.taxableIncomeCents).toBe(6_973_496);
    expect(cents.federal.incomeTaxCents).toBe(789_120);

    const whole = calculateReturn({ ...draft, roundingMode: "wholeDollar" });
    expect(whole.federal.wagesCents).toBe(d(100_000));
    expect(whole.federal.taxableInterestCents).toBe(d(1_235));
    expect(whole.federal.agiCents).toBe(d(101_235));
    expect(whole.federal.taxableIncomeCents).toBe(d(69_735));
    expect(whole.federal.incomeTaxCents).toBe(d(7_890));
    expect(whole.state.totalTaxCents).toBe(d(3_219));
    for (const v of [
      whole.federal.totalTaxCents,
      whole.federal.refundOrOwedCents,
      whole.state.taxableIncomeCents,
      whole.state.refundCents - whole.state.amountOwedCents,
    ]) {
      expect(Math.abs(v % 100)).toBe(0);
    }
  });
});
