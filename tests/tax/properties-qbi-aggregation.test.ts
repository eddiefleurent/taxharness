import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { QbiAggregationInput, QbiTradeInput, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCarryforwardExport, importCarryforwardJson } from "../../src/workspace/carryforward.js";
import { applyRationalTestRate, runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEAR: TaxYear = 2025;

function abovePhaseoutWages(taxYear: TaxYear, extraCents: number): number {
  const p = taxParamsFor(taxYear, "mfj").federal;
  return p.qbiThresholdCents + p.qbiPhaseInRangeCents + p.standardDeductionCents + extraCents;
}

function qbiReturn(
  trades: readonly QbiTradeInput[],
  aggregations: readonly QbiAggregationInput[] | undefined,
  extra: Partial<TaxReturnInputDraft> = {},
) {
  const p = taxParamsFor(TAX_YEAR, "mfj").federal;
  return calculateReturn({
    taxYear: TAX_YEAR,
    filingStatus: "mfj",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "E",
        box1WagesCents: abovePhaseoutWages(TAX_YEAR, 40_000_000 + p.qbiPhaseInRangeCents),
        box2FedWithheldCents: 0,
      },
    ],
    qbiTrades: [...trades],
    ...(aggregations && { qbiAggregations: [...aggregations] }),
    ...extra,
  });
}

function twentyPercent(cents: number): number {
  return applyRationalTestRate(Math.max(0, cents), 1n, 5n, false);
}

function groupedLimit(netQbiCents: number, wagesCents: number, ubiaCents: number): number {
  const wageLimit = applyRationalTestRate(Math.max(0, wagesCents), 1n, 2n, false);
  const wageUbiaLimit =
    applyRationalTestRate(Math.max(0, wagesCents), 1n, 4n, false) + applyRationalTestRate(Math.max(0, ubiaCents), 1n, 40n, false);
  return Math.min(twentyPercent(netQbiCents), Math.max(wageLimit, wageUbiaLimit));
}

function trade(rng: SeededRng, index: number): QbiTradeInput {
  return {
    id: `trade-${index}`,
    qbiCents: rng.cents(1_000, 40_000),
    w2WagesCents: rng.bool(0.5) ? rng.cents(0, 60_000) : 0,
    ubiaCents: rng.bool(0.5) ? rng.cents(0, 120_000) : 0,
    isSstb: false,
    materialParticipation: true,
  };
}

describe("Form 8995-A business aggregation elections", () => {
  it("pools W-2 wages and UBIA across aggregated non-SSTB trades", () => {
    const trades: QbiTradeInput[] = [
      { id: "high-qbi", qbiCents: 20_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      { id: "wage-heavy", qbiCents: 1_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
      { id: "ubia-heavy", qbiCents: 500_000, w2WagesCents: 0, ubiaCents: 20_000_000, isSstb: false, materialParticipation: true },
    ];
    const separate = qbiReturn(trades, undefined).federal;
    const aggregated = qbiReturn(trades, [{ id: "group", tradeIds: ["high-qbi", "wage-heavy", "ubia-heavy"] }]).federal;
    expect(aggregated.qbiDeductionCents).toBeGreaterThan(separate.qbiDeductionCents);
    const combined = trades.reduce(
      (acc, t) => ({ qbi: acc.qbi + t.qbiCents, wages: acc.wages + t.w2WagesCents, ubia: acc.ubia + t.ubiaCents }),
      { qbi: 0, wages: 0, ubia: 0 },
    );
    expect(aggregated.qbiDeductionCents).toBe(groupedLimit(combined.qbi, combined.wages, combined.ubia));
    expect(aggregated.qbiTrades!.every((row) => row.aggregationId === "group")).toBe(true);
    expect(aggregated.qbiTrades!.reduce((sum, row) => sum + row.componentCents, 0)).toBe(aggregated.qbiDeductionCents);
  });

  it("matches pooled wage/UBIA group oracles and stays permutation invariant", () => {
    runProperty({
      name: "qbi aggregation group oracle and permutation",
      runs: 120,
      baseSeed: 0x199a_4001,
      generate: (rng) => {
        const trades = Array.from({ length: rng.int(2, 4) }, (_, index) => trade(rng, index));
        const tradeIds = trades.map((t) => t.id!);
        const aggregations: QbiAggregationInput[] = rng.bool(0.6)
          ? [{ id: "all", tradeIds }]
          : [{ id: "pair", tradeIds: tradeIds.slice(0, 2) }];
        return { trades, aggregations };
      },
      check: ({ trades, aggregations }) => {
        const aggregated = qbiReturn(trades, aggregations).federal;
        const grouped = new Map<string, QbiTradeInput[]>();
        for (const trade of trades) {
          const group = aggregations.find((aggregation) => aggregation.tradeIds.includes(trade.id!));
          const key = group?.id ?? trade.id!;
          grouped.set(key, [...(grouped.get(key) ?? []), trade]);
        }
        const expected = [...grouped.values()].reduce((sum, members) => {
          const qbi = members.reduce((total, member) => total + member.qbiCents, 0);
          const wages = members.reduce((total, member) => total + member.w2WagesCents, 0);
          const ubia = members.reduce((total, member) => total + member.ubiaCents, 0);
          return sum + groupedLimit(qbi, wages, ubia);
        }, 0);
        expect(aggregated.qbiDeductionCents).toBe(expected);
        const reversed = qbiReturn([...trades].reverse(), aggregations).federal;
        expect(reversed.qbiDeductionCents).toBe(aggregated.qbiDeductionCents);
        expect(reversed.qbiLossCarryforwardOutCents).toBe(aggregated.qbiLossCarryforwardOutCents);
        for (const row of aggregated.qbiTrades!) {
          expect(Number.isSafeInteger(row.componentCents)).toBe(true);
          expect(row.componentCents).toBeGreaterThanOrEqual(0);
          expect(row.netQbiCents).toBeGreaterThanOrEqual(0);
        }
      },
    });
  });

  it("keeps duplicate aggregation identifiers as separate groups that never pool wages or UBIA", () => {
    const trades: QbiTradeInput[] = [
      { id: "a1", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      { id: "a2", qbiCents: 0, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      { id: "b1", qbiCents: 0, w2WagesCents: 100_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
      { id: "b2", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
    ];
    const duplicateIds: QbiAggregationInput[] = [
      { id: "A", tradeIds: ["a1", "a2"] },
      { id: "A", tradeIds: ["b1", "b2"] },
    ];
    const distinctIds: QbiAggregationInput[] = [
      { id: "A", tradeIds: ["a1", "a2"] },
      { id: "B", tradeIds: ["b1", "b2"] },
    ];
    const duplicate = qbiReturn(trades, duplicateIds);
    const distinct = qbiReturn(trades, distinctIds);
    expect(duplicate.warnings.map((warning) => warning.code)).toContain("QBI_AGGREGATION_DUPLICATE_ID");
    expect(distinct.warnings.map((warning) => warning.code)).not.toContain("QBI_AGGREGATION_DUPLICATE_ID");
    expect(duplicate.invariants).toEqual([]);
    expect(duplicate.federal.qbiDeductionCents).toBe(distinct.federal.qbiDeductionCents);
    expect(duplicate.federal.qbiDeductionCents).toBe(groupedLimit(10_000_000, 0, 0) + groupedLimit(10_000_000, 100_000_000, 0));
    expect(duplicate.federal.qbiDeductionCents).not.toBe(groupedLimit(20_000_000, 100_000_000, 0));
    const rows = duplicate.federal.qbiTrades!;
    expect(rows.find((row) => row.id === "a1")!.componentCents).toBe(0);
    expect(rows.find((row) => row.id === "b2")!.componentCents).toBe(2_000_000);
  });

  it("round-trips the SSTB loss carryforward into the next year's prior SSTB loss", () => {
    const result = qbiReturn(
      [{ id: "consulting", qbiCents: 2_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true }],
      undefined,
      { priorQbiLossCarryforwardCents: 5_000_000, priorQbiSstbLossCarryforwardCents: 5_000_000 },
    );
    expect(result.federal.qbiLossCarryforwardOutCents).toBe(5_000_000);
    expect(result.federal.qbiSstbLossCarryforwardOutCents).toBe(5_000_000);
    const exported = buildCarryforwardExport(result);
    expect(JSON.parse(exported.json).qbiSstbLossCarryforwardCents).toBe(5_000_000);
    const imported = importCarryforwardJson({ taxYear: 2026, filingStatus: "mfj" }, exported.json);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.nextInput.priorQbiLossCarryforwardCents).toBe(5_000_000);
    expect(imported.nextInput.priorQbiSstbLossCarryforwardCents).toBe(5_000_000);
    expect(calculateReturn(imported.nextInput).federal.qbiLossCarryforwardOutCents).toBe(5_000_000);
  });

  it("rejects SSTB aggregation elections and warns without notifying invariants", () => {
    const trades: QbiTradeInput[] = [
      { id: "consulting", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: true, materialParticipation: true },
      { id: "retail", qbiCents: 10_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
    ];
    const res = qbiReturn(trades, [{ id: "bad", tradeIds: ["consulting", "retail"] }]);
    expect(res.warnings.map((w) => w.code)).toContain("QBI_AGGREGATION_SSTB_REJECTED");
    expect(res.invariants).toEqual([]);
    expect(res.federal.qbiDeductionCents).toBe(qbiReturn(trades, undefined).federal.qbiDeductionCents);
  });
});

describe("Form 8995-A loss allocation and prior SSTB loss carryforwards", () => {
  it("allocates Schedule C losses across positive QBI trades without transferring loss-trade wages", () => {
    runProperty({
      name: "qbi multi-trade loss conservation with aggregation",
      runs: 150,
      baseSeed: 0x199a_4002,
      generate: (rng) => {
        const count = rng.int(3, 5);
        const trades = Array.from({ length: count }, (_, index) => trade(rng, index));
        const lossIndex = rng.int(0, count - 1);
        trades[lossIndex] = { ...trades[lossIndex]!, qbiCents: -rng.cents(1_000, 30_000), w2WagesCents: rng.cents(0, 80_000) };
        const prior = rng.bool(0.5) ? rng.cents(0, 20_000) : 0;
        const groupIds = trades.map((t) => t.id!);
        return { trades, prior, aggregations: [{ id: "all", tradeIds: groupIds }] as QbiAggregationInput[] };
      },
      check: ({ trades, prior, aggregations }) => {
        const f = qbiReturn(trades, aggregations, { priorQbiLossCarryforwardCents: prior }).federal;
        const positives = trades.reduce((sum, t) => sum + Math.max(0, t.qbiCents), 0);
        const negatives = trades.reduce((sum, t) => sum + Math.max(0, -t.qbiCents), 0);
        const totalLoss = negatives + prior;
        const rows = f.qbiTrades!;
        expect(f.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(0);
        if (positives > totalLoss) {
          expect(f.qbiLossCarryforwardOutCents).toBe(0);
          expect(rows.reduce((sum, row) => sum + row.allocatedLossCents, 0)).toBe(totalLoss);
          expect(rows.reduce((sum, row) => sum + row.netQbiCents, 0)).toBe(positives - totalLoss);
        } else {
          expect(f.qbiLossCarryforwardOutCents).toBe(totalLoss - positives);
          expect(rows.every((row) => row.netQbiCents === 0 && row.componentCents === 0)).toBe(true);
        }
        for (const row of rows) {
          expect(row.allocatedLossCents).toBeGreaterThanOrEqual(0);
          expect(Number.isSafeInteger(row.allocatedLossCents)).toBe(true);
        }
      },
    });
  });

  it("applies a prior-year SSTB loss only to positive SSTB QBI and carries the rest", () => {
    const trades: QbiTradeInput[] = [
      { id: "sstb", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: true, materialParticipation: true },
      { id: "non-sstb", qbiCents: 10_000_000, w2WagesCents: 100_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
    ];
    const flagged = qbiReturn(trades, undefined, {
      priorQbiLossCarryforwardCents: 5_000_000,
      priorQbiSstbLossCarryforwardCents: 5_000_000,
    }).federal;
    const unflagged = qbiReturn(trades, undefined, { priorQbiLossCarryforwardCents: 5_000_000 }).federal;
    expect(flagged.qbiDeductionCents).toBe(2_000_000);
    expect(unflagged.qbiDeductionCents).toBe(1_000_000);
    expect(flagged.qbiLossCarryforwardOutCents).toBe(5_000_000);
    expect(flagged.qbiTrades!.find((row) => row.id === "sstb")!.netQbiCents).toBe(0);
    expect(flagged.qbiTrades!.find((row) => row.id === "non-sstb")!.netQbiCents).toBe(10_000_000);

    const lowIncome = calculateReturn({
      taxYear: TAX_YEAR,
      filingStatus: "mfj",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      qbiTrades: [
        { id: "sstb", qbiCents: 2_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: true, materialParticipation: true },
        { id: "non-sstb", qbiCents: 10_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
      ],
      priorQbiLossCarryforwardCents: 5_000_000,
      priorQbiSstbLossCarryforwardCents: 5_000_000,
    }).federal;
    expect(lowIncome.qbiLossCarryforwardOutCents).toBe(3_000_000);
    expect(lowIncome.qbiDeductionCents).toBe(2_000_000);
    expect(lowIncome.qbiTrades!.find((row) => row.id === "sstb")!.netQbiCents).toBe(0);
    expect(lowIncome.qbiTrades!.find((row) => row.id === "non-sstb")!.netQbiCents).toBe(10_000_000);
  });

  it("never reduces non-SSTB QBI with an SSTB loss when no SSTB trade exists", () => {
    const trades: QbiTradeInput[] = [
      { id: "non-sstb", qbiCents: 10_000_000, w2WagesCents: 100_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
    ];
    const f = qbiReturn(trades, undefined, {
      priorQbiLossCarryforwardCents: 5_000_000,
      priorQbiSstbLossCarryforwardCents: 5_000_000,
    }).federal;
    expect(f.qbiDeductionCents).toBe(2_000_000);
    expect(f.qbiLossCarryforwardOutCents).toBe(5_000_000);
  });
});
