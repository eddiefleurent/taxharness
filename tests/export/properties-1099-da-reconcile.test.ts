import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS, form1099DAAssetKey, reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.js";
import { dayNumber } from "../../src/tax/holding-period.js";
import { expectedReportedSide, runProperty, type SeededRng } from "../helpers/property-harness.js";

const DUPLICATE_CODE = "FORM_1099_DA_DUPLICATE_DISPOSAL";
const MISMATCH_CODE = "FORM_1099_DA_PROCEEDS_MISMATCH";
const MISSING_BASIS_CODE = "FORM_1099_DA_MISSING_BASIS";
const FORM_1099_DA_CODES = new Set([DUPLICATE_CODE, MISMATCH_CODE, MISSING_BASIS_CODE]);

const ASSETS = ["BTC", "ETH", "SOL", "USDC"] as const;
const BROKERS = ["Coinbase", "Kraken", "Gemini", "Self-Custody"] as const;

function isoDay(offsetDays: number): string {
  return new Date(Date.UTC(2025, 3, 1 + offsetDays)).toISOString().slice(0, 10);
}

function usDay(offsetDays: number): string {
  const date = new Date(Date.UTC(2025, 3, 1 + offsetDays));
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${m}/${d}/${date.getUTCFullYear()}`;
}

function randomAssetFields(rng: SeededRng, asset: string): Pick<CapitalLot, "symbol" | "cusip" | "description"> {
  const variant = rng.pick(["symbol", "cusip", "description"] as const);
  const styled = rng.bool(0.5) ? ` ${asset.toLowerCase()} ` : asset;
  if (variant === "symbol") return { symbol: styled, description: `${asset} Disposal` };
  if (variant === "cusip") return { cusip: styled, description: `${asset} Disposal` };
  return { description: styled };
}

function randomCryptoLot(rng: SeededRng, index: number): CapitalLot {
  const asset = rng.pick(ASSETS);
  const reported = rng.pick([true, false, undefined] as const);
  const covered = rng.bool(0.35);
  const proceedsCents = rng.bool(0.1) ? 0 : rng.int(100, 2_000_000);
  const costBasisCents = rng.bool(0.4) ? 0 : rng.int(1, 2_000_000);
  const dayOffset = rng.int(0, 6);
  const dateSold = rng.bool(0.9) ? (rng.bool(0.8) ? isoDay(dayOffset) : usDay(dayOffset)) : undefined;
  return {
    id: `crypto-${String(index).padStart(3, "0")}`,
    source: "crypto",
    broker: rng.pick(BROKERS),
    ...randomAssetFields(rng, asset),
    term: rng.pick(["short", "long"] as const),
    covered,
    ...(reported !== undefined ? { reportedOn1099B: reported } : {}),
    dateAcquired: "2024-01-15",
    ...(dateSold !== undefined ? { dateSold } : {}),
    proceedsCents,
    costBasisCents,
    washSaleDisallowedCents: 0,
  };
}

function randomStockLot(rng: SeededRng, index: number): CapitalLot {
  const ticker = rng.pick(["VTI", "AAPL", "MSFT", "BTC"] as const);
  const reported = rng.pick([true, false, undefined] as const);
  const dayOffset = rng.int(0, 3);
  return {
    id: `stock-${String(index).padStart(3, "0")}`,
    source: "1099-b",
    broker: rng.pick(["Schwab", "Fidelity", "Vanguard"] as const),
    description: `${ticker} Shares`,
    symbol: ticker,
    term: rng.pick(["short", "long"] as const),
    covered: rng.bool(0.5),
    ...(reported !== undefined ? { reportedOn1099B: reported } : {}),
    dateAcquired: "2024-01-15",
    dateSold: isoDay(dayOffset),
    proceedsCents: rng.int(100, 500_000),
    costBasisCents: rng.bool(0.5) ? 0 : rng.int(100, 500_000),
    washSaleDisallowedCents: 0,
  };
}

function randomMixedPortfolio(rng: SeededRng): CapitalLot[] {
  const cryptoCount = rng.int(2, 16);
  const stockCount = rng.int(0, 6);
  const lots: CapitalLot[] = [];
  for (let i = 0; i < cryptoCount; i++) {
    const base = randomCryptoLot(rng, i);
    if (i > 0 && rng.bool(0.45)) {
      const anchor = lots[rng.int(0, i - 1)]!;
      const delta = rng.pick([-150, -101, -100, -25, 0, 25, 100, 101, 250, rng.int(-500, 500)]);
      const anchorIsReported = anchor.reportedOn1099B !== false;
      const flippedReported = anchorIsReported ? false : rng.bool(0.5) ? true : undefined;
      lots.push({
        ...base,
        symbol: anchor.symbol,
        cusip: anchor.cusip,
        description: anchor.description,
        dateSold: anchor.dateSold,
        ...(flippedReported === undefined ? { reportedOn1099B: undefined } : { reportedOn1099B: flippedReported }),
        proceedsCents: Math.max(0, anchor.proceedsCents + delta),
      });
    } else {
      lots.push(base);
    }
  }
  for (let j = 0; j < stockCount; j++) {
    lots.push(randomStockLot(rng, j));
  }
  return lots;
}

describe("Form 1099-DA crypto lot reconciler laws", () => {
  it("produces zero false positives on 1099-b stock and ETF lots", () => {
    runProperty({
      name: "1099-da-zero-stock-false-positives",
      runs: 300,
      baseSeed: 0xda202501,
      generate: (rng) => {
        const count = rng.int(1, 12);
        const base = Array.from({ length: count }, (_, idx) => randomStockLot(rng, idx));
        const mirror: CapitalLot = {
          ...base[0]!,
          id: "stock-mirror",
          reportedOn1099B: base[0]!.reportedOn1099B !== true,
          covered: false,
          costBasisCents: 0,
        };
        return [...base, mirror];
      },
      check: (lots) => {
        const result = reconcileForm1099DA(lots);
        expect(result.duplicateDisposals).toEqual([]);
        expect(result.proceedsMismatches).toEqual([]);
        expect(result.missingBasisLots).toEqual([]);
        expect(result.totalDuplicateProceedsCents).toBe(0);
        expect(result.totalMissingBasisProceedsCents).toBe(0);
        const daWarnings = capitalWarnings(lots).filter((w) => FORM_1099_DA_CODES.has(w.code));
        expect(daWarnings).toEqual([]);
      },
    });
  });

  it("enforces 1-to-1 matching conservation per (assetKey, dateSold) group and exact cent totals", () => {
    runProperty({
      name: "1099-da-one-to-one-conservation",
      runs: 400,
      baseSeed: 0xda202502,
      generate: (rng) => randomMixedPortfolio(rng),
      check: (lots) => {
        const result = reconcileForm1099DA(lots);
        const byId = new Map(lots.map((lot) => [lot.id, lot]));
        const seenReported = new Set<string>();
        const seenCsv = new Set<string>();
        const matchedPerGroup = new Map<string, number>();

        for (const dup of result.duplicateDisposals) {
          expect(seenReported.has(dup.reportedLotId)).toBe(false);
          expect(seenCsv.has(dup.csvLotId)).toBe(false);
          seenReported.add(dup.reportedLotId);
          seenCsv.add(dup.csvLotId);
          const rep = byId.get(dup.reportedLotId)!;
          const csv = byId.get(dup.csvLotId)!;
          expect(rep.source).toBe("crypto");
          expect(csv.source).toBe("crypto");
          expect(expectedReportedSide(rep, lots)).toBe(true);
          expect(expectedReportedSide(csv, lots)).toBe(false);
          expect(dup.proceedsDiffCents).toBe(rep.proceedsCents - csv.proceedsCents);
          expect(Math.abs(dup.proceedsDiffCents)).toBeLessThanOrEqual(FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS);
          const groupKey = `${form1099DAAssetKey(rep)}\0${dayNumber(rep.dateSold)}`;
          expect(form1099DAAssetKey(csv)).toBe(form1099DAAssetKey(rep));
          expect(dayNumber(csv.dateSold)).toBe(dayNumber(rep.dateSold));
          matchedPerGroup.set(groupKey, (matchedPerGroup.get(groupKey) ?? 0) + 1);
        }

        for (const mis of result.proceedsMismatches) {
          expect(seenReported.has(mis.reportedLotId)).toBe(false);
          expect(seenCsv.has(mis.csvLotId)).toBe(false);
          seenReported.add(mis.reportedLotId);
          seenCsv.add(mis.csvLotId);
          const rep = byId.get(mis.reportedLotId)!;
          const csv = byId.get(mis.csvLotId)!;
          expect(rep.source).toBe("crypto");
          expect(csv.source).toBe("crypto");
          expect(expectedReportedSide(rep, lots)).toBe(true);
          expect(expectedReportedSide(csv, lots)).toBe(false);
          expect(mis.proceedsDiffCents).toBe(rep.proceedsCents - csv.proceedsCents);
          expect(Math.abs(mis.proceedsDiffCents)).toBeGreaterThan(FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS);
          const groupKey = `${form1099DAAssetKey(rep)}\0${dayNumber(rep.dateSold)}`;
          expect(form1099DAAssetKey(csv)).toBe(form1099DAAssetKey(rep));
          expect(dayNumber(csv.dateSold)).toBe(dayNumber(rep.dateSold));
          matchedPerGroup.set(groupKey, (matchedPerGroup.get(groupKey) ?? 0) + 1);
        }

        const reportedCounts = new Map<string, number>();
        const csvCounts = new Map<string, number>();
        for (const lot of lots) {
          if (lot.source !== "crypto") continue;
          const soldDay = dayNumber(lot.dateSold);
          if (soldDay === undefined) continue;
          const groupKey = `${form1099DAAssetKey(lot)}\0${soldDay}`;
          if (expectedReportedSide(lot, lots)) {
            reportedCounts.set(groupKey, (reportedCounts.get(groupKey) ?? 0) + 1);
          } else {
            csvCounts.set(groupKey, (csvCounts.get(groupKey) ?? 0) + 1);
          }
        }
        const allGroups = new Set([...reportedCounts.keys(), ...csvCounts.keys()]);
        for (const groupKey of allGroups) {
          const expectedMatches = Math.min(reportedCounts.get(groupKey) ?? 0, csvCounts.get(groupKey) ?? 0);
          expect(matchedPerGroup.get(groupKey) ?? 0).toBe(expectedMatches);
        }

        expect(result.totalDuplicateProceedsCents).toBe(
          result.duplicateDisposals.reduce((sum, entry) => sum + entry.reportedProceedsCents, 0),
        );
        expect(result.totalMissingBasisProceedsCents).toBe(result.missingBasisLots.reduce((sum, entry) => sum + entry.proceedsCents, 0));
      },
    });
  });

  it("enforces the exact 100-cent duplicate tolerance boundary and chooses closest match with id tie-break", () => {
    runProperty({
      name: "1099-da-tolerance-boundary",
      runs: 400,
      baseSeed: 0xda202503,
      generate: (rng) => ({
        baseProceeds: rng.int(1_000, 1_000_000),
        delta: rng.pick([-101, -100, -99, -1, 0, 1, 99, 100, 101, rng.int(-500, 500)]),
        dayOffset: rng.int(0, 60),
        asset: rng.pick(ASSETS),
      }),
      check: ({ baseProceeds, delta, dayOffset, asset }) => {
        const rep: CapitalLot = {
          id: "rep-1",
          source: "crypto",
          broker: "Coinbase",
          description: `${asset} sale`,
          symbol: asset,
          term: "short",
          covered: false,
          reportedOn1099B: true,
          dateAcquired: "2024-06-01",
          dateSold: isoDay(dayOffset),
          proceedsCents: baseProceeds,
          costBasisCents: 500,
          washSaleDisallowedCents: 0,
        };
        const csv: CapitalLot = {
          id: "csv-1",
          source: "crypto",
          broker: "Wallet",
          description: `  ${asset.toLowerCase()}  `,
          term: "short",
          covered: false,
          reportedOn1099B: false,
          dateAcquired: "2024-06-01",
          dateSold: usDay(dayOffset),
          proceedsCents: baseProceeds - delta,
          costBasisCents: 500,
          washSaleDisallowedCents: 0,
        };
        const result = reconcileForm1099DA([rep, csv]);
        if (Math.abs(delta) <= 100) {
          expect(result.duplicateDisposals).toHaveLength(1);
          expect(result.proceedsMismatches).toHaveLength(0);
          expect(result.duplicateDisposals[0]!.proceedsDiffCents).toBe(delta);
        } else {
          expect(result.duplicateDisposals).toHaveLength(0);
          expect(result.proceedsMismatches).toHaveLength(1);
          expect(result.proceedsMismatches[0]!.proceedsDiffCents).toBe(delta);
        }
      },
    });
  });

  it("breaks equal-distance duplicate ties deterministically by csv lot id", () => {
    runProperty({
      name: "1099-da-closest-match-tie-break",
      runs: 200,
      baseSeed: 0xda202504,
      generate: (rng) => ({ baseProceeds: rng.int(10_000, 500_000), offset: rng.int(1, 50) }),
      check: ({ baseProceeds, offset }) => {
        const rep: CapitalLot = {
          id: "rep-1",
          source: "crypto",
          broker: "Coinbase",
          description: "ETH",
          symbol: "ETH",
          term: "short",
          covered: false,
          reportedOn1099B: true,
          dateAcquired: "2024-01-01",
          dateSold: "2025-05-10",
          proceedsCents: baseProceeds,
          costBasisCents: 1_000,
          washSaleDisallowedCents: 0,
        };
        const csvA: CapitalLot = { ...rep, id: "csv-a", reportedOn1099B: false, proceedsCents: baseProceeds + offset };
        const csvB: CapitalLot = { ...rep, id: "csv-b", reportedOn1099B: false, proceedsCents: baseProceeds - offset };
        const csvFar: CapitalLot = { ...rep, id: "csv-0", reportedOn1099B: false, proceedsCents: baseProceeds + offset + 10 };
        const result = reconcileForm1099DA([csvB, csvFar, rep, csvA]);
        expect(result.duplicateDisposals).toHaveLength(1);
        expect(result.duplicateDisposals[0]!.csvLotId).toBe("csv-a");
      },
    });
  });

  it("flags missing basis strictly when reportedOn1099B is not false, covered is false, costBasisCents is 0, and proceedsCents > 0", () => {
    runProperty({
      name: "1099-da-missing-basis-detection",
      runs: 400,
      baseSeed: 0xda202505,
      generate: (rng) => ({
        source: rng.pick(["crypto", "1099-b"] as const),
        reportedOn1099B: rng.pick([true, false, undefined] as const),
        covered: rng.bool(0.5),
        proceedsCents: rng.pick([0, 1, rng.int(100, 1_000_000)]),
        costBasisCents: rng.pick([0, 1, rng.int(100, 1_000_000)]),
      }),
      check: ({ source, reportedOn1099B, covered, proceedsCents, costBasisCents }) => {
        const lot: CapitalLot = {
          id: "lot-basis-check",
          source,
          broker: "Kraken",
          description: "BTC",
          symbol: "BTC",
          term: "short",
          covered,
          ...(reportedOn1099B !== undefined ? { reportedOn1099B } : {}),
          dateAcquired: "2024-02-01",
          dateSold: "2025-08-15",
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: 0,
        };
        const expectedFlag = source === "crypto" && reportedOn1099B !== false && !covered && costBasisCents === 0 && proceedsCents > 0;
        const result = reconcileForm1099DA([lot]);
        expect(result.missingBasisLots).toHaveLength(expectedFlag ? 1 : 0);
        expect(result.totalMissingBasisProceedsCents).toBe(expectedFlag ? proceedsCents : 0);
        const warnings = capitalWarnings([lot]).filter((w) => w.code === MISSING_BASIS_CODE);
        expect(warnings).toHaveLength(expectedFlag ? 1 : 0);
      },
    });
  });

  it("is invariant under input shuffling, never mutates lots, and emits matching advisory warnings", () => {
    runProperty({
      name: "1099-da-shuffle-determinism-and-warnings",
      runs: 300,
      baseSeed: 0xda202506,
      generate: (rng) => {
        const lots = randomMixedPortfolio(rng);
        return { lots, shuffled: rng.shuffle(lots) };
      },
      check: ({ lots, shuffled }) => {
        const snapshot = structuredClone(lots);
        const baseResult = reconcileForm1099DA(lots);
        const shuffledResult = reconcileForm1099DA(shuffled);
        expect(shuffledResult).toEqual(baseResult);

        const baseWarnings = capitalWarnings(lots);
        const shuffledWarnings = capitalWarnings(shuffled);
        const withoutIndex = (warnings: typeof baseWarnings) =>
          warnings.map((warning) => ({
            code: warning.code,
            message: warning.message,
            target: warning.target
              ? { group: warning.target.group, ...(warning.target.field !== undefined ? { field: warning.target.field } : {}) }
              : undefined,
          }));
        expect(withoutIndex(shuffledWarnings)).toEqual(withoutIndex(baseWarnings));
        const shuffledPosition = new Map(shuffled.map((lot, index) => [lot, index]));
        baseWarnings.forEach((warning) => {
          if (warning.target?.index === undefined) return;
          const match = shuffledWarnings.find((candidate) => candidate.code === warning.code && candidate.message === warning.message);
          expect(match?.target?.index).toBe(shuffledPosition.get(lots[warning.target.index]!));
        });
        expect(lots).toEqual(snapshot);

        const dupWarnings = baseWarnings.filter((w) => w.code === DUPLICATE_CODE);
        const misWarnings = baseWarnings.filter((w) => w.code === MISMATCH_CODE);
        const basisWarnings = baseWarnings.filter((w) => w.code === MISSING_BASIS_CODE);
        expect(dupWarnings).toHaveLength(baseResult.duplicateDisposals.length);
        expect(misWarnings).toHaveLength(baseResult.proceedsMismatches.length);
        expect(basisWarnings).toHaveLength(baseResult.missingBasisLots.length);
        dupWarnings.forEach((warning, idx) => {
          const entry = baseResult.duplicateDisposals[idx]!;
          expect(warning.message).toContain(entry.reportedLotId);
          expect(warning.message).toContain(entry.csvLotId);
        });
        misWarnings.forEach((warning, idx) => {
          const entry = baseResult.proceedsMismatches[idx]!;
          expect(warning.message).toContain(entry.reportedLotId);
          expect(warning.message).toContain(entry.csvLotId);
        });
        basisWarnings.forEach((warning, idx) => {
          const entry = baseResult.missingBasisLots[idx]!;
          expect(warning.message).toContain(entry.lotId);
        });
      },
    });
  });

  it("matches an all-pairs reference matcher across mixed date formats, duplicate lot ids, and equal-distance ties", () => {
    const cmpText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const cmpNum = (a: number, b: number) => (a < b ? -1 : a > b ? 1 : 0);
    const referenceReconcile = (lots: readonly CapitalLot[]) => {
      const norm = (lot: CapitalLot) => ({ lot, assetKey: form1099DAAssetKey(lot), soldDay: dayNumber(lot.dateSold) });
      const cmpNorm = (a: ReturnType<typeof norm>, b: ReturnType<typeof norm>) =>
        cmpText(a.assetKey, b.assetKey) ||
        cmpText(a.lot.dateSold ?? "", b.lot.dateSold ?? "") ||
        cmpNum(a.lot.proceedsCents, b.lot.proceedsCents) ||
        cmpText(a.lot.id, b.lot.id);
      const crypto = lots.filter((lot) => lot.source === "crypto").map(norm);
      const repAll = crypto.filter((e) => expectedReportedSide(e.lot, lots)).sort(cmpNorm);
      const csvAll = crypto.filter((e) => !expectedReportedSide(e.lot, lots)).sort(cmpNorm);
      const buckets = new Map<string, { assetKey: string; soldDay: number; rep: typeof repAll; csv: typeof csvAll }>();
      const pushBucket = (e: ReturnType<typeof norm>, side: "rep" | "csv") => {
        if (e.soldDay === undefined) return;
        const key = `${e.assetKey}\0${e.soldDay}`;
        const bucket = buckets.get(key) ?? { assetKey: e.assetKey, soldDay: e.soldDay, rep: [], csv: [] };
        buckets.set(key, bucket);
        bucket[side].push(e);
      };
      for (const e of repAll) pushBucket(e, "rep");
      for (const e of csvAll) pushBucket(e, "csv");
      const ordered = [...buckets.values()].sort((a, b) => cmpText(a.assetKey, b.assetKey) || cmpNum(a.soldDay, b.soldDay));
      const duplicateDisposals = [];
      const proceedsMismatches = [];
      const toPair = (assetKey: string, rep: ReturnType<typeof norm>, csv: ReturnType<typeof norm>) => ({
        assetKey,
        dateSold: rep.lot.dateSold ?? "",
        reportedLotId: rep.lot.id,
        csvLotId: csv.lot.id,
        reportedProceedsCents: rep.lot.proceedsCents,
        csvProceedsCents: csv.lot.proceedsCents,
        proceedsDiffCents: rep.lot.proceedsCents - csv.lot.proceedsCents,
      });
      for (const { assetKey, rep, csv } of ordered) {
        if (rep.length === 0 || csv.length === 0) continue;
        const candidates: { repIdx: number; csvIdx: number; absDiff: number }[] = [];
        for (let repIdx = 0; repIdx < rep.length; repIdx++) {
          for (let csvIdx = 0; csvIdx < csv.length; csvIdx++) {
            const absDiff = Math.abs(rep[repIdx]!.lot.proceedsCents - csv[csvIdx]!.lot.proceedsCents);
            if (absDiff <= FORM_1099_DA_DUPLICATE_TOLERANCE_CENTS) candidates.push({ repIdx, csvIdx, absDiff });
          }
        }
        candidates.sort(
          (a, b) =>
            cmpNum(a.absDiff, b.absDiff) ||
            cmpNorm(rep[a.repIdx]!, rep[b.repIdx]!) ||
            cmpText(csv[a.csvIdx]!.lot.id, csv[b.csvIdx]!.lot.id) ||
            cmpNum(a.repIdx, b.repIdx) ||
            cmpNum(a.csvIdx, b.csvIdx),
        );
        const usedRep = new Set<number>();
        const usedCsv = new Set<number>();
        const accepted: typeof candidates = [];
        for (const c of candidates) {
          if (usedRep.has(c.repIdx) || usedCsv.has(c.csvIdx)) continue;
          usedRep.add(c.repIdx);
          usedCsv.add(c.csvIdx);
          accepted.push(c);
        }
        accepted.sort((a, b) => cmpNum(a.repIdx, b.repIdx) || cmpNum(a.csvIdx, b.csvIdx));
        for (const m of accepted) duplicateDisposals.push(toPair(assetKey, rep[m.repIdx]!, csv[m.csvIdx]!));
        const remRep = rep.filter((_, idx) => !usedRep.has(idx));
        const remCsv = csv.filter((_, idx) => !usedCsv.has(idx));
        for (let i = 0; i < Math.min(remRep.length, remCsv.length); i++) {
          proceedsMismatches.push(toPair(assetKey, remRep[i]!, remCsv[i]!));
        }
      }
      const missingBasisLots = crypto
        .filter((e) => e.lot.reportedOn1099B !== false)
        .sort(cmpNorm)
        .filter((e) => e.lot.proceedsCents > 0 && e.lot.costBasisCents === 0 && !e.lot.covered)
        .map((e) => ({
          assetKey: e.assetKey,
          dateSold: e.lot.dateSold ?? "",
          lotId: e.lot.id,
          broker: e.lot.broker,
          proceedsCents: e.lot.proceedsCents,
        }));
      return {
        duplicateDisposals,
        proceedsMismatches,
        missingBasisLots,
        totalDuplicateProceedsCents: duplicateDisposals.reduce((sum, e) => sum + e.reportedProceedsCents, 0),
        totalMissingBasisProceedsCents: missingBasisLots.reduce((sum, e) => sum + e.proceedsCents, 0),
      };
    };

    runProperty({
      name: "1099-da-all-pairs-parity",
      runs: 400,
      baseSeed: 0xda202507,
      generate: (rng) => {
        const ids = ["lot-a", "lot-b", "lot-c", "lot-d", "lot-e"];
        return Array.from({ length: rng.int(2, 24) }, () => {
          const dayOffset = rng.int(0, 1);
          const delta = rng.pick([-101, -100, -50, -10, -5, 0, 5, 10, 50, 100, 101, rng.int(-150, 150)]);
          return {
            id: rng.pick(ids),
            source: "crypto" as const,
            broker: rng.pick(BROKERS),
            description: "BTC Disposal",
            symbol: "BTC",
            term: "short" as const,
            covered: rng.bool(0.3),
            ...(() => {
              const reported = rng.pick([true, false, undefined] as const);
              return reported === undefined ? {} : { reportedOn1099B: reported };
            })(),
            dateAcquired: "2024-01-15",
            dateSold: rng.bool(0.5) ? isoDay(dayOffset) : usDay(dayOffset),
            proceedsCents: Math.max(0, 50_000 + delta),
            costBasisCents: rng.bool(0.5) ? 0 : 1_000,
            washSaleDisallowedCents: 0,
          };
        });
      },
      check: (lots) => {
        expect(reconcileForm1099DA(lots)).toEqual(referenceReconcile(lots));
      },
    });
  });

  it("validates safe integer proceeds and guards tolerance lookups near safe integer bounds", () => {
    const mk = (id: string, reportedOn1099B: boolean, proceedsCents: number): CapitalLot => ({
      id,
      source: "crypto",
      broker: "Coinbase",
      description: "BTC",
      symbol: "BTC",
      term: "short",
      covered: false,
      reportedOn1099B,
      dateAcquired: "2024-01-01",
      dateSold: "2025-04-01",
      proceedsCents,
      costBasisCents: 500,
      washSaleDisallowedCents: 0,
    });
    expect(() => reconcileForm1099DA([mk("r1", true, 100.5), mk("c1", false, 100)])).toThrow(RangeError);
    expect(() => reconcileForm1099DA([mk("r1", true, 1_000), mk("c1", false, Number.MAX_SAFE_INTEGER + 1)])).toThrow(RangeError);
    const maxMatch = reconcileForm1099DA([
      mk("rep-max", true, Number.MAX_SAFE_INTEGER),
      mk("csv-max", false, Number.MAX_SAFE_INTEGER - 50),
    ]);
    expect(maxMatch.duplicateDisposals).toHaveLength(1);
    expect(maxMatch.duplicateDisposals[0]!.proceedsDiffCents).toBe(50);
    const minMatch = reconcileForm1099DA([
      mk("rep-min", true, Number.MIN_SAFE_INTEGER),
      mk("csv-min", false, Number.MIN_SAFE_INTEGER + 50),
    ]);
    expect(minMatch.duplicateDisposals).toHaveLength(1);
    expect(minMatch.duplicateDisposals[0]!.proceedsDiffCents).toBe(-50);
  });

  it("reconciles 2,000 clustered same-day BTC lots with exact 1-to-1 conservation", () => {
    const pairs = 1000;
    const lots: CapitalLot[] = [];
    let expectedProceeds = 0;
    for (let i = 0; i < pairs; i++) {
      const proceedsCents = 100_000 + (i % 50);
      expectedProceeds += proceedsCents;
      const base = {
        source: "crypto" as const,
        broker: "Coinbase",
        description: "BTC Disposal",
        symbol: "BTC",
        term: "short" as const,
        covered: false,
        dateAcquired: "2024-06-01",
        costBasisCents: 90_000,
        washSaleDisallowedCents: 0,
      };
      lots.push(
        {
          ...base,
          id: `rep-${String(i).padStart(4, "0")}`,
          reportedOn1099B: true,
          dateSold: i % 5 === 0 ? "04/01/2025" : "2025-04-01",
          proceedsCents,
        },
        {
          ...base,
          id: `csv-${String(i).padStart(4, "0")}`,
          reportedOn1099B: false,
          dateSold: "2025-04-01",
          proceedsCents: proceedsCents + ((i % 3) - 1),
        },
      );
    }
    const result = reconcileForm1099DA(lots);
    expect(result.duplicateDisposals).toHaveLength(pairs);
    expect(result.proceedsMismatches).toHaveLength(0);
    expect(result.totalDuplicateProceedsCents).toBe(expectedProceeds);
    expect(new Set(result.duplicateDisposals.map((d) => d.reportedLotId)).size).toBe(pairs);
    expect(new Set(result.duplicateDisposals.map((d) => d.csvLotId)).size).toBe(pairs);
  });
});
