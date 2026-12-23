import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const STANDARD_DEDUCTION_2025_SINGLE = dollars(15_750);
const QBI_THRESHOLD_2025_SINGLE = dollars(197_300);

function fifth(cents: number): number {
  return Number((BigInt(Math.max(0, cents)) * 2n + 5n) / 10n);
}

const wages = (cents: number) => [
  { id: "w", employer: "Employer", owner: "primary" as const, box1WagesCents: cents, box2FedWithheldCents: 0 },
];

function k1(id: string, fields: Record<string, unknown>) {
  return { id, entityName: `Private Entity ${id}`, form: "1120S" as const, materialParticipation: true, ...fields };
}

function qbiFor(draft: Parameters<typeof calculateReturn>[0]) {
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  return result;
}

describe("K-1 section 199A items on Form 8995 / 8995-A (IRC 199A, Reg. 1.199A-3)", () => {
  it("gives 20% of a K-1's qualified business income below the threshold", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(100_000)),
      scheduleK1s: [k1("a", { ordinaryBusinessCents: dollars(100_000), qbiIncomeCents: dollars(100_000) })],
    });
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(100_000)));
  });

  it("counts only the basis-allowed part of a K-1 QBI loss against other QBI", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(100_000)),
      sCorpBases: [{ id: "b", entityName: "Private Entity b", k1Id: "b", beginningStockBasisCents: dollars(30_000) }],
      scheduleK1s: [
        k1("a", { ordinaryBusinessCents: dollars(100_000), qbiIncomeCents: dollars(100_000) }),
        k1("b", { ordinaryBusinessCents: -dollars(80_000), qbiIncomeCents: -dollars(80_000) }),
      ],
    });
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(100_000 - 30_000)));
    expect(result.federal.qbiLossCarryforwardOutCents).toBe(0);
  });

  it("keeps a passive K-1 loss that Form 8582 suspends out of this year's QBI", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(160_000)),
      scheduleK1s: [
        k1("a", { ordinaryBusinessCents: dollars(30_000), qbiIncomeCents: dollars(30_000) }),
        k1("p", { materialParticipation: false, ordinaryBusinessCents: -dollars(40_000), qbiIncomeCents: -dollars(40_000) }),
      ],
    });
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(30_000)));
  });

  it("reduces QBI by a prior passive loss that this year's passive income releases", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(60_000)),
      scheduleK1s: [
        k1("p", {
          materialParticipation: false,
          ordinaryBusinessCents: dollars(50_000),
          qbiIncomeCents: dollars(50_000),
          priorSuspendedPassiveLossCents: dollars(20_000),
        }),
      ],
    });
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(30_000)));
  });

  it("limits a K-1 trade above the phase-in range to 50% of its W-2 wages, and an SSTB to zero", () => {
    const base = { taxYear: 2025 as const, filingStatus: "single" as const, w2s: wages(dollars(200_000)) };
    const limited = qbiFor({
      ...base,
      scheduleK1s: [
        k1("a", { ordinaryBusinessCents: dollars(400_000), qbiIncomeCents: dollars(400_000), qbiW2WagesCents: dollars(60_000) }),
      ],
    });
    const taxable = dollars(600_000) - STANDARD_DEDUCTION_2025_SINGLE;
    expect(taxable).toBeGreaterThan(QBI_THRESHOLD_2025_SINGLE + dollars(50_000));
    expect(limited.federal.qbiDeductionCents).toBe(dollars(30_000));
    const sstb = qbiFor({
      ...base,
      scheduleK1s: [
        k1("a", {
          ordinaryBusinessCents: dollars(400_000),
          qbiIncomeCents: dollars(400_000),
          qbiW2WagesCents: dollars(60_000),
          qbiIsSstb: true,
        }),
      ],
    });
    expect(sstb.federal.qbiDeductionCents).toBe(0);
  });

  it("adds 20% of qualified REIT dividends and PTP income from the K-1", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(80_000)),
      scheduleK1s: [
        {
          id: "r",
          entityName: "Private Fund r",
          form: "1065",
          ordinaryDividendsCents: dollars(10_000),
          qbiReitDividendsCents: dollars(6_000),
          ordinaryBusinessCents: dollars(4_000),
          qbiPtpIncomeCents: dollars(4_000),
        },
      ],
    });
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(10_000)));
  });

  it("puts K-1 royalties on Schedule E and K-1 charitable cash and investment interest where direct entries would go", () => {
    const shared = { taxYear: 2025 as const, filingStatus: "single" as const, w2s: wages(dollars(300_000)) };
    const viaK1 = qbiFor({
      ...shared,
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: dollars(5_000) }],
      scheduleA: { mortgageInterestCents: dollars(20_000) },
      scheduleK1s: [
        k1("a", { royaltiesCents: dollars(7_000), charitableCashCents: dollars(9_000), investmentInterestCents: dollars(3_000) }),
      ],
    });
    const direct = qbiFor({
      ...shared,
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: dollars(5_000) }],
      form1099Miscs: [{ id: "m", payer: "Payer", box2RoyaltiesCents: dollars(7_000) }],
      scheduleA: { mortgageInterestCents: dollars(20_000), charitableCashCents: dollars(9_000) },
      investmentInterestExpenseCents: dollars(3_000),
    });
    expect(viaK1.federal.agiCents).toBe(direct.federal.agiCents);
    expect(viaK1.federal.deductionCents).toBe(direct.federal.deductionCents);
    expect(viaK1.federal.taxableIncomeCents).toBe(direct.federal.taxableIncomeCents);
    expect(viaK1.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_ITEMS_NOT_ROUTED");
  });

  it("subtracts the K-1's share of the half-SE deduction from that K-1's QBI", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      w2s: wages(dollars(50_000)),
      scheduleK1s: [
        {
          id: "g",
          entityName: "Private LLP",
          form: "1065",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(80_000),
          selfEmploymentEarningsCents: dollars(80_000),
          qbiIncomeCents: dollars(80_000),
        },
      ],
    });
    const half = result.federal.deductibleHalfSeTaxCents;
    expect(half).toBeGreaterThan(0);
    expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(80_000) - half));
  });

  it("keeps entity names out of the QBI trade rows", () => {
    const result = qbiFor({
      taxYear: 2025,
      filingStatus: "single",
      scheduleK1s: [k1("a", { ordinaryBusinessCents: dollars(10_000), qbiIncomeCents: dollars(10_000) })],
    });
    expect(JSON.stringify(result.federal.qbiTrades)).not.toContain("Private Entity");
  });

  it("never counts more K-1 QBI loss than the basis-allowed loss, for any loss and basis", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100_000 }), fc.integer({ min: 0, max: 100_000 }), (lossDollars, basisDollars) => {
        const result = qbiFor({
          taxYear: 2025,
          filingStatus: "single",
          w2s: wages(dollars(100_000)),
          sCorpBases: [{ id: "b", entityName: "Private Entity b", k1Id: "b", beginningStockBasisCents: dollars(basisDollars) }],
          scheduleK1s: [
            k1("a", { ordinaryBusinessCents: dollars(100_000), qbiIncomeCents: dollars(100_000) }),
            k1("b", { ordinaryBusinessCents: -dollars(lossDollars), qbiIncomeCents: -dollars(lossDollars) }),
          ],
        });
        const allowed = Math.min(lossDollars, basisDollars);
        expect(result.federal.qbiDeductionCents).toBe(fifth(dollars(100_000 - allowed)));
      }),
      { numRuns: 30 },
    );
  });

  it("excludes non-QBI guaranteed-payments K-1 half-SE tax from a QBI K-1 in the 2025 single dual K-1 case", () => {
    const dualK1s = [
      {
        id: "qbi-lp",
        entityName: "Private QBI LP",
        form: "1065" as const,
        materialParticipation: true,
        ordinaryBusinessCents: dollars(50_000),
        selfEmploymentEarningsCents: dollars(50_000),
        qbiIncomeCents: dollars(50_000),
      },
      {
        id: "gp-lp",
        entityName: "Private GP LP",
        form: "1065" as const,
        materialParticipation: true,
        guaranteedPaymentsCents: dollars(100_000),
        guaranteedPaymentsServicesCents: dollars(100_000),
        selfEmploymentEarningsCents: dollars(100_000),
      },
    ];
    const whole = qbiFor({ taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar", scheduleK1s: dualK1s });
    expect(whole.federal.qbiDeductionCents).toBe(dollars(9_294));
    const exact = qbiFor({ taxYear: 2025, filingStatus: "single", scheduleK1s: dualK1s });
    const attributableHalfSe = Math.round((exact.federal.deductibleHalfSeTaxCents * 50_000) / 150_000);
    expect(exact.federal.qbiDeductionCents).toBe(fifth(dollars(50_000) - attributableHalfSe));
  });

  it("keeps spouse K-1 half-SE tax separate from primary QBI K-1 trades on MFJ returns", () => {
    const primaryQbiK1 = {
      id: "p-qbi",
      entityName: "Private Primary LP",
      form: "1065" as const,
      owner: "primary" as const,
      materialParticipation: true,
      ordinaryBusinessCents: dollars(50_000),
      selfEmploymentEarningsCents: dollars(50_000),
      qbiIncomeCents: dollars(50_000),
    };
    const primaryOnly = qbiFor({ taxYear: 2025, filingStatus: "mfj", w2s: wages(dollars(60_000)), scheduleK1s: [primaryQbiK1] });
    const withSpouseGp = qbiFor({
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: wages(dollars(60_000)),
      scheduleK1s: [
        primaryQbiK1,
        {
          id: "s-gp",
          entityName: "Private Spouse GP LP",
          form: "1065" as const,
          owner: "spouse" as const,
          materialParticipation: true,
          guaranteedPaymentsCents: dollars(100_000),
          guaranteedPaymentsServicesCents: dollars(100_000),
          selfEmploymentEarningsCents: dollars(100_000),
        },
      ],
    });
    expect(withSpouseGp.federal.qbiDeductionCents).toBe(primaryOnly.federal.qbiDeductionCents);
    const withBothOwners = qbiFor({
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: wages(dollars(60_000)),
      scheduleK1s: [
        primaryQbiK1,
        {
          id: "s-qbi",
          entityName: "Private Spouse QBI LP",
          form: "1065" as const,
          owner: "spouse" as const,
          materialParticipation: true,
          ordinaryBusinessCents: dollars(40_000),
          selfEmploymentEarningsCents: dollars(40_000),
          qbiIncomeCents: dollars(40_000),
        },
        {
          id: "s-gp",
          entityName: "Private Spouse GP LP",
          form: "1065" as const,
          owner: "spouse" as const,
          materialParticipation: true,
          guaranteedPaymentsCents: dollars(80_000),
          guaranteedPaymentsServicesCents: dollars(80_000),
          selfEmploymentEarningsCents: dollars(80_000),
        },
      ],
    });
    const primaryHalfSe = primaryOnly.federal.deductibleHalfSeTaxCents;
    const spouseHalfSe = withBothOwners.federal.deductibleHalfSeTaxCents - primaryHalfSe;
    const spouseQbiHalfSe = Math.round((spouseHalfSe * 40_000) / 120_000);
    const expectedNetQbi = dollars(50_000) - primaryHalfSe + (dollars(40_000) - spouseQbiHalfSe);
    expect(Math.abs(withBothOwners.federal.qbiDeductionCents - fifth(expectedNetQbi))).toBeLessThanOrEqual(1);
  });

  it("allocates half-SE tax proportionally across QBI and non-QBI guaranteed-payments K-1s below the threshold", () => {
    fc.assert(
      fc.property(fc.integer({ min: 5_000, max: 70_000 }), fc.integer({ min: 5_000, max: 100_000 }), (qbiDollars, gpDollars) => {
        const result = qbiFor({
          taxYear: 2025,
          filingStatus: "single",
          scheduleK1s: [
            {
              id: "qbi",
              entityName: "Private QBI LP",
              form: "1065",
              materialParticipation: true,
              ordinaryBusinessCents: dollars(qbiDollars),
              selfEmploymentEarningsCents: dollars(qbiDollars),
              qbiIncomeCents: dollars(qbiDollars),
            },
            {
              id: "gp",
              entityName: "Private GP LP",
              form: "1065",
              materialParticipation: true,
              guaranteedPaymentsCents: dollars(gpDollars),
              guaranteedPaymentsServicesCents: dollars(gpDollars),
              selfEmploymentEarningsCents: dollars(gpDollars),
            },
          ],
        });
        const totalSeCents = dollars(qbiDollars + gpDollars);
        const statutoryHalfSe = (totalSeCents * 0.9235 * 0.153) / 2;
        const attributableHalfSe = Math.round((statutoryHalfSe * qbiDollars) / (qbiDollars + gpDollars));
        const netQbiCents = dollars(qbiDollars) - attributableHalfSe;
        const taxableBeforeQbiCents = Math.max(0, result.federal.agiCents - STANDARD_DEDUCTION_2025_SINGLE);
        const expectedQbiDeduction = Math.min(fifth(netQbiCents), fifth(taxableBeforeQbiCents));
        expect(Math.abs(result.federal.qbiDeductionCents - expectedQbiDeduction)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 40 },
    );
  });
});
