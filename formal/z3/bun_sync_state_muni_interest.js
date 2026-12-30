import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { stateMuniAmtOverlapCents, stateMuniInterestSummary } from "../../src/tax/states/muni-interest.ts";

export function evalStateMuniInterestRow(vector) {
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
  if (vector.disclosure) {
    const warning = summary.muniInterestWarnings.find((w) => w.code.endsWith("BOND_STATE_REVIEW"));
    actual.review = warning ? { code: warning.code, interest: warning.message.includes("1099-INT"), dividends: warning.message.includes("1099-DIV"), bond: warning.message.includes("bondIssuerState") } : null;
  }
  return actual;
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateMuniInterestRow(vector))));
}
