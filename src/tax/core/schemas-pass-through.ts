import { z } from "zod";
import { falseBool, nonEmpty, optText, signedZeroCents, zeroCents } from "./schemas-primitives.js";

export const BASIS_LOSS_CATEGORIES = [
  "ordinaryBusiness",
  "netRentalRealEstate",
  "otherNetRental",
  "netCapital",
  "netSection1231",
  "other",
  "section179",
  "charitable",
  "investmentInterest",
  "section59e",
  "otherDeductions",
  "foreignTaxes",
] as const;
export type BasisLossCategory = (typeof BASIS_LOSS_CATEGORIES)[number];

const MAX_PASS_THROUGH_ENTITIES = 100;
const id = z.string().trim().min(1).max(120);
const LossItemSchema = z.strictObject({ currentCents: zeroCents, carryoverCents: zeroCents });
const LossItemsSchema = z.partialRecord(z.enum(BASIS_LOSS_CATEGORIES), LossItemSchema).default({});

export const SCORP_INCREASE_FIELDS = [
  "ordinaryBusinessIncomeCents",
  "netRentalRealEstateIncomeCents",
  "otherNetRentalIncomeCents",
  "interestIncomeCents",
  "ordinaryDividendsCents",
  "royaltiesCents",
  "netCapitalGainCents",
  "netSection1231GainCents",
  "otherIncomeCents",
  "excessDepletionCents",
  "taxExemptIncomeCents",
  "businessCreditRecaptureCents",
  "otherIncreasesCents",
] as const;

const IncreasesSchema = z.partialRecord(z.enum(SCORP_INCREASE_FIELDS), zeroCents).default({});

const ShareholderLoanSchema = z.strictObject({
  id,
  kind: z.enum(["formal_note", "open_account", "guarantee"]).default("formal_note"),
  beginningBalanceCents: zeroCents,
  additionalLoansCents: zeroCents,
  repaymentCents: zeroCents,
  beginningDebtBasisCents: zeroCents,
  heldOverOneYear: z.boolean().default(true),
});
export type ShareholderLoan = z.infer<typeof ShareholderLoanSchema>;

export const SCorpBasisInputSchema = z.strictObject({
  id,
  entityName: nonEmpty,
  k1Id: optText,
  beginningStockBasisCents: zeroCents,
  capitalContributionsCents: zeroCents,
  stockHeldOverOneYear: z.boolean().default(true),
  increases: IncreasesSchema,
  distributionsCents: zeroCents,
  nondeductibleExpensesCents: zeroCents,
  oilGasDepletionCents: zeroCents,
  businessCreditBasisReductionCents: zeroCents,
  nondeductibleCarryoverCents: zeroCents,
  otherDecreasesCents: zeroCents,
  losses: LossItemsSchema,
  loans: z.array(ShareholderLoanSchema).max(20).default([]),
  electLossesBeforeNondeductible: falseBool,
});
export type SCorpBasisInput = z.infer<typeof SCorpBasisInputSchema>;

export const PartnershipBasisInputSchema = z.strictObject({
  id,
  entityName: nonEmpty,
  k1Id: optText,
  beginningBasisCents: zeroCents,
  contributionsCents: zeroCents,
  liabilityIncreaseCents: zeroCents,
  liabilityDecreaseCents: zeroCents,
  incomeCents: zeroCents,
  distributionsCents: zeroCents,
  nondeductibleExpensesCents: zeroCents,
  losses: LossItemsSchema,
  interestHeldOverOneYear: z.boolean().default(true),
});
export type PartnershipBasisInput = z.infer<typeof PartnershipBasisInputSchema>;

const AtRiskCarryoverBreakdownSchema = z.strictObject({
  capitalCents: zeroCents,
  section1231Cents: zeroCents,
  ordinaryCents: zeroCents,
  taxPreferenceCents: zeroCents,
});
export type AtRiskTierTotals = z.infer<typeof AtRiskCarryoverBreakdownSchema>;

export const AtRiskActivityInputSchema = z.strictObject({
  id,
  activityName: nonEmpty,
  k1Id: optText,
  ordinaryIncomeCents: signedZeroCents,
  dispositionGainLossCents: signedZeroCents,
  section1231LossCents: zeroCents,
  otherIncomeCents: zeroCents,
  otherDeductionsCents: zeroCents,
  taxPreferenceDeductionsCents: zeroCents,
  priorYearNondeductibleCents: zeroCents,
  priorYearCarryovers: AtRiskCarryoverBreakdownSchema.optional(),
  beginningAtRiskCents: zeroCents,
  increasesCents: zeroCents,
  decreasesCents: zeroCents,
  priorLossesAllowedCents: zeroCents,
  priorRecaptureCents: zeroCents,
});
export type AtRiskActivityInput = z.infer<typeof AtRiskActivityInputSchema>;

export const PASS_THROUGH_BASIS_FIELDS = {
  sCorpBases: z.array(SCorpBasisInputSchema).max(MAX_PASS_THROUGH_ENTITIES).optional(),
  partnershipBases: z.array(PartnershipBasisInputSchema).max(MAX_PASS_THROUGH_ENTITIES).optional(),
  atRiskActivities: z.array(AtRiskActivityInputSchema).max(MAX_PASS_THROUGH_ENTITIES).optional(),
} as const;
