import { describe, expect, it } from "vitest";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { W2 } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { lineFor, lot, ROUNDING_MODES, rateFor, runProperty, TAX_YEARS } from "../helpers/tax-property-harness.js";

describe("Tax Engine Counterexample Property Tests (CE-1, 6, 7, 9)", () => {
  it("CE-1: Capital Loss Carryover Worksheet carries forward every cent not offset by positive income", () => {
    runProperty({
      name: "CE-1 Capital Loss Carryover Worksheet",
      runs: 400,
      baseSeed: 0xce01_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.bool(0.6) ? rng.int(0, 4_000_000) : rng.int(0, 30_000_000),
        stGain: rng.int(-2_000_000, 1_000_000),
        ltGain: rng.int(-2_000_000, 1_000_000),
        priorSt: rng.bool(0.3) ? rng.int(0, 1_500_000) : 0,
      }),
      check: ({ taxYear, roundingMode, wages, stGain, ltGain, priorSt }) => {
        const res = calculateReturn({
          taxYear,
          roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          capitalLots: [lot("st", "short", stGain), lot("lt", "long", ltGain)],
          priorShortTermLossCarryforwardCents: priorSt,
        });
        const f = res.federal;
        const sd = f.scheduleD;
        expect(sd.shortTermCapitalLossCarryforwardCents).toBeGreaterThanOrEqual(0);
        expect(sd.longTermCapitalLossCarryforwardCents).toBeGreaterThanOrEqual(0);
        expect(sd.shortTermCapitalLossCarryforwardCents + sd.longTermCapitalLossCarryforwardCents).toBe(sd.capitalLossCarryforwardCents);
        if (sd.combinedCapitalGainLossCents >= 0) {
          expect(sd.capitalLossCarryforwardCents).toBe(0);
          return;
        }
        const allowed = -sd.allowableCapitalGainLossCents;
        const line1 = f.agiCents - f.deductionCents - f.qbiDeductionCents;
        const used = Math.min(allowed, Math.max(0, line1 + allowed));
        expect(sd.capitalLossCarryforwardCents).toBe(-sd.combinedCapitalGainLossCents - used);
        expect(sd.shortTermCapitalLossCarryforwardCents).toBeLessThanOrEqual(Math.max(0, -sd.netShortTermGainLossCents));
        expect(sd.longTermCapitalLossCarryforwardCents).toBeLessThanOrEqual(Math.max(0, -sd.netLongTermGainLossCents));
      },
    });
  });

  it("CE-1: carryforward is non-increasing in wages, and the spec witnesses hold exactly", () => {
    runProperty({
      name: "CE-1 carryforward monotone in wages",
      runs: 200,
      baseSeed: 0xce01_0002,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.int(0, 5_000_000),
        delta: rng.int(1, 1_000_000),
        loss: rng.int(1, 3_000_000),
      }),
      check: ({ taxYear, roundingMode, wages, delta, loss }) => {
        const sd = (w: number) =>
          calculateReturn({
            taxYear,
            roundingMode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: w, box2FedWithheldCents: 0 }],
            capitalLots: [lot("st", "short", -loss)],
          }).federal.scheduleD;
        const cf = (w: number): number => sd(w).capitalLossCarryforwardCents;
        expect(cf(wages + delta)).toBeLessThanOrEqual(cf(wages));
        const total = -sd(wages).combinedCapitalGainLossCents;
        expect(cf(wages)).toBeLessThanOrEqual(total);
        expect(cf(wages)).toBeGreaterThanOrEqual(Math.max(0, total - 300_000));
      },
    });

    const noWages = calculateReturn({ taxYear: 2025, capitalLots: [lot("st", "short", -1_000_000)] });
    expect(noWages.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(1_000_000);
    const lowWages = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 3_300_000, box2FedWithheldCents: 0 }],
      capitalLots: [lot("st", "short", -1_000_000)],
    });
    expect(lowWages.federal.scheduleD.shortTermCapitalLossCarryforwardCents).toBe(850_000);
  });

  it("CE-6: Form 8959 line 24 excess Medicare withholding (box 6 − 1.45% × box 5) is credited on line 25c", () => {
    runProperty({
      name: "CE-6 Additional Medicare Tax withheld",
      runs: 300,
      baseSeed: 0xce06_0001,
      generate: (rng) => {
        const nW2 = rng.int(1, 3);
        return {
          taxYear: rng.pick(TAX_YEARS),
          roundingMode: rng.pick(ROUNDING_MODES),
          w2s: Array.from({ length: nW2 }, (_, i): W2 => {
            const box1 = rng.int(0, 40_000_000);
            const box5 = rng.bool(0.2) ? undefined : rng.int(0, 40_000_000);
            const base = Math.round(((box5 ?? box1) * 145) / 10000);
            const box6 = rng.bool(0.2) ? 0 : Math.max(0, base + rng.int(-50_000, 400_000));
            return {
              id: `w${i}`,
              owner: rng.pick(["primary", "spouse"] as const),
              employer: `E${i}`,
              box1WagesCents: box1,
              box2FedWithheldCents: rng.int(0, 1_000_000),
              box3SsWagesCents: 0,
              box7SocialSecurityTipsCents: 0,
              socialSecurityTaxWithheldCents: 0,
              box5MedicareWagesCents: box5,
              box6MedicareWithheldCents: box6,
              state: "NC",
              box16StateWagesCents: 0,
              box17StateWithheldCents: 0,
            };
          }),
        };
      },
      check: ({ taxYear, roundingMode, w2s }) => {
        const res = calculateReturn({ taxYear, roundingMode, w2s });
        const line = lineFor(roundingMode);
        const box6 = line(w2s.reduce((a, w) => a + w.box6MedicareWithheldCents, 0));
        const box5 = line(w2s.reduce((a, w) => a + (w.box5MedicareWagesCents ?? w.box1WagesCents), 0));
        const expected = box6 > 0 ? Math.max(0, box6 - rateFor(roundingMode, box5, 145n, 10000n)) : 0;
        expect(res.federal.additionalMedicareWithheldCents).toBe(expected);
        const box2 = line(w2s.reduce((a, w) => a + w.box2FedWithheldCents, 0));
        expect(res.federal.totalWithheldCents).toBe(box2 + expected);
        const noBox6 = calculateReturn({ taxYear, roundingMode, w2s: w2s.map((w) => ({ ...w, box6MedicareWithheldCents: 0 })) });
        expect(noBox6.federal.additionalMedicareWithheldCents).toBe(0);
        expect(noBox6.federal.totalWithheldCents).toBe(box2);
      },
    });

    const witness = calculateReturn({
      taxYear: 2025,
      w2s: [
        {
          id: "w",
          owner: "primary",
          employer: "E",
          box1WagesCents: 30_000_000,
          box2FedWithheldCents: 0,
          box5MedicareWagesCents: 30_000_000,
          box6MedicareWithheldCents: 525_000,
        },
      ],
    });
    expect(witness.federal.additionalMedicareWithheldCents).toBe(90_000);
    expect(witness.federal.totalWithheldCents).toBe(90_000);
  });

  it("CE-7: totalTax is monotone non-decreasing in box 5, and only an absent box 5 falls back to box 1", () => {
    runProperty({
      name: "CE-7 box5 monotonicity",
      runs: 300,
      baseSeed: 0xce07_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        box1: rng.int(0, 60_000_000),
        box5: rng.bool(0.3) ? 0 : rng.int(0, 60_000_000),
        delta: rng.pick([1, 50, 100, rng.int(1, 5_000_000)]),
      }),
      check: ({ taxYear, roundingMode, box1, box5, delta }) => {
        const run = (b5: number | undefined) =>
          calculateReturn({
            taxYear,
            roundingMode,
            w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: box1, box2FedWithheldCents: 0, box5MedicareWagesCents: b5 }],
          }).federal;
        expect(run(box5 + delta).totalTaxCents).toBeGreaterThanOrEqual(run(box5).totalTaxCents);
        expect(run(box5 + delta).additionalMedicareTaxCents).toBeGreaterThanOrEqual(run(box5).additionalMedicareTaxCents);
        expect(run(undefined)).toEqual(run(box1));
      },
    });

    const zero = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 40_000_000, box2FedWithheldCents: 0, box5MedicareWagesCents: 0 }],
    });
    expect(zero.federal.additionalMedicareTaxCents).toBe(0);
  });

  it("CE-9: Form 8995-A business QBI phases in to 0 above the §199A threshold; REIT dividends stay eligible", () => {
    runProperty({
      name: "CE-9 QBI threshold phase-in",
      runs: 400,
      baseSeed: 0xce09_0001,
      generate: (rng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const p = taxParamsFor(taxYear, "mfj").federal;
        const target = p.qbiThresholdCents + rng.int(-10_000_000, p.qbiPhaseInRangeCents + 10_000_000);
        return {
          taxYear,
          roundingMode: rng.pick(ROUNDING_MODES),
          wages: Math.max(0, target + p.standardDeductionCents - rng.int(0, 5_000_000)),
          scheduleC: rng.bool(0.15) ? rng.int(-2_000_000, 0) : rng.int(0, 15_000_000),
          reit: rng.bool(0.5) ? rng.int(0, 3_000_000) : 0,
        };
      },
      check: ({ taxYear, roundingMode, wages, scheduleC, reit }) => {
        const res = calculateReturn({
          taxYear,
          roundingMode,
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0, box3SsWagesCents: wages }],
          form1099Divs: [{ id: "d", payer: "P", box1aOrdinaryDividendsCents: reit, section199aDividendsCents: reit }],
          scheduleCNetProfitCents: scheduleC,
          qbiMaterialParticipation: false,
        });
        const f = res.federal;
        const p = taxParamsFor(taxYear, "mfj").federal;
        const tib = Math.max(0, f.agiCents - f.deductionCents);
        const netQbi = f.scheduleCNetProfitCents - f.deductibleHalfSeTaxCents;
        const full = netQbi > 0 ? rateFor(roundingMode, netQbi, 1n, 5n) : 0;
        const excess = tib - p.qbiThresholdCents;
        const business =
          full <= 0 || excess <= 0
            ? full
            : excess >= p.qbiPhaseInRangeCents
              ? 0
              : full - rateFor(roundingMode, full, BigInt(excess), BigInt(p.qbiPhaseInRangeCents));
        const reitComponent = rateFor(roundingMode, line(reit), 1n, 5n);
        const limit = rateFor(roundingMode, tib, 1n, 5n);
        expect(f.qbiDeductionCents).toBe(Math.max(0, Math.min(business + reitComponent, limit)));
        expect(business).toBeGreaterThanOrEqual(0);
        expect(business).toBeLessThanOrEqual(full);
        if (excess >= p.qbiPhaseInRangeCents) {
          expect(f.qbiDeductionCents).toBe(Math.min(reitComponent, limit));
        }
        function line(c: number): number {
          return lineFor(roundingMode)(c);
        }
      },
    });

    const witness = calculateReturn({
      taxYear: 2025,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 80_000_000, box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: 10_000_000,
    });
    expect(witness.federal.qbiDeductionCents).toBe(0);
  });
});
