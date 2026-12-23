import { z } from "zod";
import {
  FilingStatusSchema,
  falseBool,
  NonNegativeCentsSchema,
  optText,
  ownerSchema,
  signedZeroCents,
  zeroCents,
} from "./schemas-forms.js";

const Form2106CategorySchema = z.enum(["reservist", "performing_artist", "impairment_related"]);
export type Form2106Category = z.infer<typeof Form2106CategorySchema>;

const Form2106VehicleInputSchema = z
  .object({
    datePlacedInService: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    method: z.enum(["standard_mileage", "actual"]),
    totalMiles: z.number().int().min(1).max(1_000_000),
    businessMiles: z.number().int().min(0).max(1_000_000),
    businessMilesSecondHalf2022: z.number().int().min(0).max(1_000_000).optional(),
    averageDailyCommutingMiles: z.number().int().min(0).max(1_000).default(0),
    commutingMiles: z.number().int().min(0).max(1_000_000).default(0),
    gasOilRepairsInsuranceCents: zeroCents,
    vehicleRentalsCents: zeroCents,
    inclusionAmountCents: zeroCents,
    employerProvidedVehicleValueCents: zeroCents,
    depreciationCents: zeroCents,
  })
  .refine((v) => v.businessMiles <= v.totalMiles, { message: "businessMiles cannot exceed totalMiles" });

const Form2106VehicleSubstantiationSchema = z.object({
  availableForPersonalUseOffDuty: z.boolean(),
  anotherVehicleAvailableForPersonalUse: z.boolean(),
  hasEvidenceToSupportDeduction: z.boolean(),
  evidenceIsWritten: z.boolean().optional(),
  vehicles: z.array(Form2106VehicleInputSchema).min(1).max(2),
});

const Form2106InputSchema = z.object({
  category: Form2106CategorySchema,
  owner: ownerSchema.default("primary"),
  occupation: optText,
  vehicleExpensesCents: zeroCents,
  vehicleExpenses: Form2106VehicleSubstantiationSchema.optional(),
  parkingAndTollsCents: zeroCents,
  travelExpensesCents: zeroCents,
  otherBusinessExpensesCents: zeroCents,
  mealsExpensesCents: zeroCents,
  employerReimbursementsCents: zeroCents,
  mealsReimbursementsCents: zeroCents,
  reservistMilesFromHome: z.number().int().min(0).max(50_000).optional(),
  performingArtistEmployerCount: z.number().int().min(0).max(100).optional(),
  performingArtistMinEmployerWagesCents: zeroCents,
  performingArtistGrossIncomeCents: zeroCents,
  livedApartAllYear: falseBool,
});
export type Form2106Input = z.infer<typeof Form2106InputSchema>;

const Form3903InputSchema = z.object({
  activeDutyMilitaryOrder: falseBool,
  householdGoodsCents: zeroCents,
  travelAndLodgingCents: zeroCents,
  employerReimbursementsCents: zeroCents,
});
export type Form3903Input = z.infer<typeof Form3903InputSchema>;

const LegalFeeAdjustmentInputSchema = z.object({
  discriminationLegalFeesCents: zeroCents,
  discriminationTaxableAwardCents: zeroCents,
  whistleblowerLegalFeesCents: zeroCents,
  whistleblowerTaxableAwardCents: zeroCents,
});
export type LegalFeeAdjustmentInput = z.infer<typeof LegalFeeAdjustmentInputSchema>;

const Irc1341RepaymentInputSchema = z.object({ repaidAmountCents: zeroCents, priorYearTaxReductionCents: zeroCents, description: optText });
export type Irc1341RepaymentInput = z.infer<typeof Irc1341RepaymentInputSchema>;

const ClergyTaxInputSchema = z.object({
  owner: ownerSchema.default("primary"),
  housingAllowanceCents: zeroCents,
  housingExpensesCents: NonNegativeCentsSchema.optional(),
  fairRentalValueCents: NonNegativeCentsSchema.optional(),
  form4361Approved: falseBool,
  ministerialScheduleCProfitCents: NonNegativeCentsSchema.optional(),
});
export type ClergyTaxInput = z.infer<typeof ClergyTaxInputSchema>;

const ScheduleFAccrualPartIIISchema = z.object({
  salesCents: zeroCents,
  cooperativeDistributionsTotalCents: NonNegativeCentsSchema.optional(),
  cooperativeDistributionsTaxableCents: zeroCents,
  agProgramPaymentsTotalCents: NonNegativeCentsSchema.optional(),
  agProgramPaymentsTaxableCents: zeroCents,
  cccLoansElectionCents: zeroCents,
  cccLoansForfeitedCents: NonNegativeCentsSchema.optional(),
  cccLoansForfeitedTaxableCents: zeroCents,
  cropInsuranceProceedsCents: zeroCents,
  customHireIncomeCents: zeroCents,
  otherIncomeCents: zeroCents,
  beginningInventoryCents: zeroCents,
  costOfPurchasesCents: zeroCents,
  endingInventoryCents: zeroCents,
});

const ScheduleFInputSchema = z.object({
  owner: ownerSchema.default("primary"),
  principalCropOrActivity: optText,
  activityCode: optText,
  accountingMethod: z.enum(["cash", "accrual"]).default("cash"),
  materialParticipation: z.boolean().default(true),
  livestockResaleSalesCents: zeroCents,
  livestockResaleCostCents: zeroCents,
  raisedProductsSalesCents: zeroCents,
  cooperativeDistributionsCents: zeroCents,
  agProgramPaymentsCents: zeroCents,
  otherFarmIncomeCents: zeroCents,
  accrualPartIII: ScheduleFAccrualPartIIISchema.optional(),
  conservationExpensesCents: zeroCents,
  priorConservationCarryforwardCents: zeroCents,
  otherFarmExpensesCents: zeroCents,
  allInvestmentAtRisk: z.boolean().default(true),
});
export type ScheduleFInput = z.infer<typeof ScheduleFInputSchema>;

const ScheduleJInputSchema = z.object({
  electedFarmIncomeCents: zeroCents,
  electedCapitalGainCents: zeroCents,
  electedUnrecapturedSection1250GainCents: zeroCents,
  baseYear1TaxableIncomeCents: signedZeroCents,
  baseYear1TaxCents: zeroCents,
  baseYear1FilingStatus: FilingStatusSchema.optional(),
  baseYear1NetCapitalGainCents: zeroCents,
  baseYear1UnrecapturedSection1250GainCents: zeroCents,
  baseYear1Rate28GainCents: zeroCents,
  baseYear2TaxableIncomeCents: signedZeroCents,
  baseYear2TaxCents: zeroCents,
  baseYear2FilingStatus: FilingStatusSchema.optional(),
  baseYear2NetCapitalGainCents: zeroCents,
  baseYear2UnrecapturedSection1250GainCents: zeroCents,
  baseYear2Rate28GainCents: zeroCents,
  baseYear3TaxableIncomeCents: signedZeroCents,
  baseYear3TaxCents: zeroCents,
  baseYear3FilingStatus: FilingStatusSchema.optional(),
  baseYear3NetCapitalGainCents: zeroCents,
  baseYear3UnrecapturedSection1250GainCents: zeroCents,
  baseYear3Rate28GainCents: zeroCents,
});
export type ScheduleJInput = z.infer<typeof ScheduleJInputSchema>;

const StatutoryExclusionsInputSchema = z.object({
  personalInjurySettlementCents: zeroCents,
  personalInjuryPunitiveOrInterestCents: zeroCents,
  vaDisabilityPayCents: zeroCents,
  fosterCarePaymentsCents: zeroCents,
  accountablePlanTravelStipendsCents: zeroCents,
  cardRewardsAndMilesCents: zeroCents,
  nonPurchaseBankOrReferralBonusCents: zeroCents,
  reportedInTaxableIncome: falseBool,
});
export type StatutoryExclusionsInput = z.infer<typeof StatutoryExclusionsInputSchema>;

export const SPECIAL_CASES_INPUT_FIELDS = {
  form2106: Form2106InputSchema.optional(),
  form3903: Form3903InputSchema.optional(),
  legalFeeAdjustments: LegalFeeAdjustmentInputSchema.optional(),
  irc1341Repayment: Irc1341RepaymentInputSchema.optional(),
  clergyTax: ClergyTaxInputSchema.optional(),
  scheduleF: ScheduleFInputSchema.optional(),
  scheduleJ: ScheduleJInputSchema.optional(),
  statutoryExclusions: StatutoryExclusionsInputSchema.optional(),
} as const;
