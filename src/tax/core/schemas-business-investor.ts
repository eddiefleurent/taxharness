import { z } from "zod";
import { CentsSchema, falseBool, NonNegativeCentsSchema, nonEmpty, optText, signedZeroCents, zeroCents } from "./schemas-forms.js";

export const NolCarryforwardInputSchema = z.object({ post2017CarryforwardCents: zeroCents, pre2018CarryforwardCents: zeroCents });
export type NolCarryforwardInput = z.infer<typeof NolCarryforwardInputSchema>;

const Form6781ContractSchema = z.object({ id: optText, description: nonEmpty, lossCents: zeroCents, gainCents: zeroCents });

export const Form6781InputSchema = z.object({
  contracts: z.array(Form6781ContractSchema).max(50).default([]),
  netSection1256GainLossCents: signedZeroCents,
  form1099BAdjustmentsCents: signedZeroCents,
  mixedStraddleElection: falseBool,
  straddleByStraddleElection: falseBool,
  mixedStraddleAccountElection: falseBool,
});
export type Form6781Input = z.infer<typeof Form6781InputSchema>;

const Section1244LossEntrySchema = z.object({
  id: optText,
  description: nonEmpty,
  dateAcquired: optText,
  dateSold: optText,
  proceedsCents: NonNegativeCentsSchema,
  costBasisCents: NonNegativeCentsSchema,
  term: z.enum(["short", "long"]).default("long"),
});

export const Section1244InputSchema = z.object({ losses: z.array(Section1244LossEntrySchema).max(50).default([]) });
export type Section1244Input = z.infer<typeof Section1244InputSchema>;

export const Form982InputSchema = z.object({
  canceledDebtCents: zeroCents,
  liabilitiesBeforeDischargeCents: zeroCents,
  assetsFmvBeforeDischargeCents: zeroCents,
  title11Bankruptcy: falseBool,
  insolvency: z.boolean().default(false),
  qualifiedFarmIndebtedness: falseBool,
  qualifiedRealPropertyBusiness: falseBool,
  qualifiedPrincipalResidence: falseBool,
  studentLoanDeathOrDisability: falseBool,
  electBasisReductionFirst: falseBool,
  nolReductionCents: zeroCents,
  generalBusinessCreditReductionCents: zeroCents,
  minimumTaxCreditReductionCents: zeroCents,
  capitalLossCarryoverReductionCents: zeroCents,
  basisReductionCents: zeroCents,
  principalResidenceBasisReductionCents: zeroCents,
  passiveActivityLossReductionCents: zeroCents,
  foreignTaxCreditReductionCents: zeroCents,
});
export type Form982Input = z.infer<typeof Form982InputSchema>;

const Form1099CRecordSchema = z.object({
  creditor: z.string(),
  recipientName: z.string().optional(),
  accountLast4: z.string().optional(),
  corrected: z.boolean().optional(),
  documentIndex: z.number().int().nonnegative().optional(),
  pageIndex: z.number().int().nonnegative().optional(),
  box1DateOfIdentifiableEvent: z.string().optional(),
  box2AmountOfDebtDischargedCents: zeroCents,
  box3InterestIncludedCents: zeroCents,
  box4DebtDescription: z.string().optional(),
  box5PersonallyLiable: falseBool,
  box6IdentifiableEventCode: z.string().optional(),
  box7FairMarketValueOfPropertyCents: zeroCents,
});

export const ScheduleCStartupCostsSchema = z.object({
  totalCostCents: NonNegativeCentsSchema,
  placedInServiceDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  placedInServiceYear: z.number().int().min(1980).max(2100).optional(),
  priorAmortizationCents: zeroCents,
  description: optText,
});
export type ScheduleCStartupCosts = z.infer<typeof ScheduleCStartupCostsSchema>;

export const SCHEDULE_C_SPECIAL_FIELDS = { dotHoursOfServiceMeals: z.boolean().optional(), creativeExpenses263AhCents: zeroCents } as const;
const OpportunityZoneHoldingSchema = z.object({
  id: optText,
  qofEin: nonEmpty,
  dateAcquired: z.string().optional(),
  description: optText,
  code: optText,
  shortTermDeferredGainCents: zeroCents,
  longTermDeferredGainCents: zeroCents,
});
export type OpportunityZoneHolding = z.infer<typeof OpportunityZoneHoldingSchema>;

const OpportunityZoneInputSchema = z.object({
  beginningHoldings: z.array(OpportunityZoneHoldingSchema).max(50).default([]),
  currentYearDeferrals: z.array(OpportunityZoneHoldingSchema).max(50).default([]),
  inclusionEvents: z.array(OpportunityZoneHoldingSchema).max(50).default([]),
  endingHoldings: z.array(OpportunityZoneHoldingSchema).max(50).default([]),
});
export type OpportunityZoneInput = z.infer<typeof OpportunityZoneInputSchema>;

const WorthlessSecurityEntrySchema = z.object({
  id: optText,
  description: nonEmpty,
  dateAcquired: z.string().optional(),
  costBasisCents: NonNegativeCentsSchema,
  term: z.enum(["short", "long"]).optional(),
});
export type WorthlessSecurityEntry = z.infer<typeof WorthlessSecurityEntrySchema>;

const NonbusinessBadDebtEntrySchema = z.object({
  id: optText,
  debtorName: nonEmpty,
  description: optText,
  dateLoaned: z.string().optional(),
  basisCents: NonNegativeCentsSchema,
  collectionEfforts: optText,
});
export type NonbusinessBadDebtEntry = z.infer<typeof NonbusinessBadDebtEntrySchema>;

const TraderMtmAdjustmentSchema = z.object({
  id: optText,
  description: nonEmpty,
  dateAcquired: z.string().optional(),
  dateSold: z.string().optional(),
  proceedsCents: CentsSchema,
  costBasisCents: CentsSchema,
});

const TraderMtmInputSchema = z.object({
  hasSection475Election: falseBool,
  electionDate: z.string().optional(),
  adjustments: z.array(TraderMtmAdjustmentSchema).max(200).default([]),
});
export type TraderMtmInput = z.infer<typeof TraderMtmInputSchema>;

const OilGasPropertyInputSchema = z.object({
  id: optText,
  propertyName: nonEmpty,
  isWorkingInterest: z.boolean().default(true),
  limitedLiability: falseBool,
  grossIncomeCents: zeroCents,
  operatingExpensesCents: zeroCents,
  intangibleDrillingCostsCents: zeroCents,
  electIdcAmortization60Months: falseBool,
  costDepletionCents: zeroCents,
  adjustedBasisBeforeDepletionCents: zeroCents,
  isIndependentProducer: z.boolean().default(true),
  percentageDepletionRatePercent: z
    .number()
    .int()
    .min(0)
    .max(25)
    .default(15)
    .describe("Oil and gas percentage depletion rate on a 0-25 whole-percentage scale (15% = 15)."),
  priorDepletionCarryforwardCents: zeroCents,
});
export type OilGasPropertyInput = z.infer<typeof OilGasPropertyInputSchema>;

export const SCHEDULE_C_INVESTOR_FIELDS = { isTraderBusiness: falseBool, oilGas: OilGasPropertyInputSchema.optional() } as const;

const OilGasBreaksInputSchema = z.object({
  properties: z.array(OilGasPropertyInputSchema).max(50).default([]),
  taxableIncomeBeforeDepletionOverrideCents: NonNegativeCentsSchema.optional(),
});
export type OilGasBreaksInput = z.infer<typeof OilGasBreaksInputSchema>;

export const BUSINESS_INVESTOR_INPUT_FIELDS = {
  nolCarryforward: NolCarryforwardInputSchema.optional(),
  form6781: Form6781InputSchema.optional(),
  section1244: Section1244InputSchema.optional(),
  form982: Form982InputSchema.optional(),
  form1099Cs: z
    .array(Form1099CRecordSchema)
    .max(200)
    .optional()
    .describe("Form 1099-C cancellation-of-debt records already imported, used to sum distinct creditors and deduplicate re-uploads."),
  opportunityZones: OpportunityZoneInputSchema.optional(),
  worthlessSecurities: z.array(WorthlessSecurityEntrySchema).max(50).optional(),
  nonbusinessBadDebts: z.array(NonbusinessBadDebtEntrySchema).max(50).optional(),
  traderMtm: TraderMtmInputSchema.optional(),
  oilGasBreaks: OilGasBreaksInputSchema.optional(),
} as const;
