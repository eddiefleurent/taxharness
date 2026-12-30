import type { EducatorExpenseResult, StudentLoanInterestResult } from "./core/individual-adjustments.js";
import type { Form5695Result } from "./form-5695.js";
import type { Form8396Result } from "./form-8396.js";
import type { Form8829Result } from "./form-8829.js";
import type { AcceleratedDeathBenefitsResult } from "./health-exclusions.js";
import type { HomeSaleExclusionResult } from "./home-sale-exclusion.js";
import type { AdoptionCreditResult, SaversCreditResult } from "./individual-credits.js";
import type { IraDeductionResult } from "./ira-deduction.js";
import type { QcdResult } from "./qcd.js";
import type { SeHealthInsuranceResult, SeRetirementResult } from "./se-benefits.js";

export interface IndividualBreaksResult {
  educatorExpenses?: EducatorExpenseResult;
  iraDeduction?: IraDeductionResult;
  qcd?: QcdResult;
  studentLoanInterest?: StudentLoanInterestResult;
  saversCredit?: SaversCreditResult;
  adoptionCredit?: AdoptionCreditResult;
  form8829?: Form8829Result;
  seRetirement?: SeRetirementResult;
  seHealthInsurance?: SeHealthInsuranceResult;
  acceleratedDeathBenefits?: AcceleratedDeathBenefitsResult;
  homeSale?: HomeSaleExclusionResult;
  form5695?: Form5695Result;
  form8396?: Form8396Result;
}

interface IndividualBreakAmounts {
  educatorExpenseDeductionCents: number;
  iraDeductionCents: number;
  qcdExcludedCents: number;
  studentLoanInterestDeductionCents: number;
  saversCreditCents: number;
  adoptionNonrefundableCreditCents: number;
  adoptionRefundableCreditCents: number;
  homeOfficeDeductionCents: number;
  seRetirementDeductionCents: number;
  seHealthInsuranceDeductionCents: number;
  form5695PartICreditCents: number;
  form5695PartIICreditCents: number;
  mortgageInterestCreditCents: number;
}

export function summarizeIndividualBreaks(parts: IndividualBreaksResult): IndividualBreaksResult | undefined {
  const picked: IndividualBreaksResult = {
    educatorExpenses: parts.educatorExpenses,
    iraDeduction: parts.iraDeduction,
    qcd: parts.qcd,
    studentLoanInterest: parts.studentLoanInterest,
    saversCredit: parts.saversCredit,
    adoptionCredit: parts.adoptionCredit,
    form8829: parts.form8829,
    seRetirement: parts.seRetirement,
    seHealthInsurance: parts.seHealthInsurance,
    acceleratedDeathBenefits: parts.acceleratedDeathBenefits,
    homeSale: parts.homeSale,
    form5695: parts.form5695,
    form8396: parts.form8396,
  };
  const present = Object.entries(picked).filter(([, value]) => value !== undefined);
  return present.length === 0 ? undefined : Object.fromEntries(present);
}

export function individualBreakAmounts(breaks: IndividualBreaksResult | undefined): IndividualBreakAmounts {
  return {
    educatorExpenseDeductionCents: breaks?.educatorExpenses?.deductionCents ?? 0,
    iraDeductionCents: breaks?.iraDeduction?.deductionCents ?? 0,
    qcdExcludedCents: breaks?.qcd?.excludedQcdCents ?? 0,
    studentLoanInterestDeductionCents: breaks?.studentLoanInterest?.deductionCents ?? 0,
    saversCreditCents: breaks?.saversCredit?.creditCents ?? 0,
    adoptionNonrefundableCreditCents: breaks?.adoptionCredit?.nonrefundableCreditCents ?? 0,
    adoptionRefundableCreditCents: breaks?.adoptionCredit?.refundableCreditCents ?? 0,
    homeOfficeDeductionCents: breaks?.form8829?.deductionCents ?? 0,
    seRetirementDeductionCents: breaks?.seRetirement?.deductionCents ?? 0,
    seHealthInsuranceDeductionCents: breaks?.seHealthInsurance?.deductionCents ?? 0,
    form5695PartICreditCents: breaks?.form5695?.partICreditCents ?? 0,
    form5695PartIICreditCents: breaks?.form5695?.partIICreditCents ?? 0,
    mortgageInterestCreditCents: breaks?.form8396?.creditCents ?? 0,
  };
}
