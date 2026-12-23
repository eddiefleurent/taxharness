import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
type TaxYear = (typeof TAX_YEARS)[number];

const dollars = (n: number) => n * 100;

const OASDI_WAGE_BASE_CENTS: Record<TaxYear, number> = {
  2022: dollars(147_000),
  2023: dollars(160_200),
  2024: dollars(168_600),
  2025: dollars(176_100),
  2026: dollars(184_500),
};

const SEP_415C_LIMIT_CENTS: Record<TaxYear, number> = {
  2022: dollars(61_000),
  2023: dollars(66_000),
  2024: dollars(69_000),
  2025: dollars(70_000),
  2026: dollars(72_000),
};

const SINGLE_STANDARD_DEDUCTION_CENTS: Record<TaxYear, number> = {
  2022: dollars(12_950),
  2023: dollars(13_850),
  2024: dollars(14_600),
  2025: dollars(15_750),
  2026: dollars(16_100),
};

function halfUp(numerator: bigint, denominator: bigint): number {
  if (numerator >= 0n) return Number((numerator * 2n + denominator) / (denominator * 2n));
  return -Number((-numerator * 2n + denominator) / (denominator * 2n));
}

function roundLine(cents: number, wholeDollar: boolean): number {
  if (!wholeDollar) return cents;
  return halfUp(BigInt(cents), 100n) * 100;
}

function scheduleSeOracle(year: TaxYear, combinedSeProfitCents: number, w2SsWagesCents: number, wholeDollar: boolean) {
  const netEarningsCents = combinedSeProfitCents > 0 ? roundLine(halfUp(BigInt(combinedSeProfitCents) * 9235n, 10_000n), wholeDollar) : 0;
  if (netEarningsCents < dollars(400)) {
    return { seTaxCents: 0, halfSeTaxCents: 0 };
  }
  const oasdiBaseCents = Math.min(netEarningsCents, Math.max(0, OASDI_WAGE_BASE_CENTS[year] - w2SsWagesCents));
  const oasdiTaxCents = roundLine(halfUp(BigInt(oasdiBaseCents) * 124n, 1000n), wholeDollar);
  const medicareTaxCents = roundLine(halfUp(BigInt(netEarningsCents) * 29n, 1000n), wholeDollar);
  const seTaxCents = oasdiTaxCents + medicareTaxCents;
  const halfSeTaxCents = roundLine(halfUp(BigInt(seTaxCents), 2n), wholeDollar);
  return { seTaxCents, halfSeTaxCents };
}

function sepOracle(year: TaxYear, combinedSeProfitCents: number, halfSeTaxCents: number, requestedCents: number, wholeDollar: boolean) {
  const netAdjusted = Math.max(0, combinedSeProfitCents - halfSeTaxCents);
  const rateCap = roundLine(halfUp(BigInt(netAdjusted), 5n), wholeDollar);
  const cap = Math.min(rateCap, SEP_415C_LIMIT_CENTS[year]);
  return Math.min(roundLine(requestedCents, wholeDollar), cap);
}

function seHealthOracle(
  combinedSeProfitCents: number,
  halfSeTaxCents: number,
  seRetirementCents: number,
  premiumsPaidCents: number,
  wholeDollar: boolean,
) {
  const earnedIncomeLimit = Math.max(0, combinedSeProfitCents - halfSeTaxCents - seRetirementCents);
  return Math.min(roundLine(premiumsPaidCents, wholeDollar), earnedIncomeLimit);
}

function form8995BelowThresholdOracle(
  year: TaxYear,
  netQbiCents: number,
  taxableIncomeBeforeQbiCents: number,
  activeNetQbiCents: number,
  wholeDollar: boolean,
) {
  const qbiComponentCents = netQbiCents > 0 ? roundLine(halfUp(BigInt(netQbiCents), 5n), wholeDollar) : 0;
  const incomeLimitCents = taxableIncomeBeforeQbiCents > 0 ? roundLine(halfUp(BigInt(taxableIncomeBeforeQbiCents), 5n), wholeDollar) : 0;
  const minimumDeductionCents = year >= 2026 && activeNetQbiCents >= dollars(1_000) ? dollars(400) : 0;
  return Math.max(minimumDeductionCents, Math.min(qbiComponentCents, incomeLimitCents));
}

function generalPartnerK1(fields: {
  id?: string;
  ordinaryBusinessCents: number;
  guaranteedPaymentsCents?: number;
  selfEmploymentEarningsCents?: number;
  qbiIncomeCents?: number;
  qbiW2WagesCents?: number;
  qbiIsSstb?: boolean;
}) {
  return {
    id: fields.id ?? "k1-gp",
    entityName: "Partner Ops LP",
    form: "1065" as const,
    owner: "primary" as const,
    materialParticipation: true,
    ordinaryBusinessCents: fields.ordinaryBusinessCents,
    guaranteedPaymentsCents: fields.guaranteedPaymentsCents ?? 0,
    selfEmploymentEarningsCents: fields.selfEmploymentEarningsCents ?? fields.ordinaryBusinessCents,
    qbiIncomeCents: fields.qbiIncomeCents ?? fields.ordinaryBusinessCents,
    qbiW2WagesCents: fields.qbiW2WagesCents ?? 0,
    qbiIsSstb: fields.qbiIsSstb ?? false,
  };
}

function w2(year: TaxYear, wagesCents: number) {
  return {
    id: "w2-primary",
    owner: "primary" as const,
    employer: "DayJob Inc",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: Math.min(wagesCents, OASDI_WAGE_BASE_CENTS[year]),
    box5MedicareWagesCents: wagesCents,
  };
}

describe("K-1 QBI shared SE health and retirement deduction allocation (IRC 199A(c)(3)(A)(ii))", () => {
  it("repro: reduces K-1-only partner QBI to $65,935 and QBI deduction to $13,187 across 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      const result = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        w2s: [w2(taxYear, dollars(50_000))],
        scheduleK1s: [generalPartnerK1({ ordinaryBusinessCents: dollars(100_000) })],
        seHealthInsurance: { premiumsPaidCents: dollars(12_000) },
        seRetirement: { planType: "sep_ira", employerContributionCents: dollars(15_000) },
      });

      const se = scheduleSeOracle(taxYear, dollars(100_000), dollars(50_000), true);
      const expectedNetQbi = dollars(100_000) - se.halfSeTaxCents - dollars(12_000) - dollars(15_000);
      const expectedQbiDeduction = halfUp(BigInt(expectedNetQbi), 500n) * 100;

      expect(expectedNetQbi).toBe(dollars(65_935));
      expect(expectedQbiDeduction).toBe(dollars(13_187));
      expect(result.federal.deductibleHalfSeTaxCents).toBe(dollars(7_065));
      expect(result.federal.qbiTrades?.[0]?.netQbiCents).toBe(dollars(65_935));
      expect(result.federal.qbiTrades?.[0]?.sharedSeDeductionCents).toBe(dollars(27_000));
      expect(result.federal.qbiDeductionCents).toBe(dollars(13_187));
      expect(result.invariants).toEqual([]);
    }
  });

  it("matches independent Form 8995 oracle for K-1-only general partners across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 10_000, max: 110_000 }).map(dollars),
        fc.integer({ min: 0, max: 35_000 }).map(dollars),
        fc.integer({ min: 0, max: 20_000 }).map(dollars),
        fc.integer({ min: 0, max: 18_000 }).map(dollars),
        (taxYear, roundingMode, k1Profit, w2Wages, sepRequest, healthPremiums) => {
          const wholeDollar = roundingMode === "wholeDollar";
          const result = calculateReturn({
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode,
            ...(w2Wages > 0 ? { w2s: [w2(taxYear, w2Wages)] } : {}),
            scheduleK1s: [generalPartnerK1({ ordinaryBusinessCents: k1Profit })],
            seRetirement: { planType: "sep_ira", employerContributionCents: sepRequest },
            seHealthInsurance: { premiumsPaidCents: healthPremiums },
          });

          const se = scheduleSeOracle(taxYear, k1Profit, Math.min(w2Wages, OASDI_WAGE_BASE_CENTS[taxYear]), wholeDollar);
          const sep = sepOracle(taxYear, k1Profit, se.halfSeTaxCents, sepRequest, wholeDollar);
          const health = seHealthOracle(k1Profit, se.halfSeTaxCents, sep, healthPremiums, wholeDollar);

          const expectedScaledQbi = k1Profit - se.halfSeTaxCents - sep - health;
          const expectedNetQbi = Math.max(0, expectedScaledQbi);
          const expectedCarryforward = Math.max(0, -expectedScaledQbi);
          const agiCents = w2Wages + k1Profit - se.halfSeTaxCents - sep - health;
          const taxableBeforeQbi = Math.max(0, agiCents - SINGLE_STANDARD_DEDUCTION_CENTS[taxYear]);
          const expectedQbiDeduction = form8995BelowThresholdOracle(taxYear, expectedNetQbi, taxableBeforeQbi, expectedNetQbi, wholeDollar);

          expect(result.federal.deductibleHalfSeTaxCents).toBe(se.halfSeTaxCents);
          expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(sep);
          expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(health);
          expect(result.federal.qbiTrades).toHaveLength(1);
          expect(result.federal.qbiTrades?.[0]?.netQbiCents).toBe(expectedNetQbi);
          expect(result.federal.qbiLossCarryforwardOutCents).toBe(expectedCarryforward);
          expect(result.federal.qbiDeductionCents).toBe(expectedQbiDeduction);
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 100, seed: 20261991 },
    );
  });

  it("allocates SE health and retirement proportionally on mixed Schedule C + K-1 returns without misallocating half-SE tax", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 15_000, max: 60_000 }).map(dollars),
        fc.integer({ min: 15_000, max: 60_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 15_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 12_000 }).map(dollars),
        (taxYear, roundingMode, schedCProfit, k1Profit, sepRequest, healthPremiums) => {
          const wholeDollar = roundingMode === "wholeDollar";
          const unit = wholeDollar ? 100 : 1;
          const result = calculateReturn({
            taxYear,
            filingStatus: "single",
            state: "none",
            roundingMode,
            w2s: [w2(taxYear, dollars(30_000))],
            scheduleCNetProfitCents: schedCProfit,
            scheduleK1s: [generalPartnerK1({ id: "k1-mix", ordinaryBusinessCents: k1Profit })],
            seRetirement: { planType: "sep_ira", employerContributionCents: sepRequest },
            seHealthInsurance: { premiumsPaidCents: healthPremiums },
          });

          const combinedSe = schedCProfit + k1Profit;
          const se = scheduleSeOracle(taxYear, combinedSe, dollars(30_000), wholeDollar);
          const sep = sepOracle(taxYear, combinedSe, se.halfSeTaxCents, sepRequest, wholeDollar);
          const health = seHealthOracle(combinedSe, se.halfSeTaxCents, sep, healthPremiums, wholeDollar);
          const benefitsTotal = sep + health;

          const trades = result.federal.qbiTrades ?? [];
          expect(trades).toHaveLength(2);
          const schedCTrade = trades.find((t) => t.id === "schedule-c-and-f");
          const k1Trade = trades.find((t) => t.id === "k1-mix");
          expect(schedCTrade?.id).toBe("schedule-c-and-f");
          expect(k1Trade?.id).toBe("k1-mix");
          if (!schedCTrade || !k1Trade) return;

          const expectedTotalScaledQbi = combinedSe - se.halfSeTaxCents - benefitsTotal;
          expect(schedCTrade.scaledQbiCents + k1Trade.scaledQbiCents).toBe(expectedTotalScaledQbi);

          const k1HalfSeApprox = halfUp(BigInt(se.halfSeTaxCents) * BigInt(k1Profit), BigInt(combinedSe));
          const schedCHalfSeApprox = se.halfSeTaxCents - k1HalfSeApprox;
          const k1PostHalfSe = k1Profit - k1HalfSeApprox;
          const schedCPostHalfSe = schedCProfit - schedCHalfSeApprox;
          const expectedK1Benefit = halfUp(BigInt(benefitsTotal) * BigInt(k1PostHalfSe), BigInt(k1PostHalfSe + schedCPostHalfSe));
          const actualK1Shared = k1Trade.sharedSeDeductionCents ?? 0;
          const actualSchedCShared = schedCTrade.sharedSeDeductionCents ?? 0;

          expect(Math.abs(actualK1Shared - expectedK1Benefit)).toBeLessThanOrEqual(unit * 2);
          expect(actualSchedCShared).toBeGreaterThanOrEqual(schedCHalfSeApprox - unit);
          expect(actualK1Shared + actualSchedCShared).toBeGreaterThanOrEqual(benefitsTotal);
          const expectedBusinessComponent =
            roundLine(halfUp(BigInt(schedCTrade.netQbiCents), 5n), wholeDollar) +
            roundLine(halfUp(BigInt(k1Trade.netQbiCents), 5n), wholeDollar);
          const taxableBeforeQbi = Math.max(
            0,
            dollars(30_000) + combinedSe - se.halfSeTaxCents - benefitsTotal - SINGLE_STANDARD_DEDUCTION_CENTS[taxYear],
          );
          const expectedIncomeLimit = roundLine(halfUp(BigInt(taxableBeforeQbi), 5n), wholeDollar);
          const expectedMinimum = taxYear >= 2026 && expectedTotalScaledQbi >= dollars(1_000) ? dollars(400) : 0;
          expect(result.federal.qbiDeductionCents).toBe(
            Math.max(expectedMinimum, Math.min(expectedBusinessComponent, expectedIncomeLimit)),
          );
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 80, seed: 20261992 },
    );
  });

  it("handles K-1 trades with zero or negative QBI and positive SE earnings cleanly into QBI loss carryforward", () => {
    for (const qbiIncomeCents of [0, -dollars(10_000)]) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode: "wholeDollar",
        scheduleK1s: [
          generalPartnerK1({
            ordinaryBusinessCents: qbiIncomeCents,
            guaranteedPaymentsCents: dollars(80_000),
            selfEmploymentEarningsCents: dollars(80_000),
            qbiIncomeCents,
            qbiW2WagesCents: dollars(20_000),
          }),
        ],
        seHealthInsurance: { premiumsPaidCents: dollars(10_000) },
        seRetirement: { planType: "sep_ira", employerContributionCents: dollars(12_000) },
      });

      const se = scheduleSeOracle(2025, dollars(80_000), 0, true);
      const expectedLoss = -qbiIncomeCents + se.halfSeTaxCents + dollars(10_000) + dollars(12_000);
      expect(result.federal.qbiDeductionCents).toBe(0);
      expect(result.federal.qbiLossCarryforwardOutCents).toBe(expectedLoss);
      expect(result.federal.qbiTrades?.[0]?.sharedSeDeductionCents).toBe(dollars(22_000));
      expect(result.invariants).toEqual([]);
    }
  });

  it("does not shift Schedule C SE health and retirement onto a non-SE S-Corp K-1", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      scheduleCNetProfitCents: dollars(60_000),
      scheduleK1s: [
        {
          id: "k1-scorp",
          entityName: "S Corp Inc",
          form: "1120S",
          owner: "primary",
          materialParticipation: true,
          ordinaryBusinessCents: dollars(80_000),
          qbiIncomeCents: dollars(80_000),
        },
      ],
      seHealthInsurance: { premiumsPaidCents: dollars(10_000) },
      seRetirement: { planType: "sep_ira", employerContributionCents: dollars(8_000) },
    });

    const se = scheduleSeOracle(2025, dollars(60_000), 0, true);
    const schedCTrade = result.federal.qbiTrades?.find((t) => t.id === "schedule-c-and-f");
    const sCorpTrade = result.federal.qbiTrades?.find((t) => t.id === "k1-scorp");
    expect(sCorpTrade?.sharedSeDeductionCents).toBeUndefined();
    expect(sCorpTrade?.netQbiCents).toBe(dollars(80_000));
    expect(schedCTrade?.sharedSeDeductionCents).toBe(se.halfSeTaxCents + dollars(18_000));
    expect(schedCTrade?.netQbiCents).toBe(dollars(60_000) - se.halfSeTaxCents - dollars(18_000));
    expect(result.invariants).toEqual([]);
  });

  it("preserves explicit user-supplied input.qbiTrades sharesSeDeductions flag", () => {
    const base = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      state: "none" as const,
      roundingMode: "wholeDollar" as const,
      w2s: [w2(2025, dollars(40_000))],
      scheduleK1s: [generalPartnerK1({ id: "k1-explicit", ordinaryBusinessCents: dollars(100_000) })],
      seHealthInsurance: { premiumsPaidCents: dollars(12_000) },
      seRetirement: { planType: "sep_ira" as const, employerContributionCents: dollars(15_000) },
    };

    const optOut = calculateReturn({
      ...base,
      qbiTrades: [
        {
          id: "k1-explicit",
          name: "User Override Opt-Out",
          qbiCents: dollars(100_000),
          materialParticipation: true,
          sharesSeDeductions: false,
        },
      ],
    });
    expect(optOut.federal.qbiTrades?.[0]?.sharedSeDeductionCents).toBeUndefined();
    expect(optOut.federal.qbiTrades?.[0]?.netQbiCents).toBe(dollars(100_000));

    const optIn = calculateReturn({
      ...base,
      qbiTrades: [
        {
          id: "k1-explicit",
          name: "User Override Opt-In",
          qbiCents: dollars(100_000),
          materialParticipation: true,
          sharesSeDeductions: true,
        },
      ],
    });
    expect(optIn.federal.qbiTrades?.[0]?.sharedSeDeductionCents).toBe(dollars(27_000));
    expect(optIn.federal.qbiTrades?.[0]?.netQbiCents).toBe(dollars(73_000));
  });

  it("reduces above-threshold Form 8995-A K-1 QBI by SE health and retirement before W-2 wage limit", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [w2(2025, dollars(220_000))],
      scheduleK1s: [generalPartnerK1({ ordinaryBusinessCents: dollars(100_000), qbiW2WagesCents: dollars(100_000) })],
      seHealthInsurance: { premiumsPaidCents: dollars(12_000) },
      seRetirement: { planType: "sep_ira", employerContributionCents: dollars(15_000) },
    });

    const se = scheduleSeOracle(2025, dollars(100_000), OASDI_WAGE_BASE_CENTS[2025], true);
    const expectedNetQbi = dollars(100_000) - se.halfSeTaxCents - dollars(12_000) - dollars(15_000);
    const expectedDeduction = halfUp(BigInt(expectedNetQbi), 500n) * 100;

    expect(result.federal.qbiAboveThreshold).toBe(true);
    expect(result.federal.qbiTrades?.[0]?.sharedSeDeductionCents).toBe(dollars(27_000));
    expect(result.federal.qbiTrades?.[0]?.netQbiCents).toBe(expectedNetQbi);
    expect(result.federal.qbiDeductionCents).toBe(expectedDeduction);
    expect(result.invariants).toEqual([]);
  });

  it("keeps one spouse's SE health and retirement deductions off the other spouse's partnership QBI", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        fc.integer({ min: 40_000, max: 120_000 }).map(dollars),
        fc.integer({ min: 40_000, max: 120_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 6_000 }).map(dollars),
        fc.integer({ min: 1_000, max: 9_000 }).map(dollars),
        (taxYear, roundingMode, primaryProfit, spouseProfit, sepRequest, healthPremiums) => {
          const wholeDollar = roundingMode === "wholeDollar";
          const primaryHalf = scheduleSeOracle(taxYear, primaryProfit, 0, wholeDollar).halfSeTaxCents;
          const spouseHalf = scheduleSeOracle(taxYear, spouseProfit, 0, wholeDollar).halfSeTaxCents;
          const spousePartner = { ...generalPartnerK1({ id: "k1-spouse", ordinaryBusinessCents: spouseProfit }), owner: "spouse" as const };
          const base = { taxYear, filingStatus: "mfj" as const, state: "none" as const, roundingMode };
          const sep = { planType: "sep_ira" as const, employerContributionCents: sepRequest };

          const primaryPlans = calculateReturn({
            ...base,
            scheduleCNetProfitCents: primaryProfit,
            scheduleK1s: [spousePartner],
            seRetirement: { ...sep, owner: "primary" },
            seHealthInsurance: { owner: "primary", premiumsPaidCents: healthPremiums },
          });
          const trades = primaryPlans.federal.qbiTrades ?? [];
          expect(trades.find((t) => t.id === "k1-spouse")?.sharedSeDeductionCents).toBeUndefined();
          expect(trades.find((t) => t.id === "k1-spouse")?.netQbiCents).toBe(spouseProfit - spouseHalf);
          expect(trades.find((t) => t.id === "schedule-c-and-f")?.netQbiCents).toBe(
            primaryProfit - primaryHalf - sepRequest - healthPremiums,
          );
          expect(primaryPlans.invariants).toEqual([]);

          const splitPlans = calculateReturn({
            ...base,
            scheduleK1s: [generalPartnerK1({ id: "k1-primary", ordinaryBusinessCents: primaryProfit }), spousePartner],
            seRetirement: { ...sep, owner: "primary" },
            seHealthInsurance: { owner: "spouse", premiumsPaidCents: healthPremiums },
          });
          const partners = splitPlans.federal.qbiTrades ?? [];
          expect(partners.find((t) => t.id === "k1-primary")?.netQbiCents).toBe(primaryProfit - primaryHalf - sepRequest);
          expect(partners.find((t) => t.id === "k1-spouse")?.netQbiCents).toBe(spouseProfit - spouseHalf - healthPremiums);
          expect(splitPlans.invariants).toEqual([]);
        },
      ),
      { numRuns: 60, seed: 20261993 },
    );
  });
});
