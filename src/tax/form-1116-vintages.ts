import type { EngineWarning } from "./core/engine-warning.js";
import { makeLineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { Form1116PassiveResult } from "./foreign-tax-credit.js";
import type { ForeignTaxVintage } from "./form-1116-vintage-ledger.js";

export type { ForeignTaxVintage, VintageLedger } from "./form-1116-vintage-ledger.js";

export function basketVintages(input: TaxReturnInput, basket: ForeignTaxVintage["basket"], scalar: number) {
  const entries = input.foreignTaxCreditVintages?.filter((v) => v.basket === basket);
  if (!entries || (!entries.length && scalar > 0)) return undefined;
  const active: ForeignTaxVintage[] = [];
  const expiredVintages: ForeignTaxVintage[] = [];
  const math = makeLineMath(input.roundingMode);
  const totals = new Map<number, number>();
  for (const vintage of entries) {
    if (vintage.taxYear >= input.taxYear) throw new RangeError("Foreign tax carryforwards require a prior tax year");
    const year = vintage.taxYear;
    totals.set(year, sumSafeCents([totals.get(year) ?? 0, vintage.amountCents]));
  }
  for (const [taxYear, rawAmountCents] of totals) {
    const vintage = { basket, taxYear, amountCents: math.line(rawAmountCents) };
    if (vintage.amountCents > 0) (input.taxYear - vintage.taxYear > 10 ? expiredVintages : active).push(vintage);
  }
  active.sort((a, b) => a.taxYear - b.taxYear);
  const priorCents = sumSafeCents(active.map((v) => v.amountCents));
  const expiredCents = sumSafeCents(expiredVintages.map((v) => v.amountCents));
  function settle(result: Form1116PassiveResult, warnings: EngineWarning[]) {
    const net = sumSafeCents([result.allowedCreditCents, -result.foreignTaxPaidCents]);
    const appliedCarryforwardCents = Math.max(0, net);
    const currentExcessCents = Math.max(0, -net);
    let unused = appliedCarryforwardCents;
    const remainingVintages: ForeignTaxVintage[] = [];
    for (const vintage of active) {
      const used = Math.min(unused, vintage.amountCents);
      unused = sumSafeCents([unused, -used]);
      const amountCents = sumSafeCents([vintage.amountCents, -used]);
      if (amountCents) remainingVintages.push({ ...vintage, amountCents });
    }
    if (currentExcessCents) remainingVintages.push({ basket, taxYear: input.taxYear, amountCents: currentExcessCents });
    result.vintages = { expiredVintages, expiredCents, appliedCarryforwardCents, currentExcessCents, remainingVintages };
    if (expiredCents)
      warnings.push({
        code: "FTC_FORM_1116_EXPIRED",
        message: `Form 1116 ${basket} carryforwards of ${formatUsd(expiredCents)} expired after 10 years and were excluded.`,
        target: { section: "review-section-advanced-forms-form1116" },
      });
  }
  return { priorCents, expiredCents, settle };
}
