import { z } from "zod";
import {
  additionalStates,
  falseBool,
  NonNegativeCentsSchema,
  nonEmpty,
  ownerSchema,
  STATEMENT_LIFECYCLE_FIELDS,
  zeroCents,
} from "./schemas-forms.js";

const FORM_5329_EXCEPTION_CODES = ["01", "02", "06", "09", "11", "19", "20", "21", "22", "23", "24"] as const;
const Form5329ExceptionCodeSchema = z.enum(FORM_5329_EXCEPTION_CODES);
export type Form5329ExceptionCode = z.infer<typeof Form5329ExceptionCodeSchema>;

export const Form1099RSchema = z.object({
  id: nonEmpty,
  payer: nonEmpty,
  box1GrossDistributionCents: NonNegativeCentsSchema,
  box2aTaxableAmountCents: NonNegativeCentsSchema.optional(),
  box2bTaxableAmountNotDetermined: falseBool,
  box2bTotalDistribution: z.boolean().optional(),
  box4FedWithheldCents: zeroCents,
  box7DistributionCode: z.string().trim().toUpperCase().default("7"),
  rolloverCents: NonNegativeCentsSchema.optional().describe(
    "Portion of Box 1 rolled over within 60 days to another traditional IRA or qualified plan in integer cents (excluded from taxable income, Form 8606 Line 7, and early-distribution penalty; use box7DistributionCode G for direct rollovers).",
  ),
  iraSepSimple: falseBool.describe(
    "Check if Box 7 IRA/SEP/SIMPLE is checked. When form8606 or spouseForm8606 is present, non-conversion traditional IRA 1099-R Box 1 amounts (less rolloverCents) flow to Form 8606 Line 7 and override Box 2a.",
  ),
  isRothConversion: falseBool.describe(
    "True when this 1099-R reports a Roth IRA conversion (Form 8606 Line 8 instead of Line 7). For a single partly converted 1099-R, split it into separate distribution and conversion records so the converted portion is not counted in both Line 7 and Line 8.",
  ),
  earlyDistributionException: falseBool,
  governmentRetirementType: z
    .enum(["uniformed_services", "bailey", "other"])
    .optional()
    .describe(
      'For state returns: "uniformed_services" for military or other uniformed services retired pay and survivor benefits (North Carolina requires 20 years of service or medical retirement); "bailey" for a North Carolina, local or federal government plan where the retiree had five years of service by August 12, 1989; "other" when neither applies. North and South Carolina deduct these amounts.',
    ),
  earlyDistributionExceptionCode: Form5329ExceptionCodeSchema.optional(),
  distributionDate: z.iso.date().optional(),
  isPublicSafetyEmployee: z.boolean().optional(),
  publicSafetyYearsOfService: z.number().int().min(0).max(80).optional(),
  retiredPublicSafetyOfficer: z.boolean().optional(),
  publicSafetyHealthInsurancePremiumsCents: NonNegativeCentsSchema.optional(),
  priorHomebuyerExclusionUsedCents: NonNegativeCentsSchema.optional(),
  birthOrAdoptionChildCount: z.number().int().min(1).max(20).optional(),
  qualifiedDisasterRecoveryDistribution: z.boolean().optional(),
  disasterId: z.string().trim().min(1).max(80).optional(),
  priorDisasterExclusionUsedCents: NonNegativeCentsSchema.optional(),
  electOutOfThreeYearDisasterSpread: z.boolean().optional(),
  vestedPlanBalanceCents: NonNegativeCentsSchema.optional(),
  longTermCarePremiumsPaidCents: NonNegativeCentsSchema.optional(),
  recipientUnderAge59Half: z.boolean().optional(),
  disabilityBeforeMinimumRetirementAge: z.boolean().optional(),
  owner: ownerSchema.optional(),
  additionalStates,
  state: z.string().optional(),
  stateWithheldCents: NonNegativeCentsSchema.optional(),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099R = z.infer<typeof Form1099RSchema>;

const Form5329RmdInputSchema = z.object({
  requiredMinimumDistributionCents: zeroCents,
  actualDistributionCents: zeroCents,
  timelyCorrectedWithinTwoYears: falseBool,
  reasonableCauseWaiverCents: zeroCents,
});
export type Form5329RmdInput = z.infer<typeof Form5329RmdInputSchema>;

const Form5329TraditionalIraExcessInputSchema = z.object({
  priorYearExcessCents: zeroCents,
  taxableDistributionsCents: zeroCents,
  priorYearExcessDistributionsCents: zeroCents,
  currentYearExcessOverrideCents: NonNegativeCentsSchema.optional(),
  timelyWithdrawnExcessCents: zeroCents,
  yearEndTraditionalIraValueCents: NonNegativeCentsSchema.optional(),
});
export type Form5329TraditionalIraExcessInput = z.infer<typeof Form5329TraditionalIraExcessInputSchema>;

const Form5329RothIraExcessInputSchema = z.object({
  priorYearExcessCents: zeroCents,
  rothDistributionsCents: zeroCents,
  currentYearExcessOverrideCents: NonNegativeCentsSchema.optional(),
  timelyWithdrawnExcessCents: zeroCents,
  yearEndRothIraValueCents: NonNegativeCentsSchema.optional(),
});
export type Form5329RothIraExcessInput = z.infer<typeof Form5329RothIraExcessInputSchema>;

const Form5329InputSchema = z.object({
  primaryRmd: Form5329RmdInputSchema.optional(),
  spouseRmd: Form5329RmdInputSchema.optional(),
  primaryTraditionalIraExcess: Form5329TraditionalIraExcessInputSchema.optional(),
  spouseTraditionalIraExcess: Form5329TraditionalIraExcessInputSchema.optional(),
  primaryRothIraExcess: Form5329RothIraExcessInputSchema.optional(),
  spouseRothIraExcess: Form5329RothIraExcessInputSchema.optional(),
});
export type Form5329Input = z.infer<typeof Form5329InputSchema>;

export const FORM_5329_INPUT_FIELDS = { form5329: Form5329InputSchema.optional() };
