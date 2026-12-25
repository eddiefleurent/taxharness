import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { foreignAssetReporting, internationalOutcome } from "../../src/tax/foreign-assets.ts";
import { form2555AgiItems, form2555PersonResult, foreignEarnedIncomeTax } from "../../src/tax/form-2555.ts";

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
    taxYear: 2025, filingStatus: c.status, state: "none", foreignAssets: { assets, livesAbroad: c.abroad },
  });
  const r = foreignAssetReporting(input, taxParamsFor(2025, c.status, false), false);
  return {
    form8938: [r.form8938.required, r.form8938.yearEndValueCents, r.form8938.maxValueCents],
    fbar: [
      r.fbar.primaryAggregateMaxCents, r.fbar.spouseAggregateMaxCents, r.scheduleB.line7aFbarRequired, r.fbar.primaryRequired,
      r.fbar.spouseRequired,
    ],
    scheduleB: [r.scheduleB.line7aAccount, r.scheduleB.line7bCountryCodes],
    income: r.accountIncomeCents,
  };
}

export function runInternational(extraForms) {
  if ((extraForms.form2555?.length ?? 0) > 0) {
    const math = makeLineMath("cents");
    const params = taxParamsFor(2025, "single", false);
    const agi = form2555AgiItems(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        federalDependentCredits: { puertoRicoExcludedIncomeCents: 2_000_000, form4563ExclusionCents: 500_000 },
        scheduleA: { possessionIncomeExclusionCents: 2_500_000 },
      }),
      params,
      math,
    );
    if (agi.totalTerritoryAddBackCents !== 2_500_000 || agi.foreignAndTerritoryAddBackCents !== 2_500_000) {
      throw new RangeError(`form2555AgiItems territory add-back expected 2500000, got ${agi.totalTerritoryAddBackCents}/${agi.foreignAndTerritoryAddBackCents}`);
    }
  }
  if ((extraForms.foreignAssets?.length ?? 0) > 0) {
    const math = makeLineMath("cents");
    const params = taxParamsFor(2025, "single", false);
    const conflict = internationalOutcome(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        federalDependentCredits: { puertoRicoExcludedIncomeCents: 2_000_000 },
        scheduleA: { possessionIncomeExclusionCents: 3_000_000 },
      }),
      params,
      math,
      [],
    );
    if (!conflict.warnings.some((w) => w.code === "TERRITORY_EXCLUSION_MAGI_CONFLICT")) {
      throw new RangeError("internationalOutcome expected TERRITORY_EXCLUSION_MAGI_CONFLICT warning");
    }
  }
  return { form2555: (extraForms.form2555 ?? []).map(form2555), foreignAssets: (extraForms.foreignAssets ?? []).map(foreignAssets) };
}
