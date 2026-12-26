import { describe, expect, it } from "vitest";
import { mapForm6251Fields } from "../../src/export/federal/f6251-fields.js";
import { type FilingStatus, type RoundingMode, type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const EXEMPTION: Record<FilingStatus, number> = { single: 88_100, mfj: 137_000, mfs: 68_500, hoh: 88_100 };
const STANDARD: Record<FilingStatus, number> = { single: 15_750, mfj: 31_500, mfs: 15_750, hoh: 23_625 };
const ZERO_RATE_TOP: Record<FilingStatus, number> = { single: 48_350, mfj: 96_700, mfs: 48_350, hoh: 64_750 };
const FIFTEEN_RATE_TOP: Record<FilingStatus, number> = { single: 533_400, mfj: 600_050, mfs: 300_000, hoh: 566_700 };

function overseasReturn(status: FilingStatus, mode: RoundingMode, wages: number, dividends: number, spread: number): TaxReturnInput {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: status,
    roundingMode: mode,
    state: "none",
    w2s: [{ id: "w1", employer: "Overseas Co", owner: "primary", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
    form1099Divs: [
      { id: "d1", payer: "Broker", box1aOrdinaryDividendsCents: dividends * 100, box1bQualifiedDividendsCents: dividends * 100 },
    ],
    isoBargainElementCents: spread * 100,
    foreignEarnedIncome: [{ qualifyingTest: "bona_fide_residence", qualifyingDays: 365, foreignEarnedWagesCents: wages * 100 }],
  });
}

describe("IRC 911(f)(2)(B) AMT capital gain excess", () => {
  it("taxes the whole $41,900 taxable excess at 15% when $120,000 of dividends sit on $130,000 of excluded wages", () => {
    const input = overseasReturn("single", "wholeDollar", 130_000, 120_000, 10_000);
    const result = calculateReturn(input);
    expect(result.federal.form6251?.amtTaxableExcessCents).toBe(41_900_00);
    expect(result.federal.form6251?.tentativeMinimumTaxCents).toBe(6_285_00);
    expect(mapForm6251Fields(input, result).divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
  });

  it("stacks the taxable excess on excluded wages at capital gain rates whenever dividends exceed it", () => {
    runProperty({
      name: "form-6251-capital-gain-excess",
      runs: 200,
      baseSeed: 0x6251_0911,
      generate: (rng) => {
        const status = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        const spread = rng.int(1, EXEMPTION[status]);
        const dividends = rng.int(EXEMPTION[status], 450_000);
        return { status, spread, dividends, wages: rng.int(1_000, 130_000), mode: rng.pick(["cents", "wholeDollar"] as const) };
      },
      check: ({ status, spread, dividends, wages, mode }) => {
        const taxableExcess = dividends + spread - EXEMPTION[status];
        const top = wages + taxableExcess;
        const zeroRate = Math.max(0, Math.min(top, ZERO_RATE_TOP[status]) - wages);
        const twentyRate = Math.max(0, top - Math.max(wages, FIFTEEN_RATE_TOP[status]));
        const fifteenRate = taxableExcess - zeroRate - twentyRate;
        const expectedCents =
          mode === "cents"
            ? fifteenRate * 15 + twentyRate * 20
            : (Math.floor((fifteenRate * 15 + 50) / 100) + Math.floor((twentyRate * 20 + 50) / 100)) * 100;
        const input = overseasReturn(status, mode, wages, dividends, spread);
        const result = calculateReturn(input);
        expect(result.federal.taxableIncomeCents).toBe((dividends - STANDARD[status]) * 100);
        expect(result.federal.form6251?.amtTaxableExcessCents).toBe(taxableExcess * 100);
        expect(result.federal.form6251?.tentativeMinimumTaxCents).toBe(expectedCents);
        expect(mapForm6251Fields(input, result).divergence?.code).not.toBe("FORM_6251_LINE_7_MISMATCH");
      },
    });
  });
});
