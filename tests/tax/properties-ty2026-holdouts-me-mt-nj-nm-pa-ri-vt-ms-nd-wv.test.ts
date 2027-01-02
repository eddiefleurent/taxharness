import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateReceipt } from "../../src/tax/state-receipt.js";
import fixtures from "../fixtures/holdout/states/ty2026-me-mt-nj-nm-pa-ri-vt-ms-nd-wv.json";
import { runProperty } from "../helpers/property-harness.js";

const statuses = ["single", "mfj", "hoh", "mfs"] as const;
type Status = (typeof statuses)[number];

function wageReturn(state: "ME" | "MT", filingStatus: Status, wages: number): TaxReturnInputDraft {
  return {
    taxYear: 2026,
    state,
    filingStatus,
    roundingMode: "wholeDollar",
    w2s: [{ id: "w1", owner: "primary", employer: "Example Employer", box1WagesCents: wages * 100, box2FedWithheldCents: 0 }],
  };
}

function roundTax(numerator: bigint): number {
  return Number((numerator + 5_000n) / 10_000n) * 100;
}

function maineSingleTax(taxable: number): number {
  const income = BigInt(taxable);
  if (income < 27_400n) return roundTax(income * 580n);
  if (income < 64_850n) return roundTax(15_890_000n + (income - 27_400n) * 675n);
  const surcharge = income > 1_000_000n ? (income - 1_000_000n) * 200n : 0n;
  return roundTax(41_170_000n + (income - 64_850n) * 715n + surcharge);
}

const montana = {
  single: { deduction: 16_100, cutoff: 47_500, subtraction: 451 },
  mfj: { deduction: 32_200, cutoff: 95_000, subtraction: 903 },
  hoh: { deduction: 24_150, cutoff: 71_250, subtraction: 677 },
  mfs: { deduction: 16_100, cutoff: 47_500, subtraction: 451 },
};

describe("TY2026 published state holdouts", () => {
  it.each(["ME", "MT", "NJ", "PA", "RI", "ND", "WV"])("%s has four cited cases covering Single, MFJ and HoH", (state) => {
    const cases = fixtures.filter((fixture) => fixture.input.state === state);
    expect(cases).toHaveLength(4);
    expect(cases.map((fixture) => fixture.input.filingStatus)).toEqual(expect.arrayContaining(["single", "mfj", "hoh"]));
    for (const { sourceCitation, taxYear } of cases) {
      expect(taxYear).toBe(2026);
      expect(sourceCitation).toMatch(/https:\/\/[\w.-]+\.gov\/\S+\.pdf/i);
    }
  });

  it("uses Maine Revenue Services' printed bracket bases and single surcharge", () => {
    runProperty({
      name: "TY2026 Maine Form 1040ES-ME line 9",
      runs: 90,
      baseSeed: 0x2601040,
      generate: (rng) => ({ kind: rng.pick(["first", "second", "surcharge"] as const), delta: rng.int(-120, 120) }),
      check: ({ kind, delta }) => {
        const edge = kind === "first" ? 27_400 : kind === "second" ? 64_850 : 1_000_000;
        const taxable = edge + delta;
        const input = wageReturn("ME", "single", taxable + (kind === "surcharge" ? 0 : 21_000));
        const { state, invariants } = calculateReturn(input);
        expect(invariants).toEqual([]);
        expect(state.taxableIncomeCents).toBe(taxable * 100);
        expect(state.totalTaxCents).toBe(maineSingleTax(taxable));
        expect(stateReceipt(state, input).citation).toContain("worksheet lines 6a and 9");
      },
    });
  });

  it("caps Maine nonmedical itemized deductions at $37,100 in both rounding modes", () => {
    runProperty({
      name: "TY2026 Maine Form 1040ES-ME line 6a",
      runs: 60,
      baseSeed: 0x2605125,
      generate: (rng) => ({
        wages: rng.int(90_000, 102_250),
        charity: rng.int(38_000, 49_000),
        roundingMode: rng.pick(["wholeDollar", "cents"] as const),
      }),
      check: ({ wages, charity, roundingMode }) => {
        const input = { ...wageReturn("ME", "single", wages), roundingMode, scheduleA: { charitableCashCents: charity * 100 } };
        const { state, invariants } = calculateReturn(input);
        const taxable = Number(BigInt(wages) - 37_100n - 5_300n);
        expect(invariants).toEqual([]);
        expect(state.taxableIncomeCents).toBe(taxable * 100);
        expect(state.deductionUsed).toBe("itemized");
      },
    });
  });

  it("uses Montana Form 2's published ordinary-income subtractors for every filing status", () => {
    runProperty({
      name: "TY2026 Montana Form 2 line 9",
      runs: 100,
      baseSeed: 0x261530,
      generate: (rng) => ({ status: rng.pick(statuses), delta: rng.int(-200, 50_000) }),
      check: ({ status, delta }) => {
        const { deduction, cutoff, subtraction } = montana[status];
        const taxable = cutoff + delta;
        const income = BigInt(taxable);
        const tax = income < BigInt(cutoff) ? roundTax(income * 470n) : roundTax(income * 565n - BigInt(subtraction) * 10_000n);
        const input = wageReturn("MT", status, taxable + deduction);
        const { state, invariants } = calculateReturn(input);
        expect(invariants).toEqual([]);
        expect(state.taxableIncomeCents).toBe(taxable * 100);
        expect(state.totalTaxCents).toBe(tax);
        expect(stateReceipt(state, input).citation).toContain("page 15 ordinary income tax rate schedules");
      },
    });
  });
});
