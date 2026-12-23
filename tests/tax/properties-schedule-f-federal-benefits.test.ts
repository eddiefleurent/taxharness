import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyRationalTestRate, runProperty } from "../helpers/property-harness.js";

function dollars(value: number): number {
  return Math.round(value * 100);
}

const STANDARD_DEDUCTION_2025 = dollars(15_750);
const OASDI_WAGE_BASE_2025 = dollars(176_100);

function rate(baseCents: number, numerator: bigint, denominator: bigint): number {
  return applyRationalTestRate(baseCents, numerator, denominator, false);
}

function evalReturn(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", ...draft });
  return { input, result: calculateReturn(input) };
}

function independentSeTax(profitCents: number) {
  const netEarningsCents = profitCents > 0 ? rate(profitCents, 9235n, 10000n) : 0;
  if (netEarningsCents < dollars(400)) {
    return { netEarningsCents: 0, seTaxCents: 0, halfSeTaxCents: 0 };
  }
  const oasdiBaseCents = Math.min(netEarningsCents, OASDI_WAGE_BASE_2025);
  const oasdiTaxCents = rate(oasdiBaseCents, 124n, 1000n);
  const medicareTaxCents = rate(netEarningsCents, 29n, 1000n);
  const seTaxCents = oasdiTaxCents + medicareTaxCents;
  return { netEarningsCents, seTaxCents, halfSeTaxCents: rate(seTaxCents, 1n, 2n) };
}

function independentSolo401k(
  profitCents: number,
  halfSeTaxCents: number,
  employeeDeferralCents: number,
  employerContributionCents: number,
) {
  const netAdjustedSeEarningsCents = Math.max(0, profitCents - halfSeTaxCents);
  const allowedEmployeeDeferralCents = Math.min(employeeDeferralCents, netAdjustedSeEarningsCents, dollars(23_500));
  const employerRateCapCents = rate(netAdjustedSeEarningsCents, 1n, 5n);
  const remaining415cCents = Math.max(0, dollars(70_000) - allowedEmployeeDeferralCents);
  const remainingCompensationCents = Math.max(0, netAdjustedSeEarningsCents - allowedEmployeeDeferralCents);
  const allowedEmployerContributionCents = Math.min(
    employerContributionCents,
    employerRateCapCents,
    remaining415cCents,
    remainingCompensationCents,
  );
  return { netAdjustedSeEarningsCents, deductionCents: allowedEmployeeDeferralCents + allowedEmployerContributionCents };
}

function independentQbi(profitCents: number, halfSeTaxCents: number, seRetirementDeductionCents: number, seHealthDeductionCents: number) {
  const agiCents = profitCents - halfSeTaxCents - seRetirementDeductionCents - seHealthDeductionCents;
  const taxableIncomeBeforeQbiCents = agiCents - STANDARD_DEDUCTION_2025;
  const businessQbiCents = profitCents - halfSeTaxCents - seRetirementDeductionCents - seHealthDeductionCents;
  const tentativeCents = businessQbiCents > 0 ? rate(businessQbiCents, 1n, 5n) : 0;
  const incomeLimitCents = taxableIncomeBeforeQbiCents > 0 ? rate(taxableIncomeBeforeQbiCents, 1n, 5n) : 0;
  return {
    agiCents,
    qbiDeductionCents: Math.max(0, Math.min(tentativeCents, incomeLimitCents)),
    qbiLossCarryforwardCents: Math.max(0, -businessQbiCents),
  };
}

describe("properties: Schedule F federal self-employment benefits", () => {
  it("matches equivalent Schedule C and independent 199A/SE retirement/SE health oracles at $100,000 and across profits", () => {
    const benefits = {
      seRetirement: { planType: "solo_401k" as const, employeeDeferralCents: dollars(23_500), employerContributionCents: dollars(10_000) },
      seHealthInsurance: { premiumsPaidCents: dollars(6_000) },
    };
    const farm = evalReturn({ scheduleF: { raisedProductsSalesCents: dollars(100_000), otherFarmExpensesCents: 0 }, ...benefits });
    const scheduleC = evalReturn({ scheduleCNetProfitCents: dollars(100_000), ...benefits });
    const se = independentSeTax(dollars(100_000));
    const solo = independentSolo401k(dollars(100_000), se.halfSeTaxCents, dollars(23_500), dollars(10_000));
    const healthDeductionCents = Math.min(dollars(6_000), Math.max(0, dollars(100_000) - se.halfSeTaxCents - solo.deductionCents));
    const qbi = independentQbi(dollars(100_000), se.halfSeTaxCents, solo.deductionCents, healthDeductionCents);

    expect(farm.result.invariants).toEqual([]);
    expect(farm.result.federal.scheduleF?.line34NetFarmProfitCents).toBe(dollars(100_000));
    expect(farm.result.federal.seTaxCents).toBe(se.seTaxCents);
    expect(farm.result.federal.deductibleHalfSeTaxCents).toBe(se.halfSeTaxCents);
    expect(farm.result.federal.individualBreaks?.seRetirement?.netAdjustedSeEarningsCents).toBe(solo.netAdjustedSeEarningsCents);
    expect(farm.result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(solo.deductionCents);
    expect(farm.result.federal.individualBreaks?.seHealthInsurance?.earnedIncomeLimitCents).toBe(
      dollars(100_000) - se.halfSeTaxCents - solo.deductionCents,
    );
    expect(farm.result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(healthDeductionCents);
    expect(farm.result.federal.agiCents).toBe(qbi.agiCents);
    expect(farm.result.federal.qbiDeductionCents).toBe(qbi.qbiDeductionCents);
    expect(solo.deductionCents).toBe(dollars(33_500));
    expect(healthDeductionCents).toBe(dollars(6_000));
    expect(qbi.qbiDeductionCents).toBe(dollars(7_537.04));
    expect(farm.result.federal.agiCents).toBe(scheduleC.result.federal.agiCents);
    expect(farm.result.federal.deductionCents).toBe(scheduleC.result.federal.deductionCents);
    expect(farm.result.federal.qbiDeductionCents).toBe(scheduleC.result.federal.qbiDeductionCents);
    expect(farm.result.federal.taxableIncomeCents).toBe(scheduleC.result.federal.taxableIncomeCents);
    expect(farm.result.federal.incomeTaxCents).toBe(scheduleC.result.federal.incomeTaxCents);
    expect(farm.result.federal.refundOrOwedCents).toBe(scheduleC.result.federal.refundOrOwedCents);

    runProperty({
      name: "schedule-f-se-benefits-qbi-property",
      runs: 25,
      baseSeed: 0xf199a,
      generate: (rng) => ({
        profitDollars: rng.int(60_000, 160_000),
        employeeDeferralCents: rng.int(0, 23_500) * 100,
        employerContributionCents: rng.int(0, 20_000) * 100,
        premiumsPaidCents: rng.int(0, 12_000) * 100,
      }),
      check: ({ profitDollars, employeeDeferralCents, employerContributionCents, premiumsPaidCents }) => {
        const profitCents = profitDollars * 100;
        const draft = {
          seRetirement: { planType: "solo_401k" as const, employeeDeferralCents, employerContributionCents },
          seHealthInsurance: { premiumsPaidCents },
        };
        const farmResult = evalReturn({ scheduleF: { raisedProductsSalesCents: profitCents, otherFarmExpensesCents: 0 }, ...draft }).result;
        const cResult = evalReturn({ scheduleCNetProfitCents: profitCents, ...draft }).result;
        const expectedSe = independentSeTax(profitCents);
        const expectedSolo = independentSolo401k(profitCents, expectedSe.halfSeTaxCents, employeeDeferralCents, employerContributionCents);
        const expectedHealth = Math.min(
          premiumsPaidCents,
          Math.max(0, profitCents - expectedSe.halfSeTaxCents - expectedSolo.deductionCents),
        );
        const expectedQbi = independentQbi(profitCents, expectedSe.halfSeTaxCents, expectedSolo.deductionCents, expectedHealth);
        expect(farmResult.invariants).toEqual([]);
        expect(farmResult.federal.seTaxCents).toBe(expectedSe.seTaxCents);
        expect(farmResult.federal.individualBreaks?.seRetirement?.deductionCents).toBe(expectedSolo.deductionCents);
        expect(farmResult.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(expectedHealth);
        expect(farmResult.federal.agiCents).toBe(expectedQbi.agiCents);
        expect(farmResult.federal.qbiDeductionCents).toBe(expectedQbi.qbiDeductionCents);
        expect(farmResult.federal.agiCents).toBe(cResult.federal.agiCents);
        expect(farmResult.federal.qbiDeductionCents).toBe(cResult.federal.qbiDeductionCents);
        expect(farmResult.federal.incomeTaxCents).toBe(cResult.federal.incomeTaxCents);
        expect(farmResult.federal.refundOrOwedCents).toBe(cResult.federal.refundOrOwedCents);
      },
    });
  });

  it("claims EIC and ACTC from $25,000 of Schedule F profit for a single farmer with two qualifying children", () => {
    const qualifyingChild = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
    const credits = {
      federalDependentCredits: {
        dependents: [qualifyingChild, qualifyingChild],
        primaryTin: "work_ssn" as const,
        specialSituations: false,
      },
      earnedIncomeCredit: { qualifyingChildrenCount: 2 },
    };
    const farm = evalReturn({ scheduleF: { raisedProductsSalesCents: dollars(25_000), otherFarmExpensesCents: 0 }, ...credits });
    const scheduleC = evalReturn({ scheduleCNetProfitCents: dollars(25_000), ...credits });
    const se = independentSeTax(dollars(25_000));
    const expectedEarnedIncomeCents = dollars(25_000) - se.halfSeTaxCents;
    const expectedEicCents =
      expectedEarnedIncomeCents >= dollars(17_880) && expectedEarnedIncomeCents <= dollars(23_350) ? dollars(7_152) : 0;
    const expectedLine19Cents = Math.max(0, expectedEarnedIncomeCents - dollars(2_500));
    const expectedLine20Cents = rate(expectedLine19Cents, 15n, 100n);

    expect(farm.result.invariants).toEqual([]);
    expect(farm.result.federal.earnedIncomeCreditCents).toBe(expectedEicCents);
    expect(farm.result.federal.earnedIncomeCreditCents).toBe(dollars(7_152));
    expect(farm.result.federal.dependentCredits.schedule8812?.lines["18a"]).toBe(expectedEarnedIncomeCents);
    expect(farm.result.federal.dependentCredits.schedule8812?.lines[20]).toBe(expectedLine20Cents);
    expect(farm.result.federal.additionalChildTaxCreditCents).toBe(expectedLine20Cents);
    expect(farm.result.federal.additionalChildTaxCreditCents).toBe(dollars(3_110.07));
    expect(farm.result.federal.earnedIncomeCreditCents + farm.result.federal.additionalChildTaxCreditCents).toBe(dollars(10_262.07));
    expect(farm.result.federal.agiCents).toBe(scheduleC.result.federal.agiCents);
    expect(farm.result.federal.qbiDeductionCents).toBe(scheduleC.result.federal.qbiDeductionCents);
    expect(farm.result.federal.earnedIncomeCreditCents).toBe(scheduleC.result.federal.earnedIncomeCreditCents);
    expect(farm.result.federal.childTaxCreditAndOdcCents).toBe(scheduleC.result.federal.childTaxCreditAndOdcCents);
    expect(farm.result.federal.additionalChildTaxCreditCents).toBe(scheduleC.result.federal.additionalChildTaxCreditCents);
    expect(farm.result.federal.refundOrOwedCents).toBe(scheduleC.result.federal.refundOrOwedCents);

    runProperty({
      name: "schedule-f-eic-actc-property",
      runs: 25,
      baseSeed: 0xf32,
      generate: (rng) => ({ profitDollars: rng.int(19_500, 25_000) }),
      check: ({ profitDollars }) => {
        const profitCents = profitDollars * 100;
        const farmResult = evalReturn({
          scheduleF: { raisedProductsSalesCents: profitCents, otherFarmExpensesCents: 0 },
          ...credits,
        }).result;
        const cResult = evalReturn({ scheduleCNetProfitCents: profitCents, ...credits }).result;
        const expectedSe = independentSeTax(profitCents);
        const earnedIncomeCents = profitCents - expectedSe.halfSeTaxCents;
        const line19Cents = Math.max(0, earnedIncomeCents - dollars(2_500));
        const line20Cents = rate(line19Cents, 15n, 100n);
        expect(farmResult.invariants).toEqual([]);
        expect(farmResult.federal.earnedIncomeCreditCents).toBe(dollars(7_152));
        expect(farmResult.federal.earnedIncomeCreditCents).toBe(cResult.federal.earnedIncomeCreditCents);
        expect(farmResult.federal.dependentCredits.schedule8812?.lines["18a"]).toBe(earnedIncomeCents);
        expect(farmResult.federal.dependentCredits.schedule8812?.lines[20]).toBe(line20Cents);
        expect(farmResult.federal.additionalChildTaxCreditCents).toBeGreaterThan(0);
        expect(farmResult.federal.additionalChildTaxCreditCents).toBeLessThanOrEqual(dollars(3_400));
        expect(farmResult.federal.additionalChildTaxCreditCents).toBe(cResult.federal.additionalChildTaxCreditCents);
        expect(farmResult.federal.refundOrOwedCents).toBe(cResult.federal.refundOrOwedCents);
      },
    });
  });

  it("counts Schedule F profit in Form 2441 child and dependent care earned income", () => {
    const qualifyingChild = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
    const draft = {
      dependentCareExpensesCents: dollars(6_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { dependents: [qualifyingChild], primaryTin: "work_ssn" as const, specialSituations: false },
    };
    const farm = evalReturn({ scheduleF: { raisedProductsSalesCents: dollars(60_000), otherFarmExpensesCents: 0 }, ...draft });
    const scheduleC = evalReturn({ scheduleCNetProfitCents: dollars(60_000), ...draft });
    const se = independentSeTax(dollars(60_000));
    const expectedEarnedIncomeLimitCents = dollars(60_000) - se.halfSeTaxCents;
    expect(farm.result.invariants).toEqual([]);
    expect(farm.result.federal.form2441?.primaryEarnedIncomeCents).toBe(expectedEarnedIncomeLimitCents);
    expect(farm.result.federal.form2441?.earnedIncomeLimitCents).toBe(expectedEarnedIncomeLimitCents);
    expect(farm.result.federal.form2441?.eligibleExpensesCents).toBe(dollars(3_000));
    expect(farm.result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(farm.result.federal.form2441?.earnedIncomeLimitCents).toBe(scheduleC.result.federal.form2441?.earnedIncomeLimitCents);
    expect(farm.result.federal.childAndDependentCareCreditCents).toBe(scheduleC.result.federal.childAndDependentCareCreditCents);
    expect(farm.result.federal.refundOrOwedCents).toBe(scheduleC.result.federal.refundOrOwedCents);
  });

  it("combines Schedule F with Schedule C and handles negative Schedule F losses like equivalent Schedule C profit", () => {
    runProperty({
      name: "schedule-f-plus-schedule-c-property",
      runs: 40,
      baseSeed: 0xfc0,
      generate: (rng) => ({ scheduleCDollars: rng.int(20_000, 100_000), farmSignedDollars: rng.int(-40_000, 60_000) }),
      check: ({ scheduleCDollars, farmSignedDollars }) => {
        const scheduleCCents = scheduleCDollars * 100;
        const farmCents = farmSignedDollars * 100;
        const combinedCents = scheduleCCents + farmCents;
        const farmDraft =
          farmSignedDollars >= 0
            ? { raisedProductsSalesCents: farmCents, otherFarmExpensesCents: 0 }
            : { raisedProductsSalesCents: 0, otherFarmExpensesCents: -farmCents };
        const combined = evalReturn({ scheduleCNetProfitCents: scheduleCCents, scheduleF: farmDraft }).result;
        const equivalentC = evalReturn({ scheduleCNetProfitCents: combinedCents }).result;
        const expectedSe = independentSeTax(combinedCents);
        const expectedQbi = independentQbi(combinedCents, expectedSe.halfSeTaxCents, 0, 0);
        expect(combined.invariants).toEqual([]);
        expect(combined.federal.seTaxCents).toBe(expectedSe.seTaxCents);
        expect(combined.federal.seTaxCents).toBe(equivalentC.federal.seTaxCents);
        expect(combined.federal.deductibleHalfSeTaxCents).toBe(expectedSe.halfSeTaxCents);
        expect(combined.federal.scheduleCNetProfitCents).toBe(scheduleCCents);
        expect(combined.federal.scheduleF?.line34NetFarmProfitCents).toBe(farmCents);
        expect(combined.federal.agiCents).toBe(expectedQbi.agiCents);
        expect(combined.federal.agiCents).toBe(equivalentC.federal.agiCents);
        expect(combined.federal.qbiDeductionCents).toBe(expectedQbi.qbiDeductionCents);
        expect(combined.federal.qbiDeductionCents).toBe(equivalentC.federal.qbiDeductionCents);
        expect(combined.federal.qbiLossCarryforwardOutCents).toBe(expectedQbi.qbiLossCarryforwardCents);
        expect(combined.federal.qbiLossCarryforwardOutCents).toBe(equivalentC.federal.qbiLossCarryforwardOutCents);
        expect(combined.federal.taxableIncomeCents).toBe(equivalentC.federal.taxableIncomeCents);
        expect(combined.federal.incomeTaxCents).toBe(equivalentC.federal.incomeTaxCents);
        expect(combined.federal.refundOrOwedCents).toBe(equivalentC.federal.refundOrOwedCents);
      },
    });

    runProperty({
      name: "schedule-f-negative-loss-property",
      runs: 25,
      baseSeed: 0xf1055,
      generate: (rng) => ({ lossDollars: rng.int(1_000, 40_000) }),
      check: ({ lossDollars }) => {
        const lossCents = lossDollars * 100;
        const draft = {
          seRetirement: { planType: "sep_ira" as const, employerContributionCents: dollars(5_000) },
          seHealthInsurance: { premiumsPaidCents: dollars(3_000) },
        };
        const loss = evalReturn({ scheduleF: { raisedProductsSalesCents: 0, otherFarmExpensesCents: lossCents }, ...draft }).result;
        const cLoss = evalReturn({ scheduleCNetProfitCents: -lossCents, ...draft }).result;
        expect(loss.invariants).toEqual([]);
        expect(loss.federal.scheduleF?.line34NetFarmProfitCents).toBe(-lossCents);
        expect(loss.federal.seTaxCents).toBe(0);
        expect(loss.federal.seNetEarningsCents).toBe(0);
        expect(loss.federal.deductibleHalfSeTaxCents).toBe(0);
        expect(loss.federal.individualBreaks?.seRetirement?.deductionCents).toBe(0);
        expect(loss.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(0);
        expect(loss.federal.qbiDeductionCents).toBe(0);
        expect(loss.federal.qbiLossCarryforwardOutCents).toBe(lossCents);
        expect(loss.federal.incomeTaxCents).toBe(0);
        expect(loss.federal.agiCents).toBe(cLoss.federal.agiCents);
        expect(loss.federal.qbiLossCarryforwardOutCents).toBe(cLoss.federal.qbiLossCarryforwardOutCents);
        expect(loss.federal.individualBreaks?.seRetirement?.deductionCents).toBe(
          cLoss.federal.individualBreaks?.seRetirement?.deductionCents,
        );
        expect(loss.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(
          cLoss.federal.individualBreaks?.seHealthInsurance?.deductionCents,
        );
      },
    });
  });
});
