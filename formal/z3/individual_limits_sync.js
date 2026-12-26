import {
  calculateEducatorExpenses,
  calculateStudentLoanInterest,
  preForm8815SavingsBondAddBackCents,
  reconciledAdoptionExclusionCents,
  socialSecurityExclusionAddBackCents,
  studentLoanExclusionAddBackCents,
} from "../../src/tax/core/individual-adjustments.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateSocialSecurityBenefits } from "../../src/tax/core/social-security.ts";
import { calculateAdoptionCredit, calculateSaversCredit, saversCreditWarnings } from "../../src/tax/individual-credits.ts";

function printedCents({ code, message }) {
  return { code, cents: [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)) };
}

function benefits(c, _params, math) {
  const result = calculateSocialSecurityBenefits(
    { taxYear: c.year, filingStatus: c.status, qualifyingSurvivingSpouse: c.survivingSpouse, mfsLivedApartAllYear: c.livedApart, ssa1099s: c.forms },
    math.line(c.income),
    math.line(c.exemptInterest),
    math,
  );
  return { ...result, warnings: result.warnings.map(({ code }) => code) };
}

const KINDS = {
  benefits,
  interest: (c, params, math) => calculateStudentLoanInterest(c.input, params, c.magi, math) ?? null,
  addBacks: (c, _params, math) => ({
    adoption: reconciledAdoptionExclusionCents(c.input, math),
    beforeForm8815: preForm8815SavingsBondAddBackCents(c.input, math),
    benefits: socialSecurityExclusionAddBackCents(c.input, math),
    loan: studentLoanExclusionAddBackCents(c.input, c.applied, math),
  }),
  educator: (c, params, math) => calculateEducatorExpenses(c.input, params, math) ?? null,
  saver: (c, params, math) => {
    const credit = calculateSaversCredit(c.input, params, c.agi, c.taxLimit, math);
    return { credit: credit ?? null, warnings: saversCreditWarnings(credit).map(printedCents) };
  },
  adoption: (c, params, math) => calculateAdoptionCredit(c, params, c.magi, c.taxLimit, math),
};

export function run(c) {
  return KINDS[c.kind](c, taxParamsFor(c.year, c.status, c.survivingSpouse), makeLineMath(c.mode));
}
