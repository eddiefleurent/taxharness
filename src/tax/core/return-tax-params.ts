import type { FederalStatusTable, FederalYearTable } from "./params-years.js";
import type { FilingStatus } from "./schemas-primitives.js";
import type { TaxYear } from "./tax-year.js";

export interface DependentCreditsParams {
  childCreditCents: number;
  otherDependentCreditCents: number;
  maxRefundablePerChildCents: number;
  phaseoutStepCents: number;
  phaseoutReductionCents: number;
  earnedIncomeFloorCents: number;
  earnedIncomeRate: number;
  payrollAlternativeMinimumChildren: number;
  filerWorkSsnRequired: boolean;
}

export interface FilingStatusStatutoryParams {
  capitalLossDeductionLimitCents: number;
  niitThresholdCents: number;
  additionalMedicareThresholdCents: number;
  directForeignTaxCreditCapCents: number;
  dependentCreditsPhaseoutThresholdCents: number;
  form2210HighIncomeAgiThresholdCents: number;
  mortgageDebtLimitCents: number;
  mortgageGrandfatheredDebtLimitCents: number;
  homeSaleExclusionMaxCents: number;
  homeSaleExclusionSingleCapCents: number;
  homeSaleExclusionJointCapCents: number;
  homeSaleExclusionSurvivingSpouseEligible: boolean;
  form8396HighRateCapCents: number;
  spouseItemizingForcesItemized?: true;
  spouseClaimableLimitsStandard?: true;
  amtSeparateReturnAdjustment?: true;
  passiveRentalAllowance: { maximumCents: number; zeroAtMagiCents: number; requiresLivingApart: boolean };
  scheduleR: { initialCents: number; bothInitialCents: number; agiLimitCents: number; requiresLivingApart: boolean };
}

export type FilingStatusParams = FederalStatusTable & FilingStatusStatutoryParams;

export interface FederalYearConstants extends Omit<FederalYearTable, "byStatus"> {
  dependentStandardDeduction: { minimumCents: number; earnedAddonCents: number };
  dependentCredits: DependentCreditsParams;
  niitRate: number;
  employeeOasdiRate: number;
  employeeMedicareRate: number;
  additionalMedicareRate: number;
  additionalMedicareWithholdingThresholdCents: number;
}

export interface YearTaxParams {
  taxYear: TaxYear;
  federal: FederalYearConstants & { byStatus: Record<FilingStatus, FilingStatusParams> };
}

export interface ReturnTaxParams {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  includesSpouseWages: boolean;
  allowsSpouseHsaCoverage: boolean;
  isQualifyingSurvivingSpouse: boolean;
  federal: Omit<FederalYearConstants, "excessBusinessLossThresholdCentsByStatus"> &
    FilingStatusParams & { excessBusinessLossThresholdCents: number };
}
