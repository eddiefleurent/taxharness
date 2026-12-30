import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type RoundingMode, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.js";
import { allocateCentsByBigIntWeights } from "../../src/tax/qbi-shared-deductions.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

interface Trade {
  qbiCents: number;
  flagged: boolean;
}

interface Shared {
  half: number;
  pension: number;
  health: number;
}

const BELOW_THRESHOLD_TAXABLE_CENTS = 10_000_000;

function qbiInputs(shared: Shared, profit = 0) {
  return {
    taxableIncomeBeforeQbiCents: BELOW_THRESHOLD_TAXABLE_CENTS,
    netCapitalGainCents: 0,
    scheduleCNetProfitCents: profit,
    deductibleHalfSeTaxCents: shared.half,
    seRetirementDeductionCents: shared.pension,
    seHealthInsuranceDeductionCents: shared.health,
    section199aDividendsCents: 0,
  };
}

function multi(year: 2025 | 2026, trades: readonly Trade[], shared: Shared, mode: RoundingMode = "cents", priorLossCents = 0) {
  const input = TaxReturnInputSchema.parse({
    taxYear: year,
    filingStatus: "single",
    roundingMode: mode,
    priorQbiLossCarryforwardCents: priorLossCents,
    qbiTrades: trades.map((trade, index) => ({
      id: `t${index}`,
      qbiCents: trade.qbiCents,
      materialParticipation: true,
      ...(trade.flagged && { sharesSeDeductions: true }),
    })),
  });
  return calculateQbiDeduction(input, taxParamsFor(year, "single"), qbiInputs(shared), makeLineMath(mode));
}

function genShared(rng: SeededRng): Shared {
  return { half: rng.int(0, 1_500_000), pension: rng.pick([0, rng.int(1, 2_000_000)]), health: rng.pick([0, rng.int(1, 1_200_000)]) };
}

function genTrades(rng: SeededRng): Trade[] {
  const count = rng.int(1, 6);
  const trades = Array.from({ length: count }, () => ({
    qbiCents: rng.pick([rng.int(-3_000_000, -1), 0, rng.int(1, 9_000_000)]),
    flagged: rng.bool(0.7),
  }));
  if (!trades.some((t) => t.flagged)) trades[0]!.flagged = true;
  return trades;
}

describe("Form 8995 / 8995-A shared self-employment deduction allocation", () => {
  it("assigns each retirement deduction only to its sponsoring business", () => {
    runProperty({
      name: "qbi-retirement-sponsors",
      runs: 100,
      baseSeed: 0x8995_0508,
      generate: (rng) => ({ a: rng.int(1, 100_000), b: rng.int(100_001, 200_000), reverse: rng.bool() }),
      check: ({ a, b, reverse }) => {
        const ids = ["a", "unrelated", "b"];
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          qbiTrades: (reverse ? ids.reverse() : ids).map((id) => ({
            id,
            qbiCents: 1_000_000,
            materialParticipation: true,
            sharesSeDeductions: true,
            seOwner: "primary",
          })),
        });
        const result = calculateQbiDeduction(
          input,
          taxParamsFor(2025, "single"),
          {
            ...qbiInputs({ half: 0, pension: a + b, health: 0 }),
            businessDeductions: [
              { id: "b", owner: "primary", deductionCents: b },
              { id: "a", owner: "primary", deductionCents: a },
            ],
          },
          makeLineMath("cents"),
        );
        const shares = Object.fromEntries(result.tradeResults!.map((row) => [row.id, row.sharedSeDeductionCents ?? 0]));
        expect(shares).toEqual({ a, b, unrelated: 0 });
      },
    });
  });

  it("conserves the exact shared deduction total and allocates within one cent of the pro-rata share", () => {
    runProperty({
      name: "qbi-shared-se-conservation",
      runs: 300,
      baseSeed: 0x8995_0a11,
      generate: (rng) => ({ year: rng.pick([2025, 2026] as const), trades: genTrades(rng), shared: genShared(rng) }),
      check: ({ year, trades, shared }) => {
        const result = multi(year, trades, shared);
        const shares = result.tradeResults!.map((r) => r.sharedSeDeductionCents ?? 0);
        const total = shared.half + shared.pension + shared.health;
        expect(shares.reduce((a, b) => a + b, 0)).toBe(total);
        const weights = trades.map((t) => (t.flagged ? Math.max(0, t.qbiCents) : 0));
        const fallback = weights.every((w) => w === 0);
        const effective = fallback ? trades.map((t) => (t.flagged ? 1 : 0)) : weights;
        const weightSum = BigInt(effective.reduce((a, b) => a + b, 0));
        trades.forEach((trade, index) => {
          expect(shares[index]).toBeGreaterThanOrEqual(0);
          if (!trade.flagged || effective[index] === 0) expect(shares[index]).toBe(0);
          const exactTimesSum = BigInt(total) * BigInt(effective[index]!);
          const diff = BigInt(shares[index]!) * weightSum - exactTimesSum;
          expect(diff <= weightSum && diff >= -weightSum).toBe(true);
          expect(result.tradeResults![index]!.scaledQbiCents).toBe(trade.qbiCents - shares[index]!);
        });
      },
    });
  });

  it("matches the single-business Schedule C path for one flagged trade, including losses and prior carryforwards", () => {
    runProperty({
      name: "qbi-shared-se-single-equivalence",
      runs: 200,
      baseSeed: 0x8995_0a12,
      generate: (rng) => ({
        year: rng.pick([2025, 2026] as const),
        mode: rng.pick(["cents", "wholeDollar"] as const),
        profitDollars: rng.int(-20_000, 90_000),
        shared: { half: rng.int(0, 6_000) * 100, pension: rng.int(0, 9_000) * 100, health: rng.int(0, 7_000) * 100 },
        priorDollars: rng.pick([0, rng.int(1, 15_000)]),
      }),
      check: ({ year, mode, profitDollars, shared, priorDollars }) => {
        const profit = profitDollars * 100;
        const prior = priorDollars * 100;
        const many = multi(year, [{ qbiCents: profit, flagged: true }], shared, mode, prior);
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          roundingMode: mode,
          priorQbiLossCarryforwardCents: prior,
          qbiMaterialParticipation: true,
        });
        const one = calculateQbiDeduction(input, taxParamsFor(year, "single"), qbiInputs(shared, profit), makeLineMath(mode));
        expect(many.qbiDeductionCents).toBe(one.qbiDeductionCents);
        expect(many.qbiLossCarryforwardOutCents).toBe(one.qbiLossCarryforwardOutCents);
        const netOracle = profit - shared.half - shared.pension - shared.health - prior;
        expect(many.qbiLossCarryforwardOutCents).toBe(Math.max(0, -netOracle));
      },
    });
  });

  it("nets an unflagged loss trade only after the shared deductions reduce the profitable trades", () => {
    runProperty({
      name: "qbi-shared-se-loss-netting",
      runs: 200,
      baseSeed: 0x8995_0a13,
      generate: (rng) => ({
        a: rng.int(1_000_000, 6_000_000),
        b: rng.int(500_000, 4_000_000),
        loss: rng.int(1, 5_000_000),
        shared: { half: rng.int(0, 400_000), pension: rng.int(0, 300_000), health: rng.int(0, 200_000) },
      }),
      check: ({ a, b, loss, shared }) => {
        const trades = [
          { qbiCents: a, flagged: true },
          { qbiCents: -loss, flagged: false },
          { qbiCents: b, flagged: true },
        ];
        const result = multi(2025, trades, shared);
        const rows = result.tradeResults!;
        expect(rows[1]!.sharedSeDeductionCents ?? 0).toBe(0);
        const combined = a + b - loss - shared.half - shared.pension - shared.health;
        const netTotal = rows.reduce((sum, row) => sum + row.netQbiCents, 0);
        expect(netTotal).toBe(Math.max(0, combined));
        expect(result.qbiLossCarryforwardOutCents).toBe(Math.max(0, -combined));
        expect(rows[1]!.netQbiCents).toBe(0);
      },
    });
  });

  it("allocates sums beyond 2^53 exactly with BigInt weights and keeps engine-scale cents exact", () => {
    const max = Number.MAX_SAFE_INTEGER;
    const weights = [max, max - 1, 3, max];
    const total = max - 7;
    const shares = allocateCentsByBigIntWeights(total, weights);
    expect(shares.reduce((acc, share) => acc + BigInt(share), 0n)).toBe(BigInt(total));
    const weightSum = weights.reduce((acc, w) => acc + BigInt(w), 0n);
    shares.forEach((share, index) => {
      expect(Number.isSafeInteger(share)).toBe(true);
      const diff = BigInt(share) * weightSum - BigInt(total) * BigInt(weights[index]!);
      expect(diff <= weightSum && diff >= -weightSum).toBe(true);
    });
    expect(() => allocateCentsByBigIntWeights(max + 1, [1])).toThrow(RangeError);
    expect(() => allocateCentsByBigIntWeights(100, [1], 0)).toThrow(RangeError);
    const big = 2 ** 51 + 13;
    const result = multi(
      2025,
      [
        { qbiCents: big, flagged: true },
        { qbiCents: big + 2, flagged: true },
        { qbiCents: 1, flagged: true },
      ],
      { half: 333_333, pension: 1, health: 0 },
    );
    const exact = result.tradeResults!.map((row) => BigInt(row.sharedSeDeductionCents ?? 0));
    expect(exact.reduce((acc, share) => acc + share, 0n)).toBe(333_334n);
    expect(result.tradeResults![0]!.scaledQbiCents + Number(exact[0])).toBe(big);
  });

  it("allocates by largest remainder independent of trade order, tie-broken by trade id", () => {
    runProperty({
      name: "qbi-shared-se-permutation-invariance",
      runs: 200,
      baseSeed: 0x8995_0a14,
      generate: (rng) => {
        const mode = rng.pick(["cents", "wholeDollar"] as const);
        const unit = mode === "wholeDollar" ? 100 : 1;
        const equal = rng.int(1, 40_000) * unit;
        const count = rng.int(2, 6);
        const trades = Array.from({ length: count }, (_, index) => ({
          id: `trade-${String.fromCharCode(97 + rng.int(0, 25))}${index}`,
          qbiCents: rng.pick([equal, equal, rng.int(-2_000_000, 6_000_000) * (mode === "wholeDollar" ? 100 : 1)]),
          w2WagesCents: rng.pick([0, rng.int(1, 3_000_000) * unit]),
          ubiaCents: rng.pick([0, rng.int(1, 9_000_000) * unit]),
          isSstb: rng.bool(0.5),
          materialParticipation: true,
          sharesSeDeductions: rng.bool(0.8),
        }));
        trades[0]!.sharesSeDeductions = true;
        const shared = { half: rng.int(0, 9_000) * unit + rng.pick([0, 1, 2]) * unit, pension: rng.int(0, 1_000) * unit, health: 0 };
        return {
          year: rng.pick([2025, 2026] as const),
          mode,
          trades,
          shared,
          order: rng.shuffle(trades.map((_, i) => i)),
          aboveBy: rng.int(0, 15_000_000),
        };
      },
      check: ({ year, mode, trades, shared, order, aboveBy }) => {
        const params = taxParamsFor(year, "single");
        const run = (rows: typeof trades) => {
          const input = TaxReturnInputSchema.parse({ taxYear: year, filingStatus: "single", roundingMode: mode, qbiTrades: rows });
          const q = { ...qbiInputs(shared), taxableIncomeBeforeQbiCents: params.federal.qbiThresholdCents + aboveBy };
          const result = calculateQbiDeduction(input, params, q, makeLineMath(mode));
          return { result, byId: new Map(result.tradeResults!.map((row) => [row.id, row])) };
        };
        const base = run(trades);
        const permuted = run(order.map((i) => trades[i]!));
        expect(permuted.result.qbiDeductionCents).toBe(base.result.qbiDeductionCents);
        expect(permuted.result.qbiLossCarryforwardOutCents).toBe(base.result.qbiLossCarryforwardOutCents);
        expect(permuted.result.tradeResults!.map((row) => row.id)).toEqual(order.map((i) => trades[i]!.id));
        const unit = mode === "wholeDollar" ? 100 : 1;
        const total = shared.half + shared.pension + shared.health;
        const weights = trades.map((t) => (t.sharesSeDeductions ? Math.max(0, t.qbiCents) : 0));
        const effective = weights.some((w) => w > 0) ? weights : trades.map((t) => (t.sharesSeDeductions ? 1 : 0));
        const weightSum = BigInt(effective.reduce((a, b) => a + b, 0));
        let sum = 0;
        for (const [index, trade] of trades.entries()) {
          const a = base.byId.get(trade.id)!;
          const b = permuted.byId.get(trade.id)!;
          expect(b.sharedSeDeductionCents ?? 0).toBe(a.sharedSeDeductionCents ?? 0);
          expect(b.scaledQbiCents).toBe(a.scaledQbiCents);
          expect(b.componentCents).toBe(a.componentCents);
          const share = a.sharedSeDeductionCents ?? 0;
          expect(share % unit).toBe(0);
          const diff = BigInt(share) * weightSum - BigInt(total) * BigInt(effective[index]!);
          expect(diff < BigInt(unit) * weightSum && diff > -BigInt(unit) * weightSum).toBe(true);
          sum += share;
        }
        expect(sum).toBe(total);
      },
    });
  });

  it("breaks equal-remainder ties by trade id, not by array position", () => {
    const rows = [
      { id: "zeta", qbiCents: 1_000_000, isSstb: true, materialParticipation: true, sharesSeDeductions: true },
      { id: "alpha", qbiCents: 1_000_000, w2WagesCents: 500_000, materialParticipation: true, sharesSeDeductions: true },
      { id: "mid", qbiCents: 1_000_000, ubiaCents: 9_000_000, materialParticipation: true, sharesSeDeductions: true },
    ];
    for (const mode of ["cents", "wholeDollar"] as const) {
      for (const ordering of [rows, [...rows].reverse(), [rows[1]!, rows[2]!, rows[0]!]]) {
        const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: mode, qbiTrades: ordering });
        const shared = mode === "cents" ? { half: 100, pension: 0, health: 0 } : { half: 10_000, pension: 0, health: 0 };
        const result = calculateQbiDeduction(input, taxParamsFor(2025, "single"), qbiInputs(shared), makeLineMath(mode));
        const byId = Object.fromEntries(result.tradeResults!.map((row) => [row.id, row.sharedSeDeductionCents ?? 0]));
        expect(byId).toEqual(mode === "cents" ? { alpha: 34, mid: 33, zeta: 33 } : { alpha: 3_400, mid: 3_300, zeta: 3_300 });
      }
    }
  });

  it("keeps 2026 minimum-deduction results invariant under permutation when trade ids are missing or duplicated", () => {
    runProperty({
      name: "qbi-shared-se-missing-duplicate-id-permutation",
      runs: 100,
      baseSeed: 0x8995_0a15,
      generate: (rng) => {
        const mode = rng.pick(["cents", "wholeDollar"] as const);
        const unit = mode === "wholeDollar" ? 100 : 1;
        const idMode = rng.pick(["missing", "duplicate"] as const);
        const commonId = idMode === "duplicate" ? "dup-trade" : undefined;
        const baseQbi = 100_000;
        const trades = [
          {
            id: commonId,
            qbiCents: baseQbi,
            w2WagesCents: rng.pick([0, 20_000]),
            ubiaCents: rng.pick([0, 50_000]),
            isSstb: rng.bool(0.4),
            materialParticipation: true,
            sharesSeDeductions: true,
          },
          {
            id: commonId,
            qbiCents: baseQbi,
            w2WagesCents: rng.pick([0, 20_000]),
            ubiaCents: rng.pick([0, 50_000]),
            isSstb: rng.bool(0.4),
            materialParticipation: false,
            sharesSeDeductions: true,
          },
        ];
        return { mode, trades, sharedHalf: unit, taxableIncomeBeforeQbiCents: 150_000 };
      },
      check: ({ mode, trades, sharedHalf, taxableIncomeBeforeQbiCents }) => {
        const params = taxParamsFor(2026, "single");
        const run = (rows: typeof trades) =>
          calculateQbiDeduction(
            TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "single", roundingMode: mode, qbiTrades: rows }),
            params,
            { ...qbiInputs({ half: sharedHalf, pension: 0, health: 0 }), taxableIncomeBeforeQbiCents },
            makeLineMath(mode),
          );
        const forward = run(trades);
        const reversed = run([trades[1]!, trades[0]!]);
        expect(reversed.qbiDeductionCents).toBe(forward.qbiDeductionCents);
        expect(reversed.qbiLossCarryforwardOutCents).toBe(forward.qbiLossCarryforwardOutCents);
      },
    });
  });

  it("keeps QBI loss allocation invariant under permutation when shared deductions create a loss", () => {
    const params = taxParamsFor(2026, "single");
    const profitA = { qbiCents: 100_000, materialParticipation: true };
    const profitB = { qbiCents: 100_000, materialParticipation: false };
    const lossCreator = { qbiCents: 100, materialParticipation: false, sharesSeDeductions: true };
    const run = (qbiTrades: (typeof profitA | typeof lossCreator)[]) =>
      calculateQbiDeduction(
        TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "single", roundingMode: "wholeDollar", qbiTrades }),
        params,
        { ...qbiInputs({ half: 200, pension: 0, health: 0 }), taxableIncomeBeforeQbiCents: 150_000 },
        makeLineMath("wholeDollar"),
      );
    const first = run([profitA, profitB, lossCreator]);
    const second = run([profitB, profitA, lossCreator]);
    const third = run([lossCreator, profitB, profitA]);
    expect(second.qbiDeductionCents).toBe(first.qbiDeductionCents);
    expect(third.qbiDeductionCents).toBe(first.qbiDeductionCents);
    expect(second.qbiLossCarryforwardOutCents).toBe(first.qbiLossCarryforwardOutCents);
  });
});
