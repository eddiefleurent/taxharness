import type { EngineWarning, EngineWarningCode } from "./engine-warning.js";
import type { Form8958Result } from "./form-8958-types.js";
import type { LineMath } from "./line-math.js";
import type { Rational } from "./money.js";
import type { StateCode, StateResidency, TaxReturnInput } from "./schemas.js";

export type FilingStateCode = Exclude<StateCode, "none">;

export type StateSupport = "federal_only" | "calculated" | "no_income_tax" | "coming_soon";

export interface NcD400Result {
  federalAgiCents: number;
  ncAdditionsCents: number;
  usTreasuryDeductionCents: number;
  ncAgiDeductionsCents: number;
  ncChildDeductionPerChildCents: number;
  ncChildDeductionCents: number;
  ncStandardDeductionCents: number;
  ncTotalDeductionsCents: number;
  ncTaxableIncomeCents: number;
  ncTaxRate: number;
  ncTaxCents: number;
  ncUseTaxCents: number;
  ncWithheldCents: number;
  ncEstimatedPaymentsCents: number;
  ncTotalPaymentsCents: number;
  ncApplyToEstimatedTaxCents: number;
  ncVoluntaryContributionsCents: number;
  refundOrOwedCents: number;
}

interface StateFederalForm6251Context {
  adjustedTmt: (amti: number) => number;
  amtiCents: number;
  exemptionCents: number;
  amtTaxableExcessCents: number;
  tentativeMinimumTaxCents: number;
  amtCents: number;
  isoBargainElementCents: number;
  privateActivityBondInterestCents: number;
  otherAmtPreferencesCents: number;
  taxRefundCents: number;
}

export interface StateFederalScheduleAContext {
  grossMedicalCents: number;
  ltcAllowedCents: number;
  ltcQualifiedEnteredCents: number;
  homeImprovementsAllowedCents: number;
  medicalDeductibleCents: number;
  mortgageInterestCents: number;
  mortgageInterestBeforeMccCents: number;
  mortgageInterestCreditReductionCents: number;
  secondHomeBoatOrRvQualified: boolean;
  secondHomeBoatOrRvQualifiedInterestCents: number;
  secondHomeBoatOrRvAverageBalanceCents: number;
  investmentInterestCents: number;
  enteredCharitableCashCents?: number;
  charitableCashCents: number;
  charitableNonCashCents: number;
  charitableVolunteerMileageCents: number;
  charitableDeductibleCents: number;
  otherTaxesCents: number;
  gamblingLossesCents: number;
  gamblingLossesUncappedBy90PctCents: number;
  otherItemizedCents: number;
  qualifiedDisasterLossCents?: number;
  casualtyLossBeforeFloorCents?: number;
  casualtyAndTheftLossCents?: number;
}

export interface FarmProfit {
  owner: "primary" | "spouse";
  line34NetFarmProfitCents: number;
}

export interface StateFederalContext {
  primaryAge?: number;
  spouseAge?: number;
  scheduleA?: StateFederalScheduleAContext;
  agiCents: number;
  taxableIncomeCents: number;
  taxableIncomeBeforeFloorCents?: number;
  totalFederalTaxCents: number;
  federalIncomeTaxCents: number;
  federalIncomeTaxBeforeCreditsCents?: number;
  federalIncomeTaxAfterCreditsCents: number;
  schedule2Line5TaxCents?: number;
  schedule2Line8TaxCents?: number;
  federalNetInvestmentIncomeCents?: number;
  federalNetInvestmentIncomeTaxCents: number;
  deductionCents: number;
  usedItemizedDeduction?: boolean;
  qbiDeductionCents: number;
  hasScheduleF?: boolean;
  wagesCents: number;
  deductibleHalfSeTaxCents?: number;
  primarySeProfitCents?: number;
  spouseSeProfitCents?: number;
  primaryDeductibleHalfSeTaxCents?: number;
  spouseDeductibleHalfSeTaxCents?: number;
  primarySeRetirementDeductionCents?: number;
  spouseSeRetirementDeductionCents?: number;
  primarySeHealthInsuranceDeductionCents?: number;
  spouseSeHealthInsuranceDeductionCents?: number;
  primaryTaxableNonIraPensionCents?: number;
  spouseTaxableNonIraPensionCents?: number;
  miscRoyaltiesCents?: number;
  seTaxCents?: number;
  selfEmploymentNetEarningsCents?: number;
  additionalMedicareTaxCents?: number;
  educatorExpenseDeductionCents?: number;
  primaryEducatorDeductionCents?: number;
  spouseEducatorDeductionCents?: number;
  studentLoanInterestDeductionCents?: number;
  primaryStudentLoanInterestDeductionCents?: number;
  spouseStudentLoanInterestDeductionCents?: number;
  primaryCapitalGainLossCents?: number;
  spouseCapitalGainLossCents?: number;
  unemploymentCompensationCents?: number;
  taxableStateTaxRefundCents?: number;
  farmProfit?: FarmProfit;
  taxableCanceledDebtCents?: number;
  gamblingWinningsCents?: number;
  hsaDeductionCents?: number;
  primaryHsaDeductionCents?: number;
  spouseHsaDeductionCents?: number;
  primaryHsaTaxableIncomeCents?: number;
  spouseHsaTaxableIncomeCents?: number;
  primaryIraDeductionCents?: number;
  spouseIraDeductionCents?: number;
  investmentInterestCents?: number;
  charitableDeductionCents?: number;
  casualtyAndDisasterLossCents?: number;
  form4684?: {
    sectionAEvents: readonly { federallyDeclaredDisaster: boolean; electPriorYear165i: boolean; line10TotalLossCents: number }[];
    sectionBEvents: readonly { profitMotivated: boolean; line21InsuranceCents: number; line26SmallerOrBasisCents: number }[];
    sectionBScheduleALine16LossCents: number;
    line13TotalPersonalGainsCents: number;
  };
  eicEarnedIncomeCents?: number;
  eicQualifiedEarnedIncomeCents?: number;
  eicEffectiveEarnedIncomeCents?: number;
  investmentIncomeCents?: number;
  tipDeductionCents?: number;
  overtimeDeductionCents?: number;
  seniorDeductionCents?: number;
  autoLoanInterestDeductionCents?: number;
  obbbTotalDeductionCents?: number;
  totalIncomeCents?: number;
  earlyDistributionPenaltyCents?: number;
  earlyDistribution10PctBaseCents?: number;
  earlyDistribution25PctBaseCents?: number;
  taxableIraAndPensionCents?: number;
  primaryTaxableIraDistributionCents?: number;
  spouseTaxableIraDistributionCents?: number;
  primaryTaxableRothConversionCents?: number;
  spouseTaxableRothConversionCents?: number;
  primaryNetMiscRentsCents?: number;
  spouseNetMiscRentsCents?: number;
  spouseNonTreasuryInvestmentCents?: number;
  taxableIraDistributionsCents?: number;
  socialSecurityGrossCents?: number;
  socialSecurityTaxableCents?: number;
  primarySocialSecurityTaxableCents?: number;
  spouseSocialSecurityTaxableCents?: number;
  incomeExceptSocialSecurityCents?: number;
  otherIncomeCents?: number;
  taxableInterestCents: number;
  ordinaryDividendsCents: number;
  usTreasuryInterestCents: number;
  usTreasuryDividendCents: number;
  netLongTermGainLossCents: number;
  netShortTermGainLossCents: number;
  combinedCapitalGainLossCents: number;
  allowableCapitalGainLossCents?: number;
  qsbsExcludedGainCents?: number;
  section1045DeferredGainCents?: number;
  opportunityFundDeferredGainCents?: number;
  opportunityFundInclusionGainCents?: number;
  netOperatingLossDeductionCents?: number;
  section911ExclusionCents?: number;
  foreignHousingDeductionCents?: number;
  homeSaleExcludedGainCents?: number;
  scheduleEOrdinaryIncomeCents?: number;
  bonusDepreciationCents?: number;
  earnedIncomeCreditCents: number;
  childAndDependentCareCreditCents: number;
  childAndDependentCareTentativeCreditCents?: number;
  underSixCreditBaseCents?: number;
  childTaxCreditAndOdcCents: number;
  additionalChildTaxCreditCents: number;
  schedule8812?: { taxLimitCents: number; earnedIncomeCents?: number; payrollTaxOverCreditsCents?: number };
  educationNonrefundableCreditCents?: number;
  educationRefundableCreditCents?: number;
  adoptionRefundableCreditCents?: number;
  netPremiumTaxCreditCents?: number;
  foreignTaxCreditCents?: number;
  form2441EarnedIncomeLimitCents?: number;
  form2441CreditRatePercent?: number;
  form2441ExcludedEmployerBenefitsCents?: number;
  form2441EligibleExpensesCents?: number;
  form6251?: StateFederalForm6251Context;
  form8958?: Form8958Result;
}

export interface StateReturnLine {
  line: string;
  label: string;
  amountCents: number;
}

export interface StateReturnResult {
  code: StateCode;
  name: string;
  status: StateSupport;
  formName: string | null;
  taxableIncomeCents: number;
  totalTaxCents: number;
  deductionUsed?: "standard" | "itemized";
  maCharitableDeductionAllowedCents?: number;
  localTaxCents?: number;
  withholdingCents: number;
  estimatedPaymentsCents: number;
  refundableCreditsCents?: number;
  absorbedRefundableCreditsCents?: number;
  paymentsAdjustmentCents?: number;
  localWithholdingCents?: number;
  ptetAddbackCents?: number;
  inStatePtetAddbackCents?: number;
  outOfStatePtetAddbackCents?: number;
  ptetExclusionCents?: number;
  ptetCreditAppliedCents?: number;
  ptetCreditRefundableCents?: number;
  ptetCreditCarryforwardCents?: number;
  refundCents: number;
  amountOwedCents: number;
  lines: StateReturnLine[];
  warnings: EngineWarning[];
}

export interface WageReciprocity {
  entry: StateResidency;
  residentStates: readonly FilingStateCode[];
  exclusionCents: number;
  exempt: boolean;
  localExempt: boolean;
  preReciprocitySourceCents?: number;
}

export interface StatutoryStateApportionment {
  formName: string;
  taxableIncomeCents: number;
  totalTaxCents: number;
  deductionUsed?: "standard" | "itemized";
  ostcEligibleTaxCents?: number;
  ostcIncomeBaseCents?: number;
  barsOtherStateCredit?: boolean;
  ptetAddbackCents?: number;
  ptetCreditEligibleTaxCents?: number;
  absorbedRefundableCreditsCents?: number;
  localTaxCents?: number;
  localWithholdingCents?: number;
  refundableCreditsCents?: number;
  paymentsAdjustmentCents?: number;
  preservesReciprocityLines?: boolean;
  lines: StateReturnLine[];
  paymentLines: { withholding: string; estimated: string; refund: string; owed: string };
  warnings?: EngineWarning[];
  excludeResidentWarningCodes?: readonly EngineWarningCode[];
}

export interface StateModuleOutput {
  state: StateReturnResult;
  nc: NcD400Result | null;
  stateIncomeCents?: number;
  ostcEligibleTaxCents?: number;
  ostcIncomeBaseCents?: number;
  otherStateIncomeTaxCents?: (incomeCents: number, otherState: string) => number;
  otherStatesIncomeTaxCents?: (entries: readonly { otherState: string; incomeCents: number }[]) => number;
  ostcBaseOmitsBusinessIncome?: boolean;
  barsOtherStateCredit?: boolean;
  ptetCreditEligibleTaxCents?: number;
  absorbedRefundableCreditsCents?: number;
  appliedCreditsCents?: number;
  postApportionmentCreditCents?: number;
  apportionment?: {
    worldwideIncomeCents: (entry: StateResidency) => number;
    sourcedIncomeCents?: (entry: StateResidency) => number | undefined;
    ratioScale?: bigint;
    allowsAboveOne?: boolean;
    calculate: (entry: StateResidency, ratio: Rational, reciprocity?: WageReciprocity) => StatutoryStateApportionment;
  };
}

export interface OtherStateTaxCreditItem {
  otherState: FilingStateCode;
  overlapRatio: number;
  residentTaxOnOverlapCents: number;
  nonresidentTaxPaidOnOverlapCents: number;
  creditCents: number;
  reverseCredit?: boolean;
  doubleTaxedIncomeCents?: number;
  actualOtherStateTaxPaidCents?: number;
  entityLevelPtetPaidCents?: number;
}

export interface ApportionedStateReturn extends StateReturnResult {
  code: FilingStateCode;
  residency: StateResidency["residency"];
  apportionmentRatio: number;
  ostcEligibleTaxCents?: number;
  apportionedTaxBeforeCreditsCents: number;
  preCreditAbsorbedRefundableCreditsCents?: number;
  otherStateTaxCreditCents: number;
  otherStateTaxCredits: OtherStateTaxCreditItem[];
  localSurtaxOstcAdjustmentCents?: number;
  yonkersOstcAdjustmentCents?: number;
}

export interface MultiStateSummary {
  stateCount: number;
  totalTaxBeforeCreditsCents: number;
  totalOtherStateTaxCreditCents: number;
  totalTaxCents: number;
  totalLocalTaxCents: number;
  totalWithholdingCents: number;
  totalEstimatedPaymentsCents: number;
  totalPaymentsCents: number;
  totalRefundCents: number;
  totalAmountOwedCents: number;
  netBalanceCents: number;
}

export interface PostOstcAdjustmentParams {
  input: TaxReturnInput;
  residency: StateResidency["residency"];
  state: StateReturnResult;
  statutory?: StatutoryStateApportionment;
  otherStateTaxCreditCents: number;
  ostcEligibleTaxCents: number;
  math: LineMath;
}

export interface PostOstcAdjustmentResult {
  lines?: StateReturnLine[];
  statutoryLines?: StateReturnLine[];
  deltaCents: number;
  localTaxCents?: number;
}

export type StateModuleResolver = (code: FilingStateCode) => StateModule | undefined;

export interface StateModule<C extends FilingStateCode = FilingStateCode> {
  code: C;
  calculate(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput;
  adjustAfterOtherStateCredit?(params: PostOstcAdjustmentParams): PostOstcAdjustmentResult;
  formatFullYearOtherStateCreditLines?(params: {
    state: StateReturnResult;
    baseLines: StateReturnLine[];
    creditCents: number;
    creditStatesLabel: string;
    apportionedTaxBeforeCreditsCents: number;
    totalPaymentsCents: number;
  }): StateReturnLine[];
  formatOtherStateCreditPresentation?(params: {
    residency: StateResidency["residency"];
    formName: string;
    baseLines: StateReturnLine[];
    creditCents: number;
    creditStatesLabel: string;
    localTaxCents?: number;
  }): { lines: StateReturnLine[]; localTaxCents?: number } | undefined;
}
