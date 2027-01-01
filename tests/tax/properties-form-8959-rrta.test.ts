import { describe, expect, it } from "vitest";
import { FORM_8959_FIELDS, form8959Triggered, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS, mapForm89592026Fields } from "../../src/export/federal/f8959-fields-2026.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const YEARS = [2025, 2026] as const;
const STATUSES = ["single", "mfj", "hoh", "mfs"] as const;
const MODES = ["cents", "wholeDollar"] as const;

const STATUTORY_THRESHOLD_CENTS: Record<(typeof STATUSES)[number], number> = {
  single: 20_000_000,
  hoh: 20_000_000,
  mfj: 25_000_000,
  mfs: 12_500_000,
};

function roundHalfUp(numerator: bigint, denominator: bigint): number {
  return Number((2n * numerator + denominator) / (2n * denominator));
}

function roundLine(cents: number, mode: (typeof MODES)[number]): number {
  if (mode === "cents") return cents;
  return roundHalfUp(BigInt(cents), 100n) * 100;
}

function applyBps(cents: number, bps: bigint, mode: (typeof MODES)[number]): number {
  if (mode === "cents") return roundHalfUp(BigInt(cents) * bps, 10_000n);
  return roundHalfUp(BigInt(cents) * bps, 1_000_000n) * 100;
}

function formatLineAmount(cents: number, mode: (typeof MODES)[number]): string {
  if (mode === "wholeDollar") {
    return Math.round(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 0 });
  }
  return (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function mapForm8959ForYear(
  year: (typeof YEARS)[number],
  input: ReturnType<typeof TaxReturnInputSchema.parse>,
  result: ReturnType<typeof calculateReturn>,
) {
  return year === 2026 ? mapForm89592026Fields(input, result) : mapForm8959Fields(input, result);
}

function fieldsForYear(year: (typeof YEARS)[number]) {
  return year === 2026 ? FORM_8959_2026_FIELDS : FORM_8959_FIELDS;
}

describe("Form 8959 Line 23 RRTA Additional Medicare Tax withholding and Box 6 guard", () => {
  it("credits $450 Line 23 withholding on a $250,000 RRTA-only W-2 for TY2025 and TY2026", () => {
    for (const year of YEARS) {
      for (const mode of MODES) {
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          roundingMode: mode,
          state: "none",
          w2s: [
            {
              id: "rail-1",
              owner: "primary",
              employer: "Union Pacific",
              box1WagesCents: 25_000_000,
              box2FedWithheldCents: 5_000_000,
              rrtaCompensationCents: 25_000_000,
              rrtaAdditionalMedicareWithheldCents: 45_000,
            },
          ],
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(result.warnings.map((w) => w.code)).not.toContain("W2_BOX_CONSISTENCY_REVIEW");
        expect(result.federal.additionalMedicareTaxCents).toBe(45_000);
        expect(result.federal.additionalMedicareWithheldCents).toBe(45_000);
        expect(form8959Triggered(input, result)).toBe(true);

        const mapped = mapForm8959ForYear(year, input, result);
        const F = fieldsForYear(year);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[F.line19MedicareWithheld]).toBeUndefined();
        expect(mapped.text[F.line22AdditionalWithholding]).toBeUndefined();
        expect(mapped.text[F.line23RrtaAdditionalWithholding]).toBe(formatLineAmount(45_000, mode));
        expect(mapped.text[F.line24TotalWithholding]).toBe(formatLineAmount(45_000, mode));
      }
    }
  });

  it("blocks phantom Box 6 credit on RRTA-only W-2s and reports W2_BOX_CONSISTENCY_REVIEW", () => {
    runProperty({
      name: "RRTA-only W-2 with erroneous Box 6 withholding emits review warning and zero phantom credit",
      runs: 50,
      baseSeed: 895901,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        rrtaCompCents: rng.int(5_000_000, 40_000_000),
        erroneousBox6Cents: rng.int(10_000, 600_000),
        rrtaLine23Cents: rng.bool() ? rng.int(1_000, 200_000) : 0,
      }),
      check: ({ year, status, mode, rrtaCompCents, erroneousBox6Cents, rrtaLine23Cents }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: status,
          roundingMode: mode,
          state: "none",
          w2s: [
            {
              id: "rail-err",
              owner: "primary",
              employer: "BNSF Railway",
              box1WagesCents: rrtaCompCents,
              box2FedWithheldCents: 0,
              box6MedicareWithheldCents: erroneousBox6Cents,
              rrtaCompensationCents: rrtaCompCents,
              ...(rrtaLine23Cents > 0 ? { rrtaAdditionalMedicareWithheldCents: rrtaLine23Cents } : {}),
            },
          ],
        });
        const result = calculateReturn(input);
        const expectedWithheld = roundLine(rrtaLine23Cents, mode);
        expect(result.invariants).toEqual([]);
        expect(result.federal.additionalMedicareWithheldCents).toBe(expectedWithheld);

        const reviewWarnings = result.warnings.filter((w) => w.code === "W2_BOX_CONSISTENCY_REVIEW");
        expect(reviewWarnings.length).toBeGreaterThan(0);
        expect(reviewWarnings.some((w) => w.message.includes("RRTA-only W-2 has Box 6 Medicare tax"))).toBe(true);

        const mapped = mapForm8959ForYear(year, input, result);
        const F = fieldsForYear(year);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[F.line19MedicareWithheld]).toBeUndefined();
        expect(mapped.text[F.line22AdditionalWithholding]).toBeUndefined();
        if (expectedWithheld > 0) {
          expect(mapped.text[F.line23RrtaAdditionalWithholding]).toBe(formatLineAmount(expectedWithheld, mode));
          expect(mapped.text[F.line24TotalWithholding]).toBe(formatLineAmount(expectedWithheld, mode));
        } else {
          expect(mapped.text[F.line23RrtaAdditionalWithholding]).toBeUndefined();
          expect(mapped.text[F.line24TotalWithholding]).toBeUndefined();
        }
      },
    });
  });

  it("reconciles dual FICA and RRTA withholding on separate W-2s and on the same W-2", () => {
    runProperty({
      name: "Dual FICA + RRTA W-2s sum Line 22 and Line 23 into Line 24",
      runs: 60,
      baseSeed: 895902,
      generate: (rng) => ({
        year: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        sameW2: rng.bool(),
        ficaWagesCents: rng.int(5_000_000, 35_000_000),
        extraFicaWithheldCents: rng.int(0, 150_000),
        rrtaCompCents: rng.int(5_000_000, 35_000_000),
        rrtaLine23Cents: rng.int(1_000, 150_000),
        rrtaErroneousBox6Cents: rng.bool() ? rng.int(10_000, 400_000) : 0,
      }),
      check: ({
        year,
        status,
        mode,
        sameW2,
        ficaWagesCents,
        extraFicaWithheldCents,
        rrtaCompCents,
        rrtaLine23Cents,
        rrtaErroneousBox6Cents,
      }) => {
        const regularMedicareCents = applyBps(ficaWagesCents, 145n, "cents");
        const ficaBox6Cents = regularMedicareCents + extraFicaWithheldCents;
        const w2s = sameW2
          ? [
              {
                id: "dual-1",
                owner: "primary" as const,
                employer: "Dual Rail Logistics",
                box1WagesCents: ficaWagesCents + rrtaCompCents,
                box2FedWithheldCents: 0,
                box5MedicareWagesCents: ficaWagesCents,
                box6MedicareWithheldCents: ficaBox6Cents,
                rrtaCompensationCents: rrtaCompCents,
                rrtaAdditionalMedicareWithheldCents: rrtaLine23Cents,
              },
            ]
          : [
              {
                id: "fica-1",
                owner: "primary" as const,
                employer: "Acme Corp",
                box1WagesCents: ficaWagesCents,
                box2FedWithheldCents: 0,
                box5MedicareWagesCents: ficaWagesCents,
                box6MedicareWithheldCents: ficaBox6Cents,
              },
              {
                id: "rail-1",
                owner: "primary" as const,
                employer: "CSX Transportation",
                box1WagesCents: rrtaCompCents,
                box2FedWithheldCents: 0,
                box6MedicareWithheldCents: rrtaErroneousBox6Cents,
                rrtaCompensationCents: rrtaCompCents,
                rrtaAdditionalMedicareWithheldCents: rrtaLine23Cents,
              },
            ];
        const input = TaxReturnInputSchema.parse({ taxYear: year, filingStatus: status, roundingMode: mode, state: "none", w2s });
        const result = calculateReturn(input);

        const roundedWages = roundLine(ficaWagesCents, mode);
        const roundedRrta = roundLine(rrtaCompCents, mode);
        const roundedFicaBox6 = roundLine(ficaBox6Cents, mode);
        const expectedLine21 = applyBps(roundedWages, 145n, mode);
        const expectedLine22 = Math.max(0, roundedFicaBox6 - expectedLine21);
        const expectedLine23 = roundLine(rrtaLine23Cents, mode);
        const expectedLine24 = expectedLine22 + expectedLine23;

        const threshold = STATUTORY_THRESHOLD_CENTS[status];
        const expectedWageTax = applyBps(Math.max(0, roundedWages - threshold), 90n, mode);
        const expectedRrtaTax = applyBps(Math.max(0, roundedRrta - threshold), 90n, mode);

        expect(result.invariants).toEqual([]);
        expect(result.federal.additionalMedicareTaxCents).toBe(expectedWageTax + expectedRrtaTax);
        expect(result.federal.additionalMedicareWithheldCents).toBe(expectedLine24);
        expect(form8959Triggered(input, result)).toBe(true);

        const mapped = mapForm8959ForYear(year, input, result);
        const F = fieldsForYear(year);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[F.line19MedicareWithheld]).toBe(formatLineAmount(roundedFicaBox6, mode));
        expect(mapped.text[F.line20MedicareWages]).toBe(formatLineAmount(roundedWages, mode));
        expect(mapped.text[F.line21RegularWithholding]).toBe(formatLineAmount(expectedLine21, mode));
        expect(mapped.text[F.line22AdditionalWithholding]).toBe(formatLineAmount(expectedLine22, mode));
        expect(mapped.text[F.line23RrtaAdditionalWithholding]).toBe(formatLineAmount(expectedLine23, mode));
        expect(mapped.text[F.line24TotalWithholding]).toBe(formatLineAmount(expectedLine24, mode));
      },
    });
  });

  it("triggers Form 8959 when only Line 23 RRTA withholding is present with zero Box 6 and below-threshold compensation", () => {
    for (const year of YEARS) {
      const input = TaxReturnInputSchema.parse({
        taxYear: year,
        filingStatus: "single",
        roundingMode: "cents",
        state: "none",
        w2s: [
          {
            id: "rail-only-l23",
            owner: "primary",
            employer: "Amtrak",
            box1WagesCents: 18_000_000,
            box2FedWithheldCents: 2_500_000,
            box6MedicareWithheldCents: 0,
            rrtaCompensationCents: 18_000_000,
            rrtaAdditionalMedicareWithheldCents: 12_500,
          },
        ],
      });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.additionalMedicareTaxCents).toBe(0);
      expect(result.federal.additionalMedicareWithheldCents).toBe(12_500);
      expect(form8959Triggered(input, result)).toBe(true);

      const mapped = mapForm8959ForYear(year, input, result);
      const F = fieldsForYear(year);
      expect(mapped.divergence).toBeUndefined();
      expect(mapped.text[F.line19MedicareWithheld]).toBeUndefined();
      expect(mapped.text[F.line23RrtaAdditionalWithholding]).toBe("125.00");
      expect(mapped.text[F.line24TotalWithholding]).toBe("125.00");
    }
  });
});
