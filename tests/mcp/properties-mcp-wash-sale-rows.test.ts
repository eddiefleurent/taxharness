import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const row = z.object({ lossLotId: z.string(), lossLotIndex: z.number(), basisAdjustmentCents: z.number() });
const link = row.extend({ replacementId: z.string(), replacementIndex: z.number() });
const deferred = row.extend({ acquisitionId: z.string(), acquisitionIndex: z.number() });
const Report = z.object({ chains: z.array(z.object({ links: z.array(link) })), deferred: z.array(deferred) });

interface Trades {
  sales: { shares: number; lossCents: number }[];
  buys: { shares: number; day: number }[];
}

function trades(rng: SeededRng): Trades {
  return {
    sales: Array.from({ length: rng.int(2, 3) }, () => ({ shares: rng.int(1, 6), lossCents: rng.int(1, 9) * 6_000 })),
    buys: Array.from({ length: rng.int(2, 3) }, () => ({ shares: rng.int(1, 6), day: rng.int(11, 28) })),
  };
}

function reportFor({ sales, buys }: Trades, id: (kind: string, index: number) => string) {
  const holding = { broker: "Broker", description: "ACME", symbol: "ACME" };
  const input = {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    capitalLots: sales.map(({ shares, lossCents }, index) => ({
      ...holding,
      id: id("sale", index),
      owner: "primary",
      source: "1099-b",
      accountId: "A",
      term: "long",
      dateAcquired: "2024-01-10",
      dateSold: "2025-03-10",
      quantity: shares,
      proceedsCents: 100_000,
      costBasisCents: 100_000 + lossCents,
    })),
    capitalAcquisitions: buys.map(({ shares, day }, index) => ({
      ...holding,
      id: id("buy", index),
      accountId: `B${index}`,
      dateAcquired: `2025-03-${day}`,
      quantity: shares,
    })),
  };
  const [content] = dispatchInvestorTool("taxharness_inspect_wash_sales", { input }).content;
  const { chains, deferred: later } = Report.parse(JSON.parse(content?.text ?? ""));
  return { links: chains.flatMap((chain) => chain.links), deferred: later };
}

describe("wash sale report rows", () => {
  it("gives the entered id and the row of every sale and purchase, also when rows share an id", () => {
    runProperty({
      name: "wash sale report rows",
      runs: 60,
      baseSeed: 0x5a1e_2002,
      generate: trades,
      check: (given) => {
        const own = reportFor(given, (kind, index) => `${kind}${index}`);
        expect(own.deferred.length).toBeGreaterThan(0);
        for (const entry of own.links)
          expect([entry.lossLotId, entry.replacementId]).toEqual([`sale${entry.lossLotIndex}`, `buy${entry.replacementIndex}`]);
        for (const entry of own.deferred)
          expect([entry.lossLotId, entry.acquisitionId]).toEqual([`sale${entry.lossLotIndex}`, `buy${entry.acquisitionIndex}`]);
        const shared = reportFor(given, (kind) => kind);
        expect(shared.links).toEqual(own.links.map((entry) => ({ ...entry, lossLotId: "sale", replacementId: "buy" })));
        expect(shared.deferred).toEqual(own.deferred.map((entry) => ({ ...entry, lossLotId: "sale", acquisitionId: "buy" })));
      },
    });
  });
});
