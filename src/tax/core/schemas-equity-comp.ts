import { z } from "zod";
import { NonNegativeCentsSchema, nonEmpty, zeroCents } from "./schemas-forms.js";

const EQUITY_COMP_PLANS = ["rsu", "espp", "iso", "nso", "83i"] as const;
const EquityCompPlanSchema = z.enum(EQUITY_COMP_PLANS);
export type EquityCompPlan = z.infer<typeof EquityCompPlanSchema>;

export const EquityCompFactSchema = z.object({
  id: nonEmpty,
  lotId: nonEmpty,
  plan: EquityCompPlanSchema,
  source: z.enum(["w2", "form-3921", "form-3922", "supplemental"]).optional(),
  grantDate: z.string().optional().describe('Grant date (ISO 8601, e.g. "2022-01-15") for ISO/ESPP holding-period tests.'),
  acquiredDate: z
    .string()
    .optional()
    .describe('Share acquisition/vest/exercise date (ISO 8601, e.g. "2024-03-15"); defaults to the lot\'s dateAcquired.'),
  quantity: z.number().positive().optional(),
  actualCostCents: zeroCents.describe(
    "Total amount paid for the acquired shares (ESPP purchase price or option exercise price) in integer cents.",
  ),
  acquisitionFmvCents: NonNegativeCentsSchema.optional().describe(
    "Fair market value of the shares on the acquisition/vest/exercise date in integer cents.",
  ),
  grantFmvCents: NonNegativeCentsSchema.optional(),
  grantDateOptionPriceCents: NonNegativeCentsSchema.optional(),
  section83iElectionDate: z.string().optional(),
  section83iInclusionDate: z.string().optional(),
});
export type EquityCompFact = z.infer<typeof EquityCompFactSchema>;

const Form3921ExerciseSchema = z.object({
  id: nonEmpty,
  corporation: z.string(),
  dateGranted: z.string().optional(),
  dateExercised: z.string().optional(),
  exercisePricePerShareMicros: z.number().finite().nonnegative().nullable(),
  fmvPerShareAtExerciseMicros: z.number().finite().nonnegative().nullable(),
  sharesTransferred: z.number().finite().nonnegative(),
  bargainElementCents: NonNegativeCentsSchema,
  pricesIncomplete: z.boolean().optional(),
});

export const EQUITY_COMP_INPUT_FIELDS = {
  equityCompFacts: z
    .array(EquityCompFactSchema)
    .max(5_000)
    .default([])
    .describe(
      "Equity-compensation facts for sold capital lots (RSU vest, ESPP Form 3922, ISO Form 3921, NSO exercise). Totals for the shares are integer cents.",
    ),
  isoExercises: z
    .array(Form3921ExerciseSchema)
    .max(200)
    .optional()
    .describe("Form 3921 ISO exercise records already imported, used to sum distinct exercises and deduplicate re-uploads."),
};
