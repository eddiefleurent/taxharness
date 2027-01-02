import {
  ablePovertyLineCapCents,
  capLtcPremiumsCents,
  ltcAnnualCapForAgeCents,
} from "../../src/tax/core/health-giving-calculators.ts";

export function evalHealthGivingCalculatorsRow(c) {
  if (c.kind === "ltcAnnualCap") {
    return { annualCapCents: ltcAnnualCapForAgeCents(c.taxYear, c.age ?? undefined) };
  }
  if (c.kind === "capLtc") {
    return c.useDefaults
      ? capLtcPremiumsCents(c.paid, c.age ?? undefined, c.taxYear)
      : capLtcPremiumsCents(c.paid, c.age ?? undefined, c.taxYear, c.qualified, c.prior);
  }
  if (c.kind === "ableCap") {
    return {
      capCents:
        c.jurisdiction === null
          ? ablePovertyLineCapCents(c.taxYear)
          : ablePovertyLineCapCents(c.taxYear, c.jurisdiction),
    };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalHealthGivingCalculatorsRow)));
