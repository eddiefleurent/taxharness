import { z } from "zod";
import { NonNegativeCentsSchema } from "./schemas-primitives.js";

const zeroCents = NonNegativeCentsSchema.default(0);
const falseBool = z.boolean().default(false);

const LtcInsuredRoleSchema = z.enum(["primary", "spouse", "dependent"]);

const LongTermCarePremiumItemSchema = z.object({
  owner: LtcInsuredRoleSchema.default("primary"),
  premiumsPaidCents: zeroCents,
  insuredAge: z.number().int().min(0).max(130).optional(),
  insuredId: z.string().trim().min(1).max(60).optional(),
  qualifiedContract: z.boolean().default(true),
});

const MedicalHomeImprovementItemSchema = z.object({
  description: z.string().trim().max(120).optional(),
  costCents: zeroCents,
  homeValueIncreaseCents: zeroCents,
  disabilityAccessibility: falseBool,
});

const AbleJurisdictionSchema = z.enum(["contiguous", "alaska", "hawaii"]);

export const ABLE_TO_WORK_CONTRIBUTOR_FIELDS = {
  ableContributionsCents: NonNegativeCentsSchema.optional(),
  ableDesignatedBeneficiary: z.boolean().optional(),
  ableToWorkEarnedIncomeCents: NonNegativeCentsSchema.optional(),
  ableEmployerPlanParticipant: z.boolean().optional(),
  ableJurisdiction: AbleJurisdictionSchema.optional(),
} as const;

const IllnessStatusSchema = z.enum(["none", "terminally_ill", "chronically_ill"]);
export type IllnessStatus = z.infer<typeof IllnessStatusSchema>;

export const AcceleratedDeathBenefitsInputSchema = z.object({
  grossBenefitsReceivedCents: zeroCents,
  grossLtcPaymentsCents: NonNegativeCentsSchema.optional(),
  qualifiedLtcPaymentsCents: NonNegativeCentsSchema.optional(),
  acceleratedDeathBenefitsCents: NonNegativeCentsSchema.optional(),
  illnessStatus: IllnessStatusSchema.default("none"),
  qualifiedLongTermCareCostsCents: zeroCents,
  reimbursementsCents: zeroCents,
  certifiedDays: z.number().int().min(0).max(366).default(0),
  isPerDiem: z.boolean().default(false),
  viaticalSettlementProviderLicensed: z.boolean().default(false),
  form1099LtcReceived: falseBool,
});
export type AcceleratedDeathBenefitsInput = z.infer<typeof AcceleratedDeathBenefitsInputSchema>;

const Form1099LtcRecordSchema = z.object({
  payer: z.string(),
  recipientName: z.string().optional(),
  accountLast4: z.string().optional(),
  corrected: z.boolean().optional(),
  documentIndex: z.number().int().nonnegative().optional(),
  pageIndex: z.number().int().nonnegative().optional(),
  box1GrossLtcBenefitsCents: zeroCents,
  box2AcceleratedDeathBenefitsCents: zeroCents,
  box3PerDiem: falseBool,
  box3ReimbursedAmount: falseBool,
  box4QualifiedContract: falseBool,
  box5ChronicallyIll: falseBool,
  box5TerminallyIll: falseBool,
  dateCertified: z.string().optional(),
});

const ConservationEasementInputSchema = z.object({
  fairMarketValueCents: zeroCents,
  qualifiedFarmerOrRancher: falseBool,
  priorYearCarryforwardCents: zeroCents,
});

const CharitableGiftAnnuityInputSchema = z.object({
  propertyType: z.enum(["cash", "appreciated_property"]).default("cash"),
  transferFmvCents: zeroCents,
  adjustedBasisCents: zeroCents,
  annuityPresentValueCents: zeroCents,
  longTermCapitalGainProperty: z.boolean().default(true),
});

const ResidenceRemainderInputSchema = z.object({
  certifiedRemainderValueCents: zeroCents,
  propertyFmvCents: zeroCents,
  adjustedBasisCents: zeroCents,
  heldLongTerm: z.boolean().default(true),
  qualifiedAppraisalObtained: z.boolean().default(true),
});

const MuseumArtGiftInputSchema = z.object({
  fairMarketValueCents: zeroCents,
  adjustedBasisCents: zeroCents,
  relatedUseCertified: z.boolean().default(true),
  heldLongTerm: z.boolean().default(true),
});

const LifeInsuranceGiftInputSchema = z.object({
  fairMarketValueCents: zeroCents,
  costBasisCents: zeroCents,
  charityIsOwnerAndBeneficiary: z.boolean().default(true),
});

export const SCHEDULE_A_HEALTH_GIVING_FIELDS = {
  longTermCarePremiums: z.array(LongTermCarePremiumItemSchema).max(10).optional(),
  medicalHomeImprovements: z.array(MedicalHomeImprovementItemSchema).max(20).optional(),
  charitableVolunteerMiles: z.number().int().min(0).max(500_000).optional(),
  conservationEasement: ConservationEasementInputSchema.optional(),
  charitableGiftAnnuity: CharitableGiftAnnuityInputSchema.optional(),
  residenceRemainder: ResidenceRemainderInputSchema.optional(),
  museumArtGift: MuseumArtGiftInputSchema.optional(),
  lifeInsuranceGift: LifeInsuranceGiftInputSchema.optional(),
} as const;

export const HEALTH_GIVING_INPUT_FIELDS = {
  acceleratedDeathBenefits: AcceleratedDeathBenefitsInputSchema.optional(),
  form1099Ltcs: z
    .array(Form1099LtcRecordSchema)
    .max(200)
    .optional()
    .describe("Form 1099-LTC benefit records already imported, used to sum distinct insurers and deduplicate re-uploads."),
} as const;
