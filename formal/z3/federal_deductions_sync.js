import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateFederalDeductions } from "../../src/tax/federal-deductions.ts";

const SCHEDULE_A_LINES = [
  "mortgageInterestCents",
  "investmentInterestCents",
  "medicalDeductibleCents",
  "charitableCashDeductibleCents",
  "itemizedBeforeSection68Cents",
  "section68ReductionCents",
  "itemizedDeductionsCents",
  "form1116Line3aBeforeSection68Cents",
  "form1116Line3aDeductionCents",
  "niitAllowedInvestmentInterestCents",
  "niitAllowedStateLocalForeignTaxCents",
];

const present = (value, build) => (value === undefined || value === null ? {} : build(value));

function incomeSources(facts) {
  const { qualified = 0, ordinary = 0, long = 0, combined = 0, short = 0, home } = facts;
  return {
    taxableInterestCents: facts.interest ?? 0,
    ordinaryDividendsCents: ordinary,
    qualifiedDividendsCents: qualified,
    combinedCapitalGainLossCents: combined,
    netLongTermGainLossCents: long,
    scheduleD: {
      netShortTermGainLossCents: short,
      ...present(facts.rate28Gain, (rate28GainCents) => ({ rate28GainCents })),
      ...present(home, ({ recognized }) => ({ homeSaleTaxableGainCents: recognized })),
    },
    totalRate28SourceCents: facts.rate28Total ?? 0,
    homeSaleRecognizedLongTermCents: home?.recognized ?? 0,
    ...present(home?.depreciation, (cents) => ({ homeSale: { taxableSection1250GainCents: cents } })),
    ...present(facts.installment, (cents) => ({ form6252: { recognizedUnrecaptured1250GainCents: cents } })),
    ...present(facts.exchange, (cents) => ({ form8824: { recognizedUnrecaptured1250GainCents: cents } })),
    unrecaptured1250DistributionsCents: facts.fund1250 ?? 0,
    portfolioRoyaltiesGrossCents: facts.royalties ?? 0,
    portfolioRoyaltyExpensesCents: facts.royaltyCosts ?? 0,
    scheduleCNetProfitCents: facts.scheduleC ?? 0,
    scheduleFNetProfitCents: facts.scheduleF ?? 0,
    deductibleHalfSeTaxCents: facts.halfSe ?? 0,
    k1DeductibleHalfSeTaxCents: facts.k1HalfSe ?? 0,
    primaryK1DeductibleHalfSeTaxCents: 0,
    spouseK1DeductibleHalfSeTaxCents: 0,
    w2WagesCents: facts.wages ?? 0,
    section199aDividendsCents: facts.reit ?? 0,
    ...present(facts.mcc, (cents) => ({ form8396CurrentYear: { scheduleAMortgageInterestReductionCents: cents } })),
  };
}

const passiveActivity = ({ index, kind = "k1", disallowed, prior }) => ({
  sourceKind: kind,
  sourceIndex: index,
  disallowedCarryforwardOutCents: disallowed,
  priorSuspendedLossCents: prior,
});

export function run(c) {
  const input = TaxReturnInputSchema.parse({ taxYear: c.taxYear, filingStatus: c.status, roundingMode: c.mode, state: "none", ...c.input });
  const sources = { ...incomeSources(c.facts), hasScheduleCActivity: (c.input.scheduleCBusinesses ?? []).length > 0 };
  const adjustments = {
    ...present(c.retirement, (seRetirement) => ({ seRetirement })),
    ...present(c.health, (seHealthInsurance) => ({ seHealthInsurance })),
    ...present(c.activities, (activities) => ({ form8582: { activities: activities.map(passiveActivity) } })),
    form461: { excessBusinessLossCents: c.excessLoss ?? 0 },
  };
  const { form4684, scheduleA, warnings, ...result } = calculateFederalDeductions(
    input,
    taxParamsFor(c.taxYear, c.status),
    makeLineMath(c.mode),
    sources,
    c.agi,
    adjustments,
    c.extras,
    c.k1Charity,
    c.excludeQbi,
  );
  const lines = Object.fromEntries(Object.entries(result).map(([key, value]) => [key, value ?? null]));
  return {
    ...lines,
    scheduleA: scheduleA ? Object.fromEntries(SCHEDULE_A_LINES.map((key) => [key, scheduleA[key]])) : null,
    warnings: warnings.map(({ code }) => code),
  };
}
