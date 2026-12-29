import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import type { CapitalAcquisition, CapitalLot, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { analyzeCrossAccountWashSales } from "../../src/tax/wash-sale-ledger.js";
import { runProperty } from "../helpers/property-harness.js";

const A = { broker: "Schwab", accountId: "S-1", accountType: "Individual" };
const B = { broker: "Fidelity", accountId: "F-2", accountType: "Brokerage" };

function iso(day: number): string {
  return new Date(Date.UTC(2025, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function lot(id: string, account: typeof A, fields: Partial<CapitalLot>): CapitalLot {
  return {
    id,
    source: "1099-b",
    ...account,
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    quantity: 10,
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function advisoryEstimates(lots: CapitalLot[], acquisitions: CapitalAcquisition[] = []): string[] {
  return capitalWarnings(lots, acquisitions)
    .filter((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE")
    .map((w) => w.message.match(/Estimated disallowed loss (\$[\d,.]+)\./)?.[1] ?? "");
}

describe("Broker-Zero wash-sale chain replacement order", () => {
  it("lets a broker-reported wash keep its own same-account replacement shares", () => {
    runProperty({
      name: "wash-chain-reported-reserves",
      runs: 80,
      baseSeed: 0x7e2_3141,
      generate: (rng) => ({ gap: rng.int(1, 9), lossCents: rng.int(1, 5_000_000), reportedCents: rng.int(1, 5_000_000) }),
      check: ({ gap, lossCents, reportedCents }) => {
        const reported = lot("L", A, {
          dateAcquired: iso(60),
          dateSold: iso(100),
          proceedsCents: 100_000,
          costBasisCents: 100_000 + reportedCents,
          washSaleDisallowedCents: reportedCents,
          adjustmentCode: "W",
        });
        const replacement = lot("R", A, {
          dateAcquired: iso(100 + gap),
          dateSold: iso(250),
          proceedsCents: 900_000,
          costBasisCents: 800_000,
        });
        const later = lot("L2", B, {
          dateAcquired: iso(70),
          dateSold: iso(110),
          proceedsCents: 100_000,
          costBasisCents: 100_000 + lossCents,
        });
        const chain = applyWashSaleChains([reported, replacement, later]);
        expect(chain.links).toEqual([]);
        expect(chain.appliedDisallowedCents).toBe(0);
      },
    });
  });

  it("reserves a reported wash's replacement even when another account's loss was sold first", () => {
    const reported = lot("W", A, {
      dateAcquired: iso(10),
      dateSold: iso(120),
      proceedsCents: 50_000,
      costBasisCents: 80_000,
      washSaleDisallowedCents: 30_000,
      adjustmentCode: "W",
    });
    const replacement = lot("R", A, { dateAcquired: iso(115), dateSold: iso(250), proceedsCents: 900_000, costBasisCents: 830_000 });
    const earlier = lot("L", B, { dateAcquired: iso(60), dateSold: iso(110), proceedsCents: 50_000, costBasisCents: 100_000 });
    const chain = applyWashSaleChains([reported, replacement, earlier]);
    expect(chain.links).toEqual([]);
    expect(chain.lots.find((row) => row.id === "R")).toEqual(replacement);
  });

  it("keeps a partly reserved replacement as one Form 8949 row when another security chains", () => {
    const reported = lot("W", A, {
      quantity: 5,
      dateAcquired: iso(10),
      dateSold: iso(100),
      proceedsCents: 50_000,
      costBasisCents: 80_000,
      washSaleDisallowedCents: 30_000,
      adjustmentCode: "W",
    });
    const replacement = lot("R", A, { dateAcquired: iso(105), dateSold: iso(250), proceedsCents: 900_000, costBasisCents: 830_000 });
    const other = { description: "Zed Inc", symbol: "ZED" };
    const zedLoss = lot("ZL", A, { ...other, dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
    const zedRepl = lot("ZR", B, { ...other, dateAcquired: iso(110), dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    const chain = applyWashSaleChains([reported, replacement, zedLoss, zedRepl]);
    expect(chain.links.map((link) => link.replacementId)).toEqual(["ZR"]);
    expect(chain.lots.filter((row) => row.symbol === "ACME")).toEqual([reported, replacement]);
  });

  it("stops at an earlier replacement the chain can't adjust instead of skipping to a later one", () => {
    const loss = lot("L", A, { dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
    const manual = lot("X", B, {
      dateAcquired: iso(95),
      dateSold: iso(150),
      proceedsCents: 60_000,
      costBasisCents: 40_000,
      adjustmentCode: "O",
      adjustmentCents: 0,
    });
    const later = lot("R", B, { dateAcquired: iso(110), dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    expect(applyWashSaleChains([loss, manual, later]).links).toEqual([]);
    expect(advisoryEstimates([loss, manual, later])).toContain("$500.00");
  });

  it("doesn't chain past a buy with no share count, so the advisory isn't added on top of a chained loss", () => {
    const loss = lot("L", A, { dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
    const half = lot("R", B, { quantity: 5, dateAcquired: iso(105), dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    const buy: CapitalAcquisition = {
      id: "buy",
      broker: B.broker,
      accountId: B.accountId,
      accountType: B.accountType,
      description: "ACME Corp",
      symbol: "ACME",
      dateAcquired: iso(95),
    };
    expect(applyWashSaleChains([loss, half], [buy]).appliedDisallowedCents).toBe(0);
    expect(advisoryEstimates([loss, half], [buy])).toEqual(["$500.00"]);
  });

  it("keeps chain warnings out of a separate return when both lots are the spouse's", () => {
    for (const filingStatus of ["mfs", "mfj"] as const) {
      const loss = lot("L", A, {
        owner: "spouse",
        dateAcquired: iso(50),
        dateSold: iso(100),
        proceedsCents: 50_000,
        costBasisCents: 100_000,
      });
      const replacement = lot("R", B, {
        owner: "spouse",
        dateAcquired: iso(110),
        dateSold: iso(200),
        proceedsCents: 90_000,
        costBasisCents: 60_000,
      });
      const draft = {
        taxYear: 2025,
        filingStatus,
        taxpayer: { firstName: "Pat", lastName: "Doe", age: 40 },
        ...(filingStatus === "mfj" ? { spouse: { firstName: "Sam", lastName: "Doe", age: 40 } } : {}),
        w2s: [],
        capitalLots: [loss, replacement],
        roundingMode: "cents",
      } as TaxReturnInputDraft;
      const applied = calculateReturn(draft).warnings.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED");
      expect(applied).toHaveLength(filingStatus === "mfs" ? 0 : 1);
      const buy = {
        id: "buy",
        broker: B.broker,
        accountId: B.accountId,
        description: "ACME Corp",
        symbol: "ACME",
        quantity: 10,
        dateAcquired: iso(110),
      };
      const bought = calculateReturn({ ...draft, capitalLots: [loss], capitalAcquisitions: [buy] } as TaxReturnInputDraft);
      const intoBuy = bought.warnings.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED");
      expect(intoBuy).toHaveLength(filingStatus === "mfs" ? 0 : 1);
    }
  });

  it("treats an acquisition that repeats a lot's own buy as that lot, not a second replacement", () => {
    const loss = lot("L", A, { dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
    const sold = lot("repl", B, { dateAcquired: iso(110), dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    const same: CapitalAcquisition = {
      id: "a1",
      broker: B.broker,
      accountId: B.accountId,
      accountType: B.accountType,
      description: "ACME Corp",
      symbol: "ACME",
      quantity: 10,
      dateAcquired: iso(110),
    };
    const chain = applyWashSaleChains([loss, sold], [same]);
    expect(chain.links.map((link) => [link.replacementId, link.disallowedLossCents])).toEqual([["repl", 50_000]]);
    expect(chain.deferred).toEqual([]);
  });

  it("counts only the unsold part of a buy whose sold shares are also a lot", () => {
    const loss = lot("L", A, { quantity: 14, dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 70_000, costBasisCents: 140_000 });
    const sold = lot("part", B, { quantity: 4, dateAcquired: iso(105), dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    const buy: CapitalAcquisition = {
      id: "a1",
      broker: B.broker,
      accountId: B.accountId,
      accountType: B.accountType,
      description: "ACME Corp",
      symbol: "ACME",
      quantity: 10,
      dateAcquired: iso(105),
    };
    const chain = applyWashSaleChains([loss, sold], [buy]);
    expect(chain.links.map((link) => [link.replacementId, link.matchedMicroShares, link.disallowedLossCents])).toEqual([
      ["a1", 6_000_000, 30_000],
      ["part", 4_000_000, 20_000],
    ]);
    expect(chain.appliedDisallowedCents).toBe(50_000);
  });

  it("leaves a loss unchained when another account holds the same security with an unknown buy date", () => {
    const loss = lot("L", A, { dateAcquired: iso(50), dateSold: iso(100), proceedsCents: 50_000, costBasisCents: 100_000 });
    const various = lot("V", B, { dateAcquired: "Various", dateSold: iso(200), proceedsCents: 90_000, costBasisCents: 60_000 });
    const later = lot(
      "R",
      { ...B, accountId: "F-3" },
      { dateAcquired: iso(120), dateSold: iso(220), proceedsCents: 90_000, costBasisCents: 60_000 },
    );
    expect(applyWashSaleChains([loss, various, later]).links).toEqual([]);
    const earlier = lot("V", B, { dateAcquired: "Various", dateSold: iso(90), proceedsCents: 90_000, costBasisCents: 60_000 });
    expect(applyWashSaleChains([loss, earlier, later]).links).toEqual([]);
    const boundary = lot("V", B, { dateAcquired: "Various", dateSold: iso(70), proceedsCents: 90_000, costBasisCents: 60_000 });
    expect(applyWashSaleChains([loss, boundary, later]).links).toEqual([]);
    const outside = lot("V", B, { dateAcquired: "Various", dateSold: iso(69), proceedsCents: 90_000, costBasisCents: 60_000 });
    expect(applyWashSaleChains([loss, outside, later]).links.map((link) => link.replacementId)).toEqual(["R"]);
  });

  it("keeps newest-first split order so a re-sold replacement washes its pieces in the original sequence", () => {
    runProperty({
      name: "wash-chain-split-piece-order",
      runs: 60,
      baseSeed: 0x5b1_7e0d,
      generate: (rng) => ({ d1: rng.int(1, 5_000), d2: rng.int(1, 5_000), pr: rng.int(0, 999) }),
      check: ({ d1, d2, pr }) => {
        const C = { broker: "Vanguard", accountId: "V-3", accountType: "Individual" };
        const l1 = lot("L1", A, {
          quantity: 2,
          dateAcquired: iso(0),
          dateSold: iso(35),
          proceedsCents: 2_000,
          costBasisCents: 2_000 + 2 * d1,
        });
        const l2 = lot("L2", A, {
          quantity: 3,
          dateAcquired: iso(0),
          dateSold: iso(40),
          proceedsCents: 3_000,
          costBasisCents: 3_000 + 3 * d2,
        });
        const r = lot("R", B, { quantity: 10, dateAcquired: iso(31), dateSold: iso(151), proceedsCents: 10 * pr, costBasisCents: 10_000 });
        const q: CapitalAcquisition = { id: "Q", ...C, description: "ACME Corp", symbol: "ACME", quantity: 7, dateAcquired: iso(155) };
        const chain = applyWashSaleChains([l1, l2, r], [q]);
        const pieces = chain.lots.filter((l) => l.id.startsWith("R")).map((l) => [l.id, l.quantity, l.washBasisAdjustmentCents ?? 0]);
        expect(pieces).toEqual([
          ["R", 5, 0],
          ["R#wash-2", 3, 3 * d2],
          ["R#wash-3", 2, 2 * d1],
        ]);
        const rLinks = chain.links.filter((link) => link.lossLotId === "R").map((link) => link.disallowedLossCents);
        expect(rLinks).toEqual([5 * (1_000 - pr), 2 * (1_000 - pr + d2)]);
        expect(chain.appliedDisallowedCents).toBe(2 * d1 + 3 * d2 + 5 * (1_000 - pr) + 2 * (1_000 - pr + d2));
      },
    });
  });
});

it("stops both matchers before a third sale closes a three-lot cycle", () => {
  runProperty({
    name: "wash-three-lot-cycle",
    runs: 40,
    baseSeed: 467,
    generate: (rng) => rng.int(1, 100_000),
    check: (costBasisCents) => {
      const lots = [
        lot("a", A, { dateAcquired: iso(9), dateSold: iso(10), costBasisCents }),
        lot("b", B, { dateAcquired: iso(7), dateSold: iso(11), costBasisCents }),
        lot("c", { ...B, accountId: "C" }, { dateAcquired: iso(8), dateSold: iso(12), costBasisCents }),
      ];
      const ledger = analyzeCrossAccountWashSales(lots);
      const edges = [
        ["a", "b"],
        ["b", "c"],
      ];
      expect(ledger.matches.map((m) => [m.lossLotId, m.replacementLotId])).toEqual(edges);
      expect(applyWashSaleChains(lots).links.map((m) => [m.lossLotId, m.replacementId])).toEqual(edges);
      expect(ledger.totalEstimatedDisallowedCents).toBe(2 * costBasisCents);
    },
  });
});

it("carries a later long-term loss through an already matched sale to open and sold replacements", () => {
  runProperty({
    name: "wash-revised-holding-period",
    runs: 40,
    baseSeed: 468,
    generate: (rng) => rng.int(370, 700),
    check: (days) => {
      const early = lot("early", A, { dateAcquired: iso(14), dateSold: iso(19), costBasisCents: 100 });
      const late = lot("late", B, { dateAcquired: iso(22 - days), dateSold: iso(22), term: "long", costBasisCents: 200 });
      const buy = { id: "end", ...B, description: "ACME", symbol: "ACME", quantity: 10, dateAcquired: iso(24) };
      const open = applyWashSaleChains([early, late], [buy]);
      const expected = iso(19 - days);
      expect(open.links[0]).toMatchObject({ tackedAcquiredDate: expected, basisAdjustmentCents: 300 });
      expect(open.deferred[0]).toMatchObject({ tackedAcquiredDate: expected, basisAdjustmentCents: 300 });
      const sold = applyWashSaleChains([early, late, lot("end", B, { ...buy, dateSold: iso(50), proceedsCents: 500 })]);
      expect(sold.lots.find((row) => row.id === "end")).toMatchObject({ dateAcquired: expected, term: "long" });
    },
  });
});

it("tacks a later five-share loss onto only five of ten downstream shares", () => {
  runProperty({
    name: "wash-partial-revised-holding-period",
    runs: 40,
    baseSeed: 469,
    generate: (rng) => rng.int(370, 700),
    check: (days) => {
      const early = lot("early", A, { dateAcquired: iso(14), dateSold: iso(19), costBasisCents: 100 });
      const late = lot("late", B, { quantity: 5, dateAcquired: iso(22 - days), dateSold: iso(22), term: "long", costBasisCents: 200 });
      const end = lot("end", B, { dateAcquired: iso(24), dateSold: iso(50), proceedsCents: 500 });
      const sold = applyWashSaleChains([early, late, end]);
      expect(sold.lots.filter((row) => row.id.startsWith("end"))).toEqual([
        expect.objectContaining({ quantity: 5, dateAcquired: iso(19), term: "short", washBasisAdjustmentCents: 50 }),
        expect.objectContaining({ quantity: 5, dateAcquired: iso(19 - days), term: "long", washBasisAdjustmentCents: 250 }),
      ]);
    },
  });
});
