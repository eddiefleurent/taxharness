import { z } from "zod";
import type { ExpectedFederalTotals } from "../../src/export/filing-plan/filing-plan.js";

const row = z.object({ code: z.string() });
const rows = z.array(row);
const cents = z.number().int();
const state = row.extend({ taxableIncomeCents: cents, totalTaxCents: cents });
const expectedState = state.extend({ status: z.string(), residency: z.string(), withholdingCents: cents, refundOrOwedCents: cents });
const federal = z.object({
  agiCents: cents,
  taxableIncomeCents: cents,
  incomeTaxCents: cents,
  otherTaxesCents: cents,
  totalTaxCents: cents,
  totalPaymentsCents: cents,
  refundOrOwedCents: cents,
});
export const toolResultSchema = z.object({ isError: z.boolean().optional(), content: z.array(z.object({ text: z.string() })).min(1) });
export const validationSchema = z.object({ blockingReasons: rows.optional() });
export const calculationSchema = validationSchema.extend({
  federal,
  states: z.array(state.extend({ refundCents: cents, amountOwedCents: cents, refundOrOwedCents: cents })).optional(),
  filingReadiness: z.string(),
  invariants: rows.optional(),
});
export const planSchema = z.object({
  readyToFile: z.boolean(),
  readinessStatus: z.string(),
  blockingReasons: rows,
  manualSteps: rows,
  options: z.array(z.object({ id: z.string(), eligible: z.boolean() })),
  sections: z.array(z.object({ id: z.string(), present: z.boolean() })),
  statePortals: rows,
  paperPacket: z.object({ requiredAttachments: z.array(z.string()).readonly() }),
  expectedTotals: z.object({ federal: z.record(z.string(), z.union([cents, z.string()])), states: z.array(expectedState) }),
});
export type ParityPlan = Omit<z.infer<typeof planSchema>, "expectedTotals"> & {
  expectedTotals: { federal: ExpectedFederalTotals | Record<string, number | string>; states: z.infer<typeof expectedState>[] };
};
