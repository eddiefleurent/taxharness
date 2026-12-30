import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { investmentCapitalGains } from "../../tax/index.js";
import { divergence, positive, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_4952_FIELDS = {
  name: p1("f1_01[0]"),
  ssn: p1("f1_02[0]"),
  line1InvestmentInterestPaid: p1("f1_03[0]"),
  line2PriorYearDisallowed: p1("f1_04[0]"),
  line3TotalInvestmentInterest: p1("f1_05[0]"),
  line4aGrossInvestmentIncome: p1("Line4a_ReadOrder[0].f1_06[0]"),
  line4bQualifiedDividends: p1("f1_07[0]"),
  line4cNonQualifiedInvestmentIncome: p1("f1_08[0]"),
  line4dNetGainFromDisposition: p1("f1_09[0]"),
  line4eNetCapitalGainFromDisposition: p1("f1_10[0]"),
  line4fNonPreferentialCapGain: p1("f1_11[0]"),
  line4gElectedQualifiedDivAndLtcg: p1("f1_12[0]"),
  line4hInvestmentIncome: p1("f1_13[0]"),
  line5InvestmentExpenses: p1("f1_14[0]"),
  line6NetInvestmentIncome: p1("f1_15[0]"),
  line7DisallowedCarryforward: p1("f1_16[0]"),
  line8InvestmentInterestDeduction: p1("f1_17[0]"),
} as const;

const FORM_4952_FIELDS_2026 = {
  ...FORM_4952_FIELDS,
  name: p1("f1_1[0]"),
  ssn: p1("f1_2[0]"),
  line1InvestmentInterestPaid: p1("f1_3[0]"),
  line2PriorYearDisallowed: p1("f1_4[0]"),
  line3TotalInvestmentInterest: p1("f1_5[0]"),
  line4aGrossInvestmentIncome: p1("Line4a_ReadOrder[0].f1_6[0]"),
  line4bQualifiedDividends: p1("f1_7[0]"),
  line4cNonQualifiedInvestmentIncome: p1("f1_8[0]"),
  line4dNetGainFromDisposition: p1("f1_9[0]"),
} as const;

export function form4952FieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? FORM_4952_FIELDS_2026 : FORM_4952_FIELDS;
}

export function form4952Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form4952;
  return (form?.totalInvestmentInterestCents ?? 0) > 0 || (form?.electedQualifiedDividendsAndLtcgCents ?? 0) > 0;
}

export function mapForm4952Fields(_input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form4952;
  if (!form || !form4952Triggered(_input, result)) return out.done();

  const F = form4952FieldsForYear(federal.taxYear);
  const { investmentCombinedCents, investmentNetLongTermCents } = investmentCapitalGains({
    ...federal,
    ...federal.scheduleD,
    scheduleD: federal.scheduleD,
  });
  const line4aCents = sumSafeCents([federal.taxableInterestCents, federal.ordinaryDividendsCents, form.portfolioRoyaltiesGrossCents ?? 0]);
  const line4bCents = federal.qualifiedDividendsCents;
  const line4cCents = sumSafeCents([line4aCents, -line4bCents]);
  const line4dCents = positive(investmentCombinedCents);
  const line4eCents =
    investmentNetLongTermCents > 0 && investmentCombinedCents > 0 ? Math.min(investmentNetLongTermCents, investmentCombinedCents) : 0;
  const line4fCents = positive(sumSafeCents([line4dCents, -line4eCents]));
  const line4gCents = form.electedQualifiedDividendsAndLtcgCents;
  const line4hCents = sumSafeCents([line4cCents, line4fCents, line4gCents]);

  out.nonZero(F.line1InvestmentInterestPaid, form.currentYearExpenseCents);
  out.nonZero(F.line2PriorYearDisallowed, form.priorYearCarryforwardCents);
  out.amount(F.line3TotalInvestmentInterest, form.totalInvestmentInterestCents);
  out.nonZero(F.line4aGrossInvestmentIncome, line4aCents);
  out.nonZero(F.line4bQualifiedDividends, line4bCents);
  out.amount(F.line4cNonQualifiedInvestmentIncome, line4cCents);
  out.nonZero(F.line4dNetGainFromDisposition, line4dCents);
  out.nonZero(F.line4eNetCapitalGainFromDisposition, line4eCents);
  out.nonZero(F.line4fNonPreferentialCapGain, line4fCents);
  out.nonZero(F.line4gElectedQualifiedDivAndLtcg, line4gCents);
  out.amount(F.line4hInvestmentIncome, line4hCents);
  out.nonZero(F.line5InvestmentExpenses, form.investmentExpensesCents);
  out.amount(F.line6NetInvestmentIncome, form.netInvestmentIncomeCents);
  out.amount(F.line7DisallowedCarryforward, form.carryforwardOutCents);
  out.amount(F.line8InvestmentInterestDeduction, form.deductibleCents);

  const expectedLine6 = positive(sumSafeCents([line4hCents, -form.investmentExpensesCents]));
  const expectedLine8 = Math.min(form.totalInvestmentInterestCents, form.netInvestmentIncomeCents);
  if (expectedLine6 !== form.netInvestmentIncomeCents || expectedLine8 !== form.deductibleCents) {
    out.diverge(
      divergence("FORM_4952_MISMATCH", "Form 4952", "line 8 does not match the investment interest expense deduction on Schedule A."),
    );
  }
  return out.done();
}
