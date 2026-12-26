import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { evaluateTraderMtm } from "../../src/tax/trader-mtm.ts";

function signedCents(message) {
  return [...message.matchAll(/(-?)\$([\d,]+)\.(\d\d)/g)].map(([, sign, dollars, cents]) => Number(`${sign}${dollars.replaceAll(",", "")}${cents}`));
}

function readWarning({ code, message }) {
  const entries = /Left out (\d+) section 475\(f\) mark-to-market (entry|entries) /.exec(message);
  return { code, cents: signedCents(message), ...(entries && { entries: `${entries[1]} ${entries[2]}` }) };
}

export function run(c) {
  const evaluation = evaluateTraderMtm(c.lots, c.election, makeLineMath(c.mode));
  return { ...evaluation, warnings: evaluation.warnings.map(readWarning) };
}
