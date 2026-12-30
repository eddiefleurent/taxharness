import { z } from "zod";
import {
  CentsSchema,
  falseBool,
  NonNegativeCentsSchema,
  nonEmpty,
  optText,
  ownerSchema,
  signedZeroCents,
  zeroCents,
} from "./schemas-primitives.js";
import { K1PtetElectionsSchema } from "./schemas-ptet.js";

const MAX_DETAILED_K1S = 100;

export const ScheduleK1DetailSchema = z
  .strictObject({
    id: z.string().trim().min(1).max(120),
    entityName: nonEmpty,
    form: z.enum(["1065", "1120S", "1041"]),
    owner: ownerSchema.default("primary"),
    ein: optText,
    recipientName: optText,
    accountLast4: optText,
    ownerHint: z.enum(["primary", "spouse", "joint", "unknown"]).optional(),
    corrected: z.boolean().optional(),
    finalK1: z.boolean().optional(),
    limitedPartner: falseBool,
    materialParticipation: falseBool,
    ordinaryBusinessCents: signedZeroCents,
    netRentalRealEstateCents: signedZeroCents,
    otherNetRentalCents: signedZeroCents,
    guaranteedPaymentsCents: zeroCents,
    guaranteedPaymentsServicesCents: zeroCents,
    guaranteedPaymentsCapitalCents: zeroCents,
    interestCents: zeroCents,
    ordinaryDividendsCents: zeroCents,
    qualifiedDividendsCents: zeroCents,
    royaltiesCents: zeroCents,
    netShortTermCapitalGainCents: signedZeroCents,
    netLongTermCapitalGainCents: signedZeroCents,
    netSection1231GainCents: signedZeroCents,
    otherIncomeLossCents: signedZeroCents,
    section179Cents: zeroCents,
    charitableCashCents: zeroCents,
    investmentInterestCents: zeroCents,
    otherDeductionsCents: zeroCents,
    selfEmploymentEarningsCents: signedZeroCents,
    foreignTaxesPaidCents: zeroCents,
    amtAdjustmentCents: signedZeroCents,
    taxExemptIncomeCents: zeroCents,
    nondeductibleExpensesCents: zeroCents,
    distributionsCents: zeroCents,
    qbiIncomeCents: signedZeroCents,
    qbiW2WagesCents: zeroCents,
    qbiUbiaCents: zeroCents,
    qbiIsSstb: falseBool,
    qbiReitDividendsCents: zeroCents,
    qbiPtpIncomeCents: signedZeroCents,
    priorSuspendedPassiveLossCents: zeroCents,
    disposedInFull: falseBool,
  })
  .refine((k1) => k1.qualifiedDividendsCents <= k1.ordinaryDividendsCents, {
    message: "Qualified dividends cannot exceed ordinary dividends.",
    path: ["qualifiedDividendsCents"],
  })
  .refine((k1) => k1.form === "1065" || k1.guaranteedPaymentsCents === 0, {
    message: "Only a partnership K-1 (Form 1065) reports guaranteed payments.",
    path: ["guaranteedPaymentsCents"],
  })
  .refine(
    (k1) =>
      (k1.guaranteedPaymentsServicesCents === 0 && k1.guaranteedPaymentsCapitalCents === 0) ||
      k1.guaranteedPaymentsServicesCents + k1.guaranteedPaymentsCapitalCents === k1.guaranteedPaymentsCents,
    {
      message: "Guaranteed payments for services (box 4a) and capital (box 4b) must add up to the total in box 4c.",
      path: ["guaranteedPaymentsCents"],
    },
  )
  .refine((k1) => k1.qbiReitDividendsCents <= k1.ordinaryDividendsCents, {
    message: "Qualified REIT dividends from the section 199A statement cannot exceed the K-1's ordinary dividends.",
    path: ["qbiReitDividendsCents"],
  })
  .refine((k1) => k1.form === "1065" || !k1.limitedPartner, {
    message: "Only a partnership K-1 (Form 1065) has a limited partner.",
    path: ["limitedPartner"],
  });
export type ScheduleK1Detail = z.infer<typeof ScheduleK1DetailSchema>;

export const SCHEDULE_K1_DETAIL_FIELDS = { scheduleK1s: z.array(ScheduleK1DetailSchema).max(MAX_DETAILED_K1S).optional() } as const;

export const ScheduleK1InputSchema = z.object({
  id: optText,
  entityName: nonEmpty,
  entityType: z.enum(["P", "S"]).default("P"),
  owner: ownerSchema.optional(),
  ein: optText,
  foreignPartnership: falseBool,
  basisComputationRequired: falseBool,
  someNotAtRisk: falseBool,
  passiveIncomeCents: zeroCents,
  passiveLossCents: zeroCents,
  nonpassiveIncomeCents: zeroCents,
  nonpassiveLossCents: zeroCents,
  tradingFinancialInstrumentsOrCommodities: z.boolean().optional(),
  section179Cents: zeroCents,
  qbiW2WagesCents: zeroCents,
  qbiUbiaCents: zeroCents,
  selfEmploymentEarningsCents: CentsSchema.optional(),
  passiveSection1231GainCents: NonNegativeCentsSchema.optional(),
  nonpassiveSection1231GainCents: NonNegativeCentsSchema.optional(),
  nonpassiveSection1231LossCents: NonNegativeCentsSchema.optional(),
  qbi: z
    .object({ trade: z.boolean(), qbiCents: CentsSchema, ptpCents: CentsSchema, isSstb: z.boolean(), materialParticipation: z.boolean() })
    .optional(),
  priorSuspendedLossCents: zeroCents,
  disposedInFull: falseBool,
  ptetElections: K1PtetElectionsSchema,
});
