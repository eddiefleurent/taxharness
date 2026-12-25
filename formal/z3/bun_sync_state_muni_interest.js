import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { stateMuniInterestSummary } from "../../src/tax/states/muni-interest.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const summary = stateMuniInterestSummary(
    {
      form1099Ints: vector.form1099Ints,
      form1099Divs: vector.form1099Divs,
      ...(vector.taxYear !== null ? { taxYear: vector.taxYear } : {}),
    },
    vector.state,
    makeLineMath(vector.mode),
  );
  const actual = {
    taxableIntCents: summary.taxableIntCents,
    taxableDivCents: summary.taxableDivCents,
    outOfStateMuniInterestCents: summary.outOfStateMuniInterestCents,
    inStateExemptInterestCents: summary.inStateExemptInterestCents,
    hasWarning: summary.muniInterestWarnings.length > 0 ? 1 : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State muni interest ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

console.log(checked);
