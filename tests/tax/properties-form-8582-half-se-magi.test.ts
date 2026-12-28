import { describe, expect, it } from "vitest";
import { FORM_8582_FIELDS, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type RoundingMode, TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { computeForm8582MagiCents, form8582AddsBackHalfSeTax } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const ROUNDING_MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function roundUnit(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  const abs = Math.abs(cents);
  return sign * Math.floor((abs + 50) / 100) * 100;
}

function halfOfNonNeg(cents: number, mode: RoundingMode): number {
  if (cents <= 0) return 0;
  if (mode === "cents") return Math.floor((cents + 1) / 2);
  return Math.floor((cents + 100) / 200) * 100;
}

function formatPdfAmount(cents: number, mode: RoundingMode): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100).toLocaleString("en-US");
  if (mode === "wholeDollar") return `${neg ? "-" : ""}${whole}`;
  const frac = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function independentAllowanceOracle(params: {
  filingStatus: "single" | "mfs";
  roundingMode: RoundingMode;
  scheduleCProfitCents: number;
  otherAdjustmentsCents: number;
  rentalLossCents: number;
}) {
  const { filingStatus, roundingMode, scheduleCProfitCents, otherAdjustmentsCents, rentalLossCents } = params;
  const profit = roundUnit(scheduleCProfitCents, roundingMode);
  const otherAdj = roundUnit(otherAdjustmentsCents, roundingMode);
  const loss = roundUnit(rentalLossCents, roundingMode);
  const magiCents = Math.max(0, profit - otherAdj);
  const maxAllowanceCents = filingStatus === "mfs" ? 1_250_000 : 2_500_000;
  const zeroAtMagiCents = filingStatus === "mfs" ? 7_500_000 : 15_000_000;
  const capCents = Math.min(maxAllowanceCents, halfOfNonNeg(Math.max(0, zeroAtMagiCents - magiCents), roundingMode));
  const allowedCents = Math.min(loss, capCents);
  return { magiCents, allowedCents, disallowedCents: loss - allowedCents };
}

describe("Form 8582 half-SE tax MAGI add-back across 2022-2026", () => {
  it("property: adds back deductible half of SE tax across 2022-2026 for Single and MFS-lived-apart in both rounding modes", () => {
    runProperty({
      name: "form-8582-half-se-magi-2022-2026",
      runs: 160,
      baseSeed: 0x8582_2026,
      generate: (rng) => {
        const taxYear: TaxYear = rng.pick(TAX_YEARS);
        const filingStatus: "single" | "mfs" = rng.pick(["single", "mfs"]);
        const roundingMode: RoundingMode = rng.pick(ROUNDING_MODES);
        const profitCents = filingStatus === "mfs" ? rng.int(4_000_000, 9_000_000) : rng.int(8_500_000, 17_000_000);
        const otherAdjustmentsCents = rng.pick([0, rng.int(50_000, 1_500_000)]);
        const rentalLossCents = rng.int(100_000, 3_500_000);
        const useActivities = rng.bool();
        return { taxYear, filingStatus, roundingMode, profitCents, otherAdjustmentsCents, rentalLossCents, useActivities };
      },
      check: (g) => {
        expect(form8582AddsBackHalfSeTax(g.taxYear)).toBe(true);
        const oracle = independentAllowanceOracle({
          filingStatus: g.filingStatus,
          roundingMode: g.roundingMode,
          scheduleCProfitCents: g.profitCents,
          otherAdjustmentsCents: g.otherAdjustmentsCents,
          rentalLossCents: g.rentalLossCents,
        });

        const draft: TaxReturnInputDraft = {
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          state: "none",
          roundingMode: g.roundingMode,
          ...(g.filingStatus === "mfs" && { mfsLivedApartAllYear: true, scheduleEMfsLivedApartAllYear: true }),
          scheduleCNetProfitCents: g.profitCents,
          adjustmentsToIncomeCents: g.otherAdjustmentsCents,
          ...(g.useActivities
            ? {
                passiveActivities: [
                  {
                    name: "Active Rental",
                    activityKind: "rental",
                    currentIncomeOrLossCents: -g.rentalLossCents,
                    priorSuspendedLossCents: 0,
                    activeRentalParticipation: true,
                    materialParticipation: false,
                    disposedInFull: false,
                    selfRentalRecharacterization: false,
                  },
                ],
              }
            : { scheduleEOrdinaryIncomeCents: -g.rentalLossCents, scheduleEActiveRentalParticipation: true }),
        };

        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
        expect(result.federal.passiveLossAllowedCents).toBe(oracle.allowedCents);
        expect(result.federal.passiveLossDisallowedCents).toBe(oracle.disallowedCents);

        if (g.useActivities) {
          expect(result.federal.form8582?.magiCents).toBe(oracle.magiCents);
          expect(result.federal.form8582?.specialAllowanceCents).toBe(oracle.allowedCents);
          const pdf = mapForm8582Fields(input, result);
          expect(pdf.divergence).toBeUndefined();
          expect(pdf.text[FORM_8582_FIELDS.line6Magi]).toBe(formatPdfAmount(oracle.magiCents, g.roundingMode));
          expect(pdf.text[FORM_8582_FIELDS.line9SpecialAllowance]).toBe(formatPdfAmount(oracle.allowedCents, g.roundingMode));
        }
      },
    });
  });

  it("enforces 2026 Single $150k and MFS-lived-apart $75k phaseout boundaries, zero floor, and section 469(g) disposition release", () => {
    for (const roundingMode of ROUNDING_MODES) {
      const single150k = calculateReturn({
        taxYear: 2026,
        filingStatus: "single",
        state: "none",
        roundingMode,
        scheduleCNetProfitCents: 15_000_000,
        scheduleEOrdinaryIncomeCents: -2_500_000,
        scheduleEActiveRentalParticipation: true,
      });
      expect(single150k.invariants).toEqual([]);
      expect(single150k.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
      expect(single150k.federal.passiveLossAllowedCents).toBe(0);
      expect(single150k.federal.passiveLossDisallowedCents).toBe(2_500_000);

      const mfsAt75k = calculateReturn({
        taxYear: 2026,
        filingStatus: "mfs",
        state: "none",
        roundingMode,
        mfsLivedApartAllYear: true,
        scheduleEMfsLivedApartAllYear: true,
        scheduleCNetProfitCents: 7_500_000,
        scheduleEOrdinaryIncomeCents: -1_250_000,
        scheduleEActiveRentalParticipation: true,
      });
      expect(mfsAt75k.invariants).toEqual([]);
      expect(mfsAt75k.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
      expect(mfsAt75k.federal.passiveLossAllowedCents).toBe(0);
      expect(mfsAt75k.federal.passiveLossDisallowedCents).toBe(1_250_000);

      const mfsAt65k = calculateReturn({
        taxYear: 2026,
        filingStatus: "mfs",
        state: "none",
        roundingMode,
        mfsLivedApartAllYear: true,
        scheduleEMfsLivedApartAllYear: true,
        scheduleCNetProfitCents: 6_500_000,
        scheduleEOrdinaryIncomeCents: -1_250_000,
        scheduleEActiveRentalParticipation: true,
      });
      expect(mfsAt65k.invariants).toEqual([]);
      expect(mfsAt65k.federal.passiveLossAllowedCents).toBe(500_000);
      expect(mfsAt65k.federal.passiveLossDisallowedCents).toBe(750_000);

      const mfsAt50k = calculateReturn({
        taxYear: 2026,
        filingStatus: "mfs",
        state: "none",
        roundingMode,
        mfsLivedApartAllYear: true,
        scheduleEMfsLivedApartAllYear: true,
        scheduleCNetProfitCents: 5_000_000,
        scheduleEOrdinaryIncomeCents: -1_250_000,
        scheduleEActiveRentalParticipation: true,
      });
      expect(mfsAt50k.invariants).toEqual([]);
      expect(mfsAt50k.federal.passiveLossAllowedCents).toBe(1_250_000);
      expect(mfsAt50k.federal.passiveLossDisallowedCents).toBe(0);

      const disposed2026 = calculateReturn({
        taxYear: 2026,
        filingStatus: "mfs",
        state: "none",
        roundingMode,
        mfsLivedApartAllYear: true,
        scheduleEMfsLivedApartAllYear: true,
        scheduleCNetProfitCents: 9_000_000,
        scheduleEOrdinaryIncomeCents: -1_500_000,
        priorYearSuspendedPassiveLossCents: 600_000,
        scheduleEActiveRentalParticipation: true,
        disposedAllPassiveActivities: true,
      });
      expect(disposed2026.invariants).toEqual([]);
      expect(disposed2026.federal.passiveLossAllowedCents).toBe(2_100_000);
      expect(disposed2026.federal.passiveLossDisallowedCents).toBe(0);
      expect(disposed2026.warnings.some((w) => w.code === "PASSIVE_DISPOSITION_SECTION_469G")).toBe(true);

      const math = makeLineMath(roundingMode);
      const floored = computeForm8582MagiCents({
        taxYear: 2026,
        incomeBeforeScheduleECents: 1_000_000,
        portfolioRoyaltiesCents: 0,
        magiScheduleECents: 0,
        adjustmentsCents: 2_000_000,
        deductibleHalfSeTaxCents: 500_000,
        input: {},
        math,
      });
      expect(floored).toBe(0);
    }
  });
});
