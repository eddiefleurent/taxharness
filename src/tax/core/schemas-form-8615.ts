import { z } from "zod";
import { FilingStatusSchema, NonNegativeCentsSchema, zeroCents } from "./schemas-primitives.js";

const OtherChildrenPreferentialIncomeSchema = z
  .object({
    qualifiedDividendsCents: NonNegativeCentsSchema,
    netCapitalGainCents: NonNegativeCentsSchema,
    rate28GainCents: NonNegativeCentsSchema,
    unrecapturedSection1250GainCents: NonNegativeCentsSchema,
  })
  .refine((gains) => BigInt(gains.rate28GainCents) + BigInt(gains.unrecapturedSection1250GainCents) <= BigInt(gains.netCapitalGainCents), {
    message: "28% rate gain plus unrecaptured section 1250 gain cannot exceed net capital gain",
    path: ["netCapitalGainCents"],
  });

export const Form8615InputSchema = z
  .object({
    childSubjectToKiddieTax: z.boolean().optional(),
    childAgeAtYearEnd: z.number().int().min(0).max(130).optional(),
    childFullTimeStudent: z.boolean().optional(),
    earnedIncomeNotMoreThanHalfSupport: z.boolean().optional(),
    atLeastOneParentAliveAtYearEnd: z.boolean().optional(),
    unearnedIncomeCents: NonNegativeCentsSchema.optional(),
    earnedIncomeCents: NonNegativeCentsSchema.optional(),
    parentFilingStatus: FilingStatusSchema.optional(),
    parentTaxableIncomeCents: NonNegativeCentsSchema.optional(),
    parentQualifiedDividendsAndLtcgCents: zeroCents,
    parentRate28GainCents: NonNegativeCentsSchema.optional(),
    parentUnrecapturedSection1250GainCents: NonNegativeCentsSchema.optional(),
    otherChildrenNetUnearnedIncomeCents: zeroCents,
    otherChildrenPreferentialIncome: OtherChildrenPreferentialIncomeSchema.optional(),
    itemizedDeductionsDirectlyConnectedCents: zeroCents,
  })
  .refine(
    (form) =>
      form.otherChildrenPreferentialIncome === undefined ||
      BigInt(form.otherChildrenPreferentialIncome.qualifiedDividendsCents) +
        BigInt(form.otherChildrenPreferentialIncome.netCapitalGainCents) <=
        BigInt(form.otherChildrenNetUnearnedIncomeCents),
    {
      message: "Other children's qualified dividends plus net capital gain cannot exceed their net unearned income on line 7",
      path: ["otherChildrenPreferentialIncome"],
    },
  );
export type Form8615Input = z.infer<typeof Form8615InputSchema>;
