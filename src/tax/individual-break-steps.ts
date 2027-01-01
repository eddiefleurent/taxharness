import type { AttachedIrsForms } from "./attached-irs-forms.js";
import { form1040LineLabels, scheduleOneAVehicleSteps } from "./core/index.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import { scheduleOneADeductionsCents } from "./obbb-deductions.js";
import type { TaxCalculationResult } from "./results.js";
import { form7206DeductionCents } from "./se-benefits.js";

interface IndividualBreakStep {
  code: string;
  message: string;
}

export function publicSafetyOfficerSteps(federal: TaxCalculationResult["federal"]): IndividualBreakStep[] {
  if ((federal.publicSafety402l?.totalExcludedCents ?? 0) <= 0) return [];
  const mark = federal.taxYear >= 2025 ? "check the PSO box on line 5c" : 'write "PSO" next to line 5b';
  return [
    {
      code: "FORM_1040_LINE_5_PSO",
      message: `Form 1040: ${mark} to show that retired public safety officer insurance premiums were already taken off line 5b.`,
    },
  ];
}

export function scheduleOneAAttachmentSteps(federal: TaxCalculationResult["federal"], attached: AttachedIrsForms): IndividualBreakStep[] {
  if (scheduleOneADeductionsCents(federal) <= 0 || attached.has("f1040s1a")) return [];
  return [
    {
      code: "SCHEDULE_1A_LINE_13B",
      message: `Complete and attach Schedule 1-A for the additional deductions already included on Form 1040, line ${form1040LineLabels(federal.taxYear).scheduleOneA}.`,
    },
  ];
}

export function individualBreakSteps(
  federal: TaxCalculationResult["federal"],
  attached: AttachedIrsForms,
  vehicleVin?: string,
): IndividualBreakStep[] {
  const amounts = individualBreakAmounts(federal.individualBreaks);
  const steps: IndividualBreakStep[] = [];
  if (amounts.educatorExpenseDeductionCents > 0 && !attached.has("f1040s1")) {
    steps.push({
      code: "SCHEDULE_1_LINE_11",
      message: "Report the educator expense deduction on Schedule 1, line 11, and keep receipts for the classroom expenses.",
    });
  }
  if (amounts.iraDeductionCents > 0 && !attached.has("f1040s1")) {
    steps.push({ code: "SCHEDULE_1_LINE_20", message: "Report the deductible traditional IRA contribution on Schedule 1, line 20." });
  }
  if (amounts.qcdExcludedCents > 0) {
    steps.push({
      code: "FORM_1040_LINE_4B_QCD",
      message:
        "Report the gross IRA distribution on Form 1040, line 4a, the reduced taxable amount on line 4b, and check box 2 on line 4c (QCD) for 2025+ returns.",
    });
  }
  if (amounts.studentLoanInterestDeductionCents > 0 && !attached.has("f1040s1")) {
    steps.push({
      code: "SCHEDULE_1_LINE_21",
      message: "Complete the Student Loan Interest Deduction Worksheet and report the deduction on Schedule 1, line 21.",
    });
  }
  if (
    (amounts.adoptionNonrefundableCreditCents > 0 || (federal.individualBreaks?.adoptionCredit?.carryforwardOutCents ?? 0) > 0) &&
    !attached.has("f8839")
  ) {
    steps.push({
      code: "FORM_8839_ADOPTION_CREDIT",
      message:
        "Complete and attach Form 8839 for the nonrefundable adoption credit on Schedule 3, line 6c, and keep the carryforward worksheet.",
    });
  }
  if (amounts.adoptionRefundableCreditCents > 0 && !attached.has("f8839")) {
    steps.push({
      code: "FORM_8839_REFUNDABLE_ADOPTION_CREDIT",
      message: "Complete and attach Form 8839 and Schedule 3-A for the refundable adoption credit already included on Form 1040, line 30.",
    });
  }
  const form8829 = federal.individualBreaks?.form8829;
  if (form8829?.method === "regular") {
    if ((form8829.deductionCents > 0 || (form8829.totalCarryoverOutCents ?? 0) > 0) && !attached.has("f8829")) {
      steps.push({
        code: "FORM_8829_HOME_OFFICE",
        message: "Complete and attach Form 8829 for the regular home office deduction on Schedule C, line 30.",
      });
    }
  } else if (amounts.homeOfficeDeductionCents > 0) {
    steps.push({
      code: "SCHEDULE_C_LINE_30_HOME_OFFICE",
      message: "Report the simplified home office deduction on Schedule C, line 30, using the Rev. Proc. 2013-13 worksheet.",
    });
  }
  if (amounts.seRetirementDeductionCents > 0 && !attached.has("f1040s1")) {
    steps.push({
      code: "SCHEDULE_1_LINE_16_SE_RETIREMENT",
      message: "Report the SEP-IRA or Solo 401(k) deduction on Schedule 1, line 16, and retain contribution worksheets.",
    });
  }
  if (form7206DeductionCents(federal.individualBreaks?.seHealthInsurance) > 0 && !attached.has("f7206")) {
    steps.push({
      code: "FORM_7206_SE_HEALTH_INSURANCE",
      message: "Complete Form 7206 and report the self-employed health insurance deduction on Schedule 1, line 17.",
    });
  }
  if (
    (amounts.form5695PartICreditCents > 0 ||
      amounts.form5695PartIICreditCents > 0 ||
      (federal.individualBreaks?.form5695?.carryforwardToNextYearCents ?? 0) > 0) &&
    !attached.has("f5695")
  ) {
    steps.push({
      code: "FORM_5695_ENERGY_CREDITS",
      message:
        "Complete and attach Form 5695 for residential energy credits on Schedule 3, lines 5a and 5b, and retain any Part I carryforward records.",
    });
  }
  if (
    (amounts.mortgageInterestCreditCents > 0 || (federal.individualBreaks?.form8396?.carryforwardOutCents ?? 0) > 0) &&
    !attached.has("f8396")
  ) {
    steps.push({
      code: "FORM_8396_MORTGAGE_INTEREST_CREDIT",
      message:
        "Complete and attach Form 8396 for the mortgage interest credit on Schedule 3, line 6g, and retain carryforward records for up to 3 years.",
    });
  }
  if ((federal.obbbDeductions?.autoLoanInterestDeductionCents ?? 0) > 0 && attached.has("f1040s1a")) {
    steps.push(...scheduleOneAVehicleSteps(federal.taxYear, vehicleVin));
  }
  return steps;
}
