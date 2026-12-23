import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const OASDI_WAGE_BASE_2025 = dollars(176_100);
const LIMIT_415C_2025 = dollars(70_000);
const LIMIT_402G_2025 = dollars(23_500);
const CATCHUP_50_2025 = dollars(7_500);
const SUPER_CATCHUP_60_63_2025 = dollars(11_250);

function halfUp(numerator: bigint, denominator: bigint): number {
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

function scheduleSeOracle2025(combinedSeProfitCents: number, ownerSsWagesCents = 0) {
  const netEarningsCents = combinedSeProfitCents > 0 ? halfUp(BigInt(combinedSeProfitCents) * 9235n, 10_000n) : 0;
  if (netEarningsCents < dollars(400)) {
    return { netEarningsCents: 0, seTaxCents: 0, halfSeTaxCents: 0 };
  }
  const oasdiBaseCents = Math.min(netEarningsCents, Math.max(0, OASDI_WAGE_BASE_2025 - ownerSsWagesCents));
  const seTaxCents = halfUp(BigInt(oasdiBaseCents) * 124n, 1000n) + halfUp(BigInt(netEarningsCents) * 29n, 1000n);
  return { netEarningsCents, seTaxCents, halfSeTaxCents: halfUp(BigInt(seTaxCents), 2n) };
}

function pub560SepOracle2025(combinedSeProfitCents: number, halfSeTaxCents: number, requestedCents: number) {
  const netAdjusted = Math.max(0, combinedSeProfitCents - halfSeTaxCents);
  const cap = Math.min(halfUp(BigInt(netAdjusted), 5n), LIMIT_415C_2025);
  return { netAdjusted, cap, deduction: Math.min(requestedCents, cap) };
}

function pub560Solo401kOracle2025(
  combinedSeProfitCents: number,
  halfSeTaxCents: number,
  age: number,
  requestedEmployeeCents: number,
  requestedEmployerCents: number,
  w2DeferralCents = 0,
) {
  const netAdjusted = Math.max(0, combinedSeProfitCents - halfSeTaxCents);
  const catchUp = age >= 60 && age <= 63 ? SUPER_CATCHUP_60_63_2025 : age >= 50 ? CATCHUP_50_2025 : 0;
  const remainingElective = Math.max(0, LIMIT_402G_2025 + catchUp - w2DeferralCents);
  const allowedEmployee = Math.min(requestedEmployeeCents, netAdjusted, remainingElective);
  const regularEmployee = Math.min(allowedEmployee, Math.max(0, LIMIT_402G_2025 - w2DeferralCents));
  const rateCap = halfUp(BigInt(netAdjusted), 5n);
  const employerCap = Math.min(rateCap, Math.max(0, LIMIT_415C_2025 - regularEmployee), Math.max(0, netAdjusted - allowedEmployee));
  const allowedEmployer = Math.min(requestedEmployerCents, employerCap);
  return { netAdjusted, allowedEmployee, allowedEmployer, deduction: allowedEmployee + allowedEmployer };
}

function form7206HealthOracle(
  combinedSeProfitCents: number,
  halfSeTaxCents: number,
  ownerSeRetirementCents: number,
  premiumsPaidCents: number,
) {
  const earnedIncomeLimit = Math.max(0, combinedSeProfitCents - halfSeTaxCents - ownerSeRetirementCents);
  return { earnedIncomeLimit, deduction: Math.min(premiumsPaidCents, earnedIncomeLimit) };
}

function form2441Rate2025(agiCents: number): number {
  if (agiCents <= dollars(15_000)) return 35;
  const drops = Math.ceil((agiCents - dollars(15_000)) / dollars(2_000));
  return Math.max(20, 35 - drops);
}

function generalPartnerK1(fields: {
  id?: string;
  owner?: "primary" | "spouse";
  ordinaryBusinessCents?: number;
  guaranteedPaymentsCents?: number;
  selfEmploymentEarningsCents: number;
  section179Cents?: number;
  qbiIncomeCents?: number;
}) {
  const ordinary = fields.ordinaryBusinessCents ?? fields.selfEmploymentEarningsCents;
  return {
    id: fields.id ?? "k1-gp",
    entityName: "Partners LLP",
    form: "1065" as const,
    owner: fields.owner ?? ("primary" as const),
    materialParticipation: true,
    ordinaryBusinessCents: ordinary,
    guaranteedPaymentsCents: fields.guaranteedPaymentsCents ?? 0,
    selfEmploymentEarningsCents: fields.selfEmploymentEarningsCents,
    section179Cents: fields.section179Cents ?? 0,
    qbiIncomeCents: fields.qbiIncomeCents ?? Math.max(0, ordinary),
  };
}

function w2(owner: "primary" | "spouse", wagesCents: number) {
  return {
    id: `w2-${owner}`,
    owner,
    employer: "Employer Inc",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box3SsWagesCents: Math.min(wagesCents, OASDI_WAGE_BASE_2025),
    box5MedicareWagesCents: wagesCents,
  };
}

describe("K-1 self-employment earnings across federal benefits (canonical snapshot)", () => {
  it("Case 1: allows full $18k SE health and $25k SEP-IRA for a $150k general partner with $30,303.23 federal tax", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: dollars(150_000) })],
      seHealthInsurance: { premiumsPaidCents: dollars(18_000) },
      seRetirement: { planType: "sep_ira", employerContributionCents: dollars(25_000) },
    });
    const se = scheduleSeOracle2025(dollars(150_000));
    expect(result.federal.seTaxCents).toBe(se.seTaxCents);
    expect(result.federal.deductibleHalfSeTaxCents).toBe(se.halfSeTaxCents);
    expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(dollars(25_000));
    expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(dollars(18_000));
    expect(result.federal.totalTaxCents).toBe(30_303_23);
    expect(result.warnings.map((w) => w.code)).not.toContain("SE_RETIREMENT_CONTRIBUTION_LIMITED");
    expect(result.invariants).toEqual([]);
  });

  it("Case 2: allows full $20k SE health deduction for dual $20k Schedule C + $150k K-1 filer", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleCNetProfitCents: dollars(20_000),
      scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: dollars(150_000) })],
      seHealthInsurance: { premiumsPaidCents: dollars(20_000) },
    });
    const se = scheduleSeOracle2025(dollars(170_000));
    const health = form7206HealthOracle(dollars(170_000), se.halfSeTaxCents, 0, dollars(20_000));
    expect(result.warnings.map((w) => w.code)).toContain("SE_MULTIPLE_BUSINESSES_REVIEW");
    expect(result.federal.deductibleHalfSeTaxCents).toBe(12_010_12);
    expect(result.federal.individualBreaks?.seHealthInsurance?.earnedIncomeLimitCents).toBe(health.earnedIncomeLimit);
    expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(dollars(20_000));
    expect(result.invariants).toEqual([]);
  });

  it("counts a general partner's guaranteed payments once in IRA compensation when already included in box 14A", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 390 }), (income) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          scheduleK1s: [
            generalPartnerK1({
              ordinaryBusinessCents: dollars(income - 50),
              guaranteedPaymentsCents: dollars(50),
              selfEmploymentEarningsCents: dollars(income),
            }),
          ],
          iraDeduction: { primary: { traditionalContributionCents: dollars(500) } },
        });
        expect(result.federal.individualBreaks?.iraDeduction?.deductionCents).toBe(dollars(income));
        expect(result.invariants).toEqual([]);
      }),
      { numRuns: 20 },
    );
  });

  it("Case 3: grants $139,402.83 primary earned income and $600 Form 2441 credit for $150k active partner", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: dollars(150_000) })],
      dependentCareQualifyingPersons: 1,
      dependentCareExpensesCents: dollars(3_000),
    });
    expect(result.federal.form2441?.primaryEarnedIncomeCents).toBe(139_402_83);
    expect(result.federal.form2441?.creditCents).toBe(dollars(600));
    expect(result.invariants).toEqual([]);
  });

  it("matches independent IRS oracles for single general partners with SEP-IRA, SE health, and Form 2441", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 350_000 }).map(dollars),
        fc.integer({ min: 0, max: 80_000 }).map(dollars),
        fc.integer({ min: 0, max: 30_000 }).map(dollars),
        fc.integer({ min: 0, max: 6_000 }).map(dollars),
        (k1Profit, sepRequest, healthPremiums, careExpenses) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: k1Profit })],
            seRetirement: { planType: "sep_ira", employerContributionCents: sepRequest },
            seHealthInsurance: { premiumsPaidCents: healthPremiums },
            dependentCareQualifyingPersons: 2,
            dependentCareExpensesCents: careExpenses,
          });
          const se = scheduleSeOracle2025(k1Profit);
          const sep = pub560SepOracle2025(k1Profit, se.halfSeTaxCents, sepRequest);
          const health = form7206HealthOracle(k1Profit, se.halfSeTaxCents, sep.deduction, healthPremiums);

          expect(result.federal.seTaxCents).toBe(se.seTaxCents);
          expect(result.federal.deductibleHalfSeTaxCents).toBe(se.halfSeTaxCents);
          expect(result.federal.individualBreaks?.seRetirement?.netAdjustedSeEarningsCents).toBe(sep.netAdjusted);
          expect(result.federal.individualBreaks?.seRetirement?.employerContributionCapCents).toBe(sep.cap);
          expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(sep.deduction);
          expect(result.federal.individualBreaks?.seHealthInsurance?.earnedIncomeLimitCents).toBe(health.earnedIncomeLimit);
          expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(health.deduction);

          if (careExpenses > 0) {
            const expectedEarned = Math.max(0, k1Profit - se.halfSeTaxCents);
            const expectedEligible = Math.min(careExpenses, dollars(6_000), expectedEarned);
            const expectedTentative = halfUp(BigInt(expectedEligible) * BigInt(form2441Rate2025(result.federal.agiCents)), 100n);
            expect(result.federal.form2441?.primaryEarnedIncomeCents).toBe(expectedEarned);
            expect(result.federal.form2441?.tentativeCreditCents).toBe(expectedTentative);
          }
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("matches Schedule C parity for SE retirement, SE health, and Form 2441 limits", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 5_000, max: 250_000 }).map(dollars),
        fc.integer({ min: 0, max: 50_000 }).map(dollars),
        fc.integer({ min: 0, max: 25_000 }).map(dollars),
        (profit, sepRequest, premiums) => {
          const common = {
            taxYear: 2025 as const,
            filingStatus: "single" as const,
            state: "none" as const,
            seRetirement: { planType: "sep_ira" as const, employerContributionCents: sepRequest },
            seHealthInsurance: { premiumsPaidCents: premiums },
            dependentCareQualifyingPersons: 1,
            dependentCareExpensesCents: dollars(3_000),
          };
          const schedC = calculateReturn({ ...common, scheduleCNetProfitCents: profit });
          const k1 = calculateReturn({ ...common, scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: profit })] });

          expect(k1.federal.seTaxCents).toBe(schedC.federal.seTaxCents);
          expect(k1.federal.individualBreaks?.seRetirement).toEqual(schedC.federal.individualBreaks?.seRetirement);
          expect(k1.federal.individualBreaks?.seHealthInsurance).toEqual(schedC.federal.individualBreaks?.seHealthInsurance);
          expect(k1.federal.form2441?.primaryEarnedIncomeCents).toBe(schedC.federal.form2441?.primaryEarnedIncomeCents);
          expect(k1.federal.form2441?.creditCents).toBe(schedC.federal.form2441?.creditCents);
          expect(k1.invariants).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("nets negative K-1 SE losses against Schedule C and Schedule F profits for the same owner before flooring at zero", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 120_000 }).map(dollars),
        fc.integer({ min: 0, max: 60_000 }).map(dollars),
        fc.integer({ min: -100_000, max: 120_000 }).map(dollars),
        fc.integer({ min: 0, max: 25_000 }).map(dollars),
        fc.integer({ min: 0, max: 40_000 }).map(dollars),
        (schedC, schedF, k1Se, premiums, sepRequest) => {
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            scheduleCNetProfitCents: schedC,
            scheduleF: schedF > 0 ? { owner: "primary", raisedProductsSalesCents: schedF } : undefined,
            scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: k1Se, ordinaryBusinessCents: k1Se })],
            seRetirement: { planType: "sep_ira", employerContributionCents: sepRequest },
            seHealthInsurance: { premiumsPaidCents: premiums },
            dependentCareQualifyingPersons: 1,
            dependentCareExpensesCents: dollars(3_000),
          });
          const combinedProfit = schedC + schedF + k1Se;
          const se = scheduleSeOracle2025(combinedProfit);
          const sep = pub560SepOracle2025(combinedProfit, se.halfSeTaxCents, sepRequest);
          const health = form7206HealthOracle(combinedProfit, se.halfSeTaxCents, sep.deduction, premiums);

          expect(result.federal.scheduleCNetProfitCents).toBe(schedC);
          expect(result.federal.seTaxCents).toBe(se.seTaxCents);
          expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(sep.deduction);
          expect(result.federal.individualBreaks?.seHealthInsurance?.earnedIncomeLimitCents).toBe(health.earnedIncomeLimit);
          expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(health.deduction);
          expect(result.federal.form2441?.primaryEarnedIncomeCents).toBe(Math.max(0, combinedProfit - se.halfSeTaxCents));
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("credits spouse K-1 SE earnings on MFJ returns for spouse Solo 401(k) and Form 2441, and excludes them on non-joint returns", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 180_000 }).map(dollars),
        fc.integer({ min: 10_000, max: 180_000 }).map(dollars),
        fc.constantFrom(35, 52, 61),
        fc.integer({ min: 0, max: 35_000 }).map(dollars),
        fc.integer({ min: 0, max: 40_000 }).map(dollars),
        (primaryWages, spouseK1, spouseAge, employeeReq, employerReq) => {
          const mfj = calculateReturn({
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            spouseAge,
            w2s: [w2("primary", primaryWages)],
            scheduleK1s: [generalPartnerK1({ id: "k1-s", owner: "spouse", selfEmploymentEarningsCents: spouseK1 })],
            seRetirement: {
              planType: "solo_401k",
              owner: "spouse",
              employeeDeferralCents: employeeReq,
              employerContributionCents: employerReq,
            },
            dependentCareQualifyingPersons: 1,
            dependentCareExpensesCents: dollars(3_000),
          });
          const spouseSe = scheduleSeOracle2025(spouseK1);
          const solo = pub560Solo401kOracle2025(spouseK1, spouseSe.halfSeTaxCents, spouseAge, employeeReq, employerReq);
          const expectedSpouseEarned = Math.max(0, spouseK1 - spouseSe.halfSeTaxCents);

          expect(mfj.federal.individualBreaks?.seRetirement?.deductionCents).toBe(solo.deduction);
          expect(mfj.federal.form2441?.primaryEarnedIncomeCents).toBe(primaryWages);
          expect(mfj.federal.form2441?.spouseEarnedIncomeCents).toBe(expectedSpouseEarned);
          expect(mfj.federal.form2441?.earnedIncomeLimitCents).toBe(Math.min(primaryWages, expectedSpouseEarned));
          expect(mfj.invariants).toEqual([]);

          const single = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            spouseAge,
            w2s: [w2("primary", primaryWages)],
            scheduleK1s: [generalPartnerK1({ id: "k1-s", owner: "spouse", selfEmploymentEarningsCents: spouseK1 })],
            seRetirement: {
              planType: "solo_401k",
              owner: "spouse",
              employeeDeferralCents: employeeReq,
              employerContributionCents: employerReq,
            },
            dependentCareQualifyingPersons: 1,
            dependentCareExpensesCents: dollars(3_000),
          });
          expect(single.federal.seTaxCents).toBe(0);
          expect(single.federal.individualBreaks?.seRetirement?.deductionCents).toBe(0);
          expect(single.federal.form2441?.spouseEarnedIncomeCents).toBe(0);
          expect(single.invariants).toEqual([]);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("limits limited partners to guaranteed payments for services under IRC 1402(a)(13) across SE benefits and Form 2441", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 100_000 }).map(dollars),
        fc.integer({ min: 0, max: 80_000 }).map(dollars),
        fc.integer({ min: 0, max: 40_000 }).map(dollars),
        (ordinary, gpServices, gpCapital) => {
          const gpTotal = gpServices + gpCapital;
          const result = calculateReturn({
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            scheduleK1s: [
              {
                id: "k1-lp",
                entityName: "Limited LP",
                form: "1065",
                owner: "primary",
                limitedPartner: true,
                materialParticipation: false,
                ordinaryBusinessCents: ordinary,
                guaranteedPaymentsCents: gpTotal,
                guaranteedPaymentsServicesCents: gpServices,
                guaranteedPaymentsCapitalCents: gpCapital,
                selfEmploymentEarningsCents: ordinary + gpTotal,
              },
            ],
            seRetirement: { planType: "sep_ira", employerContributionCents: dollars(20_000) },
            seHealthInsurance: { premiumsPaidCents: dollars(15_000) },
            dependentCareQualifyingPersons: 1,
            dependentCareExpensesCents: dollars(3_000),
          });
          const se = scheduleSeOracle2025(gpServices);
          const sep = pub560SepOracle2025(gpServices, se.halfSeTaxCents, dollars(20_000));
          const health = form7206HealthOracle(gpServices, se.halfSeTaxCents, sep.deduction, dollars(15_000));

          expect(result.federal.seTaxCents).toBe(se.seTaxCents);
          expect(result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(sep.deduction);
          expect(result.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(health.deduction);
          expect(result.federal.form2441?.primaryEarnedIncomeCents).toBe(Math.max(0, gpServices - se.halfSeTaxCents));
          expect(result.invariants).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("avoids double-counting Schedule F in EIC and ACTC when combining Schedule C, Schedule F, and K-1 SE", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      scheduleCNetProfitCents: dollars(5_000),
      scheduleF: { owner: "primary", raisedProductsSalesCents: dollars(6_000) },
      scheduleK1s: [generalPartnerK1({ selfEmploymentEarningsCents: dollars(4_000) })],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
    });
    const combinedProfit = dollars(15_000);
    const se = scheduleSeOracle2025(combinedProfit);
    const expectedEarnedIncome = combinedProfit - se.halfSeTaxCents;
    expect(result.federal.earnedIncomeCredit?.effectiveEarnedIncomeCents).toBe(expectedEarnedIncome);
    expect(result.federal.dependentCredits?.schedule8812?.lines["18a"]).toBe(expectedEarnedIncome);
    expect(result.invariants).toEqual([]);
  });
});
