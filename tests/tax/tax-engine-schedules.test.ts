import { describe, expect, it } from "vitest";
import { calculateReturn, computeBracketTax, mulRateHalfUp } from "../../src/tax/engine.js";

const d = (dollars: number): number => Math.round(dollars * 100);

describe("Federal 1040 (MFJ) + NC D-400 Tax Engine", () => {
  const w2 = (wagesDollars: number) => ({
    id: "w2-1",
    owner: "primary" as const,
    employer: "Acme",
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
  });

  it("computes Schedule SE with per-owner OASDI wage cap and reduces AGI by 1/2 SE tax", () => {
    const res = calculateReturn({
      taxYear: 2023,
      w2s: [
        {
          id: "w2-primary",
          owner: "primary",
          employer: "Primary Co",
          box1WagesCents: d(150_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(150_000),
        },
        {
          id: "w2-spouse",
          owner: "spouse",
          employer: "Spouse Co",
          box1WagesCents: d(170_000),
          box2FedWithheldCents: 0,
          box3SsWagesCents: d(170_000),
        },
      ],
      scheduleCNetProfitCents: d(20_000),
      scheduleCOwner: "primary",
    });

    expect(res.federal.seNetEarningsCents).toBe(1_847_000);
    expect(res.federal.seTaxCents).toBe(180_043);
    expect(res.federal.deductibleHalfSeTaxCents).toBe(90_022);
    expect(res.federal.adjustmentsCents).toBe(90_022);
    expect(res.federal.agiCents).toBe(33_909_978);
    expect(res.federal.totalTaxCents).toBe(res.federal.incomeTaxCents + res.federal.seTaxCents + res.federal.additionalMedicareTaxCents);
  });

  it("skips Schedule SE below $400 profit and excludes active Schedule C loss from Form 8960 NIIT", () => {
    const belowThreshold = calculateReturn({ taxYear: 2024, w2s: [w2(100_000)], scheduleCNetProfitCents: d(350) });
    expect(belowThreshold.federal.seNetEarningsCents).toBe(0);
    expect(belowThreshold.federal.seTaxCents).toBe(0);
    expect(belowThreshold.federal.deductibleHalfSeTaxCents).toBe(0);

    const activeLossWithNiit = calculateReturn({
      taxYear: 2024,
      w2s: [w2(250_000)],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: d(10_000) }],
      scheduleCNetProfitCents: d(-5_000),
    });
    expect(activeLossWithNiit.federal.agiCents).toBe(d(255_000));
    expect(activeLossWithNiit.federal.niitCents).toBe(d(190));
    expect(activeLossWithNiit.federal.qbiDeductionCents).toBe(0);
    expect(activeLossWithNiit.federal.qbiLossCarryforwardOutCents).toBe(d(5_000));
  });

  it("computes Form 8995 business QBI, loss carryforward, and independent REIT dividend component", () => {
    const lossPlusReit = calculateReturn({
      taxYear: 2025,
      w2s: [w2(120_000)],
      form1099Divs: [{ id: "reit", payer: "REIT Fund", box1aOrdinaryDividendsCents: d(500), section199aDividendsCents: d(500) }],
      priorQbiLossCarryforwardCents: d(720),
    });
    expect(lossPlusReit.federal.qbiDeductionCents).toBe(d(100));
    expect(lossPlusReit.federal.qbiLossCarryforwardOutCents).toBe(d(720));

    const absorbed = calculateReturn({
      taxYear: 2025,
      w2s: [{ ...w2(180_000), box3SsWagesCents: d(180_000) }],
      scheduleCNetProfitCents: d(5_000),
      priorQbiLossCarryforwardCents: d(1_000),
      roundingMode: "wholeDollar",
    });
    expect(absorbed.federal.seTaxCents).toBe(d(134));
    expect(absorbed.federal.deductibleHalfSeTaxCents).toBe(d(67));
    expect(absorbed.federal.qbiDeductionCents).toBe(d(787));
    expect(absorbed.federal.qbiLossCarryforwardOutCents).toBe(0);
  });

  it("flows Schedule E ordinary income, Form 4797 §1231, and K-1 capital gains into Schedule D and carryforwards", () => {
    const res = calculateReturn({
      taxYear: 2022,
      w2s: [w2(120_000)],
      capitalLots: [
        {
          id: "st-loss",
          source: "1099-b",
          broker: "Broker",
          description: "ST",
          term: "short",
          proceedsCents: d(1_000),
          costBasisCents: d(6_460),
        },
        {
          id: "lt-gain",
          source: "1099-b",
          broker: "Broker",
          description: "LT",
          term: "long",
          proceedsCents: d(3_332),
          costBasisCents: d(1_000),
        },
      ],
      scheduleEOrdinaryIncomeCents: d(29),
      form4797Section1231GainCents: d(47),
      k1ShortTermCapitalGainCents: d(5),
      k1LongTermCapitalGainCents: d(1),
    });

    expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(d(-5_455));
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(d(2_380));
    expect(res.federal.scheduleD.combinedCapitalGainLossCents).toBe(d(-3_075));
    expect(res.federal.scheduleD.allowableCapitalGainLossCents).toBe(d(-3_000));
    expect(res.federal.scheduleD.capitalLossCarryforwardCents).toBe(d(75));
    expect(res.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(d(75));
    expect(res.federal.scheduleD.longTermCapitalLossCarryforwardCents).toBe(0);
    expect(res.federal.agiCents).toBe(d(117_029));
  });

  it("CE-2: skips Schedule SE when net SE earnings (profit * 0.9235) < $400", () => {
    const at400Profit = calculateReturn({ taxYear: 2025, scheduleCNetProfitCents: 40_000 });
    expect(at400Profit.federal.seNetEarningsCents).toBe(0);
    expect(at400Profit.federal.seTaxCents).toBe(0);
    expect(at400Profit.federal.deductibleHalfSeTaxCents).toBe(0);

    const justBelow = calculateReturn({ taxYear: 2025, scheduleCNetProfitCents: 43_312 });
    expect(justBelow.federal.seNetEarningsCents).toBe(0);
    expect(justBelow.federal.seTaxCents).toBe(0);

    const atThreshold = calculateReturn({ taxYear: 2025, scheduleCNetProfitCents: 43_314 });
    expect(atThreshold.federal.seNetEarningsCents).toBe(40_000);
    expect(atThreshold.federal.seTaxCents).toBeGreaterThan(0);
  });

  it("CE-3: QDCG Worksheet Line 25 caps income tax at regular ordinary tax across the 12%/15% overlap", () => {
    const res2025 = calculateReturn({
      taxYear: 2025,
      w2s: [w2(128_200)],
      form1099Divs: [{ id: "div-overlap", payer: "Broker", box1aOrdinaryDividendsCents: d(250), box1bQualifiedDividendsCents: d(250) }],
    });
    expect(res2025.federal.incomeTaxCents).toBe(1_115_700);
    expect(res2025.federal.ordinaryTaxCents + res2025.federal.preferentialTaxCents).toBe(res2025.federal.incomeTaxCents);

    const res2026 = calculateReturn({
      taxYear: 2026,
      w2s: [w2(131_100)],
      form1099Divs: [
        { id: "div-overlap-2026", payer: "Broker", box1aOrdinaryDividendsCents: d(1_900), box1bQualifiedDividendsCents: d(1_900) },
      ],
    });
    expect(res2026.federal.incomeTaxCents).toBe(1_160_000);
  });

  it("CE-4: flags WASH_SALE_EXCEEDS_LOSS and clamps wash sales so they cannot create a gain", () => {
    const res = calculateReturn({
      taxYear: 2025,
      capitalLots: [
        {
          id: "lot-wash-zero-loss",
          source: "1099-b",
          broker: "SecretBroker",
          description: "XYZ",
          term: "short",
          proceedsCents: 100_000,
          costBasisCents: 100_000,
          washSaleDisallowedCents: 50_000,
        },
      ],
    });
    expect(res.invariants.some((v) => v.code === "WASH_SALE_EXCEEDS_LOSS")).toBe(true);
    expect(res.federal.scheduleD.shortTermWashSalesCents).toBe(0);
    expect(res.federal.scheduleD.netShortTermGainLossCents).toBe(0);
    expect(res.federal.agiCents).toBe(0);
  });

  it("CE-10: invariant violation messages exclude raw employer/payer PII", () => {
    const res = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w2-1", owner: "primary", employer: "ACME Secret Corp", box1WagesCents: 100, box2FedWithheldCents: 200 }],
      form1099Ints: [{ id: "int-1", payer: "Secret Bank NA", box1InterestCents: 100, box3UsTreasuryInterestCents: 200 }],
      form1099Divs: [{ id: "div-1", payer: "Private Wealth LLC", box1aOrdinaryDividendsCents: 100, box1bQualifiedDividendsCents: 200 }],
    });
    expect(res.invariants.length).toBe(2);
    const serialized = JSON.stringify(res.invariants);
    expect(serialized).not.toContain("ACME Secret Corp");
    expect(serialized).not.toContain("Secret Bank NA");
    expect(serialized).not.toContain("Private Wealth LLC");
  });

  it("CE-11: matches W-2 NC state withholding case-insensitively with whitespace trimming", () => {
    const res = calculateReturn({ taxYear: 2025, state: "NC", w2s: [{ ...w2(50_000), state: " nc ", box17StateWithheldCents: 5_000 }] });
    expect(res.state.withholdingCents).toBe(5_000);
  });

  it("CE-13: rejects unsafe integer cent values (such as 2^53) in Zod schema parsing", () => {
    expect(() => calculateReturn({ taxYear: 2025, w2s: [{ ...w2(0), box1WagesCents: 2 ** 53 }] })).toThrow(/safe integer range/);
    expect(() => calculateReturn({ taxYear: 2025, scheduleCNetProfitCents: -(2 ** 53) })).toThrow(/safe integer range/);
  });

  it("CE-14: performs exact rational half-up rate multiplication without binary64 tie drift", () => {
    expect(mulRateHalfUp(1_500, 9, 1_000)).toBe(14);
    expect(mulRateHalfUp(90, 35, 100)).toBe(32);
    expect(computeBracketTax(90, [{ upToCents: Number.POSITIVE_INFINITY, rate: 0.35 }])).toBe(32);

    const res = calculateReturn({ taxYear: 2025, w2s: [{ ...w2(0), box1WagesCents: 25_001_500, box5MedicareWagesCents: 25_001_500 }] });
    expect(res.federal.additionalMedicareTaxCents).toBe(14);
  });
});
