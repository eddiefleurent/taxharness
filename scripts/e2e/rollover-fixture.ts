import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

function synthetic(box1InterestCents: number) {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    form1099Ints: [{ id: "int", payer: "Synthetic", box1InterestCents }],
  } satisfies TaxReturnInputDraft;
}
export const original = synthetic(100000);
export const adjusted = synthetic(110000);
export const corrected = synthetic(115000);

export const PRIOR_YEAR_PACKET = {
  taxYear: 2024,
  confirmed: false,
  lines: [
    {
      form: "Form 1040",
      line: "24",
      amountCents: 120_000,
      evidence: { page: 2, printedLabel: "Total tax", legibility: "clear", sourceKind: "local_mcp" },
    },
  ],
  warnings: [],
  carryovers: { shortTermLossCarryforwardCents: 250_000 },
};
