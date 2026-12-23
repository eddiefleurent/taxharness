import { describe, expect, it } from "vitest";
import { FORM_6251_FIELDS, form6251Triggered, mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { ALL_CELLS, baseReturn, wage } from "../helpers/properties-federal-forms-helpers.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

describe("Form 8582 prior-year suspended passive rental loss and full-disposition release", () => {
  it("enforces strict conservation, disposition release, and MAGI antitonicity across all 20 cells x both rounding modes", () => {
    runProperty({
      name: "form-8582-suspended-and-disposition-conservation",
      runs: 240,
      baseSeed: 0x8582_0003,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.cents(0, 220_000),
        rental: rng.cents(-50_000, 30_000),
        priorSuspended: rng.cents(0, 40_000),
        active: rng.bool(),
        livedApart: rng.bool(),
        disposedAll: rng.bool(),
        wageStep: rng.cents(100, 25_000),
      }),
      check: ({ cell, wages, rental, priorSuspended, active, livedApart, disposedAll, wageStep }) => {
        const math = makeLineMath(cell.roundingMode);
        const run = (w: number, disp: boolean, prior: number) =>
          calculateReturn(
            baseReturn(cell, {
              w2s: w > 0 ? [wage(w)] : [],
              scheduleEOrdinaryIncomeCents: rental,
              priorYearSuspendedPassiveLossCents: prior,
              disposedAllPassiveActivities: disp,
              scheduleEActiveRentalParticipation: active,
              scheduleEMfsLivedApartAllYear: livedApart,
            }),
          );

        const res = run(wages, disposedAll, priorSuspended);
        const f = res.federal;
        const linedRental = math.line(rental);
        const linedPrior = math.line(priorSuspended);
        const currentLoss = Math.max(0, -linedRental);

        expect(res.invariants).toEqual([]);
        expect(f.passiveLossAllowedCents).toBeGreaterThanOrEqual(0);
        expect(f.passiveLossDisallowedCents).toBeGreaterThanOrEqual(0);
        expect(f.passiveLossAllowedCents + f.passiveLossDisallowedCents).toBe(currentLoss + linedPrior);
        expect(f.scheduleEOrdinaryIncomeCents).toBe(linedRental - linedPrior + f.passiveLossDisallowedCents);

        const released = run(wages, true, priorSuspended).federal;
        expect(released.passiveLossDisallowedCents).toBe(0);
        expect(released.passiveLossAllowedCents).toBe(currentLoss + linedPrior);
        expect(released.scheduleEOrdinaryIncomeCents).toBe(linedRental - linedPrior);

        const held = run(wages, false, priorSuspended).federal;
        const higherMagi = run(wages + wageStep, false, priorSuspended).federal;
        expect(higherMagi.passiveLossAllowedCents).toBeLessThanOrEqual(held.passiveLossAllowedCents);
        expect(higherMagi.passiveLossDisallowedCents).toBeGreaterThanOrEqual(held.passiveLossDisallowedCents);

        const legacy = calculateReturn(
          baseReturn(cell, {
            w2s: wages > 0 ? [wage(wages)] : [],
            scheduleEOrdinaryIncomeCents: rental,
            scheduleEActiveRentalParticipation: active,
            scheduleEMfsLivedApartAllYear: livedApart,
          }),
        );
        expect(run(wages, false, 0).federal).toEqual(legacy.federal);
      },
    });
  });

  it("blocks $25k special allowance on non-active suspended losses, warns on 469(g) disposition, and applies 2025 vs 2026 half-SE MAGI", () => {
    const nonActive = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(6_000_000)],
          scheduleEOrdinaryIncomeCents: 500_000,
          priorYearNonActivePassiveLossCents: 1_200_000,
          scheduleEActiveRentalParticipation: true,
        },
      ),
    );
    expect(nonActive.federal.passiveLossAllowedCents).toBe(500_000);
    expect(nonActive.federal.passiveLossDisallowedCents).toBe(700_000);
    expect(nonActive.federal.scheduleEOrdinaryIncomeCents).toBe(0);

    const priorNotActive = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        {
          w2s: [wage(6_000_000)],
          scheduleEOrdinaryIncomeCents: 500_000,
          priorYearSuspendedPassiveLossCents: 1_200_000,
          priorYearActiveRentalParticipation: false,
          scheduleEActiveRentalParticipation: true,
        },
      ),
    );
    expect(priorNotActive.federal.passiveLossAllowedCents).toBe(500_000);
    expect(priorNotActive.federal.passiveLossDisallowedCents).toBe(700_000);

    const disposed = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        { w2s: [wage(20_000_000)], scheduleEOrdinaryIncomeCents: -1_000_000, disposedAllPassiveActivities: true },
      ),
    );
    expect(disposed.invariants).toEqual([]);
    expect(disposed.warnings.some((w) => w.code === "PASSIVE_DISPOSITION_SECTION_469G")).toBe(true);

    const se2025 = calculateReturn(
      baseReturn(
        { taxYear: 2025, filingStatus: "single", roundingMode: "cents" },
        { scheduleCNetProfitCents: 14_000_000, scheduleEOrdinaryIncomeCents: -2_000_000, scheduleEActiveRentalParticipation: true },
      ),
    ).federal;
    const se2026 = calculateReturn(
      baseReturn(
        { taxYear: 2026, filingStatus: "single", roundingMode: "cents" },
        { scheduleCNetProfitCents: 14_000_000, scheduleEOrdinaryIncomeCents: -2_000_000, scheduleEActiveRentalParticipation: true },
      ),
    ).federal;
    expect(se2025.passiveLossAllowedCents).toBe(500_000);
    expect(se2026.passiveLossAllowedCents).toBe(Math.round((15_000_000 - (14_000_000 - se2026.deductibleHalfSeTaxCents)) / 2));
    expect(se2026.passiveLossAllowedCents).toBeGreaterThan(se2025.passiveLossAllowedCents);
  });
});
describe("Form 6251 AMT private-activity-bond preference", () => {
  it("flows 1099-INT Box 9 into AMTI without altering regular tax, preserves monotonicity, and adds advisory review across all 20 cells x both modes", () => {
    runProperty({
      name: "form-6251-private-activity-bond-preference",
      runs: 240,
      baseSeed: 0x6251_0004,
      generate: (rng: SeededRng) => ({
        cell: ALL_CELLS[rng.int(0, ALL_CELLS.length - 1)]!,
        wages: rng.cents(30_000, 320_000),
        taxExempt: rng.cents(0, 150_000),
        pabBox9: rng.cents(100, 250_000),
        deltaPab: rng.cents(100, 80_000),
      }),
      check: ({ cell, wages, taxExempt, pabBox9, deltaPab }) => {
        const math = makeLineMath(cell.roundingMode);
        const makeInput = (box9?: number) =>
          baseReturn(cell, {
            w2s: [wage(wages)],
            form1099Ints: [
              {
                id: "int-muni",
                payer: "Muni Bond Fund",
                box1InterestCents: 0,
                box8TaxExemptInterestCents: taxExempt,
                ...(box9 !== undefined ? { box9PrivateActivityBondInterestCents: box9 } : {}),
              },
            ],
          });

        const plainInput = makeInput(undefined);
        const plain = calculateReturn(plainInput);
        const withPabInput = makeInput(pabBox9);
        const withPab = calculateReturn(withPabInput);
        const morePab = calculateReturn(makeInput(pabBox9 + deltaPab));

        expect(withPab.invariants).toEqual([]);
        expect(withPab.federal.taxableInterestCents).toBe(plain.federal.taxableInterestCents);
        expect(withPab.federal.agiCents).toBe(plain.federal.agiCents);
        expect(withPab.federal.taxableIncomeCents).toBe(plain.federal.taxableIncomeCents);
        expect(withPab.federal.incomeTaxCents).toBe(plain.federal.incomeTaxCents);

        const f6251 = withPab.federal.form6251;
        expect(f6251 === undefined).toBe(false);
        if (!f6251) return;
        expect(f6251.privateActivityBondInterestCents).toBe(math.line(pabBox9));
        expect(withPab.federal.amtCents).toBeGreaterThanOrEqual(plain.federal.amtCents);
        expect(morePab.federal.form6251!.amtiCents).toBeGreaterThanOrEqual(f6251.amtiCents);
        expect(morePab.federal.amtCents).toBeGreaterThanOrEqual(withPab.federal.amtCents);

        const topLevel = calculateReturn(
          baseReturn(cell, {
            w2s: [wage(wages)],
            privateActivityBondInterestCents: pabBox9,
            form1099Ints: [{ id: "int-muni", payer: "Muni Bond Fund", box1InterestCents: 0, box8TaxExemptInterestCents: taxExempt }],
          }),
        );
        expect(topLevel.federal).toEqual(withPab.federal);

        const fencesWith = scopeFences(withPabInput, withPab);
        const fencesPlain = scopeFences(plainInput, plain);
        expect(fencesWith.reasons.some((r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(true);
        expect(fencesPlain.reasons.some((r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(false);
        expect(fencesWith.manualSteps.some((s) => s.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(false);
        expect(filingReadiness(withPabInput, withPab).reasons.some((r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW")).toBe(true);
        expect(
          filingReadiness({ ...withPabInput, privateActivityBondAmtConfirmed: true }, withPab).reasons.some(
            (r) => r.code === "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW",
          ),
        ).toBe(false);
        expect(calculateReturn(makeInput(0)).federal).toEqual(plain.federal);
      },
    });
  });

  it("triggers positive AMT when 1099-INT Box 9 private activity bond interest pushes AMTI well above exemption", () => {
    for (const cell of ALL_CELLS) {
      const res = calculateReturn(
        baseReturn(cell, {
          w2s: [wage(8_000_000)],
          form1099Ints: [
            {
              id: "int-pab",
              payer: "PAB Trust",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: 30_000_000,
              box9PrivateActivityBondInterestCents: 30_000_000,
            },
          ],
        }),
      );
      expect(res.invariants).toEqual([]);
      expect(res.federal.amtCents).toBeGreaterThan(0);
      expect(res.federal.form6251!.privateActivityBondInterestCents).toBe(30_000_000);
      expect(res.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);
    }
  });

  it("maps PAB-only AMT returns onto Form 6251 Line 2g and Line 4 without divergence", () => {
    const draft = baseReturn(
      { taxYear: 2025, filingStatus: "single", roundingMode: "wholeDollar" },
      {
        w2s: [wage(9_000_000)],
        form1099Ints: [
          {
            id: "int-pab-pdf",
            payer: "PAB Trust",
            box1InterestCents: 0,
            box8TaxExemptInterestCents: 20_000_000,
            box9PrivateActivityBondInterestCents: 20_000_000,
          },
        ],
      },
    );
    const parsed = TaxReturnInputSchema.parse(draft);
    const res = calculateReturn(parsed);
    expect(form6251Triggered(parsed, res)).toBe(true);
    const mapped = mapForm6251Fields(parsed, res);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[FORM_6251_FIELDS.line2gPrivateActivityBondInterest]).toBe("200,000");
    expect(mapped.text[FORM_6251_FIELDS.line4Amti]).toBe("290,000");
  });
});
