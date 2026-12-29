import { z } from "zod";
import { SecondHomeBoatOrRvSchema } from "./schemas-form-4684.js";
import { SCHEDULE_A_HEALTH_GIVING_FIELDS } from "./schemas-health-giving.js";
import {
  CentsSchema,
  FilingStatusSchema,
  falseBool,
  monthCount,
  NonNegativeCentsSchema,
  nonEmpty,
  optText,
  ownerSchema,
  STATEMENT_LIFECYCLE_FIELDS,
  signedZeroCents,
  zeroCents,
} from "./schemas-primitives.js";

export * from "./schemas-form-8615.js";
export * from "./schemas-form-8958.js";
export * from "./schemas-primitives.js";
export const additionalStates = z
  .array(z.object({ state: z.string(), withheldCents: NonNegativeCentsSchema, incomeCents: NonNegativeCentsSchema.optional() }))
  .max(4)
  .optional();
export const Form8606InputSchema = z.object({
  nondeductibleBasisCents: zeroCents,
  priorBasisCents: zeroCents,
  yearEndTraditionalIraValueCents: zeroCents,
  traditionalIraDistributionsCents: zeroCents.describe(
    "Form 8606 Line 7 non-rollover, non-conversion IRA distributions; floored by covered non-conversion IRA 1099-R Box 1 less rolloverCents.",
  ),
  rothConversionCents: zeroCents.describe(
    "Form 8606 Line 8 net Roth conversions; defaults to isRothConversion 1099-Rs. Split partly converted 1099-Rs to avoid counting them in both Line 7 and Line 8.",
  ),
});
export type Form8606Input = z.infer<typeof Form8606InputSchema>;

const retiredMagiCents = NonNegativeCentsSchema.optional().describe("Retired and ignored by Form 8962 Part V; kept so saved drafts load.");
const fourInstallments = z.tuple([NonNegativeCentsSchema, NonNegativeCentsSchema, NonNegativeCentsSchema, NonNegativeCentsSchema]);

export const SharedPolicyAllocationSchema = z.object({
  month: z.number().int().min(1).max(12),
  taxpayerAllocationBps: z.number().int().min(0).max(10_000),
});

export const AlternativeMarriageYearSchema = z.object({
  marriageMonth: z.number().int().min(1).max(12),
  taxpayerPreMarriageFamilySize: z.number().int().min(1).max(20),
  spousePreMarriageFamilySize: z.number().int().min(1).max(20),
  taxpayerPreMarriageMagiCents: retiredMagiCents,
  spousePreMarriageMagiCents: retiredMagiCents,
});

const ScheduleHHouseholdEmployeeSchema = z.object({
  cashWagesCents: zeroCents,
  futaWagesCents: NonNegativeCentsSchema.optional(),
  maxQuarterlyWagesCents: NonNegativeCentsSchema.optional(),
  futaApplies: z.boolean().optional(),
});

export const ScheduleHInputSchema = z.object({
  cashWagesCents: zeroCents,
  federalIncomeTaxWithheldCents: zeroCents,
  socialSecurityMedicareWithheldCents: zeroCents,
  futaWagesCents: NonNegativeCentsSchema.optional(),
  maxQuarterlyFutaWagesCents: NonNegativeCentsSchema.optional(),
  futaApplies: z.boolean().optional(),
  stateUnemploymentCreditRateBps: z.number().int().min(0).max(600).optional(),
  employees: z.array(ScheduleHHouseholdEmployeeSchema).max(200).optional(),
});
export type ScheduleHInput = z.infer<typeof ScheduleHInputSchema>;

export const Form1099QSchema = z.object({
  owner: ownerSchema.optional(),
  id: nonEmpty.optional(),
  payerName: optText,
  accountType: z.enum(["529", "coverdell", "rothRolled529"]).default("529"),
  box1GrossDistributionCents: NonNegativeCentsSchema,
  box2EarningsCents: zeroCents,
  box3BasisCents: zeroCents,
  qualifiedEducationExpensesCents: zeroCents,
  educationCreditClaimedExpensesCents: zeroCents,
  penaltyExceptionAmountCents: zeroCents,
  rothRolloverCents: zeroCents,
  priorRothRolloverCents: zeroCents.describe(
    "Beneficiary's total 529-to-Roth rollovers from all prior years and all 529 accounts, in integer cents. Repeat the same total on each form; it is counted once per beneficiary.",
  ),
  beneficiaryIraContributionsCents: NonNegativeCentsSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Q = z.infer<typeof Form1099QSchema>;

const Form2210InputBaseSchema = z.object({
  priorYearTaxCents: NonNegativeCentsSchema.optional(),
  priorYearAgiCents: CentsSchema.default(0),
  priorYearFilingStatus: FilingStatusSchema.optional(),
  priorYearJointTaxAllocationRatio: z.number().min(0).max(1).optional(),
  priorYearSpouseSeparateTaxCents: NonNegativeCentsSchema.optional(),
  quarterlyEstimatedPaymentsCents: fourInstallments.optional(),
  quarterlyWithholdingCents: fourInstallments.optional(),
  annualizedTaxCents: fourInstallments.optional(),
  quarterlyAnnualizedIncomeCents: fourInstallments.optional(),
  letIrsCalculatePenalty: z.boolean().optional(),
  penaltyTiming: z
    .object({
      installmentDueDates: z.tuple([z.iso.date(), z.iso.date(), z.iso.date(), z.iso.date()]).optional(),
      estimatedPayments: z.array(z.object({ date: z.iso.date(), amountCents: NonNegativeCentsSchema })).max(100),
      ratePeriods: z
        .array(z.object({ startDate: z.iso.date(), annualRateBasisPoints: z.number().int().min(0).max(10_000) }))
        .min(1)
        .max(40)
        .optional(),
      asOfDate: z.iso.date(),
    })
    .refine(({ installmentDueDates: dates, ratePeriods: rates, asOfDate }) => {
      if (dates !== undefined) {
        const ascending = dates.every((date, i) => {
          const previous = dates[i - 1];
          return previous === undefined || date > previous;
        });
        if (!ascending || asOfDate < dates[0]) return false;
      }
      if (rates === undefined) return true;
      const ratesAscending = rates.every((rate, i) => {
        const previous = rates[i - 1];
        return previous === undefined || rate.startDate > previous.startDate;
      });
      const firstRate = rates[0];
      return ratesAscending && (dates === undefined || firstRate === undefined || firstRate.startDate <= dates[0]);
    })
    .optional(),
});
export const Form2210InputSchema = Form2210InputBaseSchema.refine(
  (v) => v.priorYearTaxCents !== undefined || v.letIrsCalculatePenalty === true,
  { message: "priorYearTaxCents is required unless letIrsCalculatePenalty is true", path: ["priorYearTaxCents"] },
);
export type Form2210Input = z.infer<typeof Form2210InputSchema>;
export const TimelyTinSchema = z.enum(["work_ssn", "other_timely_tin", "none"]);
export type TimelyTin = z.infer<typeof TimelyTinSchema>;
export const FederalDependentSchema = z.object({
  eicDetails: z
    .object({
      firstName: z.string().optional(),
      lastName: z.string().optional(),
      ssn: z.string().optional(),
      birthYear: z.number().int().min(1900).max(2100).optional(),
      relationship: z.string().optional(),
      monthsInUs: z.number().int().min(0).max(12).optional(),
      youngerChild: z.boolean().optional(),
      studentUnder24: z.boolean().optional(),
      disabled: z.boolean().optional(),
      qualifyingForEic: z.boolean().optional(),
    })
    .optional(),
  qualifyingChildUnder17: z.boolean().optional(),
  meetsCitizenshipRequirement: z.boolean().optional(),
  tin: TimelyTinSchema.optional(),
  age: z.number().int().min(0).max(130).optional(),
  isDisabled: z.boolean().optional(),
  adoptedInTaxYear: z.boolean().optional(),
});
export type FederalDependent = z.infer<typeof FederalDependentSchema>;

export const FederalDependentCreditsSchema = z.object({
  dependents: z.array(FederalDependentSchema).max(99).optional(),
  primaryTin: TimelyTinSchema.optional(),
  spouseTin: TimelyTinSchema.optional(),
  specialSituations: z
    .boolean()
    .optional()
    .describe(
      "Whether any Schedule 8812 Part I lines 2a-2c exclusions apply: excluded Puerto Rico income (puertoRicoExcludedIncomeCents), Form 2555 lines 45 and 50 foreign earned income/housing exclusions (form2555ExclusionCents), or Form 4563 line 15 American Samoa exclusion (form4563ExclusionCents). Set false if none apply; child tax credit and credit for other dependents are withheld ($0) until answered.",
    ),
  puertoRicoExcludedIncomeCents: NonNegativeCentsSchema.optional(),
  form2555ExclusionCents: NonNegativeCentsSchema.optional(),
  form4563ExclusionCents: NonNegativeCentsSchema.optional(),
});
export type FederalDependentCreditsInput = z.infer<typeof FederalDependentCreditsSchema>;

export const ScheduleAInputSchema = z.object({
  stateAndLocalTaxesCents: zeroCents.describe(
    "State and local income or sales taxes paid (SALT) in integer cents; excludes real estate/property taxes (use realEstateTaxesCents).",
  ),
  niitAllocableStateTaxCents: NonNegativeCentsSchema.optional(),
  stateAndLocalGeneralSalesTaxCents: NonNegativeCentsSchema.optional(),
  personalPropertyTaxesCents: NonNegativeCentsSchema.optional(),
  realEstateTaxesCents: NonNegativeCentsSchema.optional().describe(
    "Real estate/property taxes paid in integer cents (property tax, not state income/sales tax).",
  ),
  investmentInterest: z
    .object({ expensesCents: zeroCents, carryforwardCents: zeroCents, electionCents: zeroCents, investmentExpensesCents: zeroCents })
    .optional(),
  mortgageInterestCents: zeroCents,
  mortgageInsurancePremiumsCents: NonNegativeCentsSchema.optional(),
  mortgageAverageBalanceCents: NonNegativeCentsSchema.optional(),
  mortgagePreDec2017AverageBalanceCents: NonNegativeCentsSchema.optional(),
  mortgagePostDec2017AverageBalanceCents: NonNegativeCentsSchema.optional(),
  mortgagePreDec2017Grandfathered: z.boolean().optional(),
  secondHomeBoatOrRv: SecondHomeBoatOrRvSchema.optional(),
  charitableCashCents: zeroCents,
  charitableNonCashCents: zeroCents,
  medicalExpensesCents: zeroCents,
  gamblingLossesCents: NonNegativeCentsSchema.optional(),
  otherItemizedCents: zeroCents,
  otherTaxesCents: NonNegativeCentsSchema.optional(),
  foreignEarnedIncomeExclusionCents: NonNegativeCentsSchema.optional(),
  foreignHousingExclusionCents: NonNegativeCentsSchema.optional(),
  foreignHousingDeductionCents: NonNegativeCentsSchema.optional(),
  possessionIncomeExclusionCents: NonNegativeCentsSchema.optional(),
  ...SCHEDULE_A_HEALTH_GIVING_FIELDS,
});
export type ScheduleAInput = z.infer<typeof ScheduleAInputSchema>;

const HsaCoverageSchema = z.enum(["self", "family"]);
export const Form1099SaSchema = z.object({
  id: nonEmpty.optional(),
  payerName: optText,
  owner: ownerSchema.default("primary"),
  box1GrossDistributionCents: NonNegativeCentsSchema,
  qualifiedMedicalExpensesCents: zeroCents,
  rolloverCents: zeroCents,
  timelyExcessContributionWithdrawalCents: zeroCents,
  box2EarningsOnExcessCents: zeroCents,
  additionalTaxException: falseBool,
  distributionCode: z.enum(["1", "2", "3", "4", "5", "6"]).optional(),
  box4FmvOnDateOfDeathCents: NonNegativeCentsSchema.optional(),
  accountType: z.enum(["hsa", "archerMsa", "maMsa"]).optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Sa = z.infer<typeof Form1099SaSchema>;

export const HsaInputSchema = z.object({
  coverage: HsaCoverageSchema,
  directContributionsCents: zeroCents,
  age55OrOlder: falseBool,
  eligibleMonths: monthCount.default(12),
  medicareStartMonth: z.number().int().min(1).max(12).optional(),
  lastMonthRule: falseBool,
  priorYearExcessHsaCents: NonNegativeCentsSchema.optional(),
  yearEndAccountValueCents: NonNegativeCentsSchema.optional(),
  spouseCoverage: HsaCoverageSchema.optional(),
  spouseAge55OrOlder: falseBool,
  spouseDirectContributionsCents: zeroCents,
  spouseEligibleMonths: monthCount.default(12),
  spouseMedicareStartMonth: z.number().int().min(1).max(12).optional(),
  spouseLastMonthRule: falseBool,
  spousePriorYearExcessHsaCents: NonNegativeCentsSchema.optional(),
  spouseYearEndAccountValueCents: NonNegativeCentsSchema.optional(),
  primaryFamilyLimitCents: NonNegativeCentsSchema.optional(),
  lastMonthRuleFailureCents: NonNegativeCentsSchema.optional(),
  qhfdFailureCents: NonNegativeCentsSchema.optional(),
  spouseLastMonthRuleFailureCents: NonNegativeCentsSchema.optional(),
  spouseQhfdFailureCents: NonNegativeCentsSchema.optional(),
});

export const ObbbDeductionsInputSchema = z.object({
  qualifiedTipsCents: zeroCents,
  qualifiedOvertimeCents: zeroCents,
  primaryQualifiedOvertimeCents: NonNegativeCentsSchema.optional(),
  spouseQualifiedOvertimeCents: NonNegativeCentsSchema.optional(),
  primaryAge65OrOlder: falseBool,
  spouseAge65OrOlder: falseBool,
  qualifiedAutoLoanInterestCents: zeroCents,
  nonItemizerCharitableCashCents: zeroCents,
});
export type ObbbDeductionsInput = z.infer<typeof ObbbDeductionsInputSchema>;

export const QbiTradeInputSchema = z.object({
  id: optText,
  sourceId: optText,
  name: optText,
  qbiCents: CentsSchema,
  w2WagesCents: zeroCents,
  ubiaCents: zeroCents,
  isSstb: falseBool,
  materialParticipation: falseBool,
  sharesSeDeductions: z.boolean().optional(),
  sharesHalfSeTax: z.boolean().optional(),
  seOwner: z.enum(["primary", "spouse"]).optional(),
});
export type QbiTradeInput = z.infer<typeof QbiTradeInputSchema>;

export const AmtPreferencesInputSchema = z.object({
  depreciationAdjustmentCents: signedZeroCents,
  passiveActivitiesAdjustmentCents: signedZeroCents,
  lossLimitationsAdjustmentCents: signedZeroCents,
  depletionPreferenceCents: zeroCents,
  intangibleDrillingCostsCents: zeroCents,
  otherAdjustmentsCents: signedZeroCents,
  taxRefundAdjustmentCents: zeroCents,
});
export type AmtPreferencesInput = z.infer<typeof AmtPreferencesInputSchema>;

export const Form8582MagiAdjustmentsInputSchema = z.object({
  excludedEmployerAdoptionBenefitsCents: zeroCents,
  excludedSavingsBondInterestCents: zeroCents,
  foreignEarnedIncomeExclusionCents: zeroCents,
  foreignHousingExclusionCents: zeroCents,
  foreignHousingDeductionCents: zeroCents,
  possessionIncomeExclusionCents: zeroCents,
  otherMagiAddBackCents: zeroCents,
});
export type Form8582MagiAdjustmentsInput = z.infer<typeof Form8582MagiAdjustmentsInputSchema>;

export const QbiAggregationInputSchema = z.object({ id: optText, name: optText, tradeIds: z.array(nonEmpty).min(2).max(200) });
export type QbiAggregationInput = z.infer<typeof QbiAggregationInputSchema>;

export const CapitalAcquisitionSchema = z.object({
  id: nonEmpty,
  broker: nonEmpty,
  description: nonEmpty,
  symbol: optText,
  cusip: optText,
  accountId: optText,
  accountType: optText,
  quantity: z.number().positive().optional(),
  dateAcquired: nonEmpty,
  costBasisCents: NonNegativeCentsSchema.optional(),
});
export type CapitalAcquisition = z.infer<typeof CapitalAcquisitionSchema>;

export const PassiveActivityInputSchema = z.object({
  id: optText,
  name: optText,
  activityKind: z.enum(["rental", "royalty", "k1_partnership", "k1_scorp"]).optional(),
  ein: optText,
  currentIncomeOrLossCents: CentsSchema,
  priorSuspendedLossCents: zeroCents,
  activeRentalParticipation: falseBool,
  materialParticipation: z.boolean().optional(),
  selfRentalRecharacterization: z.boolean().optional(),
  section162RentalBusiness: z.boolean().optional(),
  niitRealEstateSafeHarbor: z.boolean().optional(),
  averageGuestStayDays: z.number().min(0).max(366).optional(),
  disposedInFull: falseBool,
});
export type PassiveActivityInput = z.infer<typeof PassiveActivityInputSchema>;

export const EXTRACTION_FAILURE_REASONS = [
  "schema_validation",
  "invalid_json",
  "http_status",
  "timeout",
  "network",
  "empty_response",
  "empty_read",
  "unverified_read",
  "truncated",
  "error",
] as const;
export const ExtractionFailureReasonSchema = z.enum(EXTRACTION_FAILURE_REASONS);
export type ExtractionFailureReason = z.infer<typeof ExtractionFailureReasonSchema>;
export const UnreadPageSchema = z.object({
  document: z.number().int().min(0).max(10_000),
  page: z.number().int().min(1).max(10_000),
  reason: ExtractionFailureReasonSchema,
});
export type UnreadPage = z.infer<typeof UnreadPageSchema>;

const tips8919OwnerSchema = z.enum(["primary", "taxpayer", "spouse"]).transform((v) => (v === "taxpayer" ? "primary" : v));
const Form4137EmployerSchema = z.object({
  employerName: optText,
  owner: tips8919OwnerSchema.default("primary"),
  cashTipsReceivedCents: zeroCents,
  tipsReportedToEmployerCents: zeroCents,
  tipsUnder20MonthlyCents: zeroCents,
  allocatedTipsCents: zeroCents,
});
export type Form4137Employer = z.infer<typeof Form4137EmployerSchema>;
export const Form4137InputSchema = z.object({
  employers: z.array(Form4137EmployerSchema).max(200).optional(),
  owner: tips8919OwnerSchema.optional(),
  employerName: optText,
  cashTipsReceivedCents: zeroCents,
  tipsReportedToEmployerCents: zeroCents,
  tipsUnder20MonthlyCents: zeroCents,
  allocatedTipsCents: zeroCents,
});
export type Form4137Input = z.infer<typeof Form4137InputSchema>;
const Form8919EmployerSchema = z.object({
  employerName: optText,
  reasonCode: z.enum(["A", "C", "G", "H"]),
  totalWagesCents: NonNegativeCentsSchema,
  owner: tips8919OwnerSchema.default("primary"),
});
export type Form8919Employer = z.infer<typeof Form8919EmployerSchema>;
export const Form8919InputSchema = z.object({
  employers: z.array(Form8919EmployerSchema).max(200).optional(),
  entries: z.array(Form8919EmployerSchema).max(200).optional(),
  employerName: optText,
  reasonCode: z.enum(["A", "C", "G", "H"]).optional(),
  totalWagesCents: NonNegativeCentsSchema.optional(),
  owner: tips8919OwnerSchema.optional(),
});
export type Form8919Input = z.infer<typeof Form8919InputSchema>;

export const PRIVATE_ACTIVITY_BOND_INPUT_FIELDS = {
  privateActivityBondAmtConfirmed: z.boolean().optional(),
  privateActivityBondExcludedCents: NonNegativeCentsSchema.optional(),
};
