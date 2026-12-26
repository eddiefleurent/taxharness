import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import {
  calculateEducatorExcessItemizedCents,
  calculateForm2106,
  calculateForm3903,
  calculateLegalFeeAdjustments,
  evaluateSpecialAdjustmentsForIncome,
} from "../../src/tax/special-adjustments.ts";

function projectWarning({ code, message }) {
  return {
    code,
    cents: [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)),
  };
}

const KINDS = {
  form2106: (c, params, math) => calculateForm2106(c.input, c.agi, params, math),
  form3903: (c, _params, math) => calculateForm3903(c.input, math),
  legalFees: (c, _params, math) => calculateLegalFeeAdjustments(c.input, math),
  educator: (c, params, math) => calculateEducatorExcessItemizedCents(c.input, params, math),
  combined: (c, params, math) => evaluateSpecialAdjustmentsForIncome(c.input, c.agi, params, math, c.deferrals),
};

export function run(c) {
  const evaluation = KINDS[c.kind](c, taxParamsFor(c.year, c.status, c.survivingSpouse), makeLineMath(c.mode));
  return evaluation ? { ...evaluation, warnings: evaluation.warnings.map(projectWarning) } : null;
}
