import { z } from "zod";
import { CentsSchema, FilingStatusSchema, NonNegativeCentsSchema } from "./schemas-primitives.js";

const fourInstallments = z.tuple([NonNegativeCentsSchema, NonNegativeCentsSchema, NonNegativeCentsSchema, NonNegativeCentsSchema]);
const fourSignedInstallments = z.tuple([CentsSchema, CentsSchema, CentsSchema, CentsSchema]);

const Form2210ScheduleAIInputSchema = z.object({
  periodAgiCents: fourSignedInstallments.optional(),
  itemizedDeductionsCents: fourInstallments.optional(),
  qbiDeductionCents: fourInstallments.optional(),
  schedule1ADeductionsCents: fourInstallments.optional(),
  qualifiedDividendsCents: fourInstallments.optional(),
  netCapitalGainCents: fourInstallments.optional(),
  unrecapturedSection1250GainCents: fourInstallments.optional(),
  rate28GainCents: fourInstallments.optional(),
  periodW2SocialSecurityWagesCents: fourInstallments.optional(),
  periodNetSeEarningsCents: fourInstallments.optional(),
  annualizedAmtCents: fourInstallments.optional(),
  annualizedNiitCents: fourInstallments.optional(),
  annualizedAdditionalMedicareTaxCents: fourInstallments.optional(),
  annualizedOtherTaxesCents: fourInstallments.optional(),
  annualizedCreditsCents: fourInstallments.optional(),
});

const Form2210InputBaseSchema = z.object({
  priorYearTaxCents: NonNegativeCentsSchema.optional(),
  priorYearAgiCents: CentsSchema.optional(),
  priorYearFilingStatus: FilingStatusSchema.optional(),
  priorYearJointTaxAllocationRatio: z
    .number()
    .min(0)
    .max(1)
    .optional()
    .describe("Share of prior-year joint tax allocated to this return as a 0-1 decimal ratio (50% = 0.5, 100% = 1)."),
  priorYearSpouseSeparateTaxCents: NonNegativeCentsSchema.optional(),
  quarterlyEstimatedPaymentsCents: fourInstallments.optional(),
  quarterlyWithholdingCents: fourInstallments.optional(),
  annualizedTaxCents: fourInstallments.optional(),
  quarterlyAnnualizedIncomeCents: fourInstallments.optional(),
  scheduleAI: Form2210ScheduleAIInputSchema.optional(),
  letIrsCalculatePenalty: z.boolean().optional(),
  penaltyTiming: z
    .object({
      installmentDueDates: z.tuple([z.iso.date(), z.iso.date(), z.iso.date(), z.iso.date()]).optional(),
      estimatedPayments: z.array(z.object({ date: z.iso.date(), amountCents: NonNegativeCentsSchema })).max(100),
      ratePeriods: z
        .array(
          z.object({
            startDate: z.iso.date(),
            annualRateBasisPoints: z
              .number()
              .int()
              .min(0)
              .max(10_000)
              .describe("Annual IRS underpayment interest rate in integer basis points (0-10000; 1% = 100, 7% = 700, 8% = 800)."),
          }),
        )
        .min(1)
        .max(40)
        .optional(),
      asOfDate: z.iso.date(),
    })
    .refine(({ installmentDueDates: dates, ratePeriods: rates, asOfDate }) => {
      if (dates !== undefined) {
        const ascending = dates.every((date, i) => {
          const previous = dates[i - 1];
          return previous === undefined || date > previous;
        });
        if (!ascending || asOfDate < dates[0]) return false;
      }
      if (rates === undefined) return true;
      const ratesAscending = rates.every((rate, i) => {
        const previous = rates[i - 1];
        return previous === undefined || rate.startDate > previous.startDate;
      });
      const firstRate = rates[0];
      return ratesAscending && (dates === undefined || firstRate === undefined || firstRate.startDate <= dates[0]);
    })
    .optional(),
});
export const Form2210InputSchema = Form2210InputBaseSchema.refine(
  (v) => v.priorYearTaxCents !== undefined || (v.priorYearAgiCents ?? 0) !== 0 || v.letIrsCalculatePenalty === true,
  {
    message: "priorYearTaxCents is required unless letIrsCalculatePenalty is true or a nonzero priorYearAgiCents is given",
    path: ["priorYearTaxCents"],
  },
);
export type Form2210Input = z.infer<typeof Form2210InputSchema>;
