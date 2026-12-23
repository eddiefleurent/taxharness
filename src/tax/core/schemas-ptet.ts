import { z } from "zod";
import { NonNegativeCentsSchema, US_STATE_CODES } from "./schemas-forms.js";

const MAX_K1_PTET_ELECTIONS = 60;

const PTET_JURISDICTION_CODES = [...US_STATE_CODES, "NYC"] as const;

const K1PtetElectionSchema = z.object({
  state: z.enum(PTET_JURISDICTION_CODES),
  entityPtetPaidCents: NonNegativeCentsSchema,
  ownerCreditCents: NonNegativeCentsSchema.default(0),
  federalDeductionAddbackCents: NonNegativeCentsSchema.optional(),
  excludedPassThroughIncomeCents: NonNegativeCentsSchema.optional(),
});
export type K1PtetElection = z.infer<typeof K1PtetElectionSchema>;

export const K1PtetElectionsSchema = z.array(K1PtetElectionSchema).max(MAX_K1_PTET_ELECTIONS).optional();
