import { makeLineMath } from "./core/line-math.js";
import { form1040BalanceLines } from "./form-1040-balance.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import type { Federal1040Result } from "./results.js";
import type { CalculationReceipt, ReceiptAmount, ReceiptFact } from "./state-receipt.js";

const step = (label: string, amountCents: number, statute?: string): ReceiptAmount =>
  statute === undefined ? { label, amountCents } : { label, amountCents, statute };

const fact = (factId: string, label: string, amountCents: number, statute?: string): ReceiptFact =>
  statute === undefined ? { factId, label, amountCents } : { factId, label, amountCents, statute };

export function balanceReceipt(f: Federal1040Result): CalculationReceipt {
  const balance = form1040BalanceLines(f);
  const { line } = makeLineMath(f.roundingMode);
  const adoptionRefundableCents = individualBreakAmounts(f.individualBreaks).adoptionRefundableCreditCents;
  const irc1341CreditCents = f.irc1341?.schedule3Line13zCreditCents ?? 0;
  const hasPenalty = balance.penaltyCents > 0;
  const amountCents = balance.owedCents > 0 ? 0 - balance.owedCents : balance.refundCents;
  const balanceLine = balance.owedCents > 0 ? "37" : balance.refundCents > 0 ? (hasPenalty ? "35a" : "34") : "34 / 37";
  const label = balance.owedCents > 0 ? "Amount owed" : balance.refundCents > 0 ? "Overpayment" : "No balance";
  const citation = hasPenalty
    ? balanceLine === "35a"
      ? "Form 1040, lines 34, 35a, 37, and 38; Form 2210"
      : "Form 1040, lines 34, 37, and 38; Form 2210"
    : "Form 1040, lines 34 and 37";
  const statute = hasPenalty ? "IRC §§ 31, 6401, 6151, 6654" : "IRC §§ 31, 6401, 6151";
  const paymentStatute = [
    "IRC § 31",
    ...(f.additionalChildTaxCreditCents > 0 ? ["IRC § 24(d)"] : []),
    ...(f.earnedIncomeCreditCents > 0 ? ["IRC § 32"] : []),
    ...(f.educationRefundableCreditCents > 0 ? ["IRC § 25A(i)"] : []),
    ...(f.netPremiumTaxCreditCents > 0 ? ["IRC § 36B"] : []),
    ...(adoptionRefundableCents > 0 ? ["IRC § 23"] : []),
    ...(irc1341CreditCents > 0 ? ["IRC § 1341"] : []),
  ].join("; ");

  const steps: ReceiptAmount[] = [
    step("Total payments and refundable credits", line(f.totalPaymentsCents), paymentStatute),
    step("Subtract total federal tax", 0 - line(f.totalTaxCents), "IRC § 6151"),
    ...(hasPenalty
      ? [step("Subtract estimated tax penalty (Form 1040, line 38; Form 2210, line 19)", 0 - balance.penaltyCents, "IRC § 6654")]
      : []),
    step(label, amountCents, statute),
  ];

  return {
    id: "f1040.34_or_37",
    form: "Form 1040",
    line: balanceLine,
    label,
    amountCents,
    citation,
    statute,
    ruleId: "federal.payments_less_tax",
    evidenceTier: "statutory_exact",
    inputs: [
      fact("f1040.withholding", "Federal withholding", f.totalWithheldCents),
      fact("f1040.estimated_payments", "Estimated payments", f.estimatedPaymentsCents),
      fact("f1040.excess_ss_credit", "Excess Social Security withholding credit", f.excessSocialSecurityCreditCents),
      fact("schedule8812.refundable", "Additional child tax credit (Schedule 8812)", f.additionalChildTaxCreditCents),
      ...(f.earnedIncomeCreditCents > 0 ? [fact("f1040.27", "Earned income credit (EIC)", f.earnedIncomeCreditCents)] : []),
      ...(f.educationRefundableCreditCents > 0
        ? [fact("f8863.refundable", "American opportunity credit (Form 8863)", f.educationRefundableCreditCents)]
        : []),
      ...(f.netPremiumTaxCreditCents > 0 ? [fact("f8962.net_ptc", "Net premium tax credit (Form 8962)", f.netPremiumTaxCreditCents)] : []),
      ...(adoptionRefundableCents > 0 ? [fact("f8839.refundable", "Refundable adoption credit (Form 8839)", adoptionRefundableCents)] : []),
      ...(irc1341CreditCents > 0
        ? [fact("irc1341.credit", "IRC 1341 claim of right credit (Schedule 3)", irc1341CreditCents, "IRC § 1341")]
        : []),
      fact("f1040.24", "Total federal tax", f.totalTaxCents),
      ...(hasPenalty
        ? [fact("f2210.penalty", "Estimated tax penalty (Form 1040, line 38; Form 2210, line 19)", balance.penaltyCents, "IRC § 6654")]
        : []),
    ],
    steps,
    notes: [
      "Positive amounts are overpayments. Negative amounts are owed and appear as positive amounts on line 37.",
      ...(hasPenalty ? ["Line 38 is already included in line 37 when tax is owed; do not add it again."] : []),
    ],
  };
}
