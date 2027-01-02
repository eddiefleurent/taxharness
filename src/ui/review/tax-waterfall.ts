import { sumSafeCents } from "../../tax/core/money.js";
import { form1040DeductionLines, form1040Line38PenaltyCents, form1040LineLabels, form1040NetBalanceCents } from "../../tax/index.js";
import type { Federal1040Result } from "../../tax/results.js";
import { NON_ITEMIZER_CHARITABLE_ANCHOR } from "../shared/review-anchor-registry.js";

const DEDUCTION_STEPS = {
  nonItemizerCharitable: { label: "Charitable deduction (non-itemizers)", editor: NON_ITEMIZER_CHARITABLE_ANCHOR },
  scheduleOneA: { label: "Schedule 1-A deductions", editor: "review-section-obbb" },
  qbi: { label: "Qualified business income deduction", editor: "review-section-business-rentals" },
} as const;

type Step = { label: string; start: number; end: number; line: string; editor?: string; tone: "total" | "subtract" | "add" };

function total(label: string, end: number, line: string, editor?: string): Step {
  return { label, start: 0, end, line, tone: "total", ...(editor ? { editor } : {}) };
}

function change(label: string, start: number, end: number, line: string, editor?: string): Step {
  return { label, start, end, line, tone: end < start ? "subtract" : "add", ...(editor ? { editor } : {}) };
}

export function buildTaxWaterfall(fed: Federal1040Result) {
  const f1040Lines = form1040LineLabels(fed.taxYear);
  const afterBaseDeduction = sumSafeCents([fed.agiCents, -fed.deductionCents]);
  const taxBeforeCredits = sumSafeCents([fed.incomeTaxCents, fed.amtCents, fed.excessAptcRepaymentCents]);
  const additionalTaxes = sumSafeCents([
    fed.seTaxCents,
    fed.niitCents,
    fed.additionalMedicareTaxCents,
    fed.earlyDistributionPenaltyCents,
    fed.form5329?.totalPartThreeTaxCents ?? 0,
    fed.form5329?.totalPartFourTaxCents ?? 0,
    fed.form5329?.totalPartNineTaxCents ?? 0,
    fed.hsa?.additionalTaxesCents ?? 0,
    fed.otherTaxesCents,
  ]);
  const taxAfterCredits = sumSafeCents([fed.totalTaxCents, -additionalTaxes]);
  const afterWithholding = sumSafeCents([-fed.totalTaxCents, fed.totalWithheldCents]);
  const afterEstimatedPayments = sumSafeCents([afterWithholding, fed.estimatedPaymentsCents]);
  const income: Step[] = [
    total("Total income", fed.totalIncomeCents, "9"),
    change("Adjustments", fed.totalIncomeCents, fed.agiCents, f1040Lines.agi, "review-section-breaks"),
    change(
      fed.deductionUsed === "standard" ? "Standard deduction" : "Itemized deductions",
      fed.agiCents,
      afterBaseDeduction,
      f1040Lines.deduction,
      "review-section-obbb",
    ),
  ];
  let running = afterBaseDeduction;
  for (const row of form1040DeductionLines(fed)) {
    if (row.cents === 0) continue;
    const next = sumSafeCents([running, -row.cents]);
    const step = DEDUCTION_STEPS[row.kind];
    income.push(change(step.label, running, next, row.line, step.editor));
    running = next;
  }
  if (running < 0) income.push(change("Taxable income floor", running, fed.taxableIncomeCents, "15"));
  income.push(total("Taxable income", fed.taxableIncomeCents, "15"));

  const tax: Step[] = [
    total("Income tax", fed.incomeTaxCents, "16"),
    change("AMT and premium credit repayment", fed.incomeTaxCents, taxBeforeCredits, f1040Lines.totalTax, "review-section-tech"),
    change("Nonrefundable credits", taxBeforeCredits, taxAfterCredits, f1040Lines.totalTax, "review-section-breaks"),
    change("Other taxes", taxAfterCredits, fed.totalTaxCents, "23", "review-section-tech"),
    total("Total tax", fed.totalTaxCents, f1040Lines.totalTax),
  ];

  const penaltyCents = form1040Line38PenaltyCents(fed);
  const netCents = form1040NetBalanceCents(fed);
  const settlement: Step[] = [
    total("Tax to cover", -fed.totalTaxCents, f1040Lines.totalTax),
    change("Federal withholding", -fed.totalTaxCents, afterWithholding, "25d"),
    change("Estimated payments", afterWithholding, afterEstimatedPayments, "33", "review-section-manual"),
    change("Refundable credits", afterEstimatedPayments, fed.refundOrOwedCents, "33", "review-section-dependents"),
    ...(penaltyCents > 0 ? [change("Estimated tax penalty", fed.refundOrOwedCents, netCents, "38")] : []),
    total(netCents > 0 ? "Refund" : netCents < 0 ? "Balance due" : "No refund or balance due", netCents, netCents < 0 ? "37" : "34"),
  ];

  return [
    { label: "Income to taxable income", steps: income },
    { label: "Income tax to total tax", steps: tax },
    { label: "Tax, payments and refund", steps: settlement },
  ];
}
