import { z } from "zod";
import { Form4684InputSchema, InvoluntaryConversionInputSchema } from "./schemas-form-4684.js";
import { falseBool, monthCount, NonNegativeCentsSchema, nonEmpty, optText, ownerSchema, zeroCents } from "./schemas-forms.js";
import { ABLE_TO_WORK_CONTRIBUTOR_FIELDS, HEALTH_GIVING_INPUT_FIELDS } from "./schemas-health-giving.js";
import { FORM_4562_VEHICLE_COSTSEG_FIELDS } from "./schemas-safe-harbors.js";

export * from "./schemas-form-4684.js";

export const Form2555ManualInputSchema = z.object({
  foreignEarnedIncomeExclusionCents: zeroCents,
  foreignHousingExclusionCents: zeroCents,
  foreignHousingDeductionCents: zeroCents,
  disallowedDeductionsCents: zeroCents,
});

const EducatorExpensesInputSchema = z.object({
  primaryExpensesCents: zeroCents,
  spouseExpensesCents: zeroCents,
  primaryEligibleEducator: z.boolean().default(true),
  spouseEligibleEducator: z.boolean().default(true),
});
export type EducatorExpensesInput = z.infer<typeof EducatorExpensesInputSchema>;

const StudentLoanInterestInputSchema = z.object({
  interestPaidCents: zeroCents.describe(
    "Manual student loan interest paid in integer cents. Enter either form1098Es[] or this field, not both (amounts are summed and may double-count).",
  ),
  spouseInterestPaidCents: NonNegativeCentsSchema.optional(),
  owner: ownerSchema.optional(),
  form1098EReceived: falseBool,
  disqualified: falseBool,
});
export type StudentLoanInterestInput = z.infer<typeof StudentLoanInterestInputSchema>;

const SaversContributorSchema = z.object({
  contributionsCents: zeroCents,
  distributionsCents: zeroCents,
  ineligible: falseBool,
  ...ABLE_TO_WORK_CONTRIBUTOR_FIELDS,
});
export type SaversContributor = z.infer<typeof SaversContributorSchema>;

const SaversCreditInputSchema = z.object({ primary: SaversContributorSchema, spouse: SaversContributorSchema.optional() });
export type SaversCreditInput = z.infer<typeof SaversCreditInputSchema>;

const AdoptionChildSchema = z.object({
  id: nonEmpty,
  specialNeedsFinalized: falseBool,
  qualifiedExpensesCents: zeroCents,
  priorYearExpensesCents: zeroCents,
  maxCreditShareCents: NonNegativeCentsSchema.optional(),
});

const AdoptionCarryforwardSchema = z.object({
  originYear: z.number().int().min(1990).max(2100),
  amountCents: NonNegativeCentsSchema,
  fromPriorJointReturn: falseBool,
});

export const AdoptionCreditInputSchema = z.strictObject({
  children: z.array(AdoptionChildSchema).max(20).default([]),
  carryforwards: z.array(AdoptionCarryforwardSchema).max(10).default([]),
  mfsLivedApartException: falseBool.describe(
    "Set true for married filing separately returns meeting the IRC 23(f)(1) / 21(e)(4) lived-apart exception (lived apart from spouse during the last 6 months, eligible child lived in your home over half the year, and you paid over half the cost of keeping up the home).",
  ),
});
export type AdoptionCreditInput = z.infer<typeof AdoptionCreditInputSchema>;

const Form8829MethodSchema = z.enum(["simplified", "regular"]);
export type Form8829Method = z.infer<typeof Form8829MethodSchema>;

const HomeOfficeInputSchema = z.object({
  method: Form8829MethodSchema.optional(),
  squareFeet: z.number().int().min(0).max(100_000).default(0),
  totalHomeSquareFeet: z.number().int().min(0).max(1_000_000).optional(),
  owner: ownerSchema.optional(),
  directCasualtyLossesCents: NonNegativeCentsSchema.optional(),
  indirectCasualtyLossesCents: NonNegativeCentsSchema.optional(),
  directMortgageInterestCents: NonNegativeCentsSchema.optional(),
  indirectMortgageInterestCents: NonNegativeCentsSchema.optional(),
  directRealEstateTaxesCents: NonNegativeCentsSchema.optional(),
  indirectRealEstateTaxesCents: NonNegativeCentsSchema.optional(),
  directExcessMortgageInterestCents: NonNegativeCentsSchema.optional(),
  indirectExcessMortgageInterestCents: NonNegativeCentsSchema.optional(),
  directExcessRealEstateTaxesCents: NonNegativeCentsSchema.optional(),
  indirectExcessRealEstateTaxesCents: NonNegativeCentsSchema.optional(),
  directInsuranceCents: NonNegativeCentsSchema.optional(),
  indirectInsuranceCents: NonNegativeCentsSchema.optional(),
  directRentCents: NonNegativeCentsSchema.optional(),
  indirectRentCents: NonNegativeCentsSchema.optional(),
  directRepairsCents: NonNegativeCentsSchema.optional(),
  indirectRepairsCents: NonNegativeCentsSchema.optional(),
  directUtilitiesCents: NonNegativeCentsSchema.optional(),
  indirectUtilitiesCents: NonNegativeCentsSchema.optional(),
  directOtherExpensesCents: NonNegativeCentsSchema.optional(),
  indirectOtherExpensesCents: NonNegativeCentsSchema.optional(),
  priorYearOperatingCarryoverCents: NonNegativeCentsSchema.optional(),
  excessCasualtyLossesCents: NonNegativeCentsSchema.optional(),
  priorYearDepreciationCarryoverCents: NonNegativeCentsSchema.optional(),
  casualtyLossPortionCents: NonNegativeCentsSchema.optional(),
  homeBasisOrFmvCents: NonNegativeCentsSchema.optional(),
  landValueCents: NonNegativeCentsSchema.optional(),
  depreciationPercent: z.number().min(0).max(100).optional(),
  depreciationAllowableCents: NonNegativeCentsSchema.optional(),
});
export type HomeOfficeInput = z.infer<typeof HomeOfficeInputSchema>;

const SeRetirementInputSchema = z.object({
  planType: z.enum(["sep_ira", "solo_401k"]).default("sep_ira"),
  owner: ownerSchema.optional(),
  scheduleCBusinessId: optText.describe(
    "Optional id or exact businessName of the sponsoring Schedule C entry in scheduleCBusinesses. Limits contributions to that business's net profit minus its proportionate share of the owner's deductible half of SE tax (IRC 404(a)(8), IRS Pub. 560). Omit to combine all SE earnings for the owner.",
  ),
  employerContributionCents: zeroCents,
  employeeDeferralCents: zeroCents,
});

const SeHealthInsuranceInputSchema = z.object({
  owner: ownerSchema.optional(),
  premiumsPaidCents: zeroCents,
  ltcPremiumsPaidCents: NonNegativeCentsSchema.optional(),
  ltcInsuredAge: z.number().int().min(0).max(130).optional(),
  employerSubsidizedPlanEligible: falseBool,
  eligibleMonths: monthCount.optional(),
});

const IraSpouseContributionSchema = z.object({
  traditionalContributionCents: zeroCents,
  rothContributionCents: zeroCents,
  coveredByWorkplacePlan: z.boolean().optional(),
  age: z.number().int().min(0).max(130).optional(),
  age50OrOlder: z.boolean().optional(),
  taxableCompensationOverrideCents: NonNegativeCentsSchema.optional(),
  seRetirementDeductionCents: zeroCents,
});
export type IraSpouseContribution = z.infer<typeof IraSpouseContributionSchema>;

const IraDeductionInputSchema = z.object({
  primary: IraSpouseContributionSchema.optional(),
  spouse: IraSpouseContributionSchema.optional(),
  spouseCoveredByWorkplacePlan: z.boolean().optional(),
  foreignEarnedIncomeExclusionCents: zeroCents,
  foreignHousingExclusionOrDeductionCents: zeroCents,
  excludedSavingsBondInterestCents: zeroCents,
  excludedEmployerAdoptionBenefitsCents: zeroCents,
});

const QcdSpouseInputSchema = z.object({
  distributionCents: zeroCents,
  age70HalfOrOlder: z.boolean().optional(),
  postAge70HalfDeductibleIraCents: zeroCents,
  priorReducedQcdCents: zeroCents,
  splitInterestDistributionCents: NonNegativeCentsSchema.optional(),
  splitInterestElection: z.boolean().optional(),
  priorSplitInterestElectionUsed: z.boolean().optional(),
});
export type QcdSpouseInput = z.infer<typeof QcdSpouseInputSchema>;

const QcdInputSchema = z.object({
  primary: QcdSpouseInputSchema.optional(),
  spouse: QcdSpouseInputSchema.optional(),
  charitableCashIncludesQcd: z.boolean().optional(),
});

const HomeSalePartialReasonSchema = z.enum(["none", "job_change", "health", "unforeseen_circumstances"]);
export type HomeSalePartialReason = z.infer<typeof HomeSalePartialReasonSchema>;

const HomeSaleInputSchema = z.object({
  salePriceCents: NonNegativeCentsSchema,
  sellingExpensesCents: zeroCents,
  adjustedBasisCents: NonNegativeCentsSchema,
  unrecapturedSection1250GainCents: zeroCents,
  ownershipMonths: z.number().int().min(0).max(180).default(0),
  useMonths: z.number().int().min(0).max(180).default(0),
  qualifyingDays: z.number().int().min(0).max(1826).optional(),
  priorExclusionWithinTwoYears: falseBool,
  monthsSincePriorExclusion: z.number().int().min(0).max(24).optional(),
  spouseOwnershipMonths: z.number().int().min(0).max(180).optional(),
  spouseUseMonths: z.number().int().min(0).max(180).optional(),
  spouseQualifyingDays: z.number().int().min(0).max(1826).optional(),
  spousePriorExclusionWithinTwoYears: falseBool,
  spouseMonthsSincePriorExclusion: z.number().int().min(0).max(24).optional(),
  partialExclusionReason: HomeSalePartialReasonSchema.default("none"),
  soldWithinTwoYearsOfSpouseDeath: falseBool,
  survivingSpouseMetJointRequirementsBeforeDeath: falseBool,
  bothSpousesMeetUseTest: z.boolean().optional(),
  incapableOfSelfCareInLicensedFacility: falseBool,
  careFacilityMonths: z.number().int().min(0).max(60).default(0),
  spouseIncapableOfSelfCareInLicensedFacility: falseBool,
  spouseCareFacilityMonths: z.number().int().min(0).max(60).default(0),
  militaryExtendedDutySuspensionMonths: z.number().int().min(0).max(120).default(0),
  holdingPeriodMonths: z.number().int().min(0).max(1200).optional(),
  isShortTerm: z.boolean().optional(),
  nonqualifiedUseDays: z.number().int().min(0).default(0),
  totalOwnershipDays: z.number().int().min(0).optional(),
});
export type HomeSaleInput = z.infer<typeof HomeSaleInputSchema>;

const Form8396InputSchema = z.object({
  mortgageInterestPaidCents: zeroCents,
  certificateCreditRatePercent: z.number().min(0).max(100).default(0),
  ownershipSharePercent: z.number().min(0).max(100).optional(),
  itemizedSubtotalIncludesMccReduction: falseBool,
  carryforwardFromThreeYearsAgoCents: zeroCents,
  carryforwardFromTwoYearsAgoCents: zeroCents,
  carryforwardFromOneYearAgoCents: zeroCents,
});
export type Form8396Input = z.infer<typeof Form8396InputSchema>;

const DeferralPropertyTypeSchema = z.enum(["capital", "section1231"]);
export type DeferralPropertyType = z.infer<typeof DeferralPropertyTypeSchema>;

const DeferralTermSchema = z.enum(["long", "short"]);
export type DeferralTerm = z.infer<typeof DeferralTermSchema>;

const Form6252InputSchema = z.object({
  description: z.string().max(200).optional(),
  sellingPriceCents: zeroCents,
  mortgagesAssumedCents: zeroCents,
  adjustedBasisCents: zeroCents,
  sellingExpensesCents: zeroCents,
  depreciationRecaptureCents: zeroCents,
  paymentsReceivedCurrentYearCents: zeroCents,
  priorYearPaymentsReceivedCents: zeroCents,
  isYearOfSale: z.boolean().default(true),
  term: DeferralTermSchema.default("long"),
  propertyType: DeferralPropertyTypeSchema.default("capital"),
  unrecapturedSection1250GainCents: zeroCents,
  rate28GainCents: zeroCents,
  relatedParty: falseBool,
  priorYearGrossProfitRatio: z.number().min(0).max(1).optional(),
  priorYearGrossProfitPercent: z.number().min(0).max(100).optional(),
});
export type Form6252Input = z.infer<typeof Form6252InputSchema>;

const Form8824InputSchema = z.object({
  description: z.string().max(200).optional(),
  relinquishedBasisCents: zeroCents,
  likeKindFmvReceivedCents: zeroCents,
  cashBootReceivedCents: zeroCents,
  bootPaidCents: zeroCents,
  liabilitiesRelievedCents: zeroCents,
  liabilitiesAssumedCents: zeroCents,
  exchangeExpensesCents: zeroCents,
  propertyType: DeferralPropertyTypeSchema.default("section1231"),
  term: DeferralTermSchema.default("long"),
  isRealProperty: z.boolean().default(true),
  relatedParty: falseBool,
  combinedSection121Exclusion: falseBool,
  section121ExclusionCapCents: NonNegativeCentsSchema.optional(),
  depreciationRecaptureCents: zeroCents,
  unrecapturedSection1250GainCents: zeroCents,
});
export type Form8824Input = z.infer<typeof Form8824InputSchema>;

const Form4562RecoveryPeriodSchema = z.union([
  z.literal(3),
  z.literal(5),
  z.literal(7),
  z.literal(10),
  z.literal(15),
  z.literal(20),
  z.literal(27.5),
  z.literal(39),
]);
export type Form4562RecoveryPeriod = z.infer<typeof Form4562RecoveryPeriodSchema>;

const Form4562ConventionSchema = z.enum(["HY", "MQ", "MM"]);
export type Form4562Convention = z.infer<typeof Form4562ConventionSchema>;

const Form4562MethodSchema = z.enum(["200DB", "150DB", "SL"]);
export type Form4562Method = z.infer<typeof Form4562MethodSchema>;

const Form4562BonusElectionSchema = z.enum(["none", "40_percent"]);

const Form4562AssetInputSchema = z.object({
  description: z.string().trim().max(120).optional(),
  activity: z.enum(["scheduleC", "scheduleE"]).default("scheduleC"),
  activityIndex: z.number().int().min(0).max(500).optional(),
  owner: ownerSchema.optional(),
  costBasisCents: NonNegativeCentsSchema,
  businessUsePercent: z.number().min(0).max(100).default(100),
  placedInServiceDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  placedInServiceYear: z.number().int().min(1980).max(2100).optional(),
  acquisitionDate: z.iso.date().optional(),
  bonusElection: Form4562BonusElectionSchema.optional(),
  recoveryPeriodYears: Form4562RecoveryPeriodSchema,
  convention: Form4562ConventionSchema.optional(),
  method: Form4562MethodSchema.optional(),
  section179ElectedCents: zeroCents,
  bonusEligible: falseBool,
  priorYearSection179CarryforwardCents: zeroCents,
  priorDepreciationCents: zeroCents,
  priorExpensingCents: NonNegativeCentsSchema.optional(),
  ...FORM_4562_VEHICLE_COSTSEG_FIELDS,
});
export type Form4562AssetInput = z.infer<typeof Form4562AssetInputSchema>;

const Form4562InputSchema = z.object({
  assets: z.array(Form4562AssetInputSchema).max(200).default([]),
  priorYearSection179CarryforwardCents: zeroCents,
  includeW2WagesInSection179Limit: z.boolean().default(true),
});
export type Form4562Input = z.infer<typeof Form4562InputSchema>;

const Form8815InputSchema = z.object({
  totalProceedsCents: zeroCents,
  interestRedeemedCents: zeroCents,
  qualifiedHigherEducationExpensesCents: zeroCents,
  nontaxableEducationalBenefitsCents: zeroCents,
  ownerAge24BeforeIssue: z.boolean().default(true),
  foreignEarnedIncomeExclusionCents: zeroCents,
  foreignHousingExclusionOrDeductionCents: zeroCents,
  excludedEmployerAdoptionBenefitsCents: zeroCents,
});
export type Form8815Input = z.infer<typeof Form8815InputSchema>;

export const Form5695InputSchema = z.object({
  solarElectricCostCents: zeroCents,
  solarWaterHeatingCostCents: zeroCents,
  smallWindEnergyCostCents: zeroCents,
  geothermalHeatPumpCostCents: zeroCents,
  batteryStorageCostCents: zeroCents,
  batteryStorageAtLeast3Kwh: z.boolean().default(true),
  batteryStorageCapacityKwh: z.number().min(0).max(10_000).optional(),
  fuelCellCostCents: zeroCents,
  fuelCellCapacityKw: z.number().min(0).max(1_000).default(0),
  fuelCellMainHomeInUs: z.boolean().default(true),
  priorYearCarryforwardCents: zeroCents,
  mainHomeInUs: z.boolean().default(true),
  originalUser: z.boolean().default(true),
  expectedUseAtLeast5Years: z.boolean().default(true),
  relatedToNewConstruction: falseBool,
  insulationAndAirSealingCostCents: zeroCents,
  exteriorDoorCostsCents: z.array(NonNegativeCentsSchema).max(50).default([]),
  exteriorDoorsCostCents: zeroCents,
  exteriorDoorCount: z.number().int().min(0).max(50).optional(),
  windowsAndSkylightsCostCents: zeroCents,
  residenceInUs: z.boolean().default(true),
  originallyPlacedInServiceByTaxpayer: z.boolean().default(true),
  centralAirConditionerCostCents: zeroCents,
  waterHeaterCostCents: zeroCents,
  furnaceOrBoilerCostCents: zeroCents,
  electricalPanelCostCents: zeroCents,
  electricalPanelEnabledPropertyInstalled: falseBool,
  homeEnergyAuditCostCents: zeroCents,
  homeEnergyAuditCertified: z.boolean().default(true),
  heatPumpCostCents: zeroCents,
  heatPumpWaterHeaterCostCents: zeroCents,
  biomassStoveOrBoilerCostCents: zeroCents,
  priorYearLifetimeSection25cCreditCents: zeroCents,
  priorYearLifetimeWindowsCreditCents: zeroCents,
});
export type Form5695Input = z.infer<typeof Form5695InputSchema>;

export const INDIVIDUAL_BREAKS_INPUT_FIELDS = {
  educatorExpenses: EducatorExpensesInputSchema.optional(),
  iraDeduction: IraDeductionInputSchema.optional(),
  qcd: QcdInputSchema.optional(),
  studentLoanInterest: StudentLoanInterestInputSchema.optional().describe(
    "Student loan interest deduction facts (integer cents). Enter either form1098Es[] or studentLoanInterest.interestPaidCents, not both.",
  ),
  saversCredit: SaversCreditInputSchema.optional(),
  adoptionCredit: AdoptionCreditInputSchema.optional(),
  homeOffice: HomeOfficeInputSchema.optional().describe(
    "Home office deduction facts for Schedule C (Form 8829 or simplified method). Amounts are integer cents.",
  ),
  seRetirement: SeRetirementInputSchema.optional().describe(
    "Self-employed retirement plan (SEP-IRA, SIMPLE, Solo 401(k)) contribution facts. Amounts are integer cents. Set scheduleCBusinessId to an entry's id or businessName in scheduleCBusinesses when only one business established the plan.",
  ),
  seHealthInsurance: SeHealthInsuranceInputSchema.optional(),
  homeSale: HomeSaleInputSchema.optional(),
  form8396: Form8396InputSchema.optional(),
  form4562: Form4562InputSchema.optional(),
  form5695: Form5695InputSchema.optional(),
  form6252: Form6252InputSchema.optional(),
  form8815: Form8815InputSchema.optional(),
  form8824: Form8824InputSchema.optional(),
  form4684: Form4684InputSchema.optional(),
  involuntaryConversion: InvoluntaryConversionInputSchema.optional(),
  investmentInterestExpenseCents: NonNegativeCentsSchema.optional(),
  priorYearInvestmentInterestCarryforwardCents: NonNegativeCentsSchema.optional(),
  electQualifiedDividendsAndLtcgCents: NonNegativeCentsSchema.optional(),
  ...HEALTH_GIVING_INPUT_FIELDS,
} as const;

export * from "./schemas-health-giving.js";
