import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  capTierAmounts,
  prorateRentalDaysCents,
  smallLandlordAnnualCapCents,
  smallLandlordSafeHarborAllowedCents,
} from "../../src/tax/core/safe-harbor-calculators.ts";

export function evalSafeHarborCalculatorsRow(c) {
  if (c.kind === "annualCap") {
    return { annualCapCents: smallLandlordAnnualCapCents(c.basis) };
  }
  if (c.kind === "safeHarborAllowed") {
    const sh = c.sh ?? undefined;
    const allowedCents = c.useDefaultLine
      ? smallLandlordSafeHarborAllowedCents(sh, c.other)
      : smallLandlordSafeHarborAllowedCents(sh, c.other, makeLineMath(c.mode).line);
    return { allowedCents };
  }
  if (c.kind === "prorate") {
    return { proratedCents: prorateRentalDaysCents(c.amount, c.rentalDays, c.totalDays) };
  }
  if (c.kind === "capTier") {
    return { amounts: capTierAmounts(c.raw, c.allowed) };
  }
  return { unknownKind: c.kind };
}

if (import.meta.main) console.log(JSON.stringify((await Bun.stdin.json()).map(evalSafeHarborCalculatorsRow)));
