import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { evaluateTraderMtm } from "../../src/tax/trader-mtm.ts";

function signedCents(message) {
  return [...message.matchAll(/(-?)\$([\d,]+)\.(\d\d)/g)].map(([, sign, dollars, cents]) => Number(`${sign}${dollars.replaceAll(",", "")}${cents}`));
}

export function run(c) {
  const evaluation = evaluateTraderMtm(c.lots, c.election, makeLineMath(c.mode));
  return { ...evaluation, warnings: evaluation.warnings.map(({ code, message }) => ({ code, cents: signedCents(message) })) };
}
