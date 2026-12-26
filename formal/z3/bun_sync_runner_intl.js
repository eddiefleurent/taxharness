import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { foreignAssetReporting } from "../../src/tax/foreign-assets.ts";
import { foreignEarnedIncomeTax, form2555PersonResult } from "../../src/tax/form-2555.ts";

function form2555(c) {
  const person = form2555PersonResult(
    {
      owner: "primary", qualifyingTest: c.test, qualifyingDays: c.days, foreignEarnedWagesCents: c.wages,
      foreignSelfEmploymentIncomeCents: c.se, housingExpensesCents: c.expenses, deductionsAllocableToExcludedIncomeCents: c.ded44,
      foreignTaxOnEarnedIncomeCents: c.ftax, priorHousingDeductionCarryforwardCents: c.prior, electForeignEarnedIncomeExclusion: c.electFeie,
      electHousingExclusion: c.electHousing, ...(c.ppDays !== undefined && { physicalPresenceFullDays: c.ppDays }),
      ...(c.highCost !== undefined && { highCostLocalityLimitCents: c.highCost }),
    },
    c.year,
    makeLineMath(c.mode),
  );
  const tax = foreignEarnedIncomeTax(
    {
      taxableIncomeCents: c.ti, stackingCents: person.netExclusionCents + person.housingDeductionCents, netCapitalGainCents: c.ncg,
      unrecapturedSection1250GainCents: 0, rate28GainCents: 0,
    },
    taxParamsFor(c.year, c.status, false),
    c.mode,
  );
  return {
    person: [
      person.qualifies ? 1 : 0, person.exclusionLimitCents, person.housingBaseCents, person.housingLimitCents, person.housingAmountCents, person.housingExclusionCents,
      person.foreignEarnedIncomeExclusionCents, person.netExclusionCents, person.housingDeductionCents,
      person.housingDeductionCarryforwardOutCents, person.disallowedForeignTaxCents,
    ],
    tax: [tax.incomeTaxCents, tax.preferentialTaxCents, tax.ordinaryTaxCents],
  };
}

function foreignAssets(c) {
  const assets = c.assets.map((a, i) => ({
    id: `a${i}`, owner: a.owner, kind: a.kind, interest: a.interest, maxValueCents: a.max, yearEndValueCents: a.yearEnd,
    incomeCents: a.income, ...(a.country && { countryCode: a.country }),
  }));
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025, filingStatus: c.status, state: "none", foreignAssets: { assets, ...(c.abroad !== null && { livesAbroad: c.abroad }) },
  });
  const r = foreignAssetReporting(input, taxParamsFor(2025, c.status, false), c.qualifiesAbroad);
  return {
    form8938: [r.form8938.required, r.form8938.yearEndValueCents, r.form8938.maxValueCents],
    thresholds: [r.form8938.livesAbroad, r.form8938.yearEndThresholdCents, r.form8938.anyTimeThresholdCents],
    fbar: [
      r.fbar.primaryAggregateMaxCents, r.fbar.spouseAggregateMaxCents, r.scheduleB.line7aFbarRequired, r.fbar.primaryRequired,
      r.fbar.spouseRequired,
    ],
    scheduleB: [r.scheduleB.line7aAccount, r.scheduleB.line7bCountryCodes],
    income: r.accountIncomeCents,
  };
}

export function runInternational(extraForms) {
  return { form2555: (extraForms.form2555 ?? []).map(form2555), foreignAssets: (extraForms.foreignAssets ?? []).map(foreignAssets) };
}
