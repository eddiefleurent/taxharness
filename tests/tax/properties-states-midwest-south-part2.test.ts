import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateLine, wageReturn } from "../helpers/properties-states-midwest-south-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("State deductions, exemptions, and indexed limits", () => {
  it("MS-13: Nebraska uses state deductions, exemption credits and the 2026 4.55% bands", () => {
    const deductions = {
      2022: [7_350, 14_700, 10_750, 7_350],
      2023: [7_900, 15_800, 11_600, 7_900],
      2024: [8_350, 16_700, 12_250, 8_350],
      2025: [8_600, 17_200, 12_600, 8_600],
      2026: [8_850, 17_700, 12_950, 8_850],
    } as const;
    const credits = { 2022: 146, 2023: 157, 2024: 166, 2025: 171, 2026: 176 };
    for (const year of TAX_YEARS) {
      runProperty({
        name: `MS-13 Nebraska ${year}`,
        runs: 80,
        baseSeed: 0x5a_0013,
        generate: (rng) => ({ status: rng.pick(FILING_STATUSES), taxable: rng.int(0, d(110_000)) }),
        check: ({ status, taxable }) => {
          const deduction = d(deductions[year][FILING_STATUSES.indexOf(status)]!);
          const result = calculateReturn(wageReturn("NE", year, status, taxable + deduction));
          expect(stateLine(result, "3")).toBe(deduction);
          expect(result.state.taxableIncomeCents).toBe(taxable);
          const bracketTax = stateLine(result, "7");
          const credit = stateLine(result, "8");
          if (year === 2025 || year === 2026) {
            expect(bracketTax).toBeGreaterThanOrEqual(Math.floor(taxable * 0.0246));
            expect(bracketTax).toBeLessThanOrEqual(Math.ceil(taxable * (year === 2026 ? 0.0455 : 0.052)));
          }
          expect(credit).toBeGreaterThanOrEqual(0);
          expect(credit).toBeLessThanOrEqual(bracketTax);
          expect(credit).toBeLessThanOrEqual(d(credits[year]) * (status === "mfj" ? 2 : 1));
          expect(result.state.totalTaxCents).toBe(Math.min(bracketTax - credit, result.federal.incomeTaxCents));
        },
      });
    }
    const ne2025 = calculateReturn(wageReturn("NE", 2025, "single", d(100_000))).state.totalTaxCents;
    const ne2026 = calculateReturn(wageReturn("NE", 2026, "single", d(100_000))).state.totalTaxCents;
    expect(ne2026).toBeLessThan(ne2025);
  });

  it("MS-14: Kansas keeps the same deductions and HOH exemption from 2024 onward", () => {
    runProperty({
      name: "MS-14 Kansas frozen deductions",
      runs: 120,
      baseSeed: 0x5a_0014,
      generate: (rng) => ({ status: rng.pick(FILING_STATUSES), wages: rng.int(0, d(300_000)) }),
      check: ({ status, wages }) => {
        const index = FILING_STATUSES.indexOf(status);
        for (const year of [2024, 2025, 2026] as const) {
          const result = calculateReturn(wageReturn("KS", year, status, wages));
          const deduction = d([3_605, 8_240, 6_180, 4_120][index]!);
          const exemption = d([9_160, 18_320, 11_480, 9_160][index]!);
          expect(stateLine(result, "3")).toBe(deduction);
          expect(stateLine(result, "4")).toBe(exemption);
          expect(result.state.taxableIncomeCents).toBe(Math.max(0, wages - deduction - exemption));
        }
      },
    });
  });

  it("MS-15: Oklahoma applies the HB 2764 schedules to all four filing statuses", () => {
    runProperty({
      name: "MS-15 Oklahoma 2026",
      runs: 160,
      baseSeed: 0x5a_0015,
      generate: (rng) => ({ status: rng.pick(FILING_STATUSES), taxable: rng.int(0, d(20_000)) }),
      check: ({ status, taxable }) => {
        const index = FILING_STATUSES.indexOf(status);
        const offsets = [7_350, 14_700, 10_350, 7_350];
        const agi = taxable + d(offsets[index]!);
        const result = calculateReturn(wageReturn("OK", 2026, status, agi));
        const zeroCap = status === "mfj" || status === "hoh" ? d(7_500) : d(3_750);
        expect(result.state.taxableIncomeCents).toBe(taxable);
        if (taxable <= zeroCap) {
          expect(result.state.totalTaxCents).toBe(0);
        } else {
          if (taxable >= zeroCap + d(2_000)) expect(result.state.totalTaxCents).toBeGreaterThan(0);
          expect(result.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil((taxable - zeroCap) * 0.045));
        }
      },
    });
    expect(calculateReturn(wageReturn("OK", 2026, "single", d(27_350))).state.totalTaxCents).toBe(68_525);
  });

  it("MS-16: Alabama phases out the standard deduction in discrete steps for each status", () => {
    const schedules = [
      [3_000, 2_500, 26_000, 500, 25],
      [8_500, 5_000, 26_000, 500, 175],
      [5_200, 2_500, 26_000, 500, 135],
      [4_250, 2_500, 13_000, 250, 88],
    ] as const;
    const alDed = (year: TaxYear, status: FilingStatus, income: number) =>
      stateLine(
        calculateReturn({
          ...wageReturn("AL", year, status, 0),
          w2s: [],
          form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: income, box3UsTreasuryInterestCents: 0 }],
        }),
        "3",
      );
    for (const status of FILING_STATUSES) {
      const [maximum, minimum, start, interval, reduction] = schedules[FILING_STATUSES.indexOf(status)]!;
      expect(alDed(2025, status, d(start - 1))).toBe(d(maximum));
      expect(alDed(2025, status, d(start))).toBe(d(maximum - reduction));
      expect(alDed(2025, status, d(start + interval * 25))).toBe(d(minimum));
      runProperty({
        name: `MS-16 Alabama ${status}`,
        runs: 60,
        baseSeed: 0x5a_0016,
        generate: (rng) => ({
          year: rng.pick(TAX_YEARS),
          step: rng.int(0, 20),
          off1: rng.int(0, d(interval) - 1),
          off2: rng.int(0, d(interval) - 1),
        }),
        check: ({ year, step, off1, off2 }) => {
          const base = d(start + step * interval);
          const d1 = alDed(year, status, base + off1);
          const d2 = alDed(year, status, base + off2);
          const next = alDed(year, status, base + d(interval));
          expect(d1).toBe(d2);
          expect(d1).toBeGreaterThanOrEqual(d(minimum));
          expect(d1).toBeLessThanOrEqual(d(maximum));
          expect(next).toBeLessThanOrEqual(d1);
          expect(d1 - next).toBeLessThanOrEqual(d(reduction));
        },
      });
    }
  });

  it("MS-17: Arkansas has one indexed regular schedule and the published high-income tax formulas", () => {
    expect(stateLine(calculateReturn(wageReturn("AR", 2024, "single", d(102_410))), "6")).toBe(381_260);
    expect(stateLine(calculateReturn(wageReturn("AR", 2025, "single", d(102_470))), "6")).toBe(380_900);
    expect(stateLine(calculateReturn(wageReturn("AR", 2026, "single", d(103_040))), "6")).toBe(363_500);
    const deductions = { 2022: 2_270, 2023: 2_340, 2024: 2_410, 2025: 2_470, 2026: 2_540 };
    const topRates = { 2022: 0.049, 2023: 0.047, 2024: 0.039, 2025: 0.039, 2026: 0.037 };
    for (const year of TAX_YEARS) {
      runProperty({
        name: `MS-17 Arkansas ${year}`,
        runs: 60,
        baseSeed: 0x5a_0017,
        generate: (rng) => ({
          status: rng.pick(FILING_STATUSES),
          taxable: rng.pick([rng.int(0, d(80_000)), rng.int(d(94_701), d(99_999)), rng.int(d(100_001), d(250_000))]),
          delta: rng.int(d(100), d(20_000)),
        }),
        check: ({ status, taxable, delta }) => {
          const deduction = d(deductions[year]) * (status === "mfj" ? 2 : 1);
          const base = calculateReturn(wageReturn("AR", year, status, taxable + deduction));
          const higher = calculateReturn(wageReturn("AR", year, status, taxable + delta + deduction));
          expect(base.state.taxableIncomeCents).toBe(taxable);
          expect(stateLine(base, "6")).toBeGreaterThanOrEqual(0);
          expect(stateLine(base, "6")).toBeLessThanOrEqual(Math.ceil(taxable * topRates[year]));
          expect(stateLine(higher, "6")).toBeGreaterThanOrEqual(stateLine(base, "6"));
          if (taxable >= d(year === 2026 ? 100_501 : 100_001)) {
            const marginal = stateLine(higher, "6") - stateLine(base, "6");
            expect(marginal).toBeGreaterThanOrEqual(Math.floor(delta * topRates[year]) - 1);
            expect(marginal).toBeLessThanOrEqual(Math.ceil(delta * topRates[year]) + 1);
          }
        },
      });
    }
  });

  it("MS-18: South Carolina uses indexed historical schedules and the 2026 income-adjusted deduction", () => {
    expect(stateLine(calculateReturn(wageReturn("SC", 2026, "single", d(40_000))), "SCIAD")).toBe(d(15_000));
    expect(stateLine(calculateReturn(wageReturn("SC", 2026, "mfj", d(80_000))), "SCIAD")).toBe(d(30_000));
    expect(stateLine(calculateReturn(wageReturn("SC", 2026, "single", d(120_000))), "SCIAD")).toBe(0);
    for (const [year, expectedTax] of [
      [2022, 584_200],
      [2024, 554_100],
      [2025, 540_300],
    ] as const) {
      const ded = calculateReturn(wageReturn("SC", year, "single", 0)).federal.deductionCents;
      expect(calculateReturn(wageReturn("SC", year, "single", d(100_000) + ded)).state.totalTaxCents).toBe(expectedTax);
    }
    const historical = [
      [2022, 0.065],
      [2023, 0.064],
      [2024, 0.062],
      [2025, 0.06],
    ] as const;
    runProperty({
      name: "MS-18 South Carolina",
      runs: 80,
      baseSeed: 0x5a_0018,
      generate: (rng) => ({ status: rng.pick(FILING_STATUSES), taxable: rng.int(0, d(140_000)), delta: rng.int(d(1_000), d(30_000)) }),
      check: ({ status, taxable, delta }) => {
        for (const [year, rate] of historical) {
          const deduction = calculateReturn(wageReturn("SC", year, status, 0)).federal.deductionCents;
          const result = calculateReturn(wageReturn("SC", year, status, taxable + deduction));
          expect(result.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(result.state.taxableIncomeCents * rate));
          if (taxable >= d(4_000)) expect(result.state.totalTaxCents).toBeGreaterThan(0);
        }
        const maxSciad = d([15_000, 30_000, 22_500, 15_000][FILING_STATUSES.indexOf(status)]!);
        const low = calculateReturn(wageReturn("SC", 2026, status, taxable));
        const high = calculateReturn(wageReturn("SC", 2026, status, taxable + delta));
        const sciadLow = stateLine(low, "SCIAD");
        const sciadHigh = stateLine(high, "SCIAD");
        expect(sciadLow).toBeGreaterThanOrEqual(0);
        expect(sciadLow).toBeLessThanOrEqual(maxSciad);
        expect(sciadLow % d(10)).toBe(0);
        expect(sciadHigh).toBeLessThanOrEqual(sciadLow);
        const netTaxable = Math.max(0, taxable - sciadLow);
        const tableRoundingCents = netTaxable < d(100_000) ? d(4) : 0;
        expect(low.state.totalTaxCents).toBeGreaterThanOrEqual(Math.floor(netTaxable * 0.0199) - tableRoundingCents);
        expect(low.state.totalTaxCents).toBeLessThanOrEqual(Math.ceil(netTaxable * 0.0521) + tableRoundingCents);
      },
    });
  });
});
