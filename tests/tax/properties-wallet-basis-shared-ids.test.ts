import { describe, expect, it } from "vitest";
import { buildWalletBasisPayload } from "../../src/mcp/core/investor-tools.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { previewWalletBasisForReturn } from "../../src/tax/investor-workflows.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface Trade {
  wallet: string;
  coins: number;
  month: number;
  cents: number;
}

interface Wallets {
  sales: Trade[];
  buys: Trade[];
  method: "fifo" | "hifo";
}

const trade = (rng: SeededRng): Trade => ({
  wallet: rng.pick(["Coinbase", "Kraken"]),
  coins: rng.int(1, 4),
  month: rng.int(1, 9),
  cents: rng.int(1, 9) * 1_000,
});

function wallets(rng: SeededRng): Wallets {
  return {
    sales: Array.from({ length: rng.int(2, 4) }, () => trade(rng)),
    buys: Array.from({ length: rng.int(2, 4) }, () => trade(rng)),
    method: rng.pick(["fifo", "hifo"]),
  };
}

function returnFor({ sales, buys }: Wallets, id: (kind: string, index: number) => string): TaxReturnInput {
  const holding = ({ wallet, coins }: Trade) => ({
    broker: "Exchange",
    accountId: wallet,
    description: "BTC",
    symbol: "BTC",
    quantity: coins,
  });
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    capitalLots: sales.map((sale, index) => ({
      ...holding(sale),
      id: id("sale", index),
      owner: "primary",
      source: "crypto",
      term: "short",
      covered: false,
      dateSold: `2025-0${sale.month}-20`,
      proceedsCents: sale.cents,
      costBasisCents: 0,
    })),
    capitalAcquisitions: buys.map((buy, index) => ({
      ...holding(buy),
      id: id("buy", index),
      dateAcquired: `2024-0${buy.month}-10`,
      costBasisCents: buy.cents,
    })),
  });
}

function previewFor(given: Wallets, id: (kind: string, index: number) => string) {
  const input = returnFor(given, id);
  return previewWalletBasisForReturn(input.capitalLots, input.capitalAcquisitions, { method: given.method });
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

describe("crypto sales and purchases that share an id", () => {
  it("get the same cost basis as with their own ids", () => {
    runProperty({
      name: "wallet basis with shared ids",
      runs: 200,
      baseSeed: 0x5a1e_2003,
      generate: wallets,
      check: (given) => {
        const own = previewFor(given, (kind, index) => `${kind}${index}`);
        const shared = previewFor(given, (kind) => kind);
        const amounts = (preview: typeof own) =>
          preview.lots
            .map((lot) => [lot.broker, lot.dateSold, lot.quantity, lot.proceedsCents, lot.costBasisCents, lot.dateAcquired].join("|"))
            .sort();
        expect(shared.basisAddedCents).toBe(own.basisAddedCents);
        expect(sum(shared.shortfalls.map((row) => row.microUnits))).toBe(sum(own.shortfalls.map((row) => row.microUnits)));
        expect(sum(shared.lots.map((lot) => lot.proceedsCents))).toBe(sum(given.sales.map((sale) => sale.cents)));
        expect(amounts(shared)).toEqual(amounts(own));
        const missing = (preview: typeof own) => preview.shortfalls.map((row) => `${row.lotIndex}|${row.microUnits}`).sort();
        expect(missing(shared)).toEqual(missing(own));
      },
    });
  });

  it("never use the coins of one purchase twice when the fill runs again after a new sale", () => {
    runProperty({
      name: "wallet basis filled twice with shared ids",
      runs: 200,
      baseSeed: 0x5a1e_2004,
      generate: wallets,
      check: (given) => {
        const fillTwice = (id: (kind: string, index: number) => string) => {
          const { capitalLots, capitalAcquisitions } = returnFor(given, id);
          const first = previewWalletBasisForReturn(capitalLots.slice(1), capitalAcquisitions, { method: given.method });
          return previewWalletBasisForReturn([...first.lots, ...capitalLots.slice(0, 1)], capitalAcquisitions, { method: given.method });
        };
        const shared = fillTwice((kind) => kind);
        const own = fillTwice((kind, index) => `${kind}${index}`);
        expect(sum(shared.lots.map((lot) => lot.costBasisCents))).toBe(sum(own.lots.map((lot) => lot.costBasisCents)));
        expect(sum(shared.lots.map((lot) => lot.costBasisCents))).toBeLessThanOrEqual(sum(given.buys.map((buy) => buy.cents)));
      },
    });
  });

  it("stay used after an earlier purchase with the same id is removed", () => {
    runProperty({
      name: "wallet basis after a purchase is removed",
      runs: 200,
      baseSeed: 0x5a1e_2005,
      generate: (rng) => ({ ...wallets(rng), removed: rng.int(0, 1) }),
      check: ({ removed, ...given }) => {
        const buys = given.buys.map((buy, index) => ({ ...buy, month: index + 1 }));
        const { capitalLots, capitalAcquisitions } = returnFor({ ...given, buys }, (kind) => kind);
        const first = previewWalletBasisForReturn(capitalLots.slice(1), capitalAcquisitions, { method: given.method });
        const kept = capitalAcquisitions.filter((_, index) => index !== removed);
        const second = previewWalletBasisForReturn([...first.lots, ...capitalLots.slice(0, 1)], kept, { method: given.method });
        for (const { dateAcquired, costBasisCents = 0 } of kept) {
          const used = second.lots.filter((lot) => lot.dateAcquired === dateAcquired).map((lot) => lot.costBasisCents);
          expect(sum(used)).toBeLessThanOrEqual(costBasisCents);
        }
      },
    });
  });

  it("show which sale each row of the preview belongs to", () => {
    const sale = { coins: 1, month: 5, cents: 9_000 };
    const given: Wallets = {
      sales: ["Coinbase", "Kraken"].map((wallet) => ({ ...sale, wallet })),
      buys: ["Coinbase", "Kraken"].map((wallet) => ({ ...sale, month: 1, cents: 4_000, wallet })),
      method: "fifo",
    };
    const { rows } = buildWalletBasisPayload(
      previewFor(given, (kind) => kind),
      [],
    );
    expect(rows.map((row) => [row.rowId, row.lotIndex])).toEqual([
      ["sale", 0],
      ["sale", 1],
    ]);
  });
});
