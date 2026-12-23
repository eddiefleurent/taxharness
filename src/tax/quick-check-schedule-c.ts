import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import { ScheduleCBusinessSchema, type TaxReturnInputDraft } from "./core/schemas.js";
import { scheduleCProfitForOwner } from "./core/self-employment.js";

export function combinedScheduleCProfit(input: TaxReturnInputDraft, params: ReturnTaxParams): number {
  const scheduleCBusinesses = input.scheduleCBusinesses?.map((b) => ScheduleCBusinessSchema.parse(b));
  const base = {
    scheduleCNetProfitCents: input.scheduleCNetProfitCents ?? 0,
    scheduleCExpensesCents: input.scheduleCExpensesCents ?? 0,
    scheduleCOwner: input.scheduleCOwner ?? ("primary" as const),
    spouseScheduleCNetProfitCents: input.spouseScheduleCNetProfitCents ?? 0,
    ...(scheduleCBusinesses ? { scheduleCBusinesses } : {}),
  };
  return sumSafeCents([
    scheduleCProfitForOwner(base, "primary", params.includesSpouseWages),
    scheduleCProfitForOwner(base, "spouse", params.includesSpouseWages),
  ]);
}
