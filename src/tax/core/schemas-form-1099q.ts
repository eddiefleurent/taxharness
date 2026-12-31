import { z } from "zod";
import {
  NonNegativeCentsSchema,
  nonEmpty,
  optText,
  ownerSchema,
  STATEMENT_LIFECYCLE_FIELDS,
  signedZeroCents,
  zeroCents,
} from "./schemas-primitives.js";

export const Form1099QSchema = z.object({
  owner: ownerSchema.optional(),
  id: nonEmpty.optional(),
  payerName: optText,
  accountType: z.enum(["529", "coverdell", "rothRolled529"]).default("529"),
  box1GrossDistributionCents: NonNegativeCentsSchema,
  box2EarningsCents: signedZeroCents,
  box3BasisCents: zeroCents,
  qualifiedEducationExpensesCents: zeroCents,
  educationCreditClaimedExpensesCents: zeroCents,
  penaltyExceptionAmountCents: zeroCents,
  rothRolloverCents: zeroCents,
  priorRothRolloverCents: zeroCents.describe(
    "Beneficiary's total 529-to-Roth rollovers from all prior years and all 529 accounts, in integer cents. Repeat the same total on each form; it is counted once per beneficiary.",
  ),
  beneficiaryIraContributionsCents: NonNegativeCentsSchema.optional(),
  beneficiaryTaxableCompensationCents: NonNegativeCentsSchema.optional().describe(
    "Beneficiary's taxable compensation for the tax year in integer cents (IRC 529(c)(3)(E)(ii)(I)). Overrides return-level owner compensation when set; set 0 for a beneficiary with no earned income.",
  ),
  beneficiaryAge: z
    .number()
    .int()
    .min(0)
    .max(130)
    .optional()
    .describe("Beneficiary's age at year-end for the IRC 219(b)(5)(B) age 50+ catch-up limit. Overrides return-level owner age when set."),
  accountMaintainedAtLeast15Years: z
    .boolean()
    .optional()
    .describe(
      "Whether the 529 account has been maintained for the designated beneficiary for more than 15 years (IRC 529(c)(3)(E)(i)(I)). Defaults to true when omitted.",
    ),
  unseasonedRolloverCents: NonNegativeCentsSchema.optional().describe(
    "Portion of rothRolloverCents attributable to 529 contributions and earnings made within the prior 5 years (IRC 529(c)(3)(E)(i)(II)). Defaults to 0 when omitted.",
  ),
  ...STATEMENT_LIFECYCLE_FIELDS,
});
export type Form1099Q = z.infer<typeof Form1099QSchema>;
