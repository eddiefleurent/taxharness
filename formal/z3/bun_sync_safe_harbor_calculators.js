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
  throw new Error(`unknown safe-harbor-calculators case kind: ${c.kind}`);
}

if (import.meta.main) {
  const rows = JSON.parse(await Bun.stdin.text());
  for (let i = 0; i < rows.length; i += 1) {
    const { case: c, expected } = rows[i];
    const actual = evalSafeHarborCalculatorsRow(c);
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new RangeError(
        `safe-harbor-calculators case #${i} (${c.kind}): got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
      );
    }
  }
  console.log(rows.length);
}
