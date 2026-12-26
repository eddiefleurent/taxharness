import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateIraDeduction } from "../../src/tax/ira-deduction.ts";

const NO_COMPENSATION = {
  primaryWagesCents: 0,
  spouseWagesCents: 0,
  primarySeProfitCents: 0,
  spouseSeProfitCents: 0,
  primaryDeductibleHalfSeTaxCents: 0,
  spouseDeductibleHalfSeTaxCents: 0,
};
const NO_EXCLUSIONS = { excludedSavingsBondInterestCents: 0, excludedEmployerAdoptionBenefitsCents: 0 };

function projectWarning({ code, message }) {
  return {
    code,
    cents: [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)),
    owner: message.match(/^A (primary|spouse) W-2/)?.[1] ?? null,
  };
}

export function run(c) {
  const { iraDeduction, ...input } = c.input;
  const evaluation = calculateIraDeduction(
    { taxYear: c.year, filingStatus: c.status, ...input, ...(iraDeduction && { iraDeduction: { ...NO_EXCLUSIONS, ...iraDeduction } }) },
    taxParamsFor(c.year, c.status, c.survivingSpouse),
    c.magi,
    { ...NO_COMPENSATION, ...c.comp },
    makeLineMath(c.mode),
  );
  return evaluation ? { ...evaluation, warnings: evaluation.warnings.map(projectWarning) } : null;
}
