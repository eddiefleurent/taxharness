import { calculateForm2441 } from "../../src/tax/core/form-2441.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { applyWashSaleRollover } from "../../src/tax/wash-sale-rollover.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks9() {
  const p25 = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");

  const wsRoll = applyWashSaleRollover(
    [
      {
        id: "r1",
        symbol: "AAPL",
        description: "AAPL",
        dateAcquired: "2025-01-05",
        dateSold: "2025-02-01",
        quantity: 3,
        costBasisCents: 1000,
        proceedsCents: 1500,
        washSaleDisallowedCents: 0,
        term: "short",
      },
    ],
    [
      {
        lossLotId: "w1",
        acquisitionId: "acq1",
        securityKey: "AAPL",
        replacementAcquiredDate: "2025-01-05",
        tackedAcquiredDate: "2024-12-20",
        basisAdjustmentCents: 100,
        microShares: 1_000_000,
      },
    ],
  );
  assertEq(wsRoll.lots.length, 2, "washSale splitCents 2 pieces");
  assertEq(wsRoll.lots[0]?.costBasisCents, 333, "washSale splitCents piece 0");
  assertEq(wsRoll.lots[1]?.costBasisCents, 667, "washSale splitCents piece 1 -allocated");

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
