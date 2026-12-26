import { describe, expect, it } from "vitest";
import { buildCarryforwardFromReturn, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { inspectWashSaleChains } from "../../src/tax/investor-workflows.js";
import { buildReturnProvenance } from "../../src/tax/provenance/line-provenance.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function isoDay(offsetDays: number): string {
  return new Date(Date.UTC(2025, 5, 1 + offsetDays)).toISOString().slice(0, 10);
}

interface Trade {
  account: string;
  symbol: string;
  quantity: number | undefined;
  bought: number;
  held: number;
  proceedsCents: number;
  costBasisCents: number;
  owner: "primary" | "spouse";
}

interface Household {
  filingStatus: "mfj" | "mfs";
  sales: Trade[];
  buys: Trade[];
}

function trade(rng: SeededRng): Trade {
  return {
    account: rng.pick(["A", "B", "C"]),
    symbol: rng.pick(["ACME", "ACME", "OTHER"]),
    quantity: rng.int(0, 9) === 0 ? undefined : rng.int(1, 10),
    bought: rng.int(-60, 60),
    held: rng.int(1, 60),
    proceedsCents: rng.int(1, 20) * 10_000,
    costBasisCents: rng.int(1, 20) * 10_000,
    owner: rng.pick(["primary", "spouse"]),
  };
}

function household(rng: SeededRng): Household {
  return {
    filingStatus: rng.pick(["mfj", "mfs"]),
    sales: Array.from({ length: rng.int(2, 4) }, () => trade(rng)),
    buys: Array.from({ length: rng.int(0, 3) }, () => trade(rng)),
  };
}

function returnFor({ filingStatus, sales, buys }: Household, id: (kind: string, index: number) => string) {
  const holding = ({ account, symbol, quantity, bought }: Trade) => ({
    broker: "Broker",
    accountId: account,
    description: symbol,
    symbol,
    ...(quantity !== undefined && { quantity }),
    dateAcquired: isoDay(bought),
  });
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus,
    state: "none",
    capitalLots: sales.map((sale, index) => ({
      ...holding(sale),
      id: id("sale", index),
      source: "1099-b",
      term: "short",
      covered: true,
      dateSold: isoDay(sale.bought + sale.held),
      proceedsCents: sale.proceedsCents,
      costBasisCents: sale.costBasisCents,
      owner: sale.owner,
    })),
    capitalAcquisitions: buys.map((buy, index) => ({ ...holding(buy), id: id("buy", index) })),
  });
}

function withoutIds(value: unknown): unknown {
  const text = JSON.stringify(value).replace(/"submittedAcquisitionId":"[^"]*",/g, "");
  return JSON.parse(text.replace(/\b(sale|buy)-(shared|\d)(#\d+)?/g, "$1"));
}

describe("sales and purchases that share an id", () => {
  it("get the same wash sales, basis carried forward and warnings as with their own ids", () => {
    runProperty({
      name: "shared lot and purchase ids",
      runs: 250,
      baseSeed: 0x5a1e_2001,
      generate: household,
      check: (home) => {
        const own = returnFor(home, (kind, index) => `${kind}-${index}`);
        const shared = returnFor(home, (kind) => `${kind}-shared`);
        const expected = calculateReturn(own);
        const actual = calculateReturn(shared);
        expect(withoutIds(actual.federal)).toEqual(withoutIds(expected.federal));
        expect(withoutIds(actual.warnings)).toEqual(withoutIds(expected.warnings));
        expect(withoutIds(buildReturnProvenance(shared, actual))).toEqual(withoutIds(buildReturnProvenance(own, expected)));
        const separate = home.filingStatus === "mfs";
        const inspect = (input: typeof own) => inspectWashSaleChains(input.capitalLots, input.capitalAcquisitions, separate);
        expect(withoutIds(inspect(shared).links)).toEqual(withoutIds(inspect(own).links));
      },
    });
  });

  it("keep a separate filer's carried basis when a spouse's unrelated sale has the same id", () => {
    const sale = { account: "A", symbol: "ACME", quantity: 10, bought: -100, held: 100, proceedsCents: 40_000, costBasisCents: 100_000 };
    const home: Household = {
      filingStatus: "mfs",
      sales: [
        { ...sale, owner: "primary" },
        { ...sale, symbol: "OTHER", owner: "spouse" },
      ],
      buys: [{ ...sale, account: "B", bought: 5, owner: "primary" }],
    };
    const { scheduleD } = calculateReturn(returnFor(home, (kind) => kind)).federal;
    expect(scheduleD.washSaleChains?.deferredBasisCarryforwardCents).toBe(60_000);
  });

  it("carry deferred basis to next year under the purchase id that was entered", () => {
    const sale = { account: "A", symbol: "ACME", quantity: 10, bought: -100, held: 100, proceedsCents: 40_000, costBasisCents: 100_000 };
    const purchase = { ...sale, bought: 5, quantity: 4, owner: "primary" as const };
    const home: Household = {
      filingStatus: "mfj",
      sales: [{ ...sale, owner: "primary" }],
      buys: [
        { ...purchase, account: "B" },
        { ...purchase, account: "C" },
      ],
    };
    const input = returnFor(home, (kind) => kind);
    const result = calculateReturn(input);
    const { links = [], deferred = [] } = result.federal.scheduleD.washSaleChains ?? {};
    expect(new Set(deferred.map((entry) => entry.acquisitionId)).size).toBe(2);
    expect(new Set(links.map((link) => link.replacementId))).toEqual(new Set(deferred.map((entry) => entry.acquisitionId)));
    const carried = [
      ["buy", 24_000],
      ["buy", 24_000],
    ];
    const snapshot = JSON.stringify({ schemaVersion: buildCarryforwardFromReturn(result).schemaVersion, result });
    for (const { deferredWashSaleLots } of [buildCarryforwardFromReturn(result), parsePriorYearCarryforward(snapshot).carryforward]) {
      expect(deferredWashSaleLots?.map((lot) => [lot.acquisitionId, lot.basisAdjustmentCents])).toEqual(carried);
    }
    const ledger = rollForward(result, input).carryoverLedger;
    expect(ledger.entries.filter((row) => row.kind === "wash").map((row) => [row.wash?.acquisitionId, row.amountCents])).toEqual(carried);
  });
});
