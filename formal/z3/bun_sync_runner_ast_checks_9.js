import { calculateForm2441 } from "../../src/tax/core/form-2441.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks9() {
  const p25 = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");

  const f2441 = calculateForm2441(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 500_000, box2FedWithheldCents: 0 }],
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    }),
    p25,
    {
      agiCents: 500_000,
      taxAfterForeignCreditCents: 1_000_000,
      seEarnings: { primary: { profitCents: 0, deductibleHalfSeTaxCents: 0 }, spouse: { profitCents: 0, deductibleHalfSeTaxCents: 0 } },
      primaryExcludedForeignEarnedIncomeCents: 400_000,
    },
    math,
  );
  assertEq(f2441.result?.creditCents, 35_000, "f2441 -excludedForeignEarnedIncomeCents");
}
