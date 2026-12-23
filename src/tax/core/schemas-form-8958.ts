import { z } from "zod";
import { CentsSchema, falseBool, NonNegativeCentsSchema, nonEmpty, optText, US_STATE_CODES } from "./schemas-primitives.js";

export const Form8958AllocationRowSchema = z.object({
  label: optText,
  totalCents: CentsSchema,
  taxpayerCents: CentsSchema,
  spouseCents: CentsSchema,
});
export type Form8958AllocationRow = z.infer<typeof Form8958AllocationRowSchema>;

export const Form8958OtherItemSchema = z.object({
  label: nonEmpty,
  totalCents: CentsSchema,
  taxpayerCents: CentsSchema,
  spouseCents: CentsSchema,
});
export type Form8958OtherItem = z.infer<typeof Form8958OtherItemSchema>;

export const Form8958StateWithholdingOwnershipItemSchema = z.object({
  label: optText,
  ownership: z.enum(["community", "taxpayer", "spouse"]),
  amountCents: NonNegativeCentsSchema,
});
export type Form8958StateWithholdingOwnershipItem = z.infer<typeof Form8958StateWithholdingOwnershipItemSchema>;

export const Form8958StateWithholdingAllocationSchema = z.union([
  Form8958AllocationRowSchema,
  z.object({ label: optText, ownershipItems: z.array(Form8958StateWithholdingOwnershipItemSchema).min(1).max(64) }),
]);
export type Form8958StateWithholdingAllocation = z.infer<typeof Form8958StateWithholdingAllocationSchema>;

const namedRows = z.object({
  wages: Form8958AllocationRowSchema.optional(),
  interest: Form8958AllocationRowSchema.optional(),
  dividends: Form8958AllocationRowSchema.optional(),
  stateTaxRefund: Form8958AllocationRowSchema.optional(),
  selfEmployment: Form8958AllocationRowSchema.optional(),
  capitalGains: Form8958AllocationRowSchema.optional(),
  pension: Form8958AllocationRowSchema.optional(),
  rentsRoyalties: Form8958AllocationRowSchema.optional(),
  seTaxDeduction: Form8958AllocationRowSchema.optional(),
  seTax: Form8958AllocationRowSchema.optional(),
  taxesWithheld: Form8958AllocationRowSchema.optional(),
});
const ownershipItem = z
  .object({ category: namedRows.keyof(), ownership: z.enum(["community", "taxpayer", "spouse"]), amountCents: CentsSchema })
  .refine((item) => item.ownership !== "community" || (item.category !== "seTax" && item.category !== "seTaxDeduction"), {
    path: ["ownership"],
    message: "Assign self-employment tax and its deduction to the spouse carrying on the business",
  });
export const Form8958InputSchema = namedRows
  .extend({
    spouseAllocationConfirmed: falseBool,
    ownershipItems: z.array(ownershipItem).max(64).optional(),
    otherItems: z.array(Form8958OtherItemSchema).max(64).optional(),
    stateWithholding: z.partialRecord(z.enum(US_STATE_CODES), Form8958StateWithholdingAllocationSchema).optional(),
    stateEstimatedPayments: z.partialRecord(z.enum(US_STATE_CODES), Form8958StateWithholdingAllocationSchema).optional(),
  })
  .refine(
    (form) => !form.ownershipItems?.some((item) => form[item.category]),
    "Use either ownership items or manual allocations for each category",
  );
export type Form8958Input = z.infer<typeof Form8958InputSchema>;
