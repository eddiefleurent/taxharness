import { z } from "zod";
import { NonNegativeCentsSchema, ownerSchema, zeroCents } from "./schemas-primitives.js";

const Form2555PersonSchema = z
  .strictObject({
    owner: ownerSchema.default("primary"),
    qualifyingTest: z.enum(["bona_fide_residence", "physical_presence"]),
    qualifyingDays: z.int().min(0).max(366),
    physicalPresenceFullDays: z.int().min(0).max(366).optional(),
    foreignEarnedWagesCents: zeroCents,
    foreignSelfEmploymentIncomeCents: zeroCents,
    housingExpensesCents: zeroCents,
    highCostLocalityLimitCents: NonNegativeCentsSchema.optional(),
    deductionsAllocableToExcludedIncomeCents: zeroCents,
    foreignTaxOnEarnedIncomeCents: zeroCents,
    priorHousingDeductionCarryforwardCents: zeroCents,
    electForeignEarnedIncomeExclusion: z.boolean().default(true),
    electHousingExclusion: z.boolean().default(true),
  })
  .refine((p) => p.qualifyingTest !== "physical_presence" || p.physicalPresenceFullDays !== undefined, {
    path: ["physicalPresenceFullDays"],
    message: "The physical presence test needs the full days abroad in the 12-month period.",
  });

const ForeignAssetSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(64),
    owner: z.enum(["primary", "spouse", "joint"]).default("primary"),
    kind: z.enum(["financial_account", "other_specified_asset"]).default("financial_account"),
    interest: z.enum(["financial_interest", "signature_authority_only"]).default("financial_interest"),
    countryCode: z
      .string()
      .regex(/^[A-Z]{2}$/, "Use the two-letter country code.")
      .optional(),
    maxValueCents: NonNegativeCentsSchema,
    yearEndValueCents: zeroCents,
    incomeCents: zeroCents,
  })
  .refine((a) => a.yearEndValueCents <= a.maxValueCents, {
    path: ["yearEndValueCents"],
    message: "The year-end value cannot exceed the highest value during the year.",
  })
  .refine((a) => a.kind === "financial_account" || a.interest === "financial_interest", {
    path: ["interest"],
    message: "Signature authority applies to financial accounts only.",
  });

const ForeignAssetsSchema = z.strictObject({
  assets: z.array(ForeignAssetSchema).max(200),
  livesAbroad: z.boolean().optional(),
  foreignTrustGrantorOrDistribution: z.boolean().default(false),
});

export const INTERNATIONAL_INPUT_FIELDS = {
  foreignAssets: ForeignAssetsSchema.optional(),
  foreignPassiveExpensesCents: NonNegativeCentsSchema.optional(),
  foreignGeneralExpensesCents: NonNegativeCentsSchema.optional(),
  foreignBranchExpensesCents: NonNegativeCentsSchema.optional(),
  foreignGeneralQdcgCents: NonNegativeCentsSchema.optional(),
  foreignBranchQdcgCents: NonNegativeCentsSchema.optional(),
  foreignSection951aQdcgCents: NonNegativeCentsSchema.optional(),
  foreignPassiveAssetsCents: NonNegativeCentsSchema.optional(),
  foreignGeneralAssetsCents: NonNegativeCentsSchema.optional(),
  foreignBranchAssetsCents: NonNegativeCentsSchema.optional(),
  foreignSection951aAssetsCents: NonNegativeCentsSchema.optional(),
  worldwideTotalAssetsCents: NonNegativeCentsSchema.optional(),
  foreignEarnedIncome: z
    .array(Form2555PersonSchema)
    .max(2)
    .refine((people) => new Set(people.map((p) => p.owner)).size === people.length, "Enter one Form 2555 per person.")
    .optional(),
} as const;
