import { z } from "zod";
import { NonNegativeCentsSchema, US_STATE_CODES } from "./schemas-forms.js";

const perState = () => z.partialRecord(z.enum(US_STATE_CODES), NonNegativeCentsSchema).optional();

const VaScheduleAdjInputSchema = z.object({
  additionsCents: NonNegativeCentsSchema.optional(),
  subtractionsCents: NonNegativeCentsSchema.optional(),
  deductionsCents: NonNegativeCentsSchema.optional(),
});

export const STATE_PAYMENT_INPUT_FIELDS = {
  stateUseTaxCents: perState(),
  statePriorYearAppliedCents: perState(),
  stateExtensionPaymentsCents: perState(),
  vaScheduleAdj: VaScheduleAdjInputSchema.optional(),
} as const;
