import { describe, expect, it } from "vitest";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";

describe("Hand-computed Pub 550 wash-sale replacement examples", () => {
  interface HandComputedMatch {
    lossLotId: string;
    replacementLotId: string;
    matchedMicroShares: number;
    disallowedLossCents: number;
    basisAdjustmentCents: number;
    permanentDisallowance: boolean;
    quantityEstimated: boolean;
  }

  interface HandComputedFixture {
    name: string;
    lossCents: number;
    allowedCents: number;
    lots: CapitalLot[];
    matches: HandComputedMatch[];
  }

  function ledgerLot(input: {
    id: string;
    quantity: number;
    dateAcquired: string;
    dateSold: string;
    proceedsCents: number;
    costBasisCents: number;
    accountId: string;
    accountType?: string;
  }): CapitalLot {
    return {
      id: input.id,
      source: "1099-b",
      broker: input.accountId === "A-1" ? "Schwab" : "Fidelity",
      description: "ACME",
      symbol: "ACME",
      accountId: input.accountId,
      ...(input.accountType ? { accountType: input.accountType } : {}),
      quantity: input.quantity,
      term: "short",
      covered: true,
      dateAcquired: input.dateAcquired,
      dateSold: input.dateSold,
      proceedsCents: input.proceedsCents,
      costBasisCents: input.costBasisCents,
      washSaleDisallowedCents: 0,
    };
  }

  const PUB_550_FIXTURES: HandComputedFixture[] = [
    {
      name: "full replacement: 100 shares x ($1,500 basis - $500 proceeds) = $1,000 disallowed",
      lossCents: 100_000,
      allowedCents: 0,
      lots: [
        ledgerLot({
          id: "loss",
          quantity: 100,
          dateAcquired: "2024-12-01",
          dateSold: "2025-01-10",
          proceedsCents: 50_000,
          costBasisCents: 150_000,
          accountId: "A-1",
        }),
        ledgerLot({
          id: "replacement",
          quantity: 100,
          dateAcquired: "2025-01-20",
          dateSold: "2025-12-01",
          proceedsCents: 90_000,
          costBasisCents: 50_000,
          accountId: "B-2",
        }),
      ],
      matches: [
        {
          lossLotId: "loss",
          replacementLotId: "replacement",
          matchedMicroShares: 100_000_000,
          disallowedLossCents: 100_000,
          basisAdjustmentCents: 100_000,
          permanentDisallowance: false,
          quantityEstimated: false,
        },
      ],
    },
    {
      name: "partial replacement: 60 of 100 loss shares replaced, $1,000 x 60 / 100 = $600 disallowed and $400 allowed",
      lossCents: 100_000,
      allowedCents: 40_000,
      lots: [
        ledgerLot({
          id: "loss",
          quantity: 100,
          dateAcquired: "2024-12-01",
          dateSold: "2025-01-10",
          proceedsCents: 50_000,
          costBasisCents: 150_000,
          accountId: "A-1",
        }),
        ledgerLot({
          id: "partial",
          quantity: 60,
          dateAcquired: "2025-01-15",
          dateSold: "2025-12-01",
          proceedsCents: 90_000,
          costBasisCents: 50_000,
          accountId: "B-2",
        }),
      ],
      matches: [
        {
          lossLotId: "loss",
          replacementLotId: "partial",
          matchedMicroShares: 60_000_000,
          disallowedLossCents: 60_000,
          basisAdjustmentCents: 60_000,
          permanentDisallowance: false,
          quantityEstimated: false,
        },
      ],
    },
    {
      name: "two purchases: 40 shares then 30 shares of a $2,000 loss, $800 + $600 disallowed and $600 allowed",
      lossCents: 200_000,
      allowedCents: 60_000,
      lots: [
        ledgerLot({
          id: "loss",
          quantity: 100,
          dateAcquired: "2024-12-01",
          dateSold: "2025-02-10",
          proceedsCents: 100_000,
          costBasisCents: 300_000,
          accountId: "A-1",
        }),
        ledgerLot({
          id: "early-purchase",
          quantity: 40,
          dateAcquired: "2025-02-05",
          dateSold: "2025-12-01",
          proceedsCents: 90_000,
          costBasisCents: 50_000,
          accountId: "B-2",
        }),
        ledgerLot({
          id: "late-purchase",
          quantity: 30,
          dateAcquired: "2025-02-12",
          dateSold: "2025-12-01",
          proceedsCents: 90_000,
          costBasisCents: 50_000,
          accountId: "C-3",
        }),
      ],
      matches: [
        {
          lossLotId: "loss",
          replacementLotId: "early-purchase",
          matchedMicroShares: 40_000_000,
          disallowedLossCents: 80_000,
          basisAdjustmentCents: 80_000,
          permanentDisallowance: false,
          quantityEstimated: false,
        },
        {
          lossLotId: "loss",
          replacementLotId: "late-purchase",
          matchedMicroShares: 30_000_000,
          disallowedLossCents: 60_000,
          basisAdjustmentCents: 60_000,
          permanentDisallowance: false,
          quantityEstimated: false,
        },
      ],
    },
  ];

  it("matches the three hand-computed Pub 550 replacement examples", () => {
    for (const fixture of PUB_550_FIXTURES) {
      const analysis = analyzeCrossAccountWashSales(fixture.lots);
      expect(
        analysis.matches.map((match) => ({
          lossLotId: match.lossLotId,
          replacementLotId: match.replacementLotId,
          matchedMicroShares: match.matchedMicroShares,
          disallowedLossCents: match.disallowedLossCents,
          basisAdjustmentCents: match.basisAdjustmentCents,
          permanentDisallowance: match.permanentDisallowance,
          quantityEstimated: match.quantityEstimated,
        })),
        fixture.name,
      ).toEqual(fixture.matches);
      expect(analysis.totalEstimatedDisallowedCents, fixture.name).toBe(fixture.lossCents - fixture.allowedCents);
    }
  });

  it("consumes one replacement lot's shares for the earlier loss sale first, whatever the input order", () => {
    const early = ledgerLot({
      id: "z-early",
      quantity: 100,
      dateAcquired: "2024-12-01",
      dateSold: "2025-01-10",
      proceedsCents: 50_000,
      costBasisCents: 150_000,
      accountId: "A-1",
    });
    const late = ledgerLot({
      id: "a-late",
      quantity: 100,
      dateAcquired: "2024-12-01",
      dateSold: "2025-01-20",
      proceedsCents: 50_000,
      costBasisCents: 150_000,
      accountId: "C-3",
    });
    const replacement = ledgerLot({
      id: "replacement",
      quantity: 100,
      dateAcquired: "2025-01-15",
      dateSold: "2025-12-01",
      proceedsCents: 90_000,
      costBasisCents: 50_000,
      accountId: "B-2",
    });
    const expected = analyzeCrossAccountWashSales([early, late, replacement]);
    expect(expected.matches.map((match) => match.lossLotId)).toEqual(["z-early"]);
    expect(expected.totalEstimatedDisallowedCents).toBe(100_000);
    for (const permutation of [
      [replacement, late, early],
      [late, replacement, early],
      [replacement, early, late],
    ]) {
      expect(analyzeCrossAccountWashSales(permutation)).toEqual(expected);
    }
  });
});
