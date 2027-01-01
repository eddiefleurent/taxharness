import { z } from "zod";
import { falseBool, NonNegativeCentsSchema, ownerSchema, zeroCents } from "./schemas-forms.js";
import { FORM_4562_VEHICLE_COSTSEG_FIELDS } from "./schemas-safe-harbors.js";

export const Form8396InputSchema = z.object({
  mortgageInterestPaidCents: zeroCents,
  certificateCreditRatePercent: z
    .number()
    .min(0)
    .max(100)
    .default(0)
    .describe("Mortgage Credit Certificate (MCC) credit rate on a 0-100 percentage scale (20% = 20)."),
  ownershipSharePercent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe("Taxpayer ownership share of the home on a 0-100 percentage scale (50% = 50, 100% = 100)."),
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

export const Form6252InputSchema = z.object({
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
  priorYearGrossProfitRatio: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe(
      "Prior-year installment sale gross profit ratio as a 0-1 decimal fraction (50% = 0.5). Use either this or priorYearGrossProfitPercent.",
    ),
  priorYearGrossProfitPercent: z
    .number()
    .min(0)
    .max(100)
    .optional()
    .describe(
      "Prior-year installment sale gross profit percentage on a 0-100 scale (50% = 50). Use either this or priorYearGrossProfitRatio.",
    ),
});
export type Form6252Input = z.infer<typeof Form6252InputSchema>;

export const Form8824InputSchema = z.object({
  description: z.string().max(200).optional(),
  relinquishedBasisCents: zeroCents,
  likeKindFmvReceivedCents: zeroCents,
  cashBootReceivedCents: zeroCents,
  bootPaidCents: zeroCents,
  liabilitiesRelievedCents: zeroCents,
  liabilitiesAssumedCents: zeroCents,
  exchangeExpensesCents: zeroCents,
  propertyType: DeferralPropertyTypeSchema.optional(),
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
  businessUsePercent: z
    .number()
    .min(0)
    .max(100)
    .default(100)
    .describe("Asset business-use percentage on a 0-100 scale (80% = 80, 100% = 100)."),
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

export const Form4562InputSchema = z.object({
  assets: z.array(Form4562AssetInputSchema).max(200).default([]),
  priorYearSection179CarryforwardCents: zeroCents,
  includeW2WagesInSection179Limit: z.boolean().default(true),
});
export type Form4562Input = z.infer<typeof Form4562InputSchema>;
