import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateForm4562 } from "../../src/tax/form-4562.ts";
import { calculateForm4952 } from "../../src/tax/form-4952.ts";
import { calculateForm6252 } from "../../src/tax/form-6252.ts";
import { calculateForm8615 } from "../../src/tax/form-8615.ts";
import { calculateForm8824 } from "../../src/tax/form-8824.ts";
import { calculateSimplifiedForm8829 } from "../../src/tax/form-8829.ts";
import { calculateScheduleH } from "../../src/tax/schedule-h.ts";

const params = taxParamsFor(2025, "single");
const mfsParams = taxParamsFor(2025, "mfs");
const adapters = {
  depreciation([costBasisCents, section179ElectedCents, priorYearSection179CarryforwardCents, profit, date, mfs], math) {
    const asset = {
      costBasisCents, section179ElectedCents, businessUsePercent: 100, recoveryPeriodYears: 5,
      placedInServiceDate: date === 1 ? "2025-01-19" : "2025-01-20",
      bonusEligible: date !== 0, activity: "scheduleC", method: "200DB", convention: "HY",
      priorDepreciationCents: 0, priorYearSection179CarryforwardCents: 0,
    };
    return calculateForm4562(
      { assets: [asset], priorYearSection179CarryforwardCents, includeW2WagesInSection179Limit: false },
      mfs === 1 ? mfsParams : params,
      { defaultScheduleCOwner: "primary", scheduleCNetProfitBefore179Cents: math.line(profit), w2WagesCents: 0 },
      math,
    ).result;
  },
  home_office([squareFeet, profit], math) {
    return calculateSimplifiedForm8829({ method: "simplified", squareFeet }, "primary", profit, 0, params, math);
  },
  actual_office([profit, directMortgageInterestCents, directRentCents, priorYearOperatingCarryoverCents,
    depreciationAllowableCents, priorYearDepreciationCarryoverCents, casualtyLossPortionCents], math) {
    return calculateSimplifiedForm8829({
      method: "regular", squareFeet: 100, totalHomeSquareFeet: 1000, directMortgageInterestCents,
      directRentCents, priorYearOperatingCarryoverCents, depreciationAllowableCents,
      priorYearDepreciationCarryoverCents, casualtyLossPortionCents,
    }, "primary", math.line(profit), 0, params, math);
  },
  installment([sellingPriceCents, adjustedBasisCents, mortgagesAssumedCents, depreciationRecaptureCents,
    paymentsReceivedCurrentYearCents, priorYearPaymentsReceivedCents, sale], math) {
    return calculateForm6252({
      sellingPriceCents, adjustedBasisCents, mortgagesAssumedCents, depreciationRecaptureCents,
      paymentsReceivedCurrentYearCents, priorYearPaymentsReceivedCents, isYearOfSale: sale === 1,
      sellingExpensesCents: 0, term: "long", unrecapturedSection1250GainCents: 0, rate28GainCents: 0,
    }, math).result;
  },
  exchange([relinquishedBasisCents, likeKindFmvReceivedCents, cashBootReceivedCents, bootPaidCents,
    liabilitiesRelievedCents, liabilitiesAssumedCents, exchangeExpensesCents, depreciationRecaptureCents], math) {
    return calculateForm8824({
      relinquishedBasisCents, likeKindFmvReceivedCents, cashBootReceivedCents, bootPaidCents,
      liabilitiesRelievedCents, liabilitiesAssumedCents, exchangeExpensesCents, depreciationRecaptureCents,
      isRealProperty: true, term: "long", unrecapturedSection1250GainCents: 0,
    }, math).result;
  },
  investment([expensesCents, carryforwardCents, electionCents, investmentExpensesCents, taxableInterestCents,
    ordinary, qualifiedDividendsCents, combinedCapitalGainLossCents, netLongTermGainLossCents,
    portfolioRoyaltiesGrossCents, portfolioRoyaltyExpensesCents], math) {
    return calculateForm4952({
      scheduleA: { investmentInterest: { expensesCents, carryforwardCents, electionCents, investmentExpensesCents } },
    }, {
      taxableInterestCents, ordinaryDividendsCents: ordinary + qualifiedDividendsCents, qualifiedDividendsCents,
      combinedCapitalGainLossCents, netLongTermGainLossCents,
      portfolioRoyaltiesGrossCents, portfolioRoyaltyExpensesCents,
    }, math).result;
  },
  child([unearnedIncomeCents, taxableIncomeCents, itemizedDeductionsDirectlyConnectedCents,
    parentTaxableIncomeCents, otherChildrenNetUnearnedIncomeCents, regular, eligible, supplied,
    childQualifiedDividendsCents, childNetCapitalGainCents, childAgiCents, childWorksheet3DeductionCents,
    siblingQualifiedDividendsCents, siblingNetCapitalGainCents], math) {
    return calculateForm8615({
      input: {
        childSubjectToKiddieTax: eligible === 1, unearnedIncomeCents, itemizedDeductionsDirectlyConnectedCents,
        otherChildrenNetUnearnedIncomeCents,
        otherChildrenPreferentialIncome: {
          qualifiedDividendsCents: siblingQualifiedDividendsCents, netCapitalGainCents: siblingNetCapitalGainCents,
          rate28GainCents: 0, unrecapturedSection1250GainCents: 0,
        },
        ...(supplied ? { parentTaxableIncomeCents, parentFilingStatus: "single" } : {}),
      },
      taxYear: 2025, childFilingStatus: "single", childParams: params, math, totalIncomeCents: unearnedIncomeCents,
      taxableIncomeCents, earnedIncomeCents: 0,
      childQualifiedDividendsAndLtcgCents: childQualifiedDividendsCents + childNetCapitalGainCents,
      childQualifiedDividendsCents, childNetCapitalGainCents, childAgiCents, childWorksheet3DeductionCents,
      childRegularTaxCents: math.line(regular), useItemized: true,
    }).result;
  },
  household([a, b, qa, qb, federalIncomeTaxWithheldCents, fa], math) {
    return calculateScheduleH({
      employees: [
        { cashWagesCents: a, futaWagesCents: fa, maxQuarterlyWagesCents: qa },
        { cashWagesCents: b, maxQuarterlyWagesCents: qb },
      ],
      federalIncomeTaxWithheldCents, socialSecurityMedicareWithheldCents: 0,
    }, params, math);
  },
};
export function runFederalWorksheetCases(rows) {
  for (const { name, mode, xs, expected } of rows) {
    const actual = adapters[name](xs, makeLineMath(mode));
    for (const [field, value] of Object.entries(expected)) {
      if (actual[field] !== value) throw new Error(`${name} ${mode} ${xs} ${field}: expected ${value}, got ${actual[field]}`);
    }
  }
  return rows.length;
}

if (import.meta.main) {
  const rows = await Bun.stdin.json();
  console.log(runFederalWorksheetCases(rows));
}
