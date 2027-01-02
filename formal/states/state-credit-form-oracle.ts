import type { calculateReturn } from "../../src/tax/engine.js";
import { bigRational } from "./state-oracle-math.js";
import { ar2025PublishedTaxCents, mdPublishedTaxCents } from "./state-thresholds.js";

type StateRow = NonNullable<ReturnType<typeof calculateReturn>["stateReturns"]>[number];

// 2025 single filers with wages only. Each entry is the state's own credit form, not a share of its tax:
// MD Form 502CR Part A (tax with and without the other state's taxable net income), KY 740 Worksheet A
// (4% with and without the other income), AR1000TC line 2 (three-step difference), GA IT-511
// other-state worksheet (5.19% of the other income less its share of deductions), VA Schedule OSC
// (lines 3/4/8/9: other state's qualifying taxable income divided by Virginia taxable income to 0.1%),
// IN Form IT-40 Schedule 6 (3.00% flat rate on min(source, taxable)), and PA Schedule G-L (3.07% flat rate).
const CREDIT_FORMS: Record<string, ((home: StateRow, away: StateRow, agi: number, source: number) => number) | undefined> = {
  IN: (home, _away, _agi, source) => bigRational(Math.min(source, home.taxableIncomeCents), 300n, 10_000n, "cents"),
  PA: (home, _away, _agi, source) => bigRational(Math.min(source, home.taxableIncomeCents), 307n, 10_000n, "cents"),
  MD: (home, away, _agi, source) => {
    const taxedThere = away.taxableIncomeCents <= source
      ? away.taxableIncomeCents
      : Math.min(source, bigRational(away.taxableIncomeCents, BigInt(Math.round(away.apportionmentRatio * 10_000)), 10_000n, "cents"));
    const without = Math.max(0, home.taxableIncomeCents - taxedThere);
    return mdPublishedTaxCents(2025, "single", home.taxableIncomeCents) - mdPublishedTaxCents(2025, "single", without);
  },
  VA: (home, away, _agi, source) => {
    const homeTax = home.ostcEligibleTaxCents ?? home.apportionedTaxBeforeCreditsCents;
    if (home.taxableIncomeCents <= 0 || source <= 0) return 0;
    const taxedThere = away.taxableIncomeCents <= source
      ? away.taxableIncomeCents
      : Math.min(source, bigRational(away.taxableIncomeCents, BigInt(Math.round(away.apportionmentRatio * 10_000)), 10_000n, "cents"));
    if (taxedThere >= home.taxableIncomeCents) return homeTax;
    const perMille = Math.max(1, bigRational(taxedThere, 1_000n, BigInt(home.taxableIncomeCents), "cents"));
    return Math.min(homeTax, bigRational(homeTax, BigInt(perMille), 1_000n, "cents"));
  },
  KY: (home, _away, _agi, source) => {
    const without = Math.max(0, home.taxableIncomeCents - source);
    return bigRational(home.taxableIncomeCents, 4n, 100n, "cents") - bigRational(without, 4n, 100n, "cents");
  },
  AR: (home, _away, _agi, source) =>
    ar2025PublishedTaxCents(home.taxableIncomeCents) - ar2025PublishedTaxCents(Math.max(0, home.taxableIncomeCents - source)),
  GA: (home, _away, agi, source) => {
    const taxed = Math.min(source, agi);
    const share = bigRational(agi - home.taxableIncomeCents, BigInt(taxed), BigInt(agi), "cents");
    return bigRational(Math.max(0, taxed - share), 519n, 10_000n, "cents");
  },
};

export function creditFormTaxOnOtherIncome(home: StateRow, away: StateRow, agi: number, source: number, proportional: number): number {
  const form = CREDIT_FORMS[home.code];
  const homeTax = home.ostcEligibleTaxCents ?? home.apportionedTaxBeforeCreditsCents;
  return form === undefined ? proportional : Math.min(homeTax, form(home, away, agi, source));
}
