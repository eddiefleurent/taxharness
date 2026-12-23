import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TAX_YEARS } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ALL_CELLS, baseReturn, wage } from "../helpers/properties-federal-forms-helpers.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

describe("Form 8995-A multi-trade QBI proportional loss netting and active minimum", () => {
  it("enforces Treas. Reg. 1.199A-1(d)(2)(iii) netting, permutation invariance, bounds, and single-trade parity", () => {
    runProperty({
      name: "form-8995a-multi-trade-laws",
      runs: 200,
      baseSeed: 0x8995_2003,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.cents(0, 450_000),
        priorLoss: rng.bool(0.5) ? rng.cents(0, 60_000) : 0,
        trades: Array.from({ length: rng.int(2, 4) }, (_, idx) => ({
          id: `t-${idx}`,
          qbiCents: rng.cents(-40_000, 120_000),
          w2WagesCents: rng.cents(0, 80_000),
          ubiaCents: rng.cents(0, 150_000),
          isSstb: rng.bool(0.35),
          materialParticipation: rng.bool(0.6),
        })),
      }),
      check: ({ cell, wages, priorLoss, trades }) => {
        const res = calculateReturn(
          baseReturn(cell, { w2s: wages > 0 ? [wage(wages)] : [], priorQbiLossCarryforwardCents: priorLoss, qbiTrades: trades }),
        );
        const f = res.federal;
        expect(res.invariants).toEqual([]);
        expect(f.qbiDeductionCents).toBeGreaterThanOrEqual(0);
        expect(f.qbiLossCarryforwardOutCents).toBeGreaterThanOrEqual(0);
        const rows = f.qbiTrades!;
        const totalPos = rows.reduce((acc, t) => acc + Math.max(0, t.scaledQbiCents), 0);
        const totalLoss =
          rows.reduce((acc, t) => acc + Math.max(0, -t.scaledQbiCents), 0) + makeLineMath(cell.roundingMode).line(priorLoss);

        if (totalPos <= totalLoss) {
          expect(f.qbiLossCarryforwardOutCents).toBe(totalLoss - totalPos);
          expect(f.qbiDeductionCents).toBe(0);
          for (const t of rows) expect([t.netQbiCents, t.componentCents]).toEqual([0, 0]);
        } else {
          expect(f.qbiLossCarryforwardOutCents).toBe(0);
          expect(rows.reduce((acc, t) => acc + t.allocatedLossCents, 0)).toBe(totalLoss);
          expect(rows.reduce((acc, t) => acc + t.netQbiCents, 0)).toBe(totalPos - totalLoss);
          for (const t of rows) {
            expect(t.netQbiCents).toBeGreaterThanOrEqual(0);
            if (t.scaledQbiCents <= 0) expect(t.componentCents).toBe(0);
          }
        }

        const reversed = calculateReturn(
          baseReturn(cell, {
            w2s: wages > 0 ? [wage(wages)] : [],
            priorQbiLossCarryforwardCents: priorLoss,
            qbiTrades: [...trades].reverse(),
          }),
        ).federal;
        const unit = cell.roundingMode === "wholeDollar" ? 100 : 1;
        expect(Math.abs(reversed.qbiDeductionCents - f.qbiDeductionCents)).toBeLessThanOrEqual(trades.length * unit);
        expect(reversed.qbiLossCarryforwardOutCents).toBe(f.qbiLossCarryforwardOutCents);
      },
    });
  });

  it("matches legacy single-trade path identically and enforces proportional netting without transferring loss-trade wages", () => {
    for (const cell of ALL_CELLS) {
      const legacy = calculateReturn(
        baseReturn(cell, {
          w2s: [wage(22_000_000)],
          scheduleCNetProfitCents: 10_000_000,
          priorQbiLossCarryforwardCents: 1_500_000,
          qbiW2WagesCents: 3_000_000,
          qbiUbiaCents: 4_000_000,
          qbiIsSstb: false,
          qbiMaterialParticipation: true,
        }),
      ).federal;
      const multi = calculateReturn(
        baseReturn(cell, {
          w2s: [wage(22_000_000)],
          scheduleCNetProfitCents: 10_000_000,
          priorQbiLossCarryforwardCents: 1_500_000,
          qbiTrades: [
            {
              qbiCents: legacy.scheduleCNetProfitCents - legacy.deductibleHalfSeTaxCents,
              w2WagesCents: 3_000_000,
              ubiaCents: 4_000_000,
              isSstb: false,
              materialParticipation: true,
            },
          ],
        }),
      ).federal;
      expect(multi.qbiDeductionCents).toBe(legacy.qbiDeductionCents);
      expect(multi.qbiLossCarryforwardOutCents).toBe(legacy.qbiLossCarryforwardOutCents);
    }

    const netted = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(35_000_000)],
          qbiTrades: [
            { id: "pos-1", qbiCents: 10_000_000, w2WagesCents: 2_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
            { id: "pos-2", qbiCents: 30_000_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
            { id: "loss-3", qbiCents: -8_000_000, w2WagesCents: 10_000_000, ubiaCents: 0, isSstb: false, materialParticipation: true },
          ],
        },
      ),
    ).federal;
    expect(netted.qbiTrades!.map((t) => [t.allocatedLossCents, t.netQbiCents, t.componentCents])).toEqual([
      [2_000_000, 8_000_000, 1_000_000],
      [6_000_000, 24_000_000, 0],
      [0, 0, 0],
    ]);
    expect(netted.qbiDeductionCents).toBe(1_000_000);

    const min2026 = calculateReturn(
      baseReturn(
        { taxYear: 2026, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(3_000_000)],
          qbiTrades: [
            { qbiCents: 60_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
            { qbiCents: 50_000, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: true },
          ],
        },
      ),
    ).federal;
    expect(min2026.qbiDeductionCents).toBe(40_000);

    const defaultPassive2026 = calculateReturn(
      baseReturn(
        { taxYear: 2026, filingStatus: "single", roundingMode: "cents" },
        { w2s: [wage(3_000_000)], qbiTrades: [{ qbiCents: 60_000 }, { qbiCents: 50_000 }] },
      ),
    ).federal;
    expect(defaultPassive2026.qbiTrades!.every((t) => t.materialParticipation === false)).toBe(true);
    expect(defaultPassive2026.qbiDeductionCents).toBe(22_000);

    for (const loss of [1, 2]) {
      const exact3 = calculateReturn(
        baseReturn(
          { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
          { w2s: [wage(5_000_000)], qbiTrades: [{ qbiCents: 10_000 }, { qbiCents: 10_000 }, { qbiCents: 10_000 }, { qbiCents: -loss }] },
        ),
      ).federal.qbiTrades!;
      expect(exact3.reduce((acc, t) => acc + t.allocatedLossCents, 0)).toBe(loss);
      expect(exact3.reduce((acc, t) => acc + t.netQbiCents, 0)).toBe(30_000 - loss);
    }
  });
});
describe("Form 8582 activity-level netting, per-activity 469(g) disposition, and RE professional", () => {
  it("enforces strict conservation, per-activity 469(g) release, RE professional non-passive rule, and MAGI antitonicity", () => {
    runProperty({
      name: "form-8582-activity-level-laws",
      runs: 200,
      baseSeed: 0x8582_2004,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.cents(20_000, 220_000),
        rePro: rng.bool(0.3),
        livedApart: rng.bool(),
        activities: Array.from({ length: rng.int(2, 4) }, (_, idx) => ({
          id: `act-${idx}`,
          currentIncomeOrLossCents: rng.cents(-30_000, 20_000),
          priorSuspendedLossCents: rng.bool(0.6) ? rng.cents(0, 15_000) : 0,
          activeRentalParticipation: rng.bool(0.55),
          materialParticipation: rng.bool(0.4),
          disposedInFull: rng.bool(0.25),
        })),
      }),
      check: ({ cell, wages, rePro, livedApart, activities }) => {
        const math = makeLineMath(cell.roundingMode);
        const res = calculateReturn(
          baseReturn(cell, {
            w2s: [wage(wages)],
            passiveActivities: activities,
            realEstateProfessional: rePro,
            scheduleEMfsLivedApartAllYear: livedApart,
          }),
        );
        const f = res.federal;
        const f8582 = f.form8582!;
        expect(res.invariants).toEqual([]);
        const totalCur = activities.reduce((acc, a) => acc + math.line(a.currentIncomeOrLossCents), 0);
        const totalPrior = activities.reduce((acc, a) => acc + math.line(a.priorSuspendedLossCents), 0);
        const totalLoss = activities.reduce(
          (acc, a) => acc + Math.max(0, -math.line(a.currentIncomeOrLossCents)) + math.line(a.priorSuspendedLossCents),
          0,
        );

        expect(f.passiveLossAllowedCents + f.passiveLossDisallowedCents).toBe(totalLoss);
        expect(f.scheduleEOrdinaryIncomeCents).toBe(totalCur - totalPrior + f.passiveLossDisallowedCents);
        for (let i = 0; i < activities.length; i++) {
          const out = f8582.activities[i]!;
          const raw = activities[i]!;
          expect(out.allowedLossCents + out.disallowedCarryforwardOutCents).toBe(
            Math.max(0, -out.currentIncomeOrLossCents) + out.priorSuspendedLossCents,
          );
          if (raw.disposedInFull) expect(out.disallowedCarryforwardOutCents).toBe(0);
          if (rePro && raw.materialParticipation && out.priorSuspendedLossCents === 0) {
            expect([out.treatedAsNonPassive, out.disallowedCarryforwardOutCents]).toEqual([true, 0]);
          }
        }

        const higherMagi = calculateReturn(
          baseReturn(cell, {
            w2s: [wage(wages + 4_000_000)],
            passiveActivities: activities,
            realEstateProfessional: rePro,
            scheduleEMfsLivedApartAllYear: livedApart,
          }),
        ).federal;
        expect(higherMagi.passiveLossAllowedCents).toBeLessThanOrEqual(f.passiveLossAllowedCents);
        expect(higherMagi.passiveLossDisallowedCents).toBeGreaterThanOrEqual(f.passiveLossDisallowedCents);
      },
    });
  });

  it("unlocks only disposed activity under 469(g), allocates $25k proportionally across active rentals, and respects RE professional", () => {
    const partialDisp = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(20_000_000)],
          passiveActivities: [
            {
              id: "sold",
              currentIncomeOrLossCents: -1_000_000,
              priorSuspendedLossCents: 500_000,
              activeRentalParticipation: false,
              disposedInFull: true,
            },
            {
              id: "held",
              currentIncomeOrLossCents: -800_000,
              priorSuspendedLossCents: 400_000,
              activeRentalParticipation: false,
              disposedInFull: false,
            },
          ],
        },
      ),
    );
    expect(partialDisp.warnings.some((w) => w.code === "PASSIVE_DISPOSITION_SECTION_469G")).toBe(true);
    expect(partialDisp.federal.form8582!.activities.map((a) => [a.allowedLossCents, a.disallowedCarryforwardOutCents])).toEqual([
      [1_500_000, 0],
      [0, 1_200_000],
    ]);

    const prop = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(8_000_000)],
          passiveActivities: [
            {
              id: "r1",
              currentIncomeOrLossCents: -2_000_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: true,
              disposedInFull: false,
            },
            {
              id: "r2",
              currentIncomeOrLossCents: -3_000_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: true,
              disposedInFull: false,
            },
            {
              id: "lp",
              currentIncomeOrLossCents: -1_000_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: false,
              disposedInFull: false,
            },
          ],
        },
      ),
    ).federal.form8582!;
    expect(prop.specialAllowanceCents).toBe(2_500_000);
    expect(prop.activities.map((a) => [a.allowedLossCents, a.disallowedCarryforwardOutCents])).toEqual([
      [1_000_000, 1_000_000],
      [1_500_000, 1_500_000],
      [0, 1_000_000],
    ]);

    const rePro = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(25_000_000)],
          realEstateProfessional: true,
          passiveActivities: [
            {
              id: "mat",
              currentIncomeOrLossCents: -4_000_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: true,
              materialParticipation: true,
              disposedInFull: false,
            },
            {
              id: "act-only",
              currentIncomeOrLossCents: -1_500_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: true,
              disposedInFull: false,
            },
            {
              id: "lp",
              currentIncomeOrLossCents: -1_000_000,
              priorSuspendedLossCents: 0,
              activeRentalParticipation: false,
              materialParticipation: false,
              disposedInFull: false,
            },
          ],
        },
      ),
    ).federal.form8582!;
    expect(rePro.activities.map((a) => [a.treatedAsNonPassive, a.disallowedCarryforwardOutCents])).toEqual([
      [true, 0],
      [false, 1_500_000],
      [false, 1_000_000],
    ]);
  });
});
describe("Schedule A mortgage debt limit and charitable carryover", () => {
  it("enforces mortgage proration, grandfathered limits, and pre-2026 vs 2026+ charitable carryover conservation across all 20 cells", () => {
    runProperty({
      name: "schedule-a-mortgage-and-charitable-carryover",
      runs: 200,
      baseSeed: 0x5c4a_2005,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.cents(10_000, 400_000),
        mortgageInterest: rng.cents(0, 80_000),
        avgBalance: rng.cents(200_000, 1_600_000),
        grandfathered: rng.bool(),
        cash: rng.cents(0, 260_000),
        nonCash: rng.cents(0, 160_000),
      }),
      check: ({ cell, wages, mortgageInterest, avgBalance, grandfathered, cash, nonCash }) => {
        const math = makeLineMath(cell.roundingMode);
        const params = taxParamsFor(cell.taxYear, cell.filingStatus);
        const expectedLimit = grandfathered ? params.federal.mortgageGrandfatheredDebtLimitCents : params.federal.mortgageDebtLimitCents;

        const runFull = (bal: number | undefined, gf: boolean) =>
          calculateReturn(
            baseReturn(cell, {
              w2s: [wage(wages)],
              scheduleA: {
                mortgageInterestCents: mortgageInterest,
                ...(bal !== undefined ? { mortgageAverageBalanceCents: bal } : {}),
                mortgagePreDec2017Grandfathered: gf,
                charitableCashCents: cash,
                charitableNonCashCents: nonCash,
              },
            }),
          );
        const run = (bal: number | undefined, gf: boolean) => runFull(bal, gf).federal.scheduleA!;

        const resFull = runFull(avgBalance, grandfathered);
        const sa = resFull.federal.scheduleA!;
        expect(resFull.warnings.some((w) => w.code === "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW")).toBe(
          grandfathered && math.line(avgBalance) > params.federal.mortgageDebtLimitCents,
        );
        expect(sa.mortgageDebtLimitCents).toBe(expectedLimit);
        expect(sa.mortgageInterestCents + sa.mortgageInterestDisallowedCents).toBe(math.line(mortgageInterest));
        if (math.line(avgBalance) <= expectedLimit) expect(sa.mortgageInterestDisallowedCents).toBe(0);
        expect(run(avgBalance + 20_000_000, grandfathered).mortgageInterestCents).toBeLessThanOrEqual(sa.mortgageInterestCents);
        expect(run(avgBalance, true).mortgageInterestCents).toBeGreaterThanOrEqual(run(avgBalance, false).mortgageInterestCents);

        expect(sa.charitableCashCarryoverOutCents).toBeGreaterThanOrEqual(0);
        expect(sa.charitableNonCashCarryoverOutCents).toBeGreaterThanOrEqual(0);
        const agiPos = Math.max(0, math.line(wages));
        const cashL = math.line(cash);
        const nonCashL = math.line(nonCash);
        const floor = math.applyRate(agiPos, params.federal.charitableAgiFloorRate ?? 0);
        const nonCashAfterFloor = Math.max(0, nonCashL - floor);
        const floorAfterNonCash = Math.max(0, floor - nonCashL);
        const cashAfterFloor = Math.max(0, cashL - floorAfterNonCash);
        const cashDedExpected = Math.min(cashAfterFloor, math.applyRationalRate(agiPos, 3n, 5n));
        const nonCashDedExpected = Math.min(
          nonCashAfterFloor,
          math.applyRationalRate(agiPos, 3n, 10n),
          Math.max(0, math.applyRationalRate(agiPos, 1n, 2n) - cashDedExpected),
        );
        const cashHasCeilingExcess = cashAfterFloor > cashDedExpected;
        const nonCashHasCeilingExcess = nonCashAfterFloor > nonCashDedExpected;
        if (cell.taxYear <= 2025 || cashHasCeilingExcess) {
          expect(sa.charitableCashDeductibleCents + sa.charitableCashCarryoverOutCents).toBe(cashL);
        } else {
          expect(sa.charitableCashCarryoverOutCents).toBe(0);
        }
        if (cell.taxYear <= 2025 || nonCashHasCeilingExcess) {
          expect(sa.charitableNonCashDeductibleCents + sa.charitableNonCashCarryoverOutCents).toBe(nonCashL);
        } else {
          expect(sa.charitableNonCashCarryoverOutCents).toBe(0);
        }
        if (cell.taxYear >= 2026 && !cashHasCeilingExcess && !nonCashHasCeilingExcess) {
          const lostToFloor = cashL - sa.charitableCashDeductibleCents + (nonCashL - sa.charitableNonCashDeductibleCents);
          expect(lostToFloor).toBeGreaterThanOrEqual(0);
          expect(lostToFloor).toBeLessThanOrEqual(floor);
        }
      },
    });
  });

  it("verifies MFS/MFJ mortgage limits, mixed-debt warning, and 2026 section 170(d)(1)(C) floor carryover", () => {
    for (const year of TAX_YEARS) {
      expect([
        taxParamsFor(year, "mfj").federal.mortgageDebtLimitCents,
        taxParamsFor(year, "mfj").federal.mortgageGrandfatheredDebtLimitCents,
        taxParamsFor(year, "mfs").federal.mortgageDebtLimitCents,
        taxParamsFor(year, "mfs").federal.mortgageGrandfatheredDebtLimitCents,
      ]).toEqual([75_000_000, 100_000_000, 37_500_000, 50_000_000]);
    }

    const mfsMort = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "mfs", roundingMode: "cents" },
        { w2s: [wage(20_000_000)], scheduleA: { mortgageInterestCents: 6_000_000, mortgageAverageBalanceCents: 75_000_000 } },
      ),
    ).federal.scheduleA!;
    expect([mfsMort.mortgageInterestCents, mfsMort.mortgageInterestDisallowedCents]).toEqual([3_000_000, 3_000_000]);

    const mixedWarn = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(20_000_000)],
          scheduleA: { mortgageInterestCents: 4_000_000, mortgageAverageBalanceCents: 90_000_000, mortgagePreDec2017Grandfathered: true },
        },
      ),
    );
    expect(mixedWarn.warnings.some((w) => w.code === "MORTGAGE_MIXED_GRANDFATHERED_DEBT_REVIEW")).toBe(true);

    const charityBelow2026 = calculateReturn(
      baseReturn(
        { taxYear: 2026, filingStatus: "single", roundingMode: "cents" },
        { w2s: [wage(20_000_000)], scheduleA: { charitableCashCents: 500_000, charitableNonCashCents: 0 } },
      ),
    ).federal.scheduleA!;
    expect([charityBelow2026.charitableCashDeductibleCents, charityBelow2026.charitableCashCarryoverOutCents]).toEqual([400_000, 0]);

    const charityAbove2026 = calculateReturn(
      baseReturn(
        { taxYear: 2026, filingStatus: "single", roundingMode: "cents" },
        { w2s: [wage(10_000_000)], scheduleA: { charitableCashCents: 7_000_000, charitableNonCashCents: 0 } },
      ),
    ).federal.scheduleA!;
    expect([charityAbove2026.charitableCashDeductibleCents, charityAbove2026.charitableCashCarryoverOutCents]).toEqual([
      6_000_000, 1_000_000,
    ]);
  });
});
