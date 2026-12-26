import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  calculateForm2555,
  expandForm2555,
  form1116GeneralIncome,
  form2555AgiItems,
  form2555ExcludedEarnedIncome,
  form2555RegularTax,
} from "../../src/tax/form-2555.ts";

const PERSON_KEYS = [
  "owner",
  "qualifies",
  "qualifyingDays",
  "exclusionLimitCents",
  "foreignEarnedIncomeCents",
  "housingBaseCents",
  "housingLimitCents",
  "housingAmountCents",
  "housingExclusionCents",
  "foreignEarnedIncomeExclusionCents",
  "totalExclusionCents",
  "deductionsAllocableCents",
  "netExclusionCents",
  "housingDeductionCents",
  "housingDeductionCarryforwardOutCents",
  "disallowedForeignTaxCents",
];

function context(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    qualifyingSurvivingSpouse: c.survivingSpouse,
    roundingMode: c.mode,
    state: "none",
    ...c.input,
  });
  return [input, taxParamsFor(c.year, c.status, c.survivingSpouse), makeLineMath(c.mode)];
}

function evalHousehold(c) {
  const [input, params, math] = context(c);
  const result = calculateForm2555(input, params, math);
  const expanded = expandForm2555(input, params, math);
  return {
    people: result?.people.map((person) => PERSON_KEYS.map((key) => person[key])) ?? null,
    totals: result ? Object.fromEntries(Object.entries(result).filter(([key]) => key !== "people")) : null,
    expanded: {
      form2555: expanded.form2555 ?? null,
      foreignGeneralTaxPaidCents: expanded.foreignGeneralTaxPaidCents,
      dependentExclusionCents: expanded.federalDependentCredits?.form2555ExclusionCents ?? null,
      hasDependentCredits: expanded.federalDependentCredits !== undefined,
    },
    general: form1116GeneralIncome(input, params, math, c.manualExclusion) ?? null,
  };
}

function evalAgi(c) {
  const context911 = context(c);
  return { items: form2555AgiItems(...context911), excluded: form2555ExcludedEarnedIncome(...context911) };
}

function evalTax(c) {
  return form2555RegularTax(...context(c), {
    taxableIncomeCents: c.ti,
    netCapitalGainCents: c.ncg,
    unrecapturedSection1250GainCents: c.s1250,
    rate28GainCents: c.rate28,
    ...(c.line10 !== null && { scheduleDLine10Cents: c.line10 }),
  });
}

const KINDS = { household: evalHousehold, agi: evalAgi, tax: evalTax };

export const run = (c) => KINDS[c.kind](c);
