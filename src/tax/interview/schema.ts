import { z } from "zod";
import { InventorySchema } from "./inventory.js";
import { optionsFor, type QuestionId } from "./plan.js";

const answerField = (id: QuestionId) => z.enum(optionsFor(id)).optional();

export const AnswersSchema = z.strictObject({
  states: answerField("states"),
  household: answerField("household"),
  jobs: answerField("jobs"),
  spouseJobs: answerField("spouseJobs"),
  banks: answerField("banks"),
  closed: answerField("closed"),
  rollover: answerField("rollover"),
  governmentPension: answerField("governmentPension"),
  other: answerField("other"),
  rental: answerField("rental"),
  breaksRetirementEdu: answerField("breaksRetirementEdu"),
  breaksSelfEmployed: answerField("breaksSelfEmployed"),
  breaksHomeSale: answerField("breaksHomeSale"),
  breaksSpecialized: answerField("breaksSpecialized"),
});
export const EXPECTED_CATEGORIES = [
  "w2",
  "bank_interest",
  "brokerage",
  "side_gig",
  "retirement_hsa",
  "social_security",
  "crypto",
  "home_education",
] as const;

export type ExpectedCategory = (typeof EXPECTED_CATEGORIES)[number];

export const MAX_PRIOR_1040_TEXT_CHARS = 128_000;

export const InterviewArgs = z.strictObject({
  input: z.unknown(),
  intent: z.string().max(200).optional(),
  inventory: InventorySchema.optional(),
  answers: AnswersSchema.optional(),
  expected: z
    .array(z.enum(EXPECTED_CATEGORIES))
    .max(EXPECTED_CATEGORIES.length)
    .refine((items) => new Set(items).size === items.length)
    .optional(),
  prior: z
    .strictObject({
      priorTaxYear: z.number().int(),
      hadBankInterest: z.boolean().optional(),
      hadRetirement: z.boolean().optional(),
      hadSideGig: z.boolean().optional(),
      hadBrokerage: z.boolean().optional(),
    })
    .optional(),
  prior1040Text: z.string().max(MAX_PRIOR_1040_TEXT_CHARS).optional(),
  includeChecklist: z.boolean().optional(),
});
