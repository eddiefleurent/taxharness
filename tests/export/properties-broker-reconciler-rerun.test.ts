import { describe, expect, it } from "vitest";
import { brokerFromName, validateBrokerCsv } from "../../src/parsers/index.js";
import { form8949AdjustmentCents, form8949AdjustmentCode } from "../../src/tax/core/capital-adjustments.js";
import { type CapitalAcquisition, type CapitalLot, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { assignWalletBasis } from "../../src/tax/crypto-1099da-lots.js";
import { applyEquityCompFixes, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { buildBrokerFixture, generateLotSpecs } from "../helpers/properties-broker-import-parity-helpers.js";
import { seedRng } from "../helpers/properties-broker-reconciler-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

function buy(id: string, day: string, quantity: number, costBasisCents: number): CapitalAcquisition {
  return { id, broker: "Coinbase", accountId: "main", description: "BTC", symbol: "BTC", quantity, dateAcquired: day, costBasisCents };
}

function sale(id: string, day: string, quantity: number, fields: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id,
    source: "crypto",
    broker: "Coinbase",
    accountId: "main",
    description: "BTC sale",
    symbol: "BTC",
    quantity,
    term: "short",
    covered: false,
    reportedOn1099B: true,
    dateSold: day,
    proceedsCents: 100_000,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

describe("Broker-Zero reconciler re-runs and broker detection", () => {
  it("does not sell a matched dust row twice when its share of the cost rounds to zero", () => {
    runProperty({
      name: "wallet-dust-rerun",
      runs: 120,
      baseSeed: 0xda_0101,
      generate: (rng) => ({ cost: rng.int(0, 9), sold: rng.int(1, 9) / 100, method: rng.pick(["fifo", "hifo"] as const) }),
      check: ({ cost, sold, method }) => {
        const acquisitions = [buy("a", "2025-01-10", 1, cost), buy("b", "2025-01-15", 1, 500_000)];
        const first = assignWalletBasis([sale("d", "2025-02-01", sold)], acquisitions, { method });
        const second = assignWalletBasis(first.lots, acquisitions, { method });
        expect(second.assignments).toEqual([]);
        expect(second.lots).toEqual(first.lots);
        expect(second.remaining).toEqual(first.remaining);
      },
    });
  });

  it("keeps the same-day lot that HIFO did not sell open when it runs again", () => {
    const acquisitions = [buy("acq-1", "2025-01-10", 1, 10_000), buy("acq-2", "2025-01-10", 1, 50_000)];
    const first = assignWalletBasis([sale("d", "2025-03-01", 1)], acquisitions, { method: "hifo" });
    expect(first.assignments.map((a) => a.acquisitionId)).toEqual(["acq-2"]);
    const second = assignWalletBasis(first.lots, acquisitions, { method: "hifo" });
    expect(second.remaining).toEqual(first.remaining);
    const open = second.remaining.filter((r) => r.microUnits > 0);
    expect(open.map((r) => [r.acquisitionId, r.costBasisCents])).toEqual([["acq-1", 10_000]]);
  });

  it("splits a negative adjustment across pieces with the same rounding as a positive one", () => {
    for (const sign of [1, -1]) {
      const acquisitions = [buy("a", "2025-01-10", 1, 1_000), buy("b", "2025-01-11", 2, 2_000)];
      const result = assignWalletBasis([sale("d", "2025-03-01", 3, { adjustmentCents: 2 * sign, adjustmentCode: "E" })], acquisitions);
      expect(result.lots.map((l) => l.adjustmentCents)).toEqual([1 * sign, 1 * sign]);
    }
  });

  it("names E*Trade only for E*Trade files and checks the dialect from the columns, not the file name", () => {
    for (const name of ["E*TRADE 2025.csv", "etrade_2025.csv", "E Trade gains", "etrade"]) expect(brokerFromName(name)).toBe("etrade");
    for (const name of ["Coinbase Trade History", "Merrill Edge trades.csv", "realtime trade log", "freetrade.csv"])
      expect(brokerFromName(name)).toBeUndefined();
    const fidelity = buildBrokerFixture("Fidelity", generateLotSpecs(seedRng(5), 3, false)).csv;
    const codes = validateBrokerCsv(fidelity, "schwab", "schwab_2025.csv").issues.map((issue) => issue.code);
    expect(codes).toContain("dialect_mismatch");
  });

  it("keeps a Specific ID shortfall row on the lots the user picked when it runs again", () => {
    const acquisitions = [buy("a", "2025-01-10", 0.5, 20_000), buy("b", "2025-01-11", 1, 90_000)];
    const options = { specificIds: { d: ["a"] } };
    const first = assignWalletBasis([sale("d", "2025-03-01", 1)], acquisitions, options);
    expect(first.shortfalls.map((s) => [s.rowId, s.microUnits])).toEqual([["d#lot-2", 500_000]]);
    const second = assignWalletBasis(first.lots, acquisitions, options);
    expect(second.assignments).toEqual([]);
    expect(second.lots).toEqual(first.lots);
    expect(second.remaining).toEqual(first.remaining);
  });

  it("accepts a Robinhood Crypto 1099-DA export for Robinhood but not for another broker", () => {
    const header =
      "1a Code for digital asset,1b Name of digital asset,1d Date acquired,1e Date sold or disposed,1f Proceeds,1g Cost or other basis";
    const csv = `${header}\nBTC,Bitcoin,2024-02-01,2025-03-15,"$1,000.00",$400.00\n`;
    const robinhood = validateBrokerCsv(csv, "robinhood", "export.csv");
    expect(robinhood.issues).toEqual([]);
    expect(robinhood.detectedDialect).toBe("robinhood_crypto");
    expect(validateBrokerCsv(csv, "fidelity", "export.csv").issues.map((issue) => issue.code)).toContain("dialect_mismatch");
  });

  it("keeps an equity lot in the wash-sale chain after its too-high broker basis is fixed", () => {
    runProperty({
      name: "equity-fix-stays-chainable",
      runs: 80,
      baseSeed: 0xe9_0101,
      generate: (rng) => ({ extra: rng.int(1, 500_000), loss: rng.int(1, 400_000), gap: rng.int(-30, 30) }),
      check: ({ extra, loss, gap }) => {
        const vest = 1_000_000;
        const rsu: CapitalLot = {
          id: "rsu",
          source: "1099-b",
          broker: "Schwab",
          accountId: "S-1",
          description: "100 ACME",
          symbol: "ACME",
          quantity: 100,
          term: "short",
          covered: true,
          dateAcquired: "2025-02-01",
          dateSold: "2025-06-01",
          proceedsCents: vest - loss,
          costBasisCents: vest + extra,
          washSaleDisallowedCents: 0,
        };
        const day = new Date(Date.UTC(2025, 5, 1) + gap * 86_400_000).toISOString().slice(0, 10);
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          capitalLots: [rsu],
          capitalAcquisitions: [
            { id: "rebuy", broker: "Fidelity", accountId: "F-2", description: "ACME", symbol: "ACME", quantity: 100, dateAcquired: day },
          ],
          equityCompFacts: [
            {
              id: "v",
              lotId: "rsu",
              plan: "rsu",
              acquiredDate: "2025-02-01",
              quantity: 100,
              acquisitionFmvCents: vest,
              actualCostCents: 0,
            },
          ],
        });
        expect(reconcileEquityComp(input).fixes.map((f) => f.neededAdjustmentCents)).toEqual([extra]);
        const fixed = applyEquityCompFixes(input);
        const lot = fixed.capitalLots[0]!;
        expect(form8949AdjustmentCode(lot)).toBe("B");
        expect(form8949AdjustmentCents(lot)).toBe(extra);
        const chain = applyWashSaleChains(fixed.capitalLots, fixed.capitalAcquisitions);
        expect(chain.appliedDisallowedCents).toBe(loss);
        expect(chain.deferredBasisCarryforwardCents).toBe(loss);
      },
    });
  });
});
