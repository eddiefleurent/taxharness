import { expect } from "vitest";
import type { ValidatedBroker } from "../../src/parsers/index.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalAcquisition, CapitalLot, EquityCompFact } from "../../src/tax/core/schemas.js";
import type { WalletLotMethod } from "../../src/tax/crypto-1099da-lots.js";
import type { BrokerCase } from "./properties-broker-import-parity-helpers.js";
import { SeededRng } from "./property-harness.js";

export const MICRO = 1_000_000;
export const WALLETS = [
  { broker: "Coinbase", accountId: "main" },
  { broker: "Coinbase", accountId: "vault" },
  { broker: "Kraken", accountId: undefined },
] as const;
export const ASSETS = ["BTC", "ETH"] as const;

export const total = (values: readonly number[]) => sumSafeCents(values);

export function iso(base: number, day: number): string {
  return new Date(Date.UTC(base, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

export function plusYears(date: string, years: number): string {
  return `${Number(date.slice(0, 4)) + years}${date.slice(4)}`;
}

export function halfUp(totalCents: number, part: number, whole: number): number {
  const sign = totalCents < 0 ? -1n : 1n;
  const product = BigInt(Math.abs(totalCents)) * BigInt(part);
  const quotient = product / BigInt(whole);
  const remainder = product - quotient * BigInt(whole);
  return Number(sign * (remainder * 2n >= BigInt(whole) ? quotient + 1n : quotient));
}

export interface Portfolio {
  lots: CapitalLot[];
  acquisitions: CapitalAcquisition[];
  method: WalletLotMethod;
  specificIds: Record<string, string[]>;
}

export function cryptoPortfolio(rng: SeededRng): Portfolio {
  const acquisitions: CapitalAcquisition[] = [];
  let n = 0;
  for (const wallet of WALLETS) {
    for (const asset of ASSETS) {
      for (let i = rng.int(0, 4); i > 0; i -= 1) {
        n += 1;
        acquisitions.push({
          id: `acq-${n}`,
          broker: wallet.broker,
          ...(wallet.accountId ? { accountId: wallet.accountId } : {}),
          description: `${asset} purchase`,
          symbol: asset,
          quantity: rng.int(1, 4 * MICRO) / MICRO,
          dateAcquired: iso(2024, rng.int(0, 500)),
          ...(rng.bool(0.9) ? { costBasisCents: rng.int(0, 6_000_000) } : {}),
        });
      }
    }
  }
  const lots: CapitalLot[] = Array.from({ length: rng.int(1, 9) }, (_, index) => {
    const wallet = rng.pick(WALLETS);
    const asset = rng.pick(ASSETS);
    const known = rng.bool(0.2);
    return {
      id: `sale-${index}`,
      source: "crypto",
      broker: wallet.broker,
      ...(wallet.accountId ? { accountId: wallet.accountId } : {}),
      description: `${asset} sale`,
      symbol: asset,
      quantity: rng.int(1, 6 * MICRO) / MICRO,
      term: "short",
      covered: known,
      reportedOn1099B: true,
      dateSold: iso(2024, rng.int(0, 700)),
      proceedsCents: rng.int(1, 9_000_000),
      costBasisCents: known ? rng.int(1, 9_000_000) : 0,
      washSaleDisallowedCents: 0,
      ...(rng.bool(0.25) ? { adjustmentCents: -rng.int(0, 90_000), adjustmentCode: "E" } : {}),
    };
  });
  const specificIds: Record<string, string[]> = {};
  for (const lot of lots) {
    if (!rng.bool(0.3) || acquisitions.length === 0) continue;
    specificIds[lot.id] = rng.shuffle(acquisitions.map((a) => a.id)).slice(0, rng.int(1, 4));
  }
  return { lots, acquisitions, method: rng.pick(["fifo", "hifo"] as const), specificIds };
}

interface OracleTake {
  disposalId: string;
  acquisitionId: string;
  units: number;
}

export function oracleWallet(p: Portfolio): OracleTake[] {
  return oracleWalletTakes(p).flatMap(({ known, ...take }) => (known ? [take] : []));
}

export function oracleMissingBasis(p: Portfolio): OracleTake[] {
  return oracleWalletTakes(p).flatMap(({ known, ...take }) => (known ? [] : [take]));
}

function oracleWalletTakes(p: Portfolio): (OracleTake & { known: boolean })[] {
  const keyOf = (broker: string, account: string | undefined, asset: string) =>
    [broker.toLowerCase(), (account ?? "").toLowerCase(), asset.toUpperCase()].join("|");
  const left = new Map(p.acquisitions.map((a) => [a.id, Math.round((a.quantity ?? 0) * MICRO)]));
  const disposals = p.lots
    .filter((l) => l.source === "crypto" && l.reportedOn1099B && !l.covered && l.costBasisCents === 0 && l.proceedsCents > 0)
    .sort((a, b) => (a.dateSold ?? "").localeCompare(b.dateSold ?? "") || a.id.localeCompare(b.id));
  const takes: (OracleTake & { known: boolean })[] = [];
  for (const sale of disposals) {
    const key = keyOf(sale.broker, sale.accountId, sale.symbol ?? "");
    const open = p.acquisitions.filter(
      (a) => keyOf(a.broker, a.accountId, a.symbol ?? "") === key && a.dateAcquired <= (sale.dateSold ?? "") && (left.get(a.id) ?? 0) > 0,
    );
    const listed = p.specificIds[sale.id];
    const unitCost = (a: CapitalAcquisition) => (a.costBasisCents ?? 0) / Math.round((a.quantity ?? 0) * MICRO);
    const ordered = listed
      ? listed.flatMap((id) => open.filter((a) => a.id === id))
      : [...open].sort((a, b) => {
          if (p.method === "hifo") {
            const unknownA = a.costBasisCents === undefined;
            const unknownB = b.costBasisCents === undefined;
            if (unknownA !== unknownB) return unknownA ? 1 : -1;
            const scaled = (x: CapitalAcquisition) =>
              (BigInt(x.costBasisCents ?? 0) * 10n ** 24n) / BigInt(Math.round((x.quantity ?? 0) * MICRO));
            if (scaled(a) !== scaled(b)) return scaled(a) > scaled(b) ? -1 : 1;
          }
          return a.dateAcquired.localeCompare(b.dateAcquired) || a.id.localeCompare(b.id);
        });
    expect(ordered.every((a) => Number.isFinite(unitCost(a)))).toBe(true);
    let need = Math.round((sale.quantity ?? 0) * MICRO);
    for (const a of ordered) {
      if (need === 0) break;
      const units = Math.min(need, left.get(a.id) ?? 0);
      left.set(a.id, (left.get(a.id) ?? 0) - units);
      need -= units;
      takes.push({ disposalId: sale.id, acquisitionId: a.id, units, known: a.costBasisCents !== undefined });
    }
  }
  return takes;
}

export const PLANS = ["rsu", "espp", "iso", "nso"] as const;

export interface EquityCase {
  lot: CapitalLot;
  fact: EquityCompFact;
}

export function equityCase(rng: SeededRng, index: number): EquityCase {
  const plan = rng.pick(PLANS);
  const grantDay = rng.int(0, 600);
  const acquiredDay = grantDay + rng.int(0, 900);
  const soldDay = acquiredDay + rng.int(0, 900);
  const factUnits = rng.int(1, 500) * (rng.bool(0.3) ? 1_000 : MICRO);
  const lotUnits = rng.bool(0.5) ? factUnits : rng.int(1, factUnits);
  const cost = plan === "rsu" ? 0 : rng.int(0, 4_000_000);
  const fmv = cost + rng.int(-200_000, 6_000_000);
  const fact: EquityCompFact = {
    id: `fact-${index}`,
    lotId: `eq-${index}`,
    plan,
    grantDate: iso(2021, grantDay),
    acquiredDate: iso(2021, acquiredDay),
    quantity: factUnits / MICRO,
    actualCostCents: cost,
    ...(rng.bool(0.95) ? { acquisitionFmvCents: Math.max(0, fmv) } : {}),
    ...(plan === "espp" && rng.bool(0.9) ? { grantFmvCents: rng.int(0, 5_000_000), grantDateOptionPriceCents: rng.int(0, 4_000_000) } : {}),
  };
  const correctGuess = halfUp(cost, lotUnits, factUnits);
  const lot: CapitalLot = {
    id: `eq-${index}`,
    source: "1099-b",
    broker: "Equity Broker",
    description: `${plan.toUpperCase()} shares`,
    symbol: "ACME",
    quantity: lotUnits / MICRO,
    term: "short",
    covered: true,
    dateAcquired: fact.acquiredDate,
    dateSold: iso(2021, soldDay),
    proceedsCents: rng.int(0, 9_000_000),
    costBasisCents: rng.pick([0, correctGuess, rng.int(0, 9_000_000)]),
    washSaleDisallowedCents: 0,
    ...(rng.bool(0.15) ? { esppOrdinaryIncomeCents: rng.int(0, 500_000) } : {}),
  };
  return { lot, fact };
}

export function oracleOrdinary(c: EquityCase): number | undefined {
  const lotUnits = Math.round((c.lot.quantity ?? 0) * MICRO);
  const factUnits = Math.round((c.fact.quantity ?? 0) * MICRO);
  const scale = (value: number | undefined) => (value === undefined ? undefined : halfUp(value, lotUnits, factUnits));
  const cost = scale(c.fact.actualCostCents)!;
  const fmv = scale(c.fact.acquisitionFmvCents);
  const sold = c.lot.dateSold!;
  const qualifying = sold > plusYears(c.fact.grantDate!, 2) && sold > plusYears(c.fact.acquiredDate!, 1);
  const gain = c.lot.proceedsCents - cost;
  if (c.fact.plan === "rsu" || c.fact.plan === "nso") return fmv === undefined ? undefined : Math.max(0, fmv - cost);
  if (c.fact.plan === "iso" && qualifying) return 0;
  if (qualifying) {
    const grantFmv = scale(c.fact.grantFmvCents);
    const grantPrice = scale(c.fact.grantDateOptionPriceCents);
    return grantFmv === undefined || grantPrice === undefined ? undefined : Math.max(0, Math.min(gain, grantFmv - grantPrice));
  }
  if (fmv === undefined) return undefined;
  return Math.max(0, c.fact.plan === "iso" ? Math.min(fmv - cost, gain) : fmv - cost);
}

export const BROKER_CASES: Record<Exclude<ValidatedBroker, "wealthfront">, BrokerCase> = {
  fidelity: "Fidelity",
  robinhood: "Robinhood",
  schwab: "Charles Schwab",
  etrade: "E*Trade",
  vanguard: "Vanguard",
};

export function wealthfrontRows(rng: SeededRng): { rows: string[][]; proceeds: number; basis: number; wash: number } {
  const header = [
    "Description of property",
    "Date acquired",
    "Date sold",
    "Sales price",
    "Cost",
    "Code(s)",
    "Amount of adjustment",
    "Gain (Loss)",
    "Holding period",
  ];
  const specs = Array.from({ length: rng.int(1, 12) }, (_, i) => {
    const proceeds = rng.int(100, 2_000_000);
    const cost = rng.int(100, 2_000_000);
    const wash = cost > proceeds && rng.bool(0.4) ? rng.int(1, cost - proceeds) : 0;
    return { i, proceeds, cost, wash };
  });
  const money = (cents: number) => (cents / 100).toFixed(2);
  const rows = specs.map((s) => [
    `${10 + s.i} sh VTI`,
    "01/05/2025",
    "06/10/2025",
    money(s.proceeds),
    money(s.cost),
    s.wash ? "W" : "",
    money(s.wash),
    money(s.proceeds - s.cost + s.wash),
    "Short-term",
  ]);
  return {
    rows: [header, ...rows],
    proceeds: total(specs.map((s) => s.proceeds)),
    basis: total(specs.map((s) => s.cost)),
    wash: total(specs.map((s) => s.wash)),
  };
}

export function seedRng(seed: number): SeededRng {
  return new SeededRng(seed);
}
