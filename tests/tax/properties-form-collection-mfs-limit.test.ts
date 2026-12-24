import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

const STATUTORY_ACQUISITION_DEBT_LIMIT_CENTS: Record<"single" | "mfs", number> = { single: 75_000_000, mfs: 37_500_000 };

function mortgageLimitWarning(filingStatus: "single" | "mfs", principalCents: number): string {
  const result = calculateReturn({
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w2", employer: "Acme", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_800_000 }],
    form1098s: [
      {
        id: "m1",
        lender: "Lender",
        box1MortgageInterestCents: 2_000_000,
        box6PointsPaidCents: 0,
        box2OutstandingPrincipalCents: principalCents,
        box10PropertyTaxesCents: 500_000,
      },
    ],
  });
  return result.warnings.find((w) => w.code === "FORM_1098_MORTGAGE_LIMIT_REVIEW")?.message ?? "";
}

describe("Form 1098 mortgage debt limit review uses IRS filing-status limits", () => {
  it("property: MFS reviews above $375,000 and single only above $750,000", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 150_000_000 }), (principalCents) => {
        for (const status of ["single", "mfs"] as const) {
          const message = mortgageLimitWarning(status, principalCents);
          expect(message.length).toBeGreaterThan(0);
          expect(message.includes("Review the average mortgage balance")).toBe(
            principalCents > STATUTORY_ACQUISITION_DEBT_LIMIT_CENTS[status],
          );
        }
      }),
      { numRuns: 40 },
    );
  });
});
