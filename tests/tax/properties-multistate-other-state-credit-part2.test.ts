import { describe, expect, it } from "vitest";
import { FILING_STATUSES, TAX_YEARS } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/index.js";
import { OSTC_RULES } from "../../src/tax/states/ostc-rules.js";
import { otherStateCreditWarnings } from "../../src/tax/states/other-state-credit-warnings.js";
import {
  oracleGeorgiaWorksheetTax,
  oracleProportionalTax,
  RECIPROCAL_TEST_PAIRS,
  REVERSE_CREDIT_TEST_PAIRS,
  roundLineCents,
  STANDARD_PAIRS,
} from "../helpers/properties-multistate-other-state-credit-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

const IN_STATUTORY_FLAT_RATES: Readonly<Record<(typeof TAX_YEARS)[number], bigint>> = {
  2022: 32_300n,
  2023: 31_500n,
  2024: 30_500n,
  2025: 30_000n,
  2026: 29_500n,
};

function oracleFlatRateTax(incomeCents: number, rateMillionths: bigint, mode: "cents" | "wholeDollar"): number {
  if (incomeCents <= 0) return 0;
  const num = BigInt(incomeCents) * rateMillionths;
  const den = 1_000_000n;
  if (mode === "wholeDollar") return Number(((num + (den * 100n) / 2n) / (den * 100n)) * 100n);
  return Number((num + den / 2n) / den);
}

describe("other-state tax credit (OSTC) explicit inputs, reciprocity, and reverse-credit rules", () => {
  it("warns about reverse credits and reciprocity even when no credit is calculated", () => {
    runProperty({
      name: "special state-pair warnings retain multi-state provenance",
      runs: 40,
      baseSeed: 0x534352,
      generate: (rng) => ({
        pair: rng.pick([
          ["CA", "AZ", "STATE_REVERSE_CREDIT_REVIEW"],
          ["OR", "CA", "STATE_REVERSE_CREDIT_REVIEW"],
          ["PA", "NJ", "STATE_RECIPROCITY_REVIEW"],
          ["VA", "MD", "STATE_RECIPROCITY_REVIEW"],
        ] as const),
        wages: rng.int(0, 20_000_000),
      }),
      check: ({ pair: [resident, work, code], wages }) => {
        const result = calculateReturn({
          taxYear: 2026,
          filingStatus: "single",
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: work, box1WagesCents: wages, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", apportionmentRatio: 0.5 },
          ],
        });
        expect(result.warningSources?.multiState.map((warning) => warning.code)).toContain(code);
        expect(result.invariants).toEqual([]);
        for (const row of result.stateReturns ?? []) {
          expect(row.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
          expect(row.otherStateTaxCreditCents).toBeLessThanOrEqual(row.apportionedTaxBeforeCreditsCents);
        }
      },
    });
  });

  it("recognizes special state pairs in both residency directions", () => {
    const cases = [
      ["IA", "IL", "STATE_RECIPROCITY_REVIEW", true],
      ["MI", "WI", "STATE_RECIPROCITY_REVIEW", true],
      ["MN", "WI", "STATE_RECIPROCITY_REVIEW", false],
      ["AZ", "CA", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["AZ", "IN", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["AZ", "OR", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["AZ", "VA", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["CA", "IN", "STATE_REVERSE_CREDIT_REVIEW", false],
      ["CA", "OR", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["CA", "VA", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["IN", "OR", "STATE_REVERSE_CREDIT_REVIEW", true],
      ["OR", "VA", "STATE_REVERSE_CREDIT_REVIEW", true],
    ] as const;
    for (const [a, b, code, expected] of cases) {
      for (const [resident, work] of [
        [a, b],
        [b, a],
      ] as const) {
        const warnings = otherStateCreditWarnings([
          { state: resident, residency: "full_year" },
          { state: work, residency: "nonresident" },
        ]);
        expect(
          warnings.some((warning) => warning.code === code),
          `${resident}/${work}`,
        ).toBe(expected);
      }
    }
  });

  it("applies exact-cent explicit doubleTaxedIncomeCents and actualOtherStateTaxPaidCents vectors", () => {
    runProperty({
      name: "explicit OSTC exact-cent formula and bounds",
      runs: 100,
      baseSeed: 0x057c_0001,
      generate: (rng) => {
        const [resident, work] = rng.pick(STANDARD_PAIRS);
        const wagesCents = rng.cents(50_000, 350_000);
        return {
          resident,
          work,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents,
          doubleTaxedIncomeCents: rng.int(0, wagesCents + 2_000_000),
          actualOtherStateTaxPaidCents: rng.int(0, 2_500_000),
        };
      },
      check: ({
        resident,
        work,
        taxYear,
        filingStatus,
        roundingMode,
        wagesCents,
        doubleTaxedIncomeCents,
        actualOtherStateTaxPaidCents,
      }) => {
        const result = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: resident, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", apportionmentRatio: 0.5, doubleTaxedIncomeCents, actualOtherStateTaxPaidCents },
          ],
        });
        const resRow = result.stateReturns!.find((r) => r.code === resident)!;
        const nrRow = result.stateReturns!.find((r) => r.code === work)!;
        const eligible = resRow.ostcEligibleTaxCents ?? resRow.apportionedTaxBeforeCreditsCents;
        const agi = result.federal.agiCents;
        const taxable = resRow.taxableIncomeCents;
        const georgiaCap = () => oracleGeorgiaWorksheetTax(doubleTaxedIncomeCents, agi, taxable, { taxYear, filingStatus, roundingMode });
        const indianaCap = () =>
          oracleFlatRateTax(Math.min(doubleTaxedIncomeCents, taxable), IN_STATUTORY_FLAT_RATES[taxYear], roundingMode);
        const shareCap = () => oracleProportionalTax(eligible, doubleTaxedIncomeCents, agi, roundingMode, OSTC_RULES[resident]?.ratioScale);
        const residentCap = resident === "IN" ? indianaCap() : resident === "GA" ? georgiaCap() : shareCap();
        const actualPaid = roundLineCents(actualOtherStateTaxPaidCents, roundingMode);
        const expectedCredit = Math.min(residentCap, actualPaid, eligible);

        expect(resRow.otherStateTaxCreditCents).toBe(expectedCredit);
        expect(nrRow.otherStateTaxCreditCents).toBe(0);
        const net = resRow.apportionedTaxBeforeCreditsCents - expectedCredit;
        expect(resRow.totalTaxCents).toBe(Math.max(0, net));
        if (net < 0) expect(resRow.refundableCreditsCents).toBe(-net);
        expect(result.invariants).toEqual([]);
        if (expectedCredit > 0) {
          expect(resRow.otherStateTaxCredits).toHaveLength(1);
          const item = resRow.otherStateTaxCredits[0]!;
          expect(item.otherState).toBe(work);
          expect(item.doubleTaxedIncomeCents).toBe(doubleTaxedIncomeCents);
          expect(item.actualOtherStateTaxPaidCents).toBe(actualPaid);
        } else {
          expect(resRow.otherStateTaxCredits).toHaveLength(0);
        }
        if (roundingMode === "wholeDollar") {
          expect(resRow.otherStateTaxCreditCents % 100).toBe(0);
          expect(resRow.totalTaxCents % 100).toBe(0);
        }
      },
    });
  });

  it("supports per-other-state explicit OSTC inputs across multiple nonresident states", () => {
    runProperty({
      name: "multi-nonresident per-state explicit OSTC",
      runs: 50,
      baseSeed: 0x057c_0002,
      generate: (rng) => {
        const wagesCents = rng.cents(100_000, 300_000);
        return {
          wagesCents,
          scDoubleTaxed: rng.int(1_000_000, Math.floor(wagesCents / 3)),
          gaDoubleTaxed: rng.int(1_000_000, Math.floor(wagesCents / 3)),
          scPaid: rng.int(50_000, 400_000),
          gaPaid: rng.int(50_000, 400_000),
        };
      },
      check: ({ wagesCents, scDoubleTaxed, gaDoubleTaxed, scPaid, gaPaid }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "NC",
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            {
              state: "NC",
              residency: "full_year",
              otherStateCredits: [
                { otherState: "SC", doubleTaxedIncomeCents: scDoubleTaxed, actualOtherStateTaxPaidCents: scPaid },
                { otherState: "GA", doubleTaxedIncomeCents: gaDoubleTaxed, actualOtherStateTaxPaidCents: gaPaid },
              ],
            },
            { state: "SC", residency: "nonresident", stateSourceIncomeCents: scDoubleTaxed },
            { state: "GA", residency: "nonresident", stateSourceIncomeCents: gaDoubleTaxed },
          ],
        });
        const nc = result.stateReturns!.find((r) => r.code === "NC")!;
        const gaCap = oracleProportionalTax(nc.apportionedTaxBeforeCreditsCents, gaDoubleTaxed, result.federal.agiCents, "cents", 10_000n);
        const scCap = oracleProportionalTax(nc.apportionedTaxBeforeCreditsCents, scDoubleTaxed, result.federal.agiCents, "cents", 10_000n);
        const expectedGa = Math.min(gaCap, gaPaid, nc.apportionedTaxBeforeCreditsCents);
        const expectedSc = Math.min(scCap, scPaid, nc.apportionedTaxBeforeCreditsCents - expectedGa);

        expect(nc.otherStateTaxCreditCents).toBe(expectedGa + expectedSc);
        expect(nc.otherStateTaxCreditCents).toBeLessThanOrEqual(nc.apportionedTaxBeforeCreditsCents);
        expect(nc.totalTaxCents).toBe(nc.apportionedTaxBeforeCreditsCents - nc.otherStateTaxCreditCents);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("zeros wage-only OSTC for reciprocal pairs while preserving non-wage OSTC", () => {
    runProperty({
      name: "reciprocity wage-only zeroing and non-wage preservation",
      runs: 80,
      baseSeed: 0x057c_0003,
      generate: (rng) => {
        const [resident, work] = rng.pick(RECIPROCAL_TEST_PAIRS);
        return {
          resident,
          work,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.cents(60_000, 250_000),
          rentalCents: rng.cents(15_000, 60_000),
          workBp: rng.int(2_000, 8_000),
        };
      },
      check: ({ resident, work, taxYear, filingStatus, wagesCents, rentalCents, workBp }) => {
        const wageOnlyRes = calculateReturn({
          taxYear,
          filingStatus,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: work, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", apportionmentRatio: workBp / 10_000 },
          ],
        });
        const resWageRow = wageOnlyRes.stateReturns!.find((r) => r.code === resident)!;
        const nrWageRow = wageOnlyRes.stateReturns!.find((r) => r.code === work)!;
        expect(resWageRow.otherStateTaxCreditCents).toBe(0);
        expect(nrWageRow.otherStateTaxCreditCents).toBe(0);
        expect(wageOnlyRes.warningSources?.multiState.some((w) => w.code === "STATE_RECIPROCITY_REVIEW")).toBe(true);
        expect(wageOnlyRes.invariants).toEqual([]);

        const nonWageRes = calculateReturn({
          taxYear,
          filingStatus,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: resident, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          scheduleEOrdinaryIncomeCents: rentalCents,
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", stateSourceIncomeCents: rentalCents },
          ],
        });
        const resRentalRow = nonWageRes.stateReturns!.find((r) => r.code === resident)!;
        const nrRentalRow = nonWageRes.stateReturns!.find((r) => r.code === work)!;
        if (resRentalRow.apportionedTaxBeforeCreditsCents > 0 && nrRentalRow.apportionedTaxBeforeCreditsCents > 0) {
          expect(resRentalRow.otherStateTaxCreditCents).toBeGreaterThan(0);
        }
        expect(nrRentalRow.otherStateTaxCreditCents).toBe(0);
        expect(nonWageRes.warningSources?.multiState.some((w) => w.code === "STATE_RECIPROCITY_REVIEW")).toBe(true);
        expect(nonWageRes.invariants).toEqual([]);
      },
    });
  });

  it("applies reverse-credit OSTC on the nonresident return with resident credit equal to 0", () => {
    runProperty({
      name: "reverse-credit applies on nonresident return across all reverse-credit pairs",
      runs: 100,
      baseSeed: 0x057c_0004,
      generate: (rng) => {
        const [resident, work] = rng.pick(REVERSE_CREDIT_TEST_PAIRS);
        return {
          resident,
          work,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          wagesCents: rng.cents(60_000, 300_000),
          workBp: rng.int(1_500, 8_500),
        };
      },
      check: ({ resident, work, taxYear, filingStatus, roundingMode, wagesCents, workBp }) => {
        const result = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: resident, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", apportionmentRatio: workBp / 10_000 },
          ],
        });
        const resRow = result.stateReturns!.find((r) => r.code === resident)!;
        const nrRow = result.stateReturns!.find((r) => r.code === work)!;
        const summary = summarizeMultiStateReturns(result.stateReturns!);

        expect(resRow.otherStateTaxCreditCents).toBe(0);
        expect(resRow.otherStateTaxCredits).toHaveLength(0);
        expect(resRow.totalTaxCents).toBe(resRow.apportionedTaxBeforeCreditsCents);

        expect(nrRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.apportionedTaxBeforeCreditsCents);
        expect(nrRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.apportionedTaxBeforeCreditsCents);
        expect(nrRow.totalTaxCents).toBe(nrRow.apportionedTaxBeforeCreditsCents - nrRow.otherStateTaxCreditCents);
        if (resRow.apportionedTaxBeforeCreditsCents > 0 && nrRow.apportionedTaxBeforeCreditsCents > 0) {
          expect(nrRow.otherStateTaxCreditCents).toBeGreaterThan(0);
          expect(nrRow.otherStateTaxCredits).toHaveLength(1);
          expect(nrRow.otherStateTaxCredits[0]!.otherState).toBe(resident);
          expect(nrRow.otherStateTaxCredits[0]!.reverseCredit).toBe(true);
        }

        const uncreditedSum = resRow.apportionedTaxBeforeCreditsCents + nrRow.apportionedTaxBeforeCreditsCents;
        expect(summary.totalTaxCents).toBeLessThanOrEqual(uncreditedSum);
        expect(summary.totalTaxCents).toBeGreaterThanOrEqual(
          Math.max(resRow.apportionedTaxBeforeCreditsCents, nrRow.apportionedTaxBeforeCreditsCents),
        );
        expect(result.warningSources?.multiState.some((w) => w.code === "STATE_REVERSE_CREDIT_REVIEW")).toBe(true);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("preserves backward-compatible income-ratio heuristic when optional OSTC inputs are omitted", () => {
    runProperty({
      name: "omitted explicit OSTC fields preserve income-ratio heuristic",
      runs: 80,
      baseSeed: 0x057c_0005,
      generate: (rng) => {
        const [resident, work] = rng.pick(STANDARD_PAIRS);
        const wagesCents = rng.cents(60_000, 300_000);
        return {
          resident,
          work,
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents,
          sourceCents: rng.int(1_000_000, wagesCents),
        };
      },
      check: ({ resident, work, taxYear, filingStatus, wagesCents, sourceCents }) => {
        const omitted = calculateReturn({
          taxYear,
          filingStatus,
          state: resident,
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: resident, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: resident, residency: "full_year" },
            { state: work, residency: "nonresident", stateSourceIncomeCents: sourceCents },
          ],
        });
        const resRow = omitted.stateReturns!.find((r) => r.code === resident)!;
        const nrRow = omitted.stateReturns!.find((r) => r.code === work)!;

        expect(nrRow.otherStateTaxCreditCents).toBe(0);
        expect(resRow.otherStateTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(resRow.ostcEligibleTaxCents ?? resRow.apportionedTaxBeforeCreditsCents);
        expect(resRow.otherStateTaxCreditCents).toBeLessThanOrEqual(nrRow.ostcEligibleTaxCents ?? nrRow.totalTaxCents);
        if (resRow.otherStateTaxCredits.length > 0) {
          const item = resRow.otherStateTaxCredits[0]!;
          expect(item.creditCents).toBe(Math.min(item.residentTaxOnOverlapCents, item.nonresidentTaxPaidOnOverlapCents));
          expect(item.reverseCredit).toBeUndefined();
          expect(item.doubleTaxedIncomeCents).toBeUndefined();
          expect(item.actualOtherStateTaxPaidCents).toBeUndefined();
        }
        expect(omitted.invariants).toEqual([]);
      },
    });
  });

  it("zeros reciprocal nonresident wage tax so work-state withholding refunds in full", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      w2s: [
        {
          id: "w-mi",
          owner: "primary",
          employer: "Michigan Co",
          state: "MI",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 320_000,
        },
      ],
      partYearStates: [
        { state: "OH", residency: "full_year" },
        { state: "MI", residency: "nonresident", stateSourceIncomeCents: 8_000_000 },
      ],
    });
    const ohRow = result.stateReturns!.find((r) => r.code === "OH")!;
    const miRow = result.stateReturns!.find((r) => r.code === "MI")!;
    const summary = summarizeMultiStateReturns(result.stateReturns!);
    expect(ohRow.otherStateTaxCreditCents).toBe(0);
    expect(miRow.taxableIncomeCents).toBe(0);
    expect(miRow.totalTaxCents).toBe(0);
    expect(miRow.refundCents).toBe(320_000);
    expect(summary.totalTaxCents).toBe(ohRow.totalTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("does not double-count top-level nonresident explicit OSTC across multiple resident states", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "SC", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "NC", residency: "part_year", stateSourceIncomeCents: 6_000_000 },
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 6_000_000 },
        {
          state: "SC",
          residency: "nonresident",
          stateSourceIncomeCents: 4_000_000,
          actualOtherStateTaxPaidCents: 200_000,
          doubleTaxedIncomeCents: 4_000_000,
        },
      ],
    });
    const scRow = result.stateReturns!.find((r) => r.code === "SC")!;
    const totalOstc = summarizeMultiStateReturns(result.stateReturns!).totalOtherStateTaxCreditCents;
    expect(totalOstc).toBeLessThanOrEqual(scRow.totalTaxCents);
    expect(result.invariants).toEqual([]);
  });

  it("grants $0 WI Schedule OS credit when explicit doubleTaxedIncomeCents is 0 across IA/IL/MI/MN", () => {
    for (const otherState of ["IA", "IL", "MI", "MN"] as const) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        state: "WI",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "WI", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
        form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 500_000 }],
        partYearStates: [
          { state: "WI", residency: "full_year" },
          {
            state: otherState,
            residency: "nonresident",
            stateSourceIncomeCents: 1_000_000,
            doubleTaxedIncomeCents: 0,
            actualOtherStateTaxPaidCents: 200_000,
          },
        ],
      });
      const wiRow = result.stateReturns!.find((r) => r.code === "WI")!;
      expect(wiRow.otherStateTaxCreditCents).toBe(0);
      expect(result.invariants).toEqual([]);
    }
  });

  it("caps Indiana OSTC using the statutory tax-year flat rate across 2022-2026 without crediting county tax", () => {
    runProperty({
      name: "IN statutory flat-rate OSTC cap across 2022-2026",
      runs: 100,
      baseSeed: 0x494e_2026,
      generate: (rng) => {
        const wagesCents = rng.cents(40_000, 250_000);
        const exceedTaxable = rng.bool(0.3);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          withCounty: rng.bool(0.5),
          wagesCents,
          doubleTaxedIncomeCents: exceedTaxable ? wagesCents + rng.cents(1_000, 20_000) : rng.int(100_000, wagesCents),
          actualOtherStateTaxPaidCents: rng.cents(500, 15_000),
        };
      },
      check: ({ taxYear, filingStatus, roundingMode, withCounty, wagesCents, doubleTaxedIncomeCents, actualOtherStateTaxPaidCents }) => {
        const result = calculateReturn({
          taxYear,
          filingStatus,
          roundingMode,
          state: "IN",
          ...(withCounty ? { inCounty: "Marion" } : {}),
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "IN", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: "IN", residency: "full_year" },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: Math.min(doubleTaxedIncomeCents, wagesCents),
              doubleTaxedIncomeCents,
              actualOtherStateTaxPaidCents,
            },
          ],
        });
        const inRow = result.stateReturns!.find((r) => r.code === "IN")!;
        const stateTaxOnly = inRow.ostcEligibleTaxCents ?? inRow.apportionedTaxBeforeCreditsCents;
        const qualifyingCents = Math.min(doubleTaxedIncomeCents, inRow.taxableIncomeCents);
        const flatCap = oracleFlatRateTax(qualifyingCents, IN_STATUTORY_FLAT_RATES[taxYear], roundingMode);
        const paid = roundLineCents(actualOtherStateTaxPaidCents, roundingMode);
        const expectedCredit = Math.min(flatCap, paid, stateTaxOnly);

        expect(inRow.otherStateTaxCreditCents).toBe(expectedCredit);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTaxOnly);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("falls back to the proportional cap for Virginia mixed-income border-state returns", () => {
    runProperty({
      name: "VA mixed-income border-state returns use proportional cap",
      runs: 80,
      baseSeed: 0x5641_4d49,
      generate: (rng) => {
        const vaIncomeCents = rng.cents(30_000, 120_000);
        const borderWagesCents = rng.cents(20_000, 80_000);
        return {
          borderState: rng.pick(["KY", "MD", "NC", "WV"] as const),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          mixKind: rng.pick(["vaW2", "missingStateW2", "gambling", "vaScheduleC", "vaNec"] as const),
          vaIncomeCents,
          borderWagesCents,
          doubleTaxedIncomeCents: rng.int(1_000_000, borderWagesCents),
          actualOtherStateTaxPaidCents: rng.cents(3_000, 12_000),
        };
      },
      check: (c) => {
        const borderW2 = {
          id: "w-b",
          owner: "primary" as const,
          employer: "Border Co",
          state: c.borderState,
          box1WagesCents: c.borderWagesCents,
          box2FedWithheldCents: 0,
        };
        const nonBorderW2 = {
          id: "w-va",
          owner: "primary" as const,
          employer: "Other Co",
          state: c.mixKind === "missingStateW2" ? "" : "VA",
          box1WagesCents: c.vaIncomeCents,
          box2FedWithheldCents: 0,
        };
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: c.roundingMode,
          state: "VA",
          w2s: c.mixKind === "vaW2" || c.mixKind === "missingStateW2" ? [nonBorderW2, borderW2] : [borderW2],
          ...(c.mixKind === "gambling" ? { gamblingWinningsCents: c.vaIncomeCents } : {}),
          ...(c.mixKind === "vaScheduleC" ? { scheduleCNetProfitCents: c.vaIncomeCents } : {}),
          ...(c.mixKind === "vaNec"
            ? { form1099Necs: [{ id: "nec-va", payer: "VA Client", state: "VA", box1NonemployeeCompensationCents: c.vaIncomeCents }] }
            : {}),
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: c.borderState,
              residency: "nonresident",
              stateSourceIncomeCents: c.borderWagesCents,
              doubleTaxedIncomeCents: c.doubleTaxedIncomeCents,
              actualOtherStateTaxPaidCents: c.actualOtherStateTaxPaidCents,
            },
          ],
        });
        const vaRow = result.stateReturns!.find((r) => r.code === "VA")!;
        const vaTax = vaRow.apportionedTaxBeforeCreditsCents;
        const propCap = oracleProportionalTax(vaTax, c.doubleTaxedIncomeCents, vaRow.taxableIncomeCents, c.roundingMode, 1_000n);
        const minShareCap = oracleProportionalTax(vaTax, 1, 1_000, c.roundingMode);
        const expectedCap = Math.max(propCap, minShareCap);
        const paid = roundLineCents(c.actualOtherStateTaxPaidCents, c.roundingMode);
        const expectedCredit = Math.min(expectedCap, paid, vaTax);

        expect(vaRow.otherStateTaxCreditCents).toBe(expectedCredit);
        if (c.doubleTaxedIncomeCents < vaRow.taxableIncomeCents && expectedCredit > 0) {
          expect(vaRow.otherStateTaxCredits[0]!.overlapRatio).toBeLessThan(1);
        }
        expect(result.invariants).toEqual([]);
      },
    });
  });
});
