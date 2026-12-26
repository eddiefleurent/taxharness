import { basketVintages } from "../../src/tax/form-1116-vintages.ts";

const pairs = (vintages) => vintages.map((vintage) => [vintage.taxYear, vintage.amountCents]);

function noticeCents(warnings) {
  const notice = warnings.find((warning) => warning.code === "FTC_FORM_1116_EXPIRED");
  if (!notice) return 0;
  const [, dollars, cents] = /carryforwards of \$([\d,]+)\.(\d\d)/.exec(notice.message);
  return Number(`${dollars.replaceAll(",", "")}${cents}`);
}

export function run(c) {
  const input = {
    taxYear: c.year,
    roundingMode: c.mode,
    ...(c.entries && { foreignTaxCreditVintages: c.entries.map(([basket, taxYear, amountCents]) => ({ basket, taxYear, amountCents })) }),
  };
  const ledger = basketVintages(input, c.basket, c.scalar);
  if (!ledger) return null;
  const form = { foreignTaxPaidCents: c.paid, allowedCreditCents: c.allowed };
  const warnings = [];
  ledger.settle(form, warnings);
  const { expiredVintages, remainingVintages, ...totals } = form.vintages;
  return {
    priorCents: ledger.priorCents,
    expiredCents: ledger.expiredCents,
    vintages: {
      expiredVintages: pairs(expiredVintages),
      expiredCents: totals.expiredCents,
      appliedCarryforwardCents: totals.appliedCarryforwardCents,
      currentExcessCents: totals.currentExcessCents,
      remainingVintages: pairs(remainingVintages),
    },
    expiredNoticeCents: noticeCents(warnings),
  };
}
