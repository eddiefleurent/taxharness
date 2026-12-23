import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { QbiAggregationInput, QbiTradeInput, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];

function roundHalfUp(num: bigint, den: bigint): number {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const q = (abs * 2n + den) / (den * 2n);
  return Number(neg ? -q : q);
}

function pct(cents: number, num: bigint, den: bigint): number {
  return roundHalfUp(BigInt(cents) * num, den);
}

interface WorksheetUnit {
  readonly id: string;
  readonly isSstb: boolean;
  readonly combinedQbi: number;
  readonly combinedWages: number;
  readonly combinedUbia: number;
}

interface WorksheetOracleResult {
  readonly totalComponentCents: number;
  readonly carryforwardOutCents: number;
  readonly sstbCarryforwardOutCents: number;
  readonly unitNetQbiById: ReadonlyMap<string, number>;
  readonly unitComponentById: ReadonlyMap<string, number>;
}

function form8995aWorksheetOracle(
  trades: readonly QbiTradeInput[],
  aggregations: readonly QbiAggregationInput[],
  priorTotalLossCents: number,
  priorSstbLossCents: number,
  aboveFullPhaseIn: boolean,
): WorksheetOracleResult {
  const aggByTradeId = new Map<string, string>();
  for (const agg of aggregations) {
    const key = agg.id ?? agg.name ?? "agg";
    for (const tid of agg.tradeIds) {
      aggByTradeId.set(tid, key);
    }
  }

  const unitMap = new Map<string, { isSstb: boolean; qbi: number; wages: number; ubia: number }>();
  for (const trade of trades) {
    const tid = trade.id ?? "";
    const unitId = aggByTradeId.get(tid) ?? tid;
    const prev = unitMap.get(unitId);
    const scaledQbi = trade.isSstb && aboveFullPhaseIn ? 0 : trade.qbiCents;
    const scaledWages = trade.isSstb && aboveFullPhaseIn ? 0 : trade.w2WagesCents;
    const scaledUbia = trade.isSstb && aboveFullPhaseIn ? 0 : trade.ubiaCents;
    if (prev) {
      prev.qbi += scaledQbi;
      prev.wages += scaledWages;
      prev.ubia += scaledUbia;
    } else {
      unitMap.set(unitId, { isSstb: trade.isSstb, qbi: scaledQbi, wages: scaledWages, ubia: scaledUbia });
    }
  }
  const units: WorksheetUnit[] = [...unitMap.entries()].map(([id, u]) => ({
    id,
    isSstb: u.isSstb,
    combinedQbi: u.qbi,
    combinedWages: u.wages,
    combinedUbia: u.ubia,
  }));

  const effPriorTotal = Math.max(0, priorTotalLossCents);
  const effPriorSstb = Math.min(effPriorTotal, Math.max(0, priorSstbLossCents));
  const priorNonSstb = effPriorTotal - effPriorSstb;
  const posSstbTotal = units.reduce((sum, u) => sum + (u.isSstb && u.combinedQbi > 0 ? u.combinedQbi : 0), 0);
  const sstbApplied = Math.min(effPriorSstb, posSstbTotal);
  const strandedSstb = effPriorSstb - sstbApplied;

  const afterSstb = units.map((u) => {
    if (u.combinedQbi <= 0) return 0;
    if (!u.isSstb || sstbApplied === 0) return u.combinedQbi;
    return u.combinedQbi - roundHalfUp(BigInt(sstbApplied) * BigInt(u.combinedQbi), BigInt(posSstbTotal));
  });

  const currentNegUnits = units.reduce((sum, u) => sum + (u.combinedQbi < 0 ? -u.combinedQbi : 0), 0);
  const lossPool = currentNegUnits + priorNonSstb;
  const totalPos = afterSstb.reduce((sum, v) => sum + v, 0);

  const unitNetQbiById = new Map<string, number>();
  const unitComponentById = new Map<string, number>();

  if (lossPool >= totalPos) {
    for (const u of units) {
      unitNetQbiById.set(u.id, 0);
      unitComponentById.set(u.id, 0);
    }
    return {
      totalComponentCents: 0,
      carryforwardOutCents: lossPool - totalPos + strandedSstb,
      sstbCarryforwardOutCents: strandedSstb,
      unitNetQbiById,
      unitComponentById,
    };
  }

  let allocatedSum = 0;
  const rawShares = afterSstb.map((pos) => {
    if (pos <= 0 || lossPool === 0) return 0;
    const share = Number((BigInt(lossPool) * BigInt(pos)) / BigInt(totalPos));
    allocatedSum += share;
    return share;
  });
  let remainder = lossPool - allocatedSum;
  const remainders = afterSstb
    .map((pos, idx) => ({ idx, pos, rem: pos > 0 ? (BigInt(lossPool) * BigInt(pos)) % BigInt(totalPos) : -1n }))
    .filter((x) => x.pos > 0)
    .sort((a, b) => (a.rem === b.rem ? 0 : a.rem > b.rem ? -1 : 1));
  for (const item of remainders) {
    if (remainder <= 0) break;
    rawShares[item.idx] = (rawShares[item.idx] ?? 0) + 1;
    remainder -= 1;
  }

  let totalComponentCents = 0;
  units.forEach((u, idx) => {
    const netQbi = Math.max(0, (afterSstb[idx] ?? 0) - (rawShares[idx] ?? 0));
    unitNetQbiById.set(u.id, netQbi);
    if (netQbi <= 0) {
      unitComponentById.set(u.id, 0);
      return;
    }
    const tentative = pct(netQbi, 1n, 5n);
    const comp = aboveFullPhaseIn
      ? Math.min(tentative, Math.max(pct(u.combinedWages, 1n, 2n), pct(u.combinedWages, 1n, 4n) + pct(u.combinedUbia, 1n, 40n)))
      : tentative;
    unitComponentById.set(u.id, comp);
    totalComponentCents += comp;
  });

  return {
    totalComponentCents,
    carryforwardOutCents: strandedSstb,
    sstbCarryforwardOutCents: strandedSstb,
    unitNetQbiById,
    unitComponentById,
  };
}

function buildReturn(
  taxYear: TaxYear,
  trades: readonly QbiTradeInput[],
  aggregations: readonly QbiAggregationInput[],
  aboveFullPhaseIn: boolean,
  extra: Partial<TaxReturnInputDraft> = {},
) {
  const p = taxParamsFor(taxYear, "mfj").federal;
  const w2Wages = aboveFullPhaseIn
    ? p.qbiThresholdCents + p.qbiPhaseInRangeCents + p.standardDeductionCents + 60_000_000
    : Math.max(20_000_000, p.standardDeductionCents + 10_000_000);
  return calculateReturn({
    taxYear,
    filingStatus: "mfj",
    w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: w2Wages, box2FedWithheldCents: 0 }],
    qbiTrades: [...trades],
    qbiAggregations: [...aggregations],
    ...extra,
  });
}

function generateScenario(rng: SeededRng) {
  const kind = rng.int(0, 2);
  const aboveFullPhaseIn = rng.bool(0.65);

  if (kind === 0) {
    const lossCents = rng.cents(5_000, 35_000);
    const gainCents = lossCents + rng.cents(10_000, 60_000);
    const unaggCents = rng.cents(15_000, 80_000);
    const trades: QbiTradeInput[] = [
      { id: "agg-pos", qbiCents: gainCents, w2WagesCents: rng.cents(0, 15_000), ubiaCents: 0, isSstb: false, materialParticipation: true },
      {
        id: "agg-loss",
        qbiCents: -lossCents,
        w2WagesCents: rng.cents(20_000, 90_000),
        ubiaCents: rng.cents(0, 100_000),
        isSstb: false,
        materialParticipation: true,
      },
      {
        id: "solo",
        qbiCents: unaggCents,
        w2WagesCents: rng.cents(10_000, 80_000),
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      },
    ];
    const aggregations: QbiAggregationInput[] = [{ id: "grp", tradeIds: ["agg-pos", "agg-loss"] }];
    const prior = rng.bool(0.4) ? rng.cents(0, 15_000) : 0;
    return { trades, aggregations, prior, priorSstb: 0, aboveFullPhaseIn };
  }

  if (kind === 1) {
    const posMember = rng.cents(10_000, 40_000);
    const negMember = posMember + rng.cents(5_000, 35_000);
    const unaggCents = rng.cents(15_000, 90_000);
    const trades: QbiTradeInput[] = [
      { id: "agg-pos", qbiCents: posMember, w2WagesCents: rng.cents(0, 20_000), ubiaCents: 0, isSstb: false, materialParticipation: true },
      {
        id: "agg-loss",
        qbiCents: -negMember,
        w2WagesCents: rng.cents(40_000, 120_000),
        ubiaCents: rng.cents(0, 100_000),
        isSstb: false,
        materialParticipation: true,
      },
      {
        id: "solo",
        qbiCents: unaggCents,
        w2WagesCents: rng.cents(20_000, 100_000),
        ubiaCents: 0,
        isSstb: false,
        materialParticipation: true,
      },
    ];
    const aggregations: QbiAggregationInput[] = [{ id: "grp", tradeIds: ["agg-pos", "agg-loss"] }];
    const prior = rng.bool(0.4) ? rng.cents(0, 20_000) : 0;
    return { trades, aggregations, prior, priorSstb: 0, aboveFullPhaseIn };
  }

  const aggPos = rng.cents(15_000, 60_000);
  const aggNeg = rng.cents(5_000, 50_000);
  const sstbQbi = rng.cents(10_000, 50_000);
  const priorSstb = rng.cents(2_000, 25_000);
  const priorNonSstb = rng.bool(0.5) ? rng.cents(1_000, 20_000) : 0;
  const trades: QbiTradeInput[] = [
    { id: "agg-pos", qbiCents: aggPos, w2WagesCents: rng.cents(10_000, 60_000), ubiaCents: 0, isSstb: false, materialParticipation: true },
    {
      id: "agg-loss",
      qbiCents: -aggNeg,
      w2WagesCents: rng.cents(10_000, 60_000),
      ubiaCents: 0,
      isSstb: false,
      materialParticipation: true,
    },
    {
      id: "sstb-solo",
      qbiCents: sstbQbi,
      w2WagesCents: rng.cents(10_000, 50_000),
      ubiaCents: 0,
      isSstb: true,
      materialParticipation: true,
    },
  ];
  const aggregations: QbiAggregationInput[] = [{ id: "grp", tradeIds: ["agg-pos", "agg-loss"] }];
  return { trades, aggregations, prior: priorSstb + priorNonSstb, priorSstb, aboveFullPhaseIn };
}

describe("Form 8995-A Schedule B aggregation precedes Schedule C loss netting", () => {
  it("nets a loss inside a net-positive aggregation without leaking loss to an unrelated trade", () => {
    for (const taxYear of TAX_YEARS) {
      const trades: QbiTradeInput[] = [
        { id: "a1", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "a2", qbiCents: -4_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "solo", qbiCents: 6_000_000, w2WagesCents: 6_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ];
      const aggregations: QbiAggregationInput[] = [{ id: "grp", tradeIds: ["a1", "a2"] }];
      const res = buildReturn(taxYear, trades, aggregations, true).federal;
      const rows = res.qbiTrades ?? [];
      const solo = rows.find((r) => r.id === "solo");
      expect(solo?.allocatedLossCents).toBe(0);
      expect(solo?.netQbiCents).toBe(6_000_000);
      expect(solo?.componentCents).toBe(1_200_000);
      const grpNetQbi = rows.filter((r) => r.aggregationId === "grp").reduce((s, r) => s + r.netQbiCents, 0);
      const grpComp = rows.filter((r) => r.aggregationId === "grp").reduce((s, r) => s + r.componentCents, 0);
      expect(grpNetQbi).toBe(6_000_000);
      expect(grpComp).toBe(1_200_000);
      expect(res.qbiDeductionCents).toBe(2_400_000);
      expect(res.qbiLossCarryforwardOutCents).toBe(0);
    }
  });

  it("yields zero deduction for a net-negative aggregation and passes only its net loss to Schedule C", () => {
    for (const taxYear of TAX_YEARS) {
      const trades: QbiTradeInput[] = [
        { id: "a1", qbiCents: 3_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "a2", qbiCents: -5_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
        { id: "solo", qbiCents: 6_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ];
      const aggregations: QbiAggregationInput[] = [{ id: "grp", tradeIds: ["a1", "a2"] }];
      const res = buildReturn(taxYear, trades, aggregations, true).federal;
      const rows = res.qbiTrades ?? [];
      const grpRows = rows.filter((r) => r.aggregationId === "grp");
      expect(grpRows.every((r) => r.netQbiCents === 0 && r.componentCents === 0)).toBe(true);
      const solo = rows.find((r) => r.id === "solo");
      expect(solo?.allocatedLossCents).toBe(2_000_000);
      expect(solo?.netQbiCents).toBe(4_000_000);
      expect(solo?.componentCents).toBe(800_000);
      expect(res.qbiDeductionCents).toBe(800_000);
      expect(res.qbiLossCarryforwardOutCents).toBe(0);
    }
  });

  for (const taxYear of TAX_YEARS) {
    it(`matches the independent IRS Schedule B + Schedule C worksheet oracle across scenarios in ${taxYear}`, () => {
      runProperty({
        name: `form-8995a-schedule-b-before-c-${taxYear}`,
        runs: 80,
        baseSeed: 0x8995_a000 + taxYear,
        generate: generateScenario,
        check: ({ trades, aggregations, prior, priorSstb, aboveFullPhaseIn }) => {
          const result = buildReturn(taxYear, trades, aggregations, aboveFullPhaseIn, {
            priorQbiLossCarryforwardCents: prior,
            priorQbiSstbLossCarryforwardCents: priorSstb,
          });
          expect(result.invariants).toEqual([]);
          const f = result.federal;
          const rows = f.qbiTrades ?? [];
          const oracle = form8995aWorksheetOracle(trades, aggregations, prior, priorSstb, aboveFullPhaseIn);

          expect(f.qbiLossCarryforwardOutCents).toBe(oracle.carryforwardOutCents);
          expect(f.qbiSstbLossCarryforwardOutCents).toBe(oracle.sstbCarryforwardOutCents);

          const totalComponent = rows.reduce((sum, row) => sum + row.componentCents, 0);
          expect(Math.abs(totalComponent - oracle.totalComponentCents)).toBeLessThanOrEqual(1);

          const grpRows = rows.filter((r) => r.aggregationId === "grp");
          const grpNetQbi = grpRows.reduce((sum, r) => sum + r.netQbiCents, 0);
          const grpComp = grpRows.reduce((sum, r) => sum + r.componentCents, 0);
          expect(Math.abs(grpNetQbi - (oracle.unitNetQbiById.get("grp") ?? 0))).toBeLessThanOrEqual(1);
          expect(Math.abs(grpComp - (oracle.unitComponentById.get("grp") ?? 0))).toBeLessThanOrEqual(1);

          if ((oracle.unitNetQbiById.get("grp") ?? 0) === 0) {
            expect(grpRows.every((r) => r.netQbiCents === 0 && r.componentCents === 0)).toBe(true);
          }

          const totalCurrentNeg = rows.reduce((sum, r) => sum + Math.max(0, -r.scaledQbiCents), 0);
          const totalAllocated = rows.reduce((sum, r) => sum + r.allocatedLossCents, 0);
          expect(totalAllocated + f.qbiLossCarryforwardOutCents).toBe(totalCurrentNeg + prior);

          const reversed = buildReturn(taxYear, [...trades].reverse(), aggregations, aboveFullPhaseIn, {
            priorQbiLossCarryforwardCents: prior,
            priorQbiSstbLossCarryforwardCents: priorSstb,
          }).federal;
          expect(reversed.qbiDeductionCents).toBe(f.qbiDeductionCents);
          expect(reversed.qbiLossCarryforwardOutCents).toBe(f.qbiLossCarryforwardOutCents);
          expect(reversed.qbiSstbLossCarryforwardOutCents).toBe(f.qbiSstbLossCarryforwardOutCents);
        },
      });
    });
  }
});
