import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { individualBreakAmounts, scheduleOneAdditionalIncomeCents, taxParamsFor } from "../../tax/index.js";
import { lineRound } from "../field-format.js";
import { form4797Triggered } from "./f4797-fields.js";
import { type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: string) => `topmostSubform[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `topmostSubform[0].Page2[0].f2_${n}[0]`;

export const SCHEDULE_1_FIELDS = {
  line1TaxableStateTaxRefunds: p1("04"),
  line3BusinessIncome: p1("07"),
  line4OtherGainsLosses: p1("08"),
  line5RentalIncome: p1("09"),
  line6FarmIncome: p1("10"),
  line7Unemployment: p1("12"),
  line8aNetOperatingLoss: "topmostSubform[0].Page1[0].Line8a_ReadOrder[0].f1_13[0]",
  line8bGambling: p1("14"),
  line8dForeignEarnedIncomeExclusion: p1("16"),
  line8fForm8889: p1("18"),
  line8gAlaskaDividends: p1("19"),
  line8pExcessBusinessLoss: p1("28"),
  line8zDescription: "topmostSubform[0].Page1[0].Line8z_ReadOrder[0].f1_35[0]",
  line8zOtherIncome: p1("36"),
  line9TotalOtherIncome: p1("37"),
  line10AdditionalIncome: p1("38"),
  line11EducatorExpenses: p2("01"),
  line12Form2106: p2("02"),
  line13HsaDeduction: p2("03"),
  line14MovingExpenses: p2("04"),
  line15HalfSeTax: p2("05"),
  line16SeRetirement: p2("06"),
  line17SeHealthInsurance: p2("07"),
  line18EarlyWithdrawalPenalty: p2("08"),
  line20IraDeduction: p2("12"),
  line21StudentLoanInterest: p2("13"),
  line24aJuryDutyPay: "topmostSubform[0].Page2[0].Line24a_ReadOrder[0].f2_16[0]",
  line24fSection501c18d: p2("21"),
  line24hDiscriminationLegalFees: p2("23"),
  line24iWhistleblowerLegalFees: p2("24"),
  line24jForeignHousingDeduction: p2("25"),
  line24zDescription: "topmostSubform[0].Page2[0].Line24z_ReadOrder[0].f2_27[0]",
  line24zOtherAdjustments: p2("28"),
  line25TotalOtherAdjustments: p2("29"),
  line26Adjustments: p2("30"),
} as const;

interface ScheduleOneAmounts {
  farmIncomeCents: number;
  line10AdditionalIncomeCents: number;
  earlyWithdrawalPenaltyCents: number;
  educatorExpensesCents: number;
  form2106Cents: number;
  form3903Cents: number;
  seRetirementCents: number;
  seHealthInsuranceCents: number;
  iraDeductionCents: number;
  studentLoanInterestCents: number;
  section501c18dCents: number;
  legalFees24hCents: number;
  legalFees24iCents: number;
  foreignHousingDeductionCents: number;
  otherAdjustmentsCents: number;
  line26AdjustmentsCents: number;
}

function scheduleOneAmounts(input: TaxReturnInput, result: TaxCalculationResult): ScheduleOneAmounts {
  const { federal } = result;
  const mode = federal.roundingMode;
  const breaks = individualBreakAmounts(federal.individualBreaks);
  const farmIncomeCents = federal.scheduleF?.line34NetFarmProfitCents ?? 0;
  return {
    farmIncomeCents,
    line10AdditionalIncomeCents: scheduleOneAdditionalIncomeCents(federal),
    earlyWithdrawalPenaltyCents: lineRound(
      sumSafeCents(
        (taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
          ? input.form1099Ints
          : input.form1099Ints.filter((f) => f.owner !== "spouse")
        ).map((form) => form.box2EarlyWithdrawalPenaltyCents ?? 0),
      ),
      mode,
    ),
    educatorExpensesCents: breaks.educatorExpenseDeductionCents,
    form2106Cents: federal.form2106?.schedule1Line12Cents ?? 0,
    form3903Cents: federal.form3903?.schedule1Line14Cents ?? 0,
    seRetirementCents: breaks.seRetirementDeductionCents,
    seHealthInsuranceCents: breaks.seHealthInsuranceDeductionCents,
    iraDeductionCents: breaks.iraDeductionCents,
    studentLoanInterestCents: breaks.studentLoanInterestDeductionCents,
    section501c18dCents: federal.section501c18dCents,
    legalFees24hCents: federal.legalFeeAdjustments?.schedule1Line24hCents ?? 0,
    legalFees24iCents: federal.legalFeeAdjustments?.schedule1Line24iCents ?? 0,
    foreignHousingDeductionCents: federal.form2555?.housingDeductionCents ?? 0,
    otherAdjustmentsCents: lineRound(input.adjustmentsToIncomeCents, mode),
    line26AdjustmentsCents: federal.adjustmentsCents,
  };
}

export function scheduleOneTriggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  const amounts = scheduleOneAmounts(input, result);
  return (
    federal.scheduleCNetProfitCents !== 0 ||
    federal.form4797OrdinaryLossCents !== 0 ||
    federal.scheduleEOrdinaryIncomeCents !== 0 ||
    amounts.farmIncomeCents !== 0 ||
    federal.otherIncomeCents !== 0 ||
    amounts.line10AdditionalIncomeCents !== 0 ||
    amounts.line26AdjustmentsCents !== 0
  );
}

export type Schedule1FieldMap = Record<keyof typeof SCHEDULE_1_FIELDS, string>;

export function mapSchedule1WithFields(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  fields: Schedule1FieldMap,
): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const amounts = scheduleOneAmounts(input, result);
  const F = fields;

  const taxableStateTaxRefundCents = federal.taxableStateTaxRefundCents ?? 0;
  out.nonZero(F.line1TaxableStateTaxRefunds, taxableStateTaxRefundCents);
  out.nonZero(F.line3BusinessIncome, federal.scheduleCNetProfitCents);
  out.nonZero(F.line4OtherGainsLosses, federal.form4797OrdinaryLossCents);
  out.nonZero(F.line5RentalIncome, federal.scheduleEOrdinaryIncomeCents);
  out.nonZero(F.line6FarmIncome, amounts.farmIncomeCents);
  const hsaDistTaxableCents = federal.hsa
    ? sumSafeCents([
        federal.hsa.primary.taxableDistributionCents,
        federal.hsa.spouse?.taxableDistributionCents ?? 0,
        federal.hsa.part3TotalIncomeCents,
      ])
    : 0;
  const nolLine8aCents = federal.nolCarryforward?.schedule1Line8aCents ?? 0;
  out.nonZero(F.line8aNetOperatingLoss, Math.abs(nolLine8aCents));
  const excessBusinessLossLine8pCents = federal.form461?.schedule1Line8pCents ?? federal.excessBusinessLoss?.schedule1Line8pCents ?? 0;
  out.nonZero(F.line8pExcessBusinessLoss, excessBusinessLossLine8pCents);
  const gambling = federal.gamblingWinningsCents ?? 0;
  out.nonZero(F.line8bGambling, gambling);
  const unemployment = federal.unemploymentCompensationCents ?? 0;
  out.nonZero(F.line7Unemployment, unemployment);
  const alaska = federal.alaskaPermanentFundDividendsCents ?? 0;
  out.nonZero(F.line8gAlaskaDividends, alaska);
  const foreignExclusionCents = -(federal.form2555?.netExclusionCents ?? 0);
  out.nonZero(F.line8dForeignEarnedIncomeExclusion, foreignExclusionCents);
  const genericOtherIncomeCents = sumSafeCents([
    federal.otherIncomeCents,
    -foreignExclusionCents,
    -nolLine8aCents,
    -excessBusinessLossLine8pCents,
    -hsaDistTaxableCents,
    -alaska,
    -gambling,
    -unemployment,
    -taxableStateTaxRefundCents,
  ]);
  out.nonZero(F.line8fForm8889, hsaDistTaxableCents);
  if (genericOtherIncomeCents !== 0) {
    const hsaOtherCents = sumSafeCents([federal.hsa?.taxableIncomeCents ?? 0, -hsaDistTaxableCents]);
    const has1099Q = (federal.form1099Q?.totalTaxableEarningsCents ?? 0) > 0;
    const has982Taxable = (federal.form982?.taxableCanceledDebtCents ?? 0) > 0;
    const hasStatExclusion = (federal.statutoryExclusions?.schedule1ExclusionAdjustmentCents ?? 0) !== 0;
    const description =
      hasStatExclusion && federal.statutoryExclusions?.schedule1ExclusionAdjustmentCents === genericOtherIncomeCents
        ? "Statutory tax-free receipt exclusion"
        : has982Taxable && federal.form982?.taxableCanceledDebtCents === genericOtherIncomeCents
          ? "Form 1099-C / Form 982 canceled debt"
          : hsaOtherCents === genericOtherIncomeCents && !has1099Q
            ? "Form 8889 excess HSA / earnings"
            : has1099Q && hsaOtherCents !== 0
              ? "Form 1099-Q and Form 1099-MISC other income"
              : has1099Q
                ? "Form 1099-Q"
                : hsaOtherCents !== 0
                  ? "Form 1099-MISC and Form 8889 other income"
                  : "Form 1099-MISC other income";
    out.note(F.line8zDescription, description);
    out.amount(F.line8zOtherIncome, genericOtherIncomeCents);
  }
  const line9OtherIncomeCents = sumSafeCents([federal.otherIncomeCents, -unemployment, -taxableStateTaxRefundCents]);
  if (line9OtherIncomeCents !== 0) {
    out.amount(F.line9TotalOtherIncome, line9OtherIncomeCents);
  }
  out.amount(F.line10AdditionalIncome, amounts.line10AdditionalIncomeCents);

  out.nonZero(F.line11EducatorExpenses, amounts.educatorExpensesCents);
  out.nonZero(F.line12Form2106, amounts.form2106Cents);
  out.nonZero(F.line13HsaDeduction, federal.hsa?.deductionCents ?? 0);
  out.nonZero(F.line14MovingExpenses, amounts.form3903Cents);
  out.nonZero(F.line15HalfSeTax, federal.deductibleHalfSeTaxCents);
  out.nonZero(F.line16SeRetirement, amounts.seRetirementCents);
  out.nonZero(F.line17SeHealthInsurance, amounts.seHealthInsuranceCents);
  out.nonZero(F.line18EarlyWithdrawalPenalty, amounts.earlyWithdrawalPenaltyCents);
  out.nonZero(F.line20IraDeduction, amounts.iraDeductionCents);
  out.nonZero(F.line21StudentLoanInterest, amounts.studentLoanInterestCents);
  out.nonZero(F.line24fSection501c18d, amounts.section501c18dCents);
  out.nonZero(F.line24hDiscriminationLegalFees, amounts.legalFees24hCents);
  out.nonZero(F.line24iWhistleblowerLegalFees, amounts.legalFees24iCents);
  if (amounts.otherAdjustmentsCents !== 0) {
    out.note(F.line24zDescription, "Other adjustments to income");
    out.amount(F.line24zOtherAdjustments, amounts.otherAdjustmentsCents);
  }
  out.nonZero(F.line24jForeignHousingDeduction, amounts.foreignHousingDeductionCents);
  const line25Cents = sumSafeCents([
    amounts.section501c18dCents,
    amounts.legalFees24hCents,
    amounts.legalFees24iCents,
    amounts.foreignHousingDeductionCents,
    amounts.otherAdjustmentsCents,
  ]);
  if (line25Cents !== 0) {
    out.amount(F.line25TotalOtherAdjustments, line25Cents);
  }
  out.amount(F.line26Adjustments, amounts.line26AdjustmentsCents);

  const partTwoCents = sumSafeCents([
    amounts.educatorExpensesCents,
    amounts.form2106Cents,
    amounts.form3903Cents,
    amounts.seRetirementCents,
    amounts.seHealthInsuranceCents,
    amounts.iraDeductionCents,
    amounts.studentLoanInterestCents,
    federal.hsa?.deductionCents ?? 0,
    federal.deductibleHalfSeTaxCents,
    amounts.earlyWithdrawalPenaltyCents,
    line25Cents,
  ]);
  if (partTwoCents !== amounts.line26AdjustmentsCents) {
    out.diverge({
      code: "SCHEDULE_1_ADJUSTMENTS_MISMATCH",
      message:
        "Schedule 1 was not attached: its Part II lines do not add up to Form 1040, line 10. Review and complete Schedule 1 before filing.",
    });
  }
  if (federal.form4797OrdinaryLossCents !== 0 && !form4797Triggered(input, result)) {
    out.step({
      code: "FORM_4797_REQUIRED",
      message: "Complete and attach Form 4797 for the net section 1231 loss already included on Schedule 1, line 4.",
    });
  }
  if (federal.form2555) {
    out.step({
      code: "FORM_2555_REQUIRED",
      message: "Complete and attach Form 2555 for each person claiming the foreign earned income or housing exclusion or deduction.",
    });
  }
  if (amounts.otherAdjustmentsCents !== 0) {
    out.step({
      code: "SCHEDULE_1_OTHER_ADJUSTMENTS",
      message:
        "Schedule 1, line 24z: replace the generic description with the specific adjustment type, or move the amount to its dedicated line (for example, line 20 or 21).",
    });
  }
  return out.done();
}

export function mapSchedule1Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSchedule1WithFields(input, result, SCHEDULE_1_FIELDS);
}
