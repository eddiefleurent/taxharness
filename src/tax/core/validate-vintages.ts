import type { z } from "zod";

interface VintageInput {
  carryoverLedger?: { sourceYear: number };
  taxYear: number;
  foreignTaxCreditVintages?: { basket: "passive" | "general" | "foreign_branch"; taxYear: number }[];
  priorForeignTaxCreditCarryforwardCents: number;
  priorForeignGeneralTaxCreditCarryforwardCents: number;
  priorForeignBranchTaxCreditCarryforwardCents: number;
}

export function validateVintages(input: VintageInput, ctx: z.RefinementCtx) {
  if (input.carryoverLedger && input.carryoverLedger.sourceYear + 1 !== input.taxYear)
    ctx.addIssue({
      code: "custom",
      path: ["carryoverLedger", "sourceYear"],
      message: "Carryover ledger must immediately precede the return.",
    });
  const baskets = new Set<string>();
  input.foreignTaxCreditVintages?.forEach(({ basket, taxYear }, i) => {
    baskets.add(basket);
    if (taxYear >= input.taxYear)
      ctx.addIssue({
        code: "custom",
        path: ["foreignTaxCreditVintages", i, "taxYear"],
        message: "Foreign tax carryforwards require a prior tax year",
      });
  });
  for (const [basket, field] of [
    ["passive", "priorForeignTaxCreditCarryforwardCents"],
    ["general", "priorForeignGeneralTaxCreditCarryforwardCents"],
    ["foreign_branch", "priorForeignBranchTaxCreditCarryforwardCents"],
  ] as const) {
    if (baskets.has(basket) && input[field] !== 0)
      ctx.addIssue({ code: "custom", path: [field], message: `Use either a scalar or vintages for the ${basket} carryforward` });
  }
}
