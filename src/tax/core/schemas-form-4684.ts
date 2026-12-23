import { z } from "zod";

const MAX_SAFE_CENTS = 9_999_999_999_999;
const nonNegCents = z.number().int().min(0).max(MAX_SAFE_CENTS);
const zeroCents = nonNegCents.default(0);
const falseBool = z.boolean().default(false);
const optText = z.string().trim().max(120).optional();
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .optional();

export const SecondHomeBoatOrRvSchema = z.object({
  interestCents: zeroCents,
  averageBalanceCents: zeroCents,
  preDec2017Grandfathered: falseBool,
  hasSleepingSpace: falseBool,
  hasCookingFacilities: falseBool,
  hasToiletFacilities: falseBool,
  rentedDuringYear: falseBool,
  personalUseDays: z.number().int().min(0).max(366).default(0),
  rentalDays: z.number().int().min(0).max(366).default(0),
});
export type SecondHomeBoatOrRvInput = z.infer<typeof SecondHomeBoatOrRvSchema>;

const Form4684SectionAPropertySchema = z.object({
  description: optText,
  dateAcquired: isoDate,
  costOrAdjustedBasisCents: zeroCents,
  insuranceOrReimbursementCents: zeroCents,
  fmvBeforeCents: zeroCents,
  fmvAfterCents: zeroCents,
});

const Form4684SectionAEventSchema = z.object({
  description: optText,
  disasterDate: isoDate,
  femaDisasterCode: z.string().trim().max(32).optional(),
  federallyDeclaredDisaster: z.boolean().default(true),
  stateDeclaredDisaster: falseBool,
  isQualifiedDisasterLoss: falseBool,
  electPriorYear165i: falseBool,
  irc139ReliefCents: zeroCents,
  insuranceIncludesIrc139Relief: falseBool,
  properties: z.array(Form4684SectionAPropertySchema).min(1).max(20),
});
export type Form4684SectionAEventInput = z.infer<typeof Form4684SectionAEventSchema>;

const Form4684SectionBEventSchema = z.object({
  description: optText,
  dateAcquired: isoDate,
  discoveryYear: z.number().int().min(1990).max(2100).optional(),
  costOrAdjustedBasisCents: zeroCents,
  insuranceOrReimbursementCents: zeroCents,
  fmvBeforeCents: zeroCents,
  fmvAfterCents: zeroCents,
  isTotalLossOrTheft: z.boolean().default(true),
  holdingPeriod: z.enum(["short", "long"]).default("long"),
  propertyCategory: z.enum(["income_producing", "business"]).default("income_producing"),
  profitMotivated: z.boolean().default(true),
});
export type Form4684SectionBEventInput = z.infer<typeof Form4684SectionBEventSchema>;

export const Form4684InputSchema = z.object({
  sectionAEvents: z.array(Form4684SectionAEventSchema).max(20).default([]),
  sectionBEvents: z.array(Form4684SectionBEventSchema).max(20).default([]),
  irc139DisasterReliefCents: zeroCents,
});
export type Form4684Input = z.infer<typeof Form4684InputSchema>;

const InvoluntaryConversionPropertyTypeSchema = z.enum([
  "principal_residence",
  "business_or_investment",
  "condemned_real_property",
  "other_personal",
]);
export type InvoluntaryConversionPropertyType = z.infer<typeof InvoluntaryConversionPropertyTypeSchema>;

export const InvoluntaryConversionInputSchema = z.object({
  description: optText,
  propertyType: InvoluntaryConversionPropertyTypeSchema.default("principal_residence"),
  isFederallyDeclaredDisaster: z.boolean().default(true),
  conversionYear: z.number().int().min(1990).max(2100).optional(),
  insuranceOrCondemnationProceedsCents: zeroCents,
  unscheduledContentsProceedsCents: zeroCents,
  adjustedBasisCents: zeroCents,
  conversionExpensesCents: zeroCents,
  replacementPropertyCostCents: zeroCents,
  electDeferral: z.boolean().default(true),
  term: z.enum(["long", "short"]).default("long"),
  irc121ExclusionCents: nonNegCents.optional(),
});
export type InvoluntaryConversionInput = z.infer<typeof InvoluntaryConversionInputSchema>;
