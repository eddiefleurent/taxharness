import { z } from "zod";
import { NonNegativeCentsSchema } from "./schemas-forms.js";

export const PriorYearStateRefundWorksheetSchema = z.object({
  itemizedDeductions: z.boolean().optional(),
  priorYearItemizedDeductions: z.boolean().optional(),
  saltPaidCents: NonNegativeCentsSchema.optional(),
  priorYearSaltPaidCents: NonNegativeCentsSchema.optional(),
  saltCapCents: NonNegativeCentsSchema.optional(),
  priorYearSaltCapCents: NonNegativeCentsSchema.optional(),
  itemizedExcessOverStandardCents: NonNegativeCentsSchema.optional(),
  priorYearItemizedExcessOverStandardCents: NonNegativeCentsSchema.optional(),
});
export type PriorYearStateRefundWorksheet = z.infer<typeof PriorYearStateRefundWorksheetSchema>;
