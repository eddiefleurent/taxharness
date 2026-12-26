import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { calculateForm4562 } from "../../src/tax/form-4562.ts";

function projectWarning({ code, message }) {
  return {
    code,
    cents: [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`)),
  };
}

export function run(c) {
  const evaluation = calculateForm4562(c.input, taxParamsFor(c.year, c.status, c.survivingSpouse), c.context, makeLineMath(c.mode));
  return evaluation ? { result: evaluation.result, warnings: evaluation.warnings.map(projectWarning) } : null;
}
