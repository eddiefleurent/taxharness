import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn, roundToWholeDollarsCents } from "../../src/tax/engine.js";
import { applyRationalTestRate, form8995aOracle, ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("Formal counterexample closures", { timeout: 30_000 }, () => {
  it("Form 8995-A QBI is monotone in W-2 wages and UBIA, bounded by 20%, and phases out SSTB", () => {
    interface QbiCase {
      taxYear: TaxYear;
      roundingMode: RoundingMode;
      wages: number;
      scheduleC: number;
      reit: number;
      w2Low: number;
      w2High: number;
      ubiaLow: number;
      ubiaHigh: number;
      wageStep: number;
    }
    const rate = (mode: RoundingMode, base: number, num: bigint, den: bigint): number => {
      const scaled = BigInt(base) * num;
      return mode === "wholeDollar" ? Number((scaled + 50n * den) / (100n * den)) * 100 : Number((2n * scaled + den) / (2n * den));
    };
    runProperty<QbiCase>({
      name: "Form 8995-A W-2 wage / UBIA / SSTB limits",
      runs: 300,
      baseSeed: 0x8995_0a01,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const p = taxParamsFor(taxYear, "mfj").federal;
        const target = p.qbiThresholdCents + rng.int(-5_000_000, p.qbiPhaseInRangeCents + 5_000_000);
        const scheduleC = rng.int(100_000, 15_000_000);
        const w2Low = rng.bool(0.2) ? 0 : rng.int(0, 8_000_000);
        const ubiaLow = rng.bool(0.2) ? 0 : rng.int(0, 40_000_000);
        return {
          taxYear,
          roundingMode: rng.pick(ROUNDING_MODES),
          wages: Math.max(0, target + p.standardDeductionCents - scheduleC),
          scheduleC,
          reit: rng.bool(0.3) ? rng.int(0, 3_000_000) : 0,
          w2Low,
          w2High: w2Low + rng.int(0, 8_000_000),
          ubiaLow,
          ubiaHigh: ubiaLow + rng.int(0, 40_000_000),
          wageStep: rng.int(0, 3_000_000),
        };
      },
      check: (c) => {
        const run = (overrides: { qbiW2WagesCents?: number; qbiUbiaCents?: number; qbiIsSstb?: boolean }, extraWages = 0) =>
          calculateReturn({
            taxYear: c.taxYear,
            roundingMode: c.roundingMode,
            w2s: [
              {
                id: "w",
                owner: "primary",
                employer: "E",
                box1WagesCents: c.wages + extraWages,
                box2FedWithheldCents: 0,
                box3SsWagesCents: c.wages + extraWages,
              },
            ],
            form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: c.reit, section199aDividendsCents: c.reit }],
            scheduleCNetProfitCents: c.scheduleC,
            qbiMaterialParticipation: false,
            ...overrides,
          });
        const ded = (overrides: { qbiW2WagesCents?: number; qbiUbiaCents?: number; qbiIsSstb?: boolean }, extraWages = 0) =>
          run(overrides, extraWages).federal.qbiDeductionCents;

        const base = run({});
        const explicitZero = run({ qbiW2WagesCents: 0, qbiUbiaCents: 0, qbiIsSstb: false });
        expect(explicitZero).toEqual(base);

        const p = taxParamsFor(c.taxYear, "mfj").federal;
        const f = base.federal;
        const tib = Math.max(0, f.agiCents - f.deductionCents);
        const netQbi = f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents;
        const full = netQbi > 0 ? rate(c.roundingMode, netQbi, 1n, 5n) : 0;
        const reitComponent = rate(c.roundingMode, c.roundingMode === "wholeDollar" ? roundToWholeDollarsCents(c.reit) : c.reit, 1n, 5n);
        const incomeLimit = rate(c.roundingMode, tib, 1n, 5n);
        const cap = Math.max(0, Math.min(full + reitComponent, incomeLimit));

        const hugeNonSstb = ded({ qbiW2WagesCents: 900_000_000_000, qbiUbiaCents: 0 });
        expect(hugeNonSstb).toBe(cap);

        const lowLow = ded({ qbiW2WagesCents: c.w2Low, qbiUbiaCents: c.ubiaLow });
        const highLow = ded({ qbiW2WagesCents: c.w2High, qbiUbiaCents: c.ubiaLow });
        const highHigh = ded({ qbiW2WagesCents: c.w2High, qbiUbiaCents: c.ubiaHigh });
        expect(highLow).toBeGreaterThanOrEqual(lowLow);
        expect(highHigh).toBeGreaterThanOrEqual(highLow);
        expect(highHigh).toBeLessThanOrEqual(cap);
        expect(lowLow).toBeGreaterThanOrEqual(base.federal.qbiDeductionCents);

        const sstbLowLow = ded({ qbiW2WagesCents: c.w2Low, qbiUbiaCents: c.ubiaLow, qbiIsSstb: true });
        const sstbHighLow = ded({ qbiW2WagesCents: c.w2High, qbiUbiaCents: c.ubiaLow, qbiIsSstb: true });
        const sstbHighHigh = ded({ qbiW2WagesCents: c.w2High, qbiUbiaCents: c.ubiaHigh, qbiIsSstb: true });
        expect(sstbHighLow).toBeGreaterThanOrEqual(sstbLowLow);
        expect(sstbHighHigh).toBeGreaterThanOrEqual(sstbHighLow);
        expect(sstbHighHigh).toBeLessThanOrEqual(highHigh);
        expect(sstbHighHigh).toBeLessThanOrEqual(cap);

        const oracle = (w2: number, ubia: number, sstb: boolean): number =>
          form8995aOracle({
            taxYear: c.taxYear,
            materialParticipation: false,
            wholeDollar: c.roundingMode === "wholeDollar",
            taxableIncomeBeforeQbiCents: tib,
            thresholdCents: p.qbiThresholdCents,
            phaseInRangeCents: p.qbiPhaseInRangeCents,
            currentQbiCents: netQbi,
            w2WagesCents: w2,
            ubiaCents: ubia,
            priorLossCarryforwardCents: 0,
            sstb,
            reitComponentCents: reitComponent,
            incomeLimitCents: incomeLimit,
          }).deductionCents;
        expect(lowLow).toBe(oracle(c.w2Low, c.ubiaLow, false));
        expect(highHigh).toBe(oracle(c.w2High, c.ubiaHigh, false));
        expect(sstbLowLow).toBe(oracle(c.w2Low, c.ubiaLow, true));
        expect(sstbHighHigh).toBe(oracle(c.w2High, c.ubiaHigh, true));

        if (tib - p.qbiThresholdCents >= p.qbiPhaseInRangeCents) {
          expect(sstbHighHigh).toBe(Math.max(0, Math.min(reitComponent, incomeLimit)));
        }
        if (tib <= p.qbiThresholdCents) {
          expect(sstbHighHigh).toBe(cap);
          expect(base.federal.qbiDeductionCents).toBe(cap);
        }

        if (c.reit === 0) {
          const sstbWider = ded({ qbiW2WagesCents: c.w2High, qbiUbiaCents: c.ubiaHigh, qbiIsSstb: true }, c.wageStep);
          expect(sstbWider).toBeLessThanOrEqual(sstbHighHigh);
          const nonSstbWider = ded({ qbiW2WagesCents: c.w2Low, qbiUbiaCents: c.ubiaLow }, c.wageStep);
          expect(nonSstbWider).toBeLessThanOrEqual(lowLow);
        }
      },
    });

    const witness = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 80_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 10_000_000,
      qbiW2WagesCents: 10_000_000,
    });
    expect(witness.federal.qbiDeductionCents).toBeGreaterThan(0);
    const sstbWitness = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 80_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 10_000_000,
      qbiW2WagesCents: 10_000_000,
      qbiIsSstb: true,
    });
    expect(sstbWitness.federal.qbiDeductionCents).toBe(0);
  }, 30_000);

  it("qualifying surviving spouse uses the single QBI threshold and phase-in range", () => {
    for (const taxYear of TAX_YEARS) {
      const qss = taxParamsFor(taxYear, "mfj", true).federal;
      const single = taxParamsFor(taxYear, "single").federal;
      expect([qss.qbiThresholdCents, qss.qbiPhaseInRangeCents]).toEqual([single.qbiThresholdCents, single.qbiPhaseInRangeCents]);
    }
    const standard = taxParamsFor(2025, "mfj", true).federal.standardDeductionCents;
    const wages = 300_000_00 + standard - 100_000_00;
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      state: "none",
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 100_000_00,
      qbiIsSstb: true,
    });
    expect(result.federal.qbiDeductionCents).toBe(0);
    expect(result.invariants).toEqual([]);
  });

  it("Form 8995-A applies Schedule A scaling before Schedule C loss netting, Part II 20%, and Part III", () => {
    interface NettingCase {
      taxYear: TaxYear;
      roundingMode: RoundingMode;
      scheduleC: number;
      target: number;
      prior: number;
      w2: number;
      ubia: number;
      reit: number;
      sstb: boolean;
    }
    runProperty<NettingCase>({
      name: "Form 8995-A Schedule A -> Schedule C -> Part II -> Part III",
      runs: 400,
      baseSeed: 0x8995_0a02,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const p = taxParamsFor(taxYear, "mfj").federal;
        return {
          taxYear,
          roundingMode: rng.pick(ROUNDING_MODES),
          scheduleC: rng.bool(0.3) ? -rng.cents(1, 80_000) : rng.cents(1_000, 200_000),
          target: p.qbiThresholdCents + rng.int(-3_000_000, p.qbiPhaseInRangeCents + 3_000_000),
          prior: rng.bool(0.4) ? 0 : rng.cents(1, 150_000),
          w2: rng.bool(0.3) ? 0 : rng.cents(0, 120_000),
          ubia: rng.bool(0.4) ? 0 : rng.cents(0, 900_000),
          reit: rng.bool(0.3) ? rng.cents(0, 20_000) : 0,
          sstb: rng.bool(0.6),
        };
      },
      check: (c) => {
        const p = taxParamsFor(c.taxYear, "mfj").federal;
        const wholeDollar = c.roundingMode === "wholeDollar";
        const run = (sstb: boolean, prior: number) =>
          calculateReturn({
            taxYear: c.taxYear,
            roundingMode: c.roundingMode,
            w2s: [
              {
                id: "w",
                owner: "primary",
                employer: "E",
                box1WagesCents: Math.max(0, c.target + p.standardDeductionCents - c.scheduleC),
                box2FedWithheldCents: 0,
              },
            ],
            form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: c.reit, section199aDividendsCents: c.reit }],
            scheduleCNetProfitCents: c.scheduleC,
            priorQbiLossCarryforwardCents: prior,
            qbiW2WagesCents: c.w2,
            qbiUbiaCents: c.ubia,
            qbiIsSstb: sstb,
          }).federal;
        const f = run(c.sstb, c.prior);
        const tib = Math.max(0, f.agiCents - f.deductionCents);
        const entered = (v: number): number => (wholeDollar ? roundToWholeDollarsCents(v) : v);
        const reitComponent = applyRationalTestRate(entered(c.reit), 1n, 5n, wholeDollar);
        const incomeLimit = applyRationalTestRate(tib, 1n, 5n, wholeDollar);
        const expected = form8995aOracle({
          taxYear: c.taxYear,
          wholeDollar,
          taxableIncomeBeforeQbiCents: tib,
          thresholdCents: p.qbiThresholdCents,
          phaseInRangeCents: p.qbiPhaseInRangeCents,
          currentQbiCents: f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents,
          w2WagesCents: c.w2,
          ubiaCents: c.ubia,
          priorLossCarryforwardCents: c.prior,
          sstb: c.sstb,
          reitComponentCents: reitComponent,
          incomeLimitCents: incomeLimit,
        });
        expect(f.qbiDeductionCents).toBe(expected.deductionCents);
        expect(f.qbiLossCarryforwardOutCents).toBe(expected.carryforwardCents);
        expect(Number.isSafeInteger(f.qbiDeductionCents)).toBe(true);

        const excess = tib - p.qbiThresholdCents;
        const priorEntered = entered(c.prior);
        if (c.sstb && excess >= p.qbiPhaseInRangeCents) {
          expect(f.qbiLossCarryforwardOutCents).toBe(priorEntered);
          expect(f.qbiDeductionCents).toBe(Math.max(0, Math.min(reitComponent, incomeLimit)));
        }
        if (excess <= 0) {
          expect(run(!c.sstb, c.prior)).toEqual(f);
        }
        if (c.sstb && excess > 0) {
          const nonSstb = run(false, c.prior);
          expect(f.qbiLossCarryforwardOutCents).toBeLessThanOrEqual(Math.max(nonSstb.qbiLossCarryforwardOutCents, priorEntered));
        }
        expect(f.qbiLossCarryforwardOutCents).toBeLessThanOrEqual(
          priorEntered + Math.max(0, -(f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents)),
        );
      },
    });
  });

  it("Form 8995-A SSTB witnesses round Schedule A lines before the 20% and net prior loss after scaling", () => {
    const p = taxParamsFor(2025, "mfj").federal;
    const midpoint = p.qbiThresholdCents + p.qbiPhaseInRangeCents / 2;
    const run = (mode: RoundingMode, scheduleC: number, wages: number, extra: Partial<TaxReturnInputDraft>) =>
      calculateReturn({
        taxYear: 2025,
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        scheduleCNetProfitCents: scheduleC,
        qbiIsSstb: true,
        ...extra,
      }).federal;
    const qbiOf = (mode: RoundingMode, scheduleC: number): number => {
      const f = run(mode, scheduleC, 0, {});
      return f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents;
    };
    const scheduleCForQbi = (mode: RoundingMode, target: number): number => {
      if (target < 0) return target;
      const unit = mode === "wholeDollar" ? 100 : 1;
      let scheduleC = target;
      for (let i = 0; i < 500; i++) {
        const gap = target - qbiOf(mode, scheduleC);
        if (gap === 0) return scheduleC;
        scheduleC += gap > 0 ? Math.max(gap, unit) : Math.min(gap, -unit);
      }
      throw new Error("no Schedule C profit yields the target QBI");
    };
    const atMidpoint = (mode: RoundingMode, qbi: number, extra: Partial<TaxReturnInputDraft>, tib = midpoint) => {
      const scheduleC = scheduleCForQbi(mode, qbi);
      expect(qbiOf(mode, scheduleC)).toBe(qbi);
      const noWages = run(mode, scheduleC, 0, {});
      const wages = tib - (noWages.agiCents - noWages.deductionCents);
      const f = run(mode, scheduleC, wages, extra);
      expect(f.agiCents - f.deductionCents).toBe(tib);
      return f;
    };

    for (const mode of ROUNDING_MODES) {
      const netted = atMidpoint(mode, 10_000_000, { qbiW2WagesCents: 4_000_000, priorQbiLossCarryforwardCents: 6_000_000 });
      expect(netted.qbiDeductionCents).toBe(0);
      expect(netted.qbiLossCarryforwardOutCents).toBe(1_000_000);

      const loss = atMidpoint(mode, -1_000_000, {});
      expect(loss.qbiDeductionCents).toBe(0);
      expect(loss.qbiLossCarryforwardOutCents).toBe(500_000);

      const lossAbove = atMidpoint(mode, -1_000_000, {}, p.qbiThresholdCents + p.qbiPhaseInRangeCents);
      expect(lossAbove.qbiLossCarryforwardOutCents).toBe(0);

      const priorAbove = atMidpoint(
        mode,
        10_000_000,
        { qbiW2WagesCents: 4_000_000, priorQbiLossCarryforwardCents: 6_000_000 },
        p.qbiThresholdCents + p.qbiPhaseInRangeCents,
      );
      expect(priorAbove.qbiDeductionCents).toBe(0);
      expect(priorAbove.qbiLossCarryforwardOutCents).toBe(6_000_000);
    }

    expect(atMidpoint("wholeDollar", 10_000_300, { qbiW2WagesCents: 5_000_000 }).qbiDeductionCents).toBe(1_000_000);
    expect(atMidpoint("cents", 10_000_003, { qbiW2WagesCents: 5_000_000 }).qbiDeductionCents).toBe(1_000_000);
  });
});
