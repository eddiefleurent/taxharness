import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { FILING_STATUSES, type FilingStatus, type StateCode, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES, NO_INCOME_TAX_STATES, uncalculatedStateResult } from "../../src/tax/states/index.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const arkansasFormula = [
  [2022, 94_000, 443_880, 49_000, 2_270],
  [2023, 100_000, 454_630, 47_000, 2_340],
  [2024, 100_000, 381_260, 39_000, 2_410],
  [2025, 100_000, 380_900, 39_000, 2_470],
  [2026, 100_000, 362_010, 37_000, 2_470],
] as const;

function wages(state: StateCode, taxYear: TaxYear, filingStatus: FilingStatus, amount: number) {
  return {
    state,
    taxYear,
    filingStatus,
    w2s: [
      {
        id: "w",
        owner: "primary" as const,
        employer: "Audit",
        state,
        box1WagesCents: amount,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 12_349,
      },
    ],
  };
}

describe("state audit regressions", () => {
  it("assigns North Carolina estimated payments only to North Carolina", () => {
    for (const state of [...CALCULATED_STATES, ...NO_INCOME_TAX_STATES]) {
      runProperty({
        name: `NC estimated payment isolation ${state}`,
        runs: 12,
        baseSeed: 0x5a_1001,
        generate: (rng) => ({
          amount: rng.cents(0, 50_000_000),
          payment: rng.cents(1, 5_000_000),
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
        }),
        check: ({ amount, payment, taxYear, filingStatus, roundingMode }) => {
          const input = { ...wages(state, taxYear, filingStatus, amount), roundingMode };
          const before = calculateReturn(input);
          const after = calculateReturn({ ...input, ncEstimatedPaymentsCents: payment });
          if (state === "NC") {
            const paymentCents = roundingMode === "wholeDollar" ? 100 * Math.round(payment / 100) : payment;
            expect(after.state.estimatedPaymentsCents).toBe(paymentCents);
            expect(after.state.refundCents - after.state.amountOwedCents - (before.state.refundCents - before.state.amountOwedCents)).toBe(
              paymentCents,
            );
          } else {
            expect(after.state).toEqual(before.state);
          }
        },
      });
    }
  });

  it("reports state tax, withholding, cash balance, and transfer lines in whole dollars", () => {
    for (const state of CALCULATED_STATES) {
      runProperty({
        name: `whole-dollar state amounts ${state}`,
        runs: 16,
        baseSeed: 0x5a_1002,
        generate: (rng) => ({
          income: rng.cents(1, 100_000_000),
          treasury: rng.cents(0, 900_000),
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
        }),
        check: ({ income, treasury, taxYear, filingStatus }) => {
          const input = wages(state, taxYear, filingStatus, income);
          const { state: result } = calculateReturn({
            ...input,
            roundingMode: "wholeDollar",
            form1099Ints: [{ id: "i", payer: "Audit", box1InterestCents: 91, box3UsTreasuryInterestCents: treasury }],
          });
          expect(
            [
              result.totalTaxCents,
              result.taxableIncomeCents,
              result.withholdingCents,
              result.refundCents,
              result.amountOwedCents,
              ...result.lines.map((line) => line.amountCents),
            ].every((value) => Number.isSafeInteger(value) && value % 100 === 0),
          ).toBe(true);
          expect(result.refundCents - result.amountOwedCents).toBe(
            result.withholdingCents + (result.refundableCreditsCents ?? 0) - result.totalTaxCents,
          );
        },
      });
    }
  });

  it("calculates whole-dollar taxable income from the displayed income and deductions", () => {
    const taxableLines = {
      AL: "6",
      AR: "5",
      HI: "TI",
      KS: "5",
      LA: "4",
      MN: "9",
      MO: "6",
      MS: "5",
      MT: "TI",
      ND: "TI",
      NE: "6",
      NM: "17",
      OH: "5",
      OK: "5",
      OR: "19",
      SC: "3",
      WI: "11",
      WV: "7",
    } as const;
    for (const state of Object.keys(taxableLines) as (keyof typeof taxableLines)[]) {
      runProperty({
        name: `whole-dollar taxable income reconciles ${state}`,
        runs: 80,
        baseSeed: 0x5a_1006,
        generate: (rng) => ({
          income: rng.pick([5_000_000, rng.cents(0, 250_000)]),
          treasury: rng.pick([50, 150, rng.cents(0, 10_000)]),
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
        }),
        check: ({ income, treasury, taxYear, filingStatus }) => {
          const { state: result } = calculateReturn({
            ...wages(state, taxYear, filingStatus, income),
            roundingMode: "wholeDollar",
            form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: treasury }],
          });
          const taxableIndex = result.lines.findIndex(({ line }) => line === taxableLines[state]);
          expect(taxableIndex).toBeGreaterThan(0);
          const preTaxable = result.lines.slice(0, taxableIndex);
          if (state === "OH") {
            const agiIndex = preTaxable.findIndex(({ line }) => line === "3");
            expect(agiIndex).toBeGreaterThan(0);
            const [fedAgi, ...preAgiDeductions] = preTaxable.slice(0, agiIndex).map(({ amountCents }) => amountCents);
            const expectedAgi = Math.max(
              0,
              preAgiDeductions.reduce((remaining, amount) => remaining - amount, fedAgi!),
            );
            expect(preTaxable[agiIndex]!.amountCents).toBe(expectedAgi);
            const postAgiDeductions = preTaxable.slice(agiIndex + 1).map(({ amountCents }) => amountCents);
            const taxable = Math.max(
              0,
              postAgiDeductions.reduce((remaining, amount) => remaining - amount, expectedAgi),
            );
            expect(result.lines[taxableIndex]!.amountCents).toBe(taxable);
            expect(result.taxableIncomeCents).toBe(taxable);
            return;
          }
          const scAdditions = state === "SC" ? preTaxable.filter(({ line }) => ["a", "e", "r"].includes(line)) : [];
          const [first, ...deductions] = preTaxable.filter((row) => !scAdditions.includes(row)).map(({ amountCents }) => amountCents);
          const base = scAdditions.reduce((sum, { amountCents }) => sum + amountCents, first!);
          const taxable = Math.max(
            0,
            deductions.reduce((remaining, amount) => remaining - amount, base),
          );
          expect(result.lines[taxableIndex]!.amountCents).toBe(taxable);
          expect(result.taxableIncomeCents).toBe(taxable);
        },
      });
    }
  });

  it("adds the displayed Minnesota income tax and investment surtax", () => {
    runProperty({
      name: "Minnesota whole-dollar tax lines reconcile",
      runs: 75,
      baseSeed: 0x5a_1007,
      generate: (rng) => ({ income: rng.cents(30_000, 300_000), gain: rng.cents(1_000_051, 1_100_000) }),
      check: ({ income, gain }) => {
        const { state } = calculateReturn({
          ...wages("MN", 2025, "single", income),
          roundingMode: "wholeDollar",
          k1LongTermCapitalGainCents: gain,
        });
        const [incomeTax, surtax] = ["10", "8"].map((line) => state.lines.find((row) => row.line === line)!.amountCents);
        expect(state.totalTaxCents).toBe(incomeTax! + surtax!);
      },
    });
  });

  it("rounds the New York IT-201 worksheet 7 phase-in to four decimal places", () => {
    const tax = (incomeDollars: number) =>
      calculateReturn({ ...wages("NY", 2025, "single", incomeDollars * 100), roundingMode: "wholeDollar" }).state.totalTaxCents;
    expect(tax(107_693)).toBe(541_500);
    runProperty({
      name: "IT-201 worksheet 7 whole-dollar phase-in",
      runs: 100,
      baseSeed: 0x5a_1008,
      generate: (rng) => rng.int(107_651, 157_650),
      check: (income) => {
        const flatTaxCents = (income - 8_000) * 6;
        const bracketTax = Math.floor((flatTaxCents - 56_800 + 50) / 100);
        const flatTax = Math.floor((flatTaxCents + 50) / 100);
        const phase = Math.floor((income - 107_650 + 2.5) / 5);
        const supplement = Math.floor(((flatTax - bracketTax) * phase + 5_000) / 10_000);
        expect(tax(income)).toBe((bracketTax + supplement) * 100);
      },
    });
  });

  it.each([
    ...arkansasFormula.slice(0, -1).map(([taxYear, threshold]) => ({ state: "AR" as const, taxYear, thresholds: [threshold] })),
    { state: "AR" as const, taxYear: 2026 as const, thresholds: [100_000, 94_700] },
    ...([2022, 2023, 2024, 2025] as const).map((taxYear) => ({ state: "SC" as const, taxYear, thresholds: [100_000] })),
    { state: "MO" as const, taxYear: 2022 as const, thresholds: [1_121, 2_242, 3_363, 4_484, 5_605, 6_726, 7_847, 8_968] },
    ...[1_207, 1_273, 1_313, 1_348].map((step, index) => ({
      state: "MO" as const,
      taxYear: TAX_YEARS[index + 1]!,
      thresholds: Array.from({ length: 7 }, (_, band) => step * (band + 1)),
    })),
  ])("keeps historical estimate seams monotone when switching to the next published formula: $state $taxYear", (group) => {
    const { state, taxYear, thresholds } = group;
    for (const threshold of thresholds) {
      runProperty({
        name: `${state} ${taxYear} tax-chart seam ${threshold}`,
        runs: 15,
        baseSeed: 0x5a_1003,
        generate: (rng) => ({
          filingStatus: rng.pick(FILING_STATUSES),
          below: rng.pick([1, rng.cents(1, 500)]),
          above: rng.pick([1, rng.cents(1, 500)]),
        }),
        check: ({ filingStatus, below, above }) => {
          const deduction =
            state === "AR"
              ? arkansasFormula.find(([year]) => year === taxYear)![4] * 100 * (filingStatus === "mfj" ? 2 : 1)
              : calculateReturn(wages(state, taxYear, filingStatus, 0)).federal.deductionCents;
          const boundary = deduction + threshold * 100;
          const taxAt = (amount: number) => calculateReturn(wages(state, taxYear, filingStatus, amount)).state.totalTaxCents;
          const boundaryTax = taxAt(boundary);
          expect(boundaryTax).toBeGreaterThanOrEqual(taxAt(boundary - below));
          expect(taxAt(boundary + above)).toBeGreaterThanOrEqual(boundaryTax);
        },
      });
    }
  });

  it("uses the published Arkansas rate and base above each regular tax table", () => {
    for (const [year, edge, baseCents, rate, deduction] of arkansasFormula) {
      runProperty({
        name: `Arkansas high-income formula ${year}`,
        runs: 50,
        baseSeed: 0x5a_1005,
        generate: (rng) => ({ status: rng.pick(FILING_STATUSES), excess: rng.pick([0, 1, rng.cents(1, 30_000_000)]) }),
        check: ({ status, excess }) => {
          const filers = status === "mfj" ? 2 : 1;
          const creditFilers = status === "mfj" || status === "hoh" ? 2 : 1;
          const result = calculateReturn(wages("AR", year, status, (edge + deduction * filers) * 100 + excess));
          const marginal = (BigInt(excess) * BigInt(rate) + 500_000n) / 1_000_000n;
          expect(result.state.totalTaxCents).toBe(baseCents - 2_900 * creditFilers + Number(marginal));
        },
      });
    }
  });

  it("property: legacy ncEstimatedPaymentsCents emits unused-payment warnings on non-NC and uncalculated returns", () => {
    runProperty({
      name: "legacy NC estimated payment warnings",
      runs: 80,
      baseSeed: 0x5a_1009,
      generate: (rng) => ({
        state: rng.pick([...CALCULATED_STATES, ...NO_INCOME_TAX_STATES]),
        payment: rng.cents(1, 5_000),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
      }),
      check: ({ state, payment, taxYear, filingStatus }) => {
        const result = calculateReturn({ ...wages(state, taxYear, filingStatus, 50_000_00), ncEstimatedPaymentsCents: payment });
        const warned = result.warnings.some(
          (warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED" && warning.message.includes("NC"),
        );
        expect(warned).toBe(state !== "NC");
        const parsed = TaxReturnInputSchema.parse({ taxYear, filingStatus, state: "NC", ncEstimatedPaymentsCents: payment });
        const uncalculated = uncalculatedStateResult(parsed, {} as Parameters<typeof uncalculatedStateResult>[1], makeLineMath("cents"));
        expect(
          uncalculated.warnings.some(
            (warning) => warning.code === "STATE_ESTIMATED_PAYMENTS_NOT_APPLIED" && warning.message.includes("NC"),
          ),
        ).toBe(true);
      },
    });
  });

  it("rejects NC payment sums outside the safe integer range", () => {
    runProperty({
      name: "NC payment sum overflow",
      runs: 100,
      baseSeed: 0x5a_1004,
      generate: (rng) => ({
        left: rng.cents(1, 10_000),
        right: rng.cents(1, 10_000),
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
      }),
      check: ({ left, right, taxYear, filingStatus }) => {
        const input = wages("NC", taxYear, filingStatus, 0);
        input.w2s[0]!.box17StateWithheldCents = Number.MAX_SAFE_INTEGER - left;
        const ncResult = calculateReturn({ ...input, ncEstimatedPaymentsCents: left });
        expect(ncResult.state.withholdingCents + ncResult.state.estimatedPaymentsCents).toBe(Number.MAX_SAFE_INTEGER);
        expect(() => calculateReturn({ ...input, ncEstimatedPaymentsCents: left + right })).toThrow(RangeError);
      },
    });
  });
});
