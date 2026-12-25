import { z } from "zod";
import { NonNegativeCentsSchema, nonEmpty, STATEMENT_LIFECYCLE_FIELDS, zeroCents } from "./schemas-forms.js";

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

export const Form3921ExerciseSchema = z.object({
  id: nonEmpty.describe("Unique Form 3921 exercise record identifier."),
  corporation: z.string().describe("Issuing corporation name from Form 3921."),
  dateGranted: z.string().optional().describe('Form 3921 Box 1: ISO grant date (ISO 8601, e.g. "2021-01-15").'),
  dateExercised: z.string().optional().describe('Form 3921 Box 2: ISO exercise date (ISO 8601, e.g. "2025-03-15").'),
  exercisePricePerShareMicros: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .describe(
      "Form 3921 Box 3: Exercise price per share in micro-dollars (1/1,000,000 dollar: $1.00 = 1000000; NOT cents), or null if blank.",
    ),
  fmvPerShareAtExerciseMicros: z
    .number()
    .finite()
    .nonnegative()
    .nullable()
    .describe(
      "Form 3921 Box 4: Fair market value per share on exercise date in micro-dollars (1/1,000,000 dollar: $1.00 = 1000000; NOT cents), or null if blank.",
    ),
  sharesTransferred: z
    .number()
    .finite()
    .nonnegative()
    .describe("Form 3921 Box 5: Number of shares transferred (plain share count, e.g. 1000 or 250.5; NOT cents or micros)."),
  bargainElementCents: NonNegativeCentsSchema.describe(
    "Total ISO AMT bargain element in integer cents: max(0, (FMV - exercisePrice) * shares). Sums into Form 6251 line 2i AMT.",
  ),
  pricesIncomplete: z
    .boolean()
    .optional()
    .describe("True when Box 3, Box 4, or Box 5 was missing or zero so bargainElementCents could not be computed."),
  ...STATEMENT_LIFECYCLE_FIELDS,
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
    .describe(
      "Form 3921 ISO exercise records (submitted via form3921s in taxharness_submit_extraction). Per-share prices are micro-dollars ($1.00 = 1000000), sharesTransferred is share count, and bargainElementCents is total ISO AMT spread in integer cents. Sums into Form 6251 line 2i AMT when isoBargainElementCents is 0.",
    ),
};
