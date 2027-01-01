import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { form1040BalanceLines, form1040LineLabels, individualBreakAmounts } from "../../src/tax/index.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
export interface LawViolation {
  caseId: string;
  law: string;
  detail: string;
}

export type Mode = "cents" | "wholeDollar";
export type Row = ReturnType<typeof buildFilingTransferSheet>[number];

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function walkNumbers(value: unknown, path: string, visit: (path: string, n: number) => void): void {
  if (typeof value === "number") {
    visit(path, value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      walkNumbers(entry, `${path}[${index}]`, visit);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, child] of Object.entries(value)) walkNumbers(child, path ? `${path}.${key}` : key, visit);
}

export function rowAmount(rows: readonly Row[], form: string, line: string): number | undefined {
  return rows.find((row) => row.form === form && row.line === line)?.amountCents;
}

function expectEqual(
  violations: LawViolation[],
  caseId: string,
  law: string,
  label: string,
  actual: number | undefined,
  expected: number,
): void {
  if (actual === undefined) {
    violations.push({ caseId, law, detail: `${label}: missing transfer-sheet row` });
  } else if (actual !== expected) {
    violations.push({ caseId, law, detail: `${label}: ${actual} !== ${expected}` });
  }
}

export function checkAccounting(violations: LawViolation[], caseId: string, f: TaxCalculationResult["federal"]): void {
  const totalIncome =
    f.wagesCents +
    f.taxableInterestCents +
    f.ordinaryDividendsCents +
    f.taxableIraAndPensionCents +
    f.scheduleD.allowableCapitalGainLossCents +
    f.form4797OrdinaryLossCents +
    f.scheduleCNetProfitCents +
    f.otherIncomeCents +
    f.scheduleEOrdinaryIncomeCents;
  if (totalIncome !== f.totalIncomeCents) {
    violations.push({ caseId, law: "reconcile-1040-line9", detail: `${totalIncome} !== ${f.totalIncomeCents}` });
  }
  if (f.totalIncomeCents - f.adjustmentsCents !== f.agiCents) {
    violations.push({ caseId, law: "reconcile-1040-line11", detail: "AGI != total income - adjustments" });
  }
  const taxable = Math.max(0, f.agiCents - f.deductionCents - f.obbbDeductionsCents - f.qbiDeductionCents);
  if (taxable !== f.taxableIncomeCents) {
    violations.push({ caseId, law: "reconcile-1040-line15", detail: `${taxable} !== ${f.taxableIncomeCents}` });
  }
  const breaks = individualBreakAmounts(f.individualBreaks);
  const taxes =
    f.incomeTaxCents +
    f.amtCents +
    f.excessAptcRepaymentCents -
    f.foreignTaxCreditCents -
    f.childAndDependentCareCreditCents -
    f.educationNonrefundableCreditCents -
    breaks.saversCreditCents -
    f.childTaxCreditAndOdcCents -
    breaks.adoptionNonrefundableCreditCents -
    f.priorYearAmtCreditUsedCents +
    f.seTaxCents +
    f.niitCents +
    f.additionalMedicareTaxCents +
    f.earlyDistributionPenaltyCents +
    (f.hsa?.additionalTaxesCents ?? 0);
  if (taxes !== f.totalTaxCents) {
    violations.push({ caseId, law: "reconcile-1040-line24", detail: `${taxes} !== ${f.totalTaxCents}` });
  }
  const payments =
    f.totalWithheldCents +
    f.estimatedPaymentsCents +
    f.excessSocialSecurityCreditCents +
    f.additionalChildTaxCreditCents +
    f.earnedIncomeCreditCents +
    f.educationRefundableCreditCents +
    f.netPremiumTaxCreditCents +
    breaks.adoptionRefundableCreditCents;
  if (payments !== f.totalPaymentsCents) {
    violations.push({ caseId, law: "reconcile-1040-line33", detail: `${payments} !== ${f.totalPaymentsCents}` });
  }
  if (f.totalPaymentsCents - f.totalTaxCents !== f.refundOrOwedCents) {
    violations.push({ caseId, law: "reconcile-refund", detail: "refund/owed != payments - total tax" });
  }
}

export function checkTransferSheet(violations: LawViolation[], caseId: string, result: TaxCalculationResult): void {
  const f = result.federal;
  const rows = buildFilingTransferSheet(result);
  const breaks = individualBreakAmounts(f.individualBreaks);
  const check = (law: string, form: string, line: string, expected: number) =>
    expectEqual(violations, caseId, law, `${form} ${line}`, rowAmount(rows, form, line), expected);

  const f1040Lines = form1040LineLabels(f.taxYear);
  check("reconcile-1040-line9", "Form 1040", "9", f.totalIncomeCents);
  check("reconcile-1040-line11", "Form 1040", f1040Lines.agi, f.agiCents);
  check("reconcile-1040-line12", "Form 1040", f1040Lines.deduction, f.deductionCents);
  check("reconcile-1040-line15", "Form 1040", "15", f.taxableIncomeCents);
  check("reconcile-1040-line16", "Form 1040", "16", f.incomeTaxCents);
  check("reconcile-1040-line24", "Form 1040", f1040Lines.totalTax, f.totalTaxCents);
  check("reconcile-1040-line25d", "Form 1040", "25d", f.totalWithheldCents);
  check("reconcile-1040-line26", "Form 1040", "26", f.estimatedPaymentsCents);
  check("reconcile-1040-line33", "Form 1040", "33", f.totalPaymentsCents);
  if (f.refundOrOwedCents >= 0) check("reconcile-refund", "Form 1040", "34", f.refundOrOwedCents);
  const owedCents = form1040BalanceLines(f).owedCents;
  if (owedCents > 0) check("reconcile-owed", "Form 1040", "37", owedCents);

  const scheduleThree =
    f.foreignTaxCreditCents +
    f.childAndDependentCareCreditCents +
    f.educationNonrefundableCreditCents +
    breaks.saversCreditCents +
    f.priorYearAmtCreditUsedCents +
    breaks.adoptionNonrefundableCreditCents;
  check("reconcile-schedule3-line8", "Form 1040", "20", scheduleThree);

  if (rowAmount(rows, "Form 1040", "31") !== undefined) {
    check("reconcile-schedule3-line13", "Form 1040", "31", f.excessSocialSecurityCreditCents + f.netPremiumTaxCreditCents);
  }
  if (rowAmount(rows, "Form 1040", f1040Lines.otherPayments) !== undefined) {
    const otherPayments =
      f.excessSocialSecurityCreditCents +
      f.netPremiumTaxCreditCents +
      f.earnedIncomeCreditCents +
      f.additionalChildTaxCreditCents +
      f.educationRefundableCreditCents +
      breaks.adoptionRefundableCreditCents;
    check("reconcile-schedule3-line14", "Form 1040", f1040Lines.otherPayments, otherPayments);
  }
  if (f.scheduleCNetProfitCents !== 0) check("reconcile-schedule1-line3", "Form 1040", "Sch 1 L3", f.scheduleCNetProfitCents);
  if (f.form4797OrdinaryLossCents !== 0) check("reconcile-schedule1-line4", "Form 1040", "Sch 1 L4", f.form4797OrdinaryLossCents);
  if (f.scheduleEOrdinaryIncomeCents !== 0) check("reconcile-schedule1-line5", "Form 1040", "Sch 1 L5", f.scheduleEOrdinaryIncomeCents);
  if (f.otherIncomeCents !== 0) check("reconcile-schedule1-line8z", "Form 1040", "Sch 1 L8z", f.otherIncomeCents);
  if (breaks.educatorExpenseDeductionCents !== 0)
    check("reconcile-schedule1-line11", "Form 1040", "Sch 1 L11", breaks.educatorExpenseDeductionCents);
  if (f.deductibleHalfSeTaxCents !== 0) check("reconcile-schedule1-line15", "Form 1040", "Sch 1 L15", f.deductibleHalfSeTaxCents);
  if (breaks.studentLoanInterestDeductionCents !== 0)
    check("reconcile-schedule1-line21", "Form 1040", "Sch 1 L21", breaks.studentLoanInterestDeductionCents);
  if (f.seTaxCents !== 0) check("reconcile-schedule2-line4", "Form 1040", "Sch 2 L4", f.seTaxCents);
  if (f.earlyDistributionPenaltyCents !== 0) check("reconcile-schedule2-line8", "Form 1040", "Sch 2 L8", f.earlyDistributionPenaltyCents);
  if (f.excessAptcRepaymentCents !== 0) check("reconcile-schedule2-line1a", "Form 1040", "Sch 2 L1a", f.excessAptcRepaymentCents);
}
