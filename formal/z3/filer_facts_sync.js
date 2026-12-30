import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateForm4952 } from "../../src/tax/form-4952.ts";
import { computeForm8582MagiCents, form8582ExclusionAddBackCents } from "../../src/tax/form-8582.ts";
import { calculateObbbDeductions } from "../../src/tax/obbb-deductions.ts";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.ts";
import { calculateScheduleR } from "../../src/tax/schedule-r.ts";

function setup(c, fields) {
  const filingStatus = c.status === "qss" ? "mfj" : c.status;
  const survivor = c.status === "qss";
  return {
    input: TaxReturnInputSchema.parse({ taxYear: c.year, filingStatus, roundingMode: c.mode, qualifyingSurvivingSpouse: survivor, ...fields }),
    params: taxParamsFor(c.year, filingStatus, survivor),
    math: makeLineMath(c.mode),
  };
}

function scheduleOneA(c) {
  const e = c.entries;
  const { input, params, math } = setup(c, {
    primaryAge: c.primaryAge, spouseAge: c.spouseAge,
    ...(e && {
      obbbDeductions: {
        qualifiedTipsCents: e.tips, qualifiedOvertimeCents: e.overtime, primaryQualifiedOvertimeCents: e.primaryOvertime,
        spouseQualifiedOvertimeCents: e.spouseOvertime, qualifiedAutoLoanInterestCents: e.autoLoan, nonItemizerCharitableCashCents: e.charity,
      },
    }),
    ...(c.scheduleACharity !== undefined && { scheduleA: { charitableCashCents: c.scheduleACharity } }),
  });
  const { result, warnings } = calculateObbbDeductions(input, params, c.agi, c.itemized ? "itemized" : "standard", math, c.k1Charity);
  return {
    lines: result
      ? [result.tipsDeductionCents, result.overtimeDeductionCents, result.seniorDeductionCents, result.autoLoanInterestDeductionCents,
          result.nonItemizerCharitableDeductionCents, result.totalDeductionCents]
      : null,
    warnings: warnings.map((w) => w.code),
  };
}

function scheduleR(c) {
  const pension = (owner, cents) => ({
    id: owner, payer: "Plan", owner, box1GrossDistributionCents: cents, box2aTaxableAmountCents: cents, box7DistributionCode: "3",
    disabilityBeforeMinimumRetirementAge: true,
  });
  const { input, params, math } = setup(c, {
    primaryAge: c.primaryAge, spouseAge: c.spouseAge,
    form1099Rs: [pension("primary", c.primaryPension ?? 0), pension("spouse", c.spousePension ?? 0)],
    ...(!c.noForm && {
      scheduleR: {
        primaryDisabled: Boolean(c.primaryDisabled), spouseDisabled: Boolean(c.spouseDisabled), livedApartAllYear: Boolean(c.apart),
        nontaxablePensionAndDisabilityCents: c.nontaxablePension ?? 0,
      },
    }),
  });
  return calculateScheduleR(input, params, math, {
    agiCents: c.agi, nontaxableSocialSecurityCents: c.nontaxableSs ?? 0, taxLimitCents: c.limit,
  }) ?? null;
}

function investmentInterest(c) {
  const { input, math } = setup(c, {
    scheduleEProperties: c.paired ? [{
      id: "patent", name: "Patent", isRoyalty: true, royaltiesReceivedCents: 150000, mortgageInterestCents: 10000,
      otherInterestCents: 20000, otherExpensesCents: 900000,
    }] : [],
    investmentInterestExpenseCents: c.expense, priorYearInvestmentInterestCarryforwardCents: c.carry, electQualifiedDividendsAndLtcgCents: c.election,
    ...(c.scheduleA && {
      scheduleA: {
        investmentInterest: {
          expensesCents: c.scheduleA.expense, carryforwardCents: c.scheduleA.carry, electionCents: c.scheduleA.election,
          investmentExpensesCents: c.scheduleA.costs,
        },
      },
    }),
  });
  const out = calculateForm4952(input, {
    taxableInterestCents: c.interest ?? 0, ordinaryDividendsCents: c.dividends ?? 0, qualifiedDividendsCents: c.qualified ?? 0,
    combinedCapitalGainLossCents: c.gains ?? 0, netLongTermGainLossCents: c.longTerm ?? 0,
    ...(c.paired ? {
      oilGasBreaks: { properties: [{
        propertyName: "Well", isWorkingInterest: false, grossIncomeCents: 150000,
        operatingExpensesCents: 50000, idcDeductionCents: 20000, allowedDepletionCents: 30000,
      }] },
    } : { portfolioRoyaltiesGrossCents: c.royalties ?? 0, portfolioRoyaltyExpensesCents: c.royaltyExpenses ?? 0 }),
  }, math);
  return { ...out, warnings: out.warnings.map((w) => w.code) };
}

function rentalMagi(c) {
  const { math } = setup(c, {});
  const bond = c.bond8815 && { totalProceedsCents: 500, interestRedeemedCents: c.bond8815, qualifiedHigherEducationExpensesCents: 500 };
  const excluded = (interest, adoption) => ({ excludedSavingsBondInterestCents: interest ?? 0, excludedEmployerAdoptionBenefitsCents: adoption ?? 0 });
  const [ira, form8815, rental] = [c.ira, c.form8815, c.rental];
  const input = {
    ...(ira && { iraDeduction: excluded(ira.interest, ira.adoption) }),
    ...((form8815 || bond) && { form8815: { ...bond, excludedEmployerAdoptionBenefitsCents: form8815?.adoption ?? 0 } }),
    ...(rental && { form8582MagiAdjustments: { ...excluded(rental.interest, rental.adoption), otherMagiAddBackCents: rental.other, ...rental.foreign } }),
    ...(c.scheduleAForeign && { scheduleA: c.scheduleAForeign }),
  };
  return {
    addBackCents: form8582ExclusionAddBackCents(input, math),
    magiCents: computeForm8582MagiCents({
      taxYear: c.year, incomeBeforeScheduleECents: c.income, portfolioRoyaltiesCents: c.royalties ?? 0, magiScheduleECents: c.scheduleE ?? 0,
      adjustmentsCents: c.adjustments ?? 0, deductibleHalfSeTaxCents: c.halfSe ?? 0, input, math,
    }),
  };
}

function k1Charity(c) {
  const { input } = setup(c, {
    ...(c.lumpSum && { itemizedDeductionsCents: c.lumpSum }),
    ...(c.scheduleACharity !== undefined && { scheduleA: { charitableCashCents: c.scheduleACharity } }),
    ...(c.gift !== undefined && { scheduleK1s: [{ id: "k", entityName: "E", form: "1065", owner: "primary", charitableCashCents: c.gift }] }),
  });
  const out = expandScheduleK1s(input);
  return [out.input.scheduleA?.charitableCashCents ?? null, out.unmergedCharitableCashCents];
}

const KINDS = { scheduleOneA, scheduleR, investmentInterest, rentalMagi, k1Charity };

export function evalFilerFacts(c) {
  return KINDS[c.kind](c);
}
