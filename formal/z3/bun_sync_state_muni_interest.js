import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { stateMuniAmtOverlapCents, stateMuniInterestSummary } from "../../src/tax/states/muni-interest.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const math = makeLineMath(vector.mode);
  const input = {
    form1099Ints: vector.form1099Ints,
    form1099Divs: vector.form1099Divs,
    ...(vector.taxYear !== null ? { taxYear: vector.taxYear } : {}),
  };
  const summary = stateMuniInterestSummary(input, vector.state, math);
  const amtOverlapCents = stateMuniAmtOverlapCents(input, vector.state, vector.federalPabCents, math);
  const actual = {
    taxableIntCents: summary.taxableIntCents,
    taxableDivCents: summary.taxableDivCents,
    outOfStateMuniInterestCents: summary.outOfStateMuniInterestCents,
    inStateExemptInterestCents: summary.inStateExemptInterestCents,
    hasWarning: summary.muniInterestWarnings.length > 0 ? 1 : 0,
    amtOverlapCents,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State muni interest ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

console.log(checked);
