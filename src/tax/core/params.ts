import { d, FEDERAL_YEAR_TABLES } from "./params-years.js";
import type { DependentCreditsParams, FilingStatusStatutoryParams, ReturnTaxParams, YearTaxParams } from "./return-tax-params.js";
import type { Form1099Misc, TaxReturnInput } from "./schemas.js";
import type { FilingStatus } from "./schemas-primitives.js";
import type { TaxYear } from "./tax-year.js";

export {
  BUSINESS_INVESTOR_PARAMS,
  type BusinessInvestorYearParams,
  businessInvestorParamsFor,
  type Form982PrincipalResidenceParams,
  type MealsRateParams,
  type MileageRateParams,
  type PmiPhaseoutParams,
} from "./business-investor-params.js";
export type { Form5329YearParams } from "./params-year-shape.js";
export {
  FEDERAL_YEAR_TABLES,
  type FederalStatusTable,
  type Form2441PhaseDownStage,
  type Form2441StatusParams,
  type ObbbDeductionsStatusParams,
  type ObbbSeniorParams,
  type ObbbStepPhaseoutCap,
  type TaxBracket,
} from "./params-years.js";
export type {
  DependentCreditsParams,
  FederalYearConstants,
  FilingStatusParams,
  FilingStatusStatutoryParams,
  ReturnTaxParams,
  YearTaxParams,
} from "./return-tax-params.js";

const GENERAL_PASSIVE_RENTAL_ALLOWANCE = { maximumCents: d(25_000), zeroAtMagiCents: d(150_000), requiresLivingApart: false };

export const STATUTORY_PARAMS_BY_STATUS: Record<FilingStatus, FilingStatusStatutoryParams> = {
  mfj: {
    spouseClaimableLimitsStandard: true,
    capitalLossDeductionLimitCents: d(3_000),
    niitThresholdCents: d(250_000),
    additionalMedicareThresholdCents: d(250_000),
    directForeignTaxCreditCapCents: d(600),
    dependentCreditsPhaseoutThresholdCents: d(400_000),
    form2210HighIncomeAgiThresholdCents: d(150_000),
    mortgageDebtLimitCents: d(750_000),
    mortgageGrandfatheredDebtLimitCents: d(1_000_000),
    homeSaleExclusionMaxCents: d(500_000),
    homeSaleExclusionSingleCapCents: d(250_000),
    homeSaleExclusionJointCapCents: d(500_000),
    homeSaleExclusionSurvivingSpouseEligible: true,
    form8396HighRateCapCents: d(2_000),
    passiveRentalAllowance: GENERAL_PASSIVE_RENTAL_ALLOWANCE,
    scheduleR: { initialCents: d(5000), bothInitialCents: d(7500), agiLimitCents: d(10000), requiresLivingApart: false },
  },
  single: {
    capitalLossDeductionLimitCents: d(3_000),
    niitThresholdCents: d(200_000),
    additionalMedicareThresholdCents: d(200_000),
    directForeignTaxCreditCapCents: d(300),
    dependentCreditsPhaseoutThresholdCents: d(200_000),
    form2210HighIncomeAgiThresholdCents: d(150_000),
    mortgageDebtLimitCents: d(750_000),
    mortgageGrandfatheredDebtLimitCents: d(1_000_000),
    homeSaleExclusionMaxCents: d(250_000),
    homeSaleExclusionSingleCapCents: d(250_000),
    homeSaleExclusionJointCapCents: d(500_000),
    homeSaleExclusionSurvivingSpouseEligible: true,
    form8396HighRateCapCents: d(2_000),
    passiveRentalAllowance: GENERAL_PASSIVE_RENTAL_ALLOWANCE,
    scheduleR: { initialCents: d(5000), bothInitialCents: d(5000), agiLimitCents: d(7500), requiresLivingApart: false },
  },
  hoh: {
    capitalLossDeductionLimitCents: d(3_000),
    niitThresholdCents: d(200_000),
    additionalMedicareThresholdCents: d(200_000),
    directForeignTaxCreditCapCents: d(300),
    dependentCreditsPhaseoutThresholdCents: d(200_000),
    form2210HighIncomeAgiThresholdCents: d(150_000),
    mortgageDebtLimitCents: d(750_000),
    mortgageGrandfatheredDebtLimitCents: d(1_000_000),
    homeSaleExclusionMaxCents: d(250_000),
    homeSaleExclusionSingleCapCents: d(250_000),
    homeSaleExclusionJointCapCents: d(500_000),
    homeSaleExclusionSurvivingSpouseEligible: true,
    form8396HighRateCapCents: d(2_000),
    passiveRentalAllowance: GENERAL_PASSIVE_RENTAL_ALLOWANCE,
    scheduleR: { initialCents: d(5000), bothInitialCents: d(5000), agiLimitCents: d(7500), requiresLivingApart: false },
  },
  mfs: {
    spouseItemizingForcesItemized: true,
    amtSeparateReturnAdjustment: true,
    capitalLossDeductionLimitCents: d(1_500),
    niitThresholdCents: d(125_000),
    additionalMedicareThresholdCents: d(125_000),
    directForeignTaxCreditCapCents: d(300),
    dependentCreditsPhaseoutThresholdCents: d(200_000),
    form2210HighIncomeAgiThresholdCents: d(75_000),
    mortgageDebtLimitCents: d(375_000),
    mortgageGrandfatheredDebtLimitCents: d(500_000),
    homeSaleExclusionMaxCents: d(250_000),
    homeSaleExclusionSingleCapCents: d(250_000),
    homeSaleExclusionJointCapCents: d(500_000),
    homeSaleExclusionSurvivingSpouseEligible: false,
    form8396HighRateCapCents: d(2_000),
    passiveRentalAllowance: { maximumCents: d(12_500), zeroAtMagiCents: d(75_000), requiresLivingApart: true },
    scheduleR: { initialCents: d(3750), bothInitialCents: d(3750), agiLimitCents: d(5000), requiresLivingApart: true },
  },
};

const DEPENDENT_CREDITS_2025: DependentCreditsParams = {
  childCreditCents: d(2_200),
  otherDependentCreditCents: d(500),
  maxRefundablePerChildCents: d(1_700),
  phaseoutStepCents: d(1_000),
  phaseoutReductionCents: d(50),
  earnedIncomeFloorCents: d(2_500),
  earnedIncomeRate: 0.15,
  payrollAlternativeMinimumChildren: 3,
  filerWorkSsnRequired: true,
};

const DEPENDENT_CREDITS_BY_YEAR: Record<TaxYear, DependentCreditsParams> = {
  2022: { ...DEPENDENT_CREDITS_2025, childCreditCents: d(2_000), maxRefundablePerChildCents: d(1_500), filerWorkSsnRequired: false },
  2023: { ...DEPENDENT_CREDITS_2025, childCreditCents: d(2_000), maxRefundablePerChildCents: d(1_600), filerWorkSsnRequired: false },
  2024: { ...DEPENDENT_CREDITS_2025, childCreditCents: d(2_000), maxRefundablePerChildCents: d(1_700), filerWorkSsnRequired: false },
  2025: DEPENDENT_CREDITS_2025,
  2026: { ...DEPENDENT_CREDITS_2025 },
};

interface Form8615YearParams {
  baseAmountCents: number;
  secondThresholdCents: number;
}

export const FORM_8615_PARAMS_BY_YEAR: Record<TaxYear, Form8615YearParams> = {
  2022: { baseAmountCents: d(1_150), secondThresholdCents: d(2_300) },
  2023: { baseAmountCents: d(1_250), secondThresholdCents: d(2_500) },
  2024: { baseAmountCents: d(1_300), secondThresholdCents: d(2_600) },
  2025: { baseAmountCents: d(1_350), secondThresholdCents: d(2_700) },
  2026: { baseAmountCents: d(1_350), secondThresholdCents: d(2_700) },
};

export function form8615ParamsFor(taxYear: TaxYear): Form8615YearParams {
  return FORM_8615_PARAMS_BY_YEAR[taxYear];
}

const DEPENDENT_STANDARD_BY_YEAR: Record<TaxYear, { minimumCents: number; earnedAddonCents: number }> = {
  2022: { minimumCents: d(1_150), earnedAddonCents: d(400) },
  2023: { minimumCents: d(1_250), earnedAddonCents: d(400) },
  2024: { minimumCents: d(1_300), earnedAddonCents: d(450) },
  2025: { minimumCents: d(1_350), earnedAddonCents: d(450) },
  2026: { minimumCents: d(1_350), earnedAddonCents: d(450) },
};

const FEDERAL_RATES = {
  niitRate: 0.038,
  employeeOasdiRate: 0.062,
  employeeMedicareRate: 0.0145,
  additionalMedicareRate: 0.009,
  additionalMedicareWithholdingThresholdCents: d(200_000),
};

const ADDITIONAL_MEDICARE_THRESHOLD_QSS_CENTS = d(200_000);

export function mapTaxYears<T>(build: (year: TaxYear) => T): Record<TaxYear, T> {
  return { 2022: build(2022), 2023: build(2023), 2024: build(2024), 2025: build(2025), 2026: build(2026) };
}

function mapFilingStatuses<T>(build: (status: FilingStatus) => T): Record<FilingStatus, T> {
  return { single: build("single"), mfj: build("mfj"), mfs: build("mfs"), hoh: build("hoh") };
}

const buildYear = (taxYear: TaxYear): YearTaxParams => {
  const { byStatus, ...yearConstants } = FEDERAL_YEAR_TABLES[taxYear];
  return {
    taxYear,
    federal: {
      ...yearConstants,
      ...FEDERAL_RATES,
      dependentStandardDeduction: DEPENDENT_STANDARD_BY_YEAR[taxYear],
      dependentCredits: DEPENDENT_CREDITS_BY_YEAR[taxYear],
      byStatus: mapFilingStatuses((s) => ({ ...byStatus[s], ...STATUTORY_PARAMS_BY_STATUS[s] })),
    },
  };
};

export const TAX_PARAMS: Record<TaxYear, YearTaxParams> = mapTaxYears(buildYear);

export function nonJointFilingStatus(params: Pick<ReturnTaxParams, "filingStatus" | "isQualifyingSurvivingSpouse">): FilingStatus {
  return params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus;
}

export function taxParamsFor(taxYear: TaxYear, filingStatus: FilingStatus, qualifyingSurvivingSpouse = false): ReturnTaxParams {
  const { byStatus, excessBusinessLossThresholdCentsByStatus, ...yearConstants } = TAX_PARAMS[taxYear].federal;
  const isQualifyingSurvivingSpouse = filingStatus === "mfj" && qualifyingSurvivingSpouse;
  const statusParams = byStatus[filingStatus];
  return {
    taxYear,
    filingStatus,
    includesSpouseWages: filingStatus === "mfj" && !isQualifyingSurvivingSpouse,
    allowsSpouseHsaCoverage: (filingStatus === "mfj" && !isQualifyingSurvivingSpouse) || filingStatus === "mfs",
    isQualifyingSurvivingSpouse,
    federal: {
      ...yearConstants,
      ...statusParams,
      excessBusinessLossThresholdCents: excessBusinessLossThresholdCentsByStatus[filingStatus],
      ...(isQualifyingSurvivingSpouse
        ? {
            excessBusinessLossThresholdCents: excessBusinessLossThresholdCentsByStatus.single,
            ...(yearConstants.obbbDeductions
              ? { obbbDeductions: { ...yearConstants.obbbDeductions, mfj: yearConstants.obbbDeductions.single } }
              : {}),
            form2441: { ...yearConstants.form2441, mfj: yearConstants.form2441.single },
            additionalMedicareThresholdCents: ADDITIONAL_MEDICARE_THRESHOLD_QSS_CENTS,
            homeSaleExclusionMaxCents: byStatus.single.homeSaleExclusionMaxCents,
            qbiThresholdCents: byStatus.single.qbiThresholdCents,
            qbiPhaseInRangeCents: byStatus.single.qbiPhaseInRangeCents,
            dependentCreditsPhaseoutThresholdCents: d(200_000),
            directForeignTaxCreditCapCents: d(300),
            spouseClaimableLimitsStandard: undefined,
            scheduleR: byStatus.single.scheduleR,
          }
        : {}),
    },
  };
}

function isMiscBox6SelfEmployment(f: Partial<Pick<Form1099Misc, "box6MedicalHealthCarePaymentsCents" | "box6SubjectToSeTax">>): boolean {
  return (f.box6MedicalHealthCarePaymentsCents ?? 0) > 0 && f.box6SubjectToSeTax !== false;
}

function miscHasScheduleCIncome(
  f: Partial<
    Pick<Form1099Misc, "subjectToSeTax" | "box5FishingBoatProceedsCents" | "box6MedicalHealthCarePaymentsCents" | "box6SubjectToSeTax">
  >,
): boolean {
  return f.subjectToSeTax === true || (f.box5FishingBoatProceedsCents ?? 0) > 0 || isMiscBox6SelfEmployment(f);
}

export const miscOwner = (
  f: Partial<
    Pick<
      Form1099Misc,
      "owner" | "subjectToSeTax" | "box5FishingBoatProceedsCents" | "box6MedicalHealthCarePaymentsCents" | "box6SubjectToSeTax"
    >
  >,
  input: Pick<TaxReturnInput, "scheduleCOwner">,
): "primary" | "spouse" => f.owner ?? (miscHasScheduleCIncome(f) ? input.scheduleCOwner : "primary");

const draftW2Positions = Symbol("draftW2Positions");

type IndexedW2Input = { [draftW2Positions]?: readonly number[]; w2s: TaxReturnInput["w2s"] };

export function originalW2Index(input: IndexedW2Input, index: number): number {
  return input[draftW2Positions]?.[index] ?? index;
}

export function excludeSpouseW2sAndMiscs<
  T extends Pick<
    TaxReturnInput,
    | "w2s"
    | "form1099Miscs"
    | "form1099Ints"
    | "form1099Divs"
    | "form1099Gs"
    | "form1099Ks"
    | "form1099Qs"
    | "formW2Gs"
    | "form1098Es"
    | "scheduleCOwner"
    | "capitalLots"
    | "studentLoanInterest"
    | "k1s"
  >,
>(input: T): T {
  return {
    ...input,
    [draftW2Positions]: input.w2s.flatMap((w, index) => (w.owner === "spouse" ? [] : [originalW2Index(input, index)])),
    w2s: input.w2s.filter((w) => w.owner !== "spouse"),
    form1099Miscs: input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse"),
    form1099Ints: input.form1099Ints.filter((f) => f.owner !== "spouse"),
    form1099Divs: input.form1099Divs.filter((f) => f.owner !== "spouse"),
    form1099Gs: input.form1099Gs.filter((f) => f.owner !== "spouse"),
    form1099Ks: input.form1099Ks.filter((f) => f.owner !== "spouse"),
    form1099Qs: input.form1099Qs.filter((f) => f.owner !== "spouse"),
    formW2Gs: input.formW2Gs.filter((f) => f.owner !== "spouse"),
    form1098Es: input.form1098Es.filter((f) => f.owner !== "spouse"),
    capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse"),
    ...(input.k1s ? { k1s: input.k1s.filter((k1) => k1.owner !== "spouse") } : {}),
    studentLoanInterest: input.studentLoanInterest
      ? {
          ...input.studentLoanInterest,
          spouseInterestPaidCents: 0,
          ...(input.studentLoanInterest.owner === "spouse" ? { interestPaidCents: 0 } : {}),
        }
      : input.studentLoanInterest,
  };
}

export { FORM_2210_QUARTERLY_RATE_BPS, SCHEDULE_H_SS_MEDICARE_THRESHOLD_CENTS } from "./schedule-h-form-2210-params.js";
