import { ablePovertyLineCapCents, capLtcPremiumsCents, healthGivingParamsFor } from "../../src/tax/core/health-giving-params.js";

export function evalHealthGivingParamsRow({ kind, year, paid, age, qualified, prior }) {
  if (kind === "ltc") return capLtcPremiumsCents(paid, age, year, qualified, prior);
  return {
    params: healthGivingParamsFor(year),
    defaultPoverty: ablePovertyLineCapCents(year),
    contiguous: ablePovertyLineCapCents(year, "contiguous"),
    alaska: ablePovertyLineCapCents(year, "alaska"),
    hawaii: ablePovertyLineCapCents(year, "hawaii"),
  };
}

if (import.meta.main) console.log(JSON.stringify(JSON.parse(await Bun.stdin.text()).map(evalHealthGivingParamsRow)));
