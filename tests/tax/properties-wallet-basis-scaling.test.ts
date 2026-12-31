import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool, FILL_WALLET_BASIS_TOOL, parseWalletBasisOptions } from "../../src/mcp/core/investor-tools.js";
import { withOwnIds } from "../../src/tax/capital-lot-context.js";
import {
  type CapitalAcquisition,
  CapitalAcquisitionSchema,
  type CapitalLot,
  CapitalLotSchema,
  MAX_CAPITAL_LOTS,
} from "../../src/tax/core/schemas.js";
import {
  assignWalletBasis,
  isMissingBasisDisposal,
  type WalletLotMethod,
  type WalletLotOptions,
} from "../../src/tax/crypto-1099da-lots.js";
import { WalletBucketPool } from "../../src/tax/crypto-1099da-pool.js";
import { dayNumber, inferHoldingPeriod } from "../../src/tax/holding-period.js";
import { SHARE_SCALE, shareUnits } from "../../src/tax/wash-sale-ledger.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface RefInv {
  acq: CapitalAcquisition;
  submittedId: string;
  wallet: string;
  asset: string;
  day: number;
  units: number;
  cost: number | undefined;
  takenUnits: number;
  takenCents: number;
}

function refWallet(broker: string, accountId: string | undefined): string {
  return `${broker.trim().toLowerCase()}\0${accountId?.trim().toLowerCase() ?? ""}`;
}

function refAsset(row: { symbol?: string; cusip?: string; description: string }): string {
  return (row.symbol?.trim() || row.cusip?.trim() || row.description.trim()).toUpperCase();
}

function refShare(total: number, part: number, whole: number): number {
  if (part === whole) return total;
  if (total < 0) return -refShare(-total, part, whole);
  return Number((BigInt(total) * BigInt(part) * 2n + BigInt(whole)) / (BigInt(whole) * 2n));
}

function refFifo(a: RefInv, b: RefInv): number {
  return a.day - b.day || a.acq.id.localeCompare(b.acq.id);
}

function refHifo(a: RefInv, b: RefInv): number {
  if (a.cost === undefined || b.cost === undefined) {
    if (a.cost !== b.cost) return a.cost === undefined ? 1 : -1;
    return refFifo(a, b);
  }
  const lhs = BigInt(a.cost) * BigInt(b.units);
  const rhs = BigInt(b.cost) * BigInt(a.units);
  if (lhs !== rhs) return lhs > rhs ? -1 : 1;
  return refFifo(a, b);
}

function referenceWalletBasis(lots: readonly CapitalLot[], acquisitions: readonly CapitalAcquisition[], options: WalletLotOptions = {}) {
  const ownAcqs = withOwnIds(acquisitions);
  const inv: RefInv[] = [];
  for (let i = 0; i < ownAcqs.length; i += 1) {
    const acq = ownAcqs[i];
    const raw = acquisitions[i];
    if (!acq || !raw) continue;
    const units = shareUnits(acq.quantity);
    const day = dayNumber(acq.dateAcquired);
    if (units === undefined || day === undefined) continue;
    inv.push({
      acq,
      submittedId: raw.id,
      wallet: refWallet(acq.broker, acq.accountId),
      asset: refAsset(acq),
      day,
      units,
      cost: acq.costBasisCents,
      takenUnits: 0,
      takenCents: 0,
    });
  }

  const draw = (entry: RefInv, units: number): number => {
    const before = entry.takenCents;
    entry.takenUnits += units;
    if (entry.cost === undefined) return 0;
    entry.takenCents = refShare(entry.cost, entry.takenUnits, entry.units);
    return entry.takenCents - before;
  };

  const identified = lots
    .filter((lot) => lot.source === "crypto" && !isMissingBasisDisposal(lot))
    .sort((a, b) => (a.dateSold ?? "").localeCompare(b.dateSold ?? "") || a.id.localeCompare(b.id));
  const exactFirst = [...identified].sort((a, b) => Number(!a.basisAcquisitionId) - Number(!b.basisAcquisitionId));
  for (const lot of exactFirst) {
    const units = shareUnits(lot.quantity);
    const acqDay = dayNumber(lot.dateAcquired);
    if (units === undefined || acqDay === undefined) continue;
    const wallet = refWallet(lot.broker, lot.accountId);
    const asset = refAsset(lot);
    const bucket = inv.filter((e) => e.wallet === wallet && e.asset === asset);
    const sameDay = bucket.filter((e) => e.day === acqDay);
    let matches: RefInv[];
    if (!lot.basisAcquisitionId) {
      matches = sameDay;
    } else {
      const named = lot.basisAcquisitionId;
      const stripped = named.replace(/#\d+$/, "");
      const exactSame = sameDay.filter((e) => e.acq.id === named);
      const shared = sameDay.filter((e) => e.submittedId === named || e.submittedId === stripped);
      const exactAny = bucket.filter((e) => e.acq.id === named);
      matches = exactSame.length > 0 ? exactSame : shared.length > 0 ? shared : exactAny;
    }
    let needed = units;
    for (const entry of [...matches].sort(refFifo)) {
      if (needed === 0) break;
      const taken = Math.min(needed, entry.units - entry.takenUnits);
      if (taken <= 0) continue;
      draw(entry, taken);
      needed -= taken;
    }
  }

  const disposals = lots
    .map((lot, index) => ({
      lot,
      index,
      wallet: refWallet(lot.broker, lot.accountId),
      asset: refAsset(lot),
      soldDay: dayNumber(lot.dateSold),
      units: shareUnits(lot.quantity),
    }))
    .filter(
      (d): d is typeof d & { soldDay: number; units: number } =>
        isMissingBasisDisposal(d.lot) && d.soldDay !== undefined && d.units !== undefined,
    )
    .sort((a, b) => a.soldDay - b.soldDay || a.lot.id.localeCompare(b.lot.id));

  const output = [...lots];
  const appended: CapitalLot[] = [];
  const assignments: Array<{
    disposalId: string;
    rowId: string;
    acquisitionId: string;
    wallet: string;
    assetKey: string;
    microUnits: number;
    costBasisCents: number;
    proceedsCents: number;
    acquiredDate: string;
  }> = [];
  const shortfalls: Array<{
    disposalId: string;
    lotIndex: number;
    rowId: string;
    wallet: string;
    assetKey: string;
    microUnits: number;
    proceedsCents: number;
    missingBasisAcquisitionId?: string;
  }> = [];
  const usedIds = new Set(lots.map((l) => l.id));

  for (const d of disposals) {
    const open = inv.filter((e) => e.wallet === d.wallet && e.asset === d.asset && e.day <= d.soldDay && e.takenUnits < e.units);
    const ids = options.specificIds ?? {};
    const own = (key: string) => (Object.hasOwn(ids, key) ? ids[key] : undefined);
    const specific = own(d.lot.id) ?? own(d.lot.id.replace(/(#lot-\d+)+$/, ""));
    const candidates = specific
      ? specific.flatMap((id) => open.filter((e) => e.acq.id === id || e.submittedId === id))
      : [...open].sort(options.method === "hifo" ? refHifo : refFifo);

    const chunks: Array<{ entry: RefInv | undefined; units: number; costCents: number; missing?: RefInv }> = [];
    let needed = d.units;
    for (const entry of candidates) {
      if (needed === 0) break;
      const takeUnits = Math.min(needed, entry.units - entry.takenUnits);
      if (takeUnits <= 0) continue;
      const costCents = draw(entry, takeUnits);
      chunks.push(
        entry.cost === undefined
          ? { entry: undefined, units: takeUnits, costCents: 0, missing: entry }
          : { entry, units: takeUnits, costCents },
      );
      needed -= takeUnits;
    }
    const last = chunks.at(-1);
    if (needed > 0 && last?.entry && needed * 2 <= chunks.length + 1) last.units += needed;
    else if (needed > 0) chunks.push({ entry: undefined, units: needed, costCents: 0 });

    const unmatched = chunks.every((c) => c.entry === undefined);
    let cumUnits = 0;
    let cumProceeds = 0;
    let suffix = 1;
    chunks.forEach((chunk, pos) => {
      cumUnits += chunk.units;
      const nextProceeds = refShare(d.lot.proceedsCents, cumUnits, d.units);
      const proceedsCents = nextProceeds - cumProceeds;
      cumProceeds = nextProceeds;
      let rowId = d.lot.id;
      if (pos > 0 && !unmatched) {
        do {
          suffix += 1;
          rowId = `${d.lot.id}#lot-${suffix}`;
        } while (usedIds.has(rowId));
        usedIds.add(rowId);
      }
      if (!unmatched) {
        const qty = chunk.units === d.units ? d.lot.quantity : chunk.units / SHARE_SCALE;
        const base: CapitalLot = { ...d.lot, id: rowId, proceedsCents, ...(qty !== undefined ? { quantity: qty } : {}) };
        const row = chunk.entry
          ? {
              ...base,
              costBasisCents: chunk.costCents,
              dateAcquired: chunk.entry.acq.dateAcquired,
              term: (d.lot.dateSold ? inferHoldingPeriod(chunk.entry.acq.dateAcquired, d.lot.dateSold) : undefined) ?? d.lot.term,
              basisAcquisitionId: chunk.entry.acq.id,
            }
          : base;
        if (pos === 0) output[d.index] = row;
        else appended.push(row);
      }
      if (chunk.entry) {
        assignments.push({
          disposalId: d.lot.id,
          rowId,
          acquisitionId: chunk.entry.acq.id,
          wallet: d.wallet,
          assetKey: d.asset,
          microUnits: chunk.units,
          costBasisCents: chunk.costCents,
          proceedsCents,
          acquiredDate: chunk.entry.acq.dateAcquired,
        });
      } else {
        shortfalls.push({
          disposalId: d.lot.id,
          lotIndex: d.index,
          rowId,
          wallet: d.wallet,
          assetKey: d.asset,
          microUnits: chunk.units,
          proceedsCents,
          ...(chunk.missing ? { missingBasisAcquisitionId: chunk.missing.acq.id } : {}),
        });
      }
    });
  }

  const remainingKeys: string[] = [];
  const remainingByKey = new Map<string, RefInv[]>();
  for (const e of inv) {
    const key = `${e.wallet}\0\0${e.asset}`;
    const list = remainingByKey.get(key);
    if (list) list.push(e);
    else {
      remainingKeys.push(key);
      remainingByKey.set(key, [e]);
    }
  }
  const remaining = remainingKeys.flatMap((key) =>
    (remainingByKey.get(key) ?? []).map((e) => ({
      acquisitionId: e.acq.id,
      wallet: e.wallet,
      assetKey: e.asset,
      microUnits: e.units - e.takenUnits,
      ...(e.cost !== undefined ? { costBasisCents: e.cost - e.takenCents } : {}),
    })),
  );
  return { lots: [...output, ...appended], assignments, shortfalls, remaining };
}

function isoDate(year: number, dayOffset: number): string {
  const base = Date.UTC(year, 0, 1) + dayOffset * 86_400_000;
  return new Date(base).toISOString().slice(0, 10);
}

interface PortfolioCase {
  lots: CapitalLot[];
  acquisitions: CapitalAcquisition[];
  options: WalletLotOptions;
}

function generatePortfolio(rng: SeededRng): PortfolioCase {
  const method: WalletLotMethod = rng.pick(["fifo", "hifo"]);
  const acqCount = rng.int(4, 16);
  const saleCount = rng.int(4, 14);
  const acquisitions: CapitalAcquisition[] = [];
  const sharedIds = ["shared-a", "shared-b", "shared-a#2"];

  for (let i = 0; i < acqCount; i += 1) {
    const wallet = rng.pick(["Coinbase", "Kraken"]);
    const symbol = rng.pick(["BTC", "ETH"]);
    const qty = rng.pick([0.25, 0.5, 1, 1.5, 2, 3]);
    const unitPrice = rng.pick([10_000, 20_000, 20_000, 35_000]);
    const missingCost = rng.int(0, 6) === 0;
    const id = rng.int(0, 3) === 0 ? rng.pick(sharedIds) : `acq-${i}`;
    acquisitions.push(
      CapitalAcquisitionSchema.parse({
        id,
        broker: wallet,
        accountId: "acct-1",
        description: symbol,
        symbol,
        quantity: qty,
        dateAcquired: isoDate(2024, rng.int(0, 250)),
        ...(missingCost ? {} : { costBasisCents: Math.round(qty * unitPrice) }),
      }),
    );
  }

  const ownAcqs = withOwnIds(acquisitions);
  const lots: CapitalLot[] = [];
  const specificIds: Record<string, string[]> = {};

  for (let i = 0; i < saleCount; i += 1) {
    const wallet = rng.pick(["Coinbase", "Kraken"]);
    const symbol = rng.pick(["BTC", "ETH"]);
    const identified = rng.int(0, 4) === 0;
    const soldDayOffset = rng.int(0, 300);
    const qty = rng.pick([0.25, 0.5, 1, 1.75, 2.5]);
    const id = `sale-${i}`;
    if (identified) {
      const target = rng.pick(ownAcqs);
      const useNamed = rng.int(0, 2) !== 0;
      lots.push(
        CapitalLotSchema.parse({
          id,
          owner: "primary",
          source: "crypto",
          broker: target.broker,
          accountId: target.accountId,
          description: target.symbol ?? "BTC",
          symbol: target.symbol ?? "BTC",
          quantity: qty,
          dateAcquired: target.dateAcquired,
          dateSold: isoDate(2025, soldDayOffset),
          proceedsCents: rng.int(1_000, 80_000),
          costBasisCents: 12_000,
          term: "short",
          covered: false,
          ...(useNamed ? { basisAcquisitionId: target.id } : {}),
        }),
      );
    } else {
      lots.push(
        CapitalLotSchema.parse({
          id,
          owner: "primary",
          source: "crypto",
          broker: wallet,
          accountId: "acct-1",
          description: symbol,
          symbol,
          quantity: qty,
          dateSold: isoDate(2025, soldDayOffset),
          proceedsCents: rng.int(1_000, 80_000),
          costBasisCents: 0,
          term: "short",
          covered: false,
        }),
      );
      if (rng.int(0, 3) === 0) {
        const pickA = rng.pick(ownAcqs);
        const pickB = rng.pick(acquisitions);
        specificIds[id] = rng.int(0, 1) === 0 ? [pickA.id, pickA.id, pickB.id] : [pickB.id, pickA.id];
      }
    }
  }

  return { lots, acquisitions, options: Object.keys(specificIds).length > 0 ? { method, specificIds } : { method } };
}

function buildScaledPortfolio(count: number): { lots: CapitalLot[]; acquisitions: CapitalAcquisition[] } {
  const acquisitions = Array.from({ length: count }, (_, i) =>
    CapitalAcquisitionSchema.parse({
      id: `acq-${String(i).padStart(4, "0")}`,
      broker: "Coinbase",
      accountId: "main",
      description: "BTC",
      symbol: "BTC",
      quantity: 1,
      dateAcquired: isoDate(2023, i % 360),
      costBasisCents: 100_000 + ((i * 7919) % 50_000),
    }),
  );
  const lots = Array.from({ length: count }, (_, i) =>
    CapitalLotSchema.parse({
      id: `sale-${String(i).padStart(4, "0")}`,
      owner: "primary",
      source: "crypto",
      broker: "Coinbase",
      accountId: "main",
      description: "BTC",
      symbol: "BTC",
      quantity: 1,
      dateSold: isoDate(2025, i % 360),
      proceedsCents: 150_000,
      costBasisCents: 0,
      term: "long",
      covered: false,
    }),
  );
  return { lots, acquisitions };
}

function countHeapWork(count: number): number {
  let comparisons = 0;
  const entries = Array.from({ length: count }, (_, i) => ({
    acquisition: { id: `acq-${String(i).padStart(4, "0")}` },
    submittedId: `acq-${String(i).padStart(4, "0")}`,
    acquiredDay: i,
    units: SHARE_SCALE,
    costCents: 100_000 + ((i * 7919) % 50_000),
    takenUnits: 0,
  }));
  const fifoCmp = (a: (typeof entries)[number], b: (typeof entries)[number]) =>
    a.acquiredDay - b.acquiredDay || a.acquisition.id.localeCompare(b.acquisition.id);
  const hifoCmp = (a: (typeof entries)[number], b: (typeof entries)[number]) => {
    comparisons += 1;
    const lhs = BigInt(a.costCents) * BigInt(b.units);
    const rhs = BigInt(b.costCents) * BigInt(a.units);
    if (lhs !== rhs) return lhs > rhs ? -1 : 1;
    return fifoCmp(a, b);
  };
  const pool = new WalletBucketPool(entries, fifoCmp, hifoCmp);
  for (let i = 0; i < count; i += 1) {
    let needed = SHARE_SCALE;
    for (const item of pool.eligibleByHeap(count + i)) {
      if (needed === 0) break;
      const take = Math.min(needed, item.units - item.takenUnits);
      item.takenUnits += take;
      needed -= take;
    }
  }
  return comparisons;
}

describe("wallet basis sweep-line heap parity, scaling, and MCP caps", () => {
  it("matches an independent linear-sort reference oracle across randomized fifo, hifo, and specificIds portfolios", () => {
    runProperty({
      name: "wallet basis sweep-line heap parity",
      runs: 150,
      baseSeed: 0x51ee_b451,
      generate: generatePortfolio,
      check: ({ lots, acquisitions, options }) => {
        const actual = assignWalletBasis(lots, acquisitions, options);
        const expected = referenceWalletBasis(lots, acquisitions, options);
        expect(actual.lots).toEqual(expected.lots);
        expect(actual.assignments).toEqual(expected.assignments);
        expect(actual.shortfalls).toEqual(expected.shortfalls);
        expect(actual.remaining).toEqual(expected.remaining);
      },
    });
  });

  it("scales in O((N + M) log M) comparisons and assigns N = M = 1,200 HIFO and FIFO lots accurately", () => {
    const smallWork = countHeapWork(150);
    const largeWork = countHeapWork(1_200);
    expect(smallWork).toBeGreaterThan(0);
    expect(largeWork / smallWork).toBeLessThan(20);

    const { lots, acquisitions } = buildScaledPortfolio(1_200);
    const totalAcqBasis = acquisitions.reduce((sum, a) => sum + (a.costBasisCents ?? 0), 0);

    for (const method of ["hifo", "fifo"] as const) {
      const result = assignWalletBasis(lots, acquisitions, { method });
      expect(result.assignments).toHaveLength(1_200);
      expect(result.shortfalls).toHaveLength(0);
      expect(result.assignments.reduce((sum, a) => sum + a.costBasisCents, 0)).toBe(totalAcqBasis);
      expect(result.remaining.every((r) => r.microUnits === 0 && r.costBasisCents === 0)).toBe(true);
    }
  });

  it("enforces MAX_CAPITAL_LOTS caps in FILL_WALLET_BASIS_TOOL schema, SpecificIdsSchema, and dispatchInvestorTool", () => {
    const schemaShape = z
      .object({
        properties: z.object({
          specificIds: z.object({ maxProperties: z.number(), additionalProperties: z.object({ maxItems: z.number() }) }),
        }),
      })
      .parse(FILL_WALLET_BASIS_TOOL.inputSchema);
    expect(schemaShape.properties.specificIds.maxProperties).toBe(MAX_CAPITAL_LOTS);
    expect(schemaShape.properties.specificIds.additionalProperties.maxItems).toBe(500);

    const oversizedSpecificIds: Record<string, string[]> = {};
    for (let i = 0; i <= MAX_CAPITAL_LOTS; i += 1) {
      oversizedSpecificIds[`sale-${i}`] = ["acq-0"];
    }
    const parsedOversized = parseWalletBasisOptions({ method: "hifo", specificIds: oversizedSpecificIds });
    expect(parsedOversized.ok).toBe(false);

    const atCapSpecificIds: Record<string, string[]> = {};
    for (let i = 0; i < MAX_CAPITAL_LOTS; i += 1) {
      atCapSpecificIds[`sale-${i}`] = ["acq-0"];
    }
    const parsedAtCap = parseWalletBasisOptions({ method: "hifo", specificIds: atCapSpecificIds });
    expect(parsedAtCap.ok).toBe(true);

    const mcpOversizedIds = dispatchInvestorTool(FILL_WALLET_BASIS_TOOL.name, {
      input: { taxYear: 2025, filingStatus: "single", state: "none" },
      method: "hifo",
      specificIds: oversizedSpecificIds,
    });
    expect(mcpOversizedIds.isError).toBe(true);

    const oversizedLots = Array.from({ length: MAX_CAPITAL_LOTS + 1 }, (_, i) => ({
      id: `lot-${i}`,
      owner: "primary",
      source: "crypto",
      broker: "Coinbase",
      description: "BTC",
      symbol: "BTC",
      quantity: 1,
      dateSold: "2025-06-01",
      proceedsCents: 10_000,
      costBasisCents: 0,
      term: "short",
      covered: false,
    }));
    const mcpOversizedLots = dispatchInvestorTool(FILL_WALLET_BASIS_TOOL.name, {
      input: { taxYear: 2025, filingStatus: "single", state: "none", capitalLots: oversizedLots },
      method: "hifo",
    });
    expect(mcpOversizedLots.isError).toBe(true);

    const oversizedAcqs = Array.from({ length: MAX_CAPITAL_LOTS + 1 }, (_, i) => ({
      id: `acq-${i}`,
      broker: "Coinbase",
      description: "BTC",
      symbol: "BTC",
      quantity: 1,
      dateAcquired: "2024-06-01",
      costBasisCents: 5_000,
    }));
    const mcpOversizedAcqs = dispatchInvestorTool(FILL_WALLET_BASIS_TOOL.name, {
      input: { taxYear: 2025, filingStatus: "single", state: "none", capitalAcquisitions: oversizedAcqs },
      method: "hifo",
    });
    expect(mcpOversizedAcqs.isError).toBe(true);
  });
});
