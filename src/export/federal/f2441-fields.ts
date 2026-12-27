import { form2441ExclusionLimitCents } from "../../tax/core/form-2441.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  divergence,
  minus,
  positive,
  returnParams,
  type SupportingFieldWriter,
  type SupportingFormFields,
  supportingFieldWriter,
} from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const p2 = (n: number) => `topmostSubform[0].Page2[0].f2_${n}[0]`;

export const FORM_2441_FIELDS = {
  mfsException: "topmostSubform[0].Page1[0].c1_1[0]",
  studentOrDisabled: "topmostSubform[0].Page1[0].c1_2[0]",
  line3QualifiedExpenses: p1(27),
  line4EarnedIncome: p1(28),
  line5SpouseEarnedIncome: p1(29),
  line6Smallest: p1(30),
  line7Agi: p1(31),
  line8Decimal: p1(32),
  line9aCredit: p1(33),
  line9cCredit: p1(35),
  line10TaxLimit: p1(36),
  line11Credit: p1(37),
  line12Benefits: p2(1),
  line15Benefits: p2(4),
  line16Expenses: "topmostSubform[0].Page2[0].Line16_ReadOrder[0].f2_5[0]",
  line17: p2(6),
  line18EarnedIncome: p2(7),
  line19SpouseEarnedIncome: p2(8),
  line20: p2(9),
  line21ExclusionLimit: p2(10),
  line22No: "topmostSubform[0].Page2[0].c2_1[0]",
  line23: p2(12),
  line25Excluded: p2(14),
  line26Taxable: p2(15),
  line27DollarLimit: p2(16),
  line28: p2(17),
  line29: p2(18),
  line30: p2(19),
  line31: p2(20),
} as const;

export type Form2441FieldMap = Record<keyof typeof FORM_2441_FIELDS, string>;

export function form2441Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const form = result.federal.form2441;
  return !!form && (form.creditCents > 0 || form.employerDependentCareBenefitsCents > 0);
}

function fillPartThree(
  out: SupportingFieldWriter,
  form: NonNullable<TaxCalculationResult["federal"]["form2441"]>,
  exclusionLimitCents: number,
  spouseEarnedCents: number,
  fields: Form2441FieldMap,
): number {
  const F = fields;
  const line17 = Math.min(form.employerDependentCareBenefitsCents, form.qualifyingExpensesCents);
  const line20 = Math.min(line17, form.primaryEarnedIncomeCents, spouseEarnedCents);
  const line25 = Math.min(line20, exclusionLimitCents);
  const line26 = positive(minus(form.employerDependentCareBenefitsCents, line25));
  const line29 = positive(minus(form.dollarLimitCents, line25));
  const line30 = positive(minus(form.qualifyingExpensesCents, line25));
  const line31 = Math.min(line29, line30);
  out.amount(F.line12Benefits, form.employerDependentCareBenefitsCents);
  out.amount(F.line15Benefits, form.employerDependentCareBenefitsCents);
  out.amount(F.line16Expenses, form.qualifyingExpensesCents);
  out.amount(F.line17, line17);
  out.amount(F.line18EarnedIncome, form.primaryEarnedIncomeCents);
  out.amount(F.line19SpouseEarnedIncome, spouseEarnedCents);
  out.amount(F.line20, line20);
  out.amount(F.line21ExclusionLimit, exclusionLimitCents);
  out.check(F.line22No);
  out.amount(F.line23, form.employerDependentCareBenefitsCents);
  out.amount(F.line25Excluded, line25);
  out.amount(F.line26Taxable, line26);
  out.amount(F.line27DollarLimit, form.dollarLimitCents);
  out.amount(F.line28, line25);
  out.amount(F.line29, line29);
  if (line29 > 0) {
    out.amount(F.line30, line30);
    out.amount(F.line31, line31);
  }
  if (line25 !== form.excludedEmployerBenefitsCents || line26 !== form.taxableEmployerBenefitsCents) {
    out.diverge(
      divergence("FORM_2441_BENEFITS_MISMATCH", "Form 2441", "the Part III excluded benefits differ from the amount used for the credit."),
    );
  }
  return line29 > 0 ? line31 : 0;
}

export function mapForm2441WithFields(input: TaxReturnInput, result: TaxCalculationResult, fields: Form2441FieldMap): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const form = federal.form2441;
  const F = fields;
  if (!form) return out.done();
  const params = returnParams(input);
  const exclLimitCents = form2441ExclusionLimitCents(params, input.dependentCareMfsException);
  const spouseEarnedCents = params.includesSpouseWages ? form.spouseEarnedIncomeCents : form.primaryEarnedIncomeCents;
  if (input.filingStatus === "mfs" && input.dependentCareMfsException) out.check(F.mfsException);
  if (
    params.includesSpouseWages &&
    (input.dependentCarePrimaryStudentOrDisabledMonths > 0 || input.dependentCareSpouseStudentOrDisabledMonths > 0)
  ) {
    out.check(F.studentOrDisabled);
  }
  const line3 =
    form.employerDependentCareBenefitsCents > 0
      ? fillPartThree(out, form, exclLimitCents, spouseEarnedCents, F)
      : Math.min(form.qualifyingExpensesCents, form.dollarLimitCents);
  const stopAfterLine29 = form.employerDependentCareBenefitsCents > 0 && line3 === 0 && form.creditCents === 0;
  if (!stopAfterLine29) {
    const line6 = form.mfsIneligible ? 0 : Math.min(line3, form.primaryEarnedIncomeCents, spouseEarnedCents);
    const line10 = positive(
      sumSafeCents([federal.incomeTaxCents, federal.amtCents, federal.excessAptcRepaymentCents, -federal.foreignTaxCreditCents]),
    );
    const line11 = Math.min(form.tentativeCreditCents, line10);
    out.amount(F.line3QualifiedExpenses, line3);
    out.amount(F.line4EarnedIncome, form.primaryEarnedIncomeCents);
    out.amount(F.line5SpouseEarnedIncome, spouseEarnedCents);
    out.amount(F.line6Smallest, line6);
    out.amount(F.line7Agi, federal.agiCents);
    out.note(F.line8Decimal, String(form.applicableRatePercent).padStart(2, "0"));
    out.amount(F.line9aCredit, form.tentativeCreditCents);
    out.amount(F.line9cCredit, form.tentativeCreditCents);
    out.amount(F.line10TaxLimit, line10);
    out.amount(F.line11Credit, form.creditCents);
    if (line6 !== form.eligibleExpensesCents) {
      out.diverge(divergence("FORM_2441_EXPENSE_MISMATCH", "Form 2441", "line 6 differs from the expenses used for the credit."));
    }
    if (line11 !== form.creditCents) {
      out.diverge(
        divergence(
          "FORM_2441_CREDIT_LIMIT_MISMATCH",
          "Form 2441",
          "the line 10 credit limit differs from the limit used for Schedule 3, line 2.",
        ),
      );
    }
  }
  out.step({
    code: "FORM_2441_PROVIDER_DETAILS",
    message:
      "Form 2441, lines 1 and 2: enter each care provider and qualifying person with their identifying numbers and the expenses paid for each person.",
  });
  return out.done();
}

export function mapForm2441Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm2441WithFields(input, result, FORM_2441_FIELDS);
}
