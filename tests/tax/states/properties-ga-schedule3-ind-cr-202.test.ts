import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapGa500FieldsPyNr } from "../../../src/export/states/pynr-oh-ga-mi-dc-field-maps.js";
import { TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../../src/tax/receipts.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function roundRational(amountCents: number, num: bigint, den: bigint, mode: "cents" | "wholeDollar"): number {
  const product = BigInt(amountCents) * num;
  if (mode === "wholeDollar") {
    return Number(((product + 50n * den) / (100n * den)) * 100n);
  }
  return Number((2n * product + den) / (2n * den));
}

function roundRatio4Bps(numCents: number, denCents: number): bigint {
  if (denCents <= 0 || numCents <= 0) return 0n;
  const clamped = Math.min(numCents, denCents);
  return (2n * BigInt(clamped) * 10_000n + BigInt(denCents)) / (2n * BigInt(denCents));
}

function wholeDollarText(cents: number): string {
  const roundedDollars = Math.floor((cents + 50) / 100);
  return String(roundedDollars);
}

function gaRowOf(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "GA");
  if (!row) throw new Error("Expected GA stateReturns row");
  return row;
}

function lineEntry(lines: readonly { line: string; label: string; amountCents: number }[], code: string) {
  return lines.find((item) => item.line === code);
}

function buildPyNrDraft(params: {
  taxYear: TaxYear;
  residency: "part_year" | "nonresident";
  roundingMode: "cents" | "wholeDollar";
  gaWagesDollars: number;
  otherWagesDollars: number;
  careExpensesDollars: number;
  youngChildrenUnder6: number;
  olderChildren?: number;
  apportionmentRatio?: number;
  scheduleA?: TaxReturnInputDraft["scheduleA"];
}): TaxReturnInputDraft {
  const totalOlder = params.olderChildren ?? 0;
  const dependents = [
    ...Array.from({ length: params.youngChildrenUnder6 }, () => ({
      age: 3,
      qualifyingChildUnder17: true,
      meetsCitizenshipRequirement: true,
      tin: "work_ssn" as const,
    })),
    ...Array.from({ length: totalOlder }, () => ({
      age: 9,
      qualifyingChildUnder17: true,
      meetsCitizenshipRequirement: true,
      tin: "work_ssn" as const,
    })),
  ];
  const qualifyingCarePersons = params.careExpensesDollars > 0 ? Math.min(2, Math.max(1, dependents.length)) : 0;
  const gaEntry =
    params.apportionmentRatio !== undefined
      ? { state: "GA" as const, residency: params.residency, apportionmentRatio: params.apportionmentRatio }
      : {
          state: "GA" as const,
          residency: params.residency,
          stateSourceIncomeCents: d(params.gaWagesDollars),
          ...(params.residency === "part_year" ? { residentDays: 183 } : {}),
        };
  const flEntry =
    params.residency === "part_year"
      ? { state: "FL" as const, residency: "part_year" as const, stateSourceIncomeCents: d(params.otherWagesDollars), residentDays: 182 }
      : { state: "FL" as const, residency: "full_year" as const };
  const w2s: NonNullable<TaxReturnInputDraft["w2s"]> = [];
  if (params.gaWagesDollars > 0) {
    w2s.push({
      id: "w-ga",
      owner: "primary",
      employer: "GA Co",
      state: "GA",
      box1WagesCents: d(params.gaWagesDollars),
      box2FedWithheldCents: d(Math.round(params.gaWagesDollars * 0.12)),
      box16StateWagesCents: d(params.gaWagesDollars),
      box17StateWithheldCents: d(Math.round(params.gaWagesDollars * 0.04)),
    });
  }
  if (params.otherWagesDollars > 0) {
    w2s.push({
      id: "w-fl",
      owner: "primary",
      employer: "FL Co",
      state: "FL",
      box1WagesCents: d(params.otherWagesDollars),
      box2FedWithheldCents: d(Math.round(params.otherWagesDollars * 0.12)),
      box16StateWagesCents: d(params.otherWagesDollars),
      box17StateWithheldCents: 0,
    });
  }
  return {
    taxYear: params.taxYear,
    filingStatus: "single",
    state: params.residency === "part_year" ? "GA" : "FL",
    roundingMode: params.roundingMode,
    w2s,
    ...(dependents.length > 0 ? { federalDependentCredits: { primaryTin: "work_ssn", dependents } } : {}),
    ...(params.careExpensesDollars > 0
      ? { dependentCareExpensesCents: d(params.careExpensesDollars), dependentCareQualifyingPersons: qualifyingCarePersons }
      : {}),
    ...(params.scheduleA ? { scheduleA: params.scheduleA } : {}),
    partYearStates: [flEntry, gaEntry],
  };
}

describe("Georgia Schedule 3 Form IND-CR 202 unprorated vs Form IND-CR 215 prorated", () => {
  it("keeps Form IND-CR 202 unprorated across 2022-2026 while prorating 2026 Form IND-CR 215 for part-year and nonresident returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(...TAX_YEARS),
        fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
        fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
        fc.integer({ min: 25_000, max: 120_000 }),
        fc.integer({ min: 20_000, max: 120_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.integer({ min: 0, max: 2 }),
        (taxYear, residency, roundingMode, gaWagesDollars, otherWagesDollars, careExpensesDollars, youngChildrenUnder6) => {
          const olderChildren = youngChildrenUnder6 === 0 ? 1 : 0;
          const draft = buildPyNrDraft({
            taxYear,
            residency,
            roundingMode,
            gaWagesDollars,
            otherWagesDollars,
            careExpensesDollars,
            youngChildrenUnder6,
            olderChildren,
          });
          const result = calculateReturn(draft);
          expect(result.invariants).toEqual([]);

          const ga = gaRowOf(result);
          const fedCdccCents = result.federal.childAndDependentCareCreditCents ?? 0;
          expect(fedCdccCents).toBeGreaterThan(0);

          const cdccRateNum = taxYear >= 2025 ? 50n : 30n;
          const expectedUnproratedCdcc = roundRational(fedCdccCents, cdccRateNum, 100n, roundingMode);
          const sch3Bps = roundRatio4Bps(d(gaWagesDollars), d(gaWagesDollars + otherWagesDollars));
          const fullYoungChildCents = taxYear >= 2026 ? d(250 * youngChildrenUnder6) : 0;
          const expectedProratedYoungChild = roundRational(fullYoungChildCents, sch3Bps, 10_000n, roundingMode);
          const expectedLine20 = expectedUnproratedCdcc + expectedProratedYoungChild;

          const line16 = lineEntry(ga.lines, "16");
          const line17 = lineEntry(ga.lines, "17");
          const line20 = lineEntry(ga.lines, "20");
          const line22 = lineEntry(ga.lines, "22");
          const line23 = lineEntry(ga.lines, "23");

          if (!line16 || !line20 || !line23) {
            throw new Error("Expected Schedule 3 lines 16, 20, and 23");
          }
          expect(line17).toBeUndefined();
          expect(line20.amountCents).toBe(expectedLine20);

          const expectedLabel =
            expectedProratedYoungChild > 0
              ? "IND-CR child and dependent care and young child credits"
              : "IND-CR child and dependent care credit";
          expect(line20.label).toBe(expectedLabel);

          const expectedCreditsUsed = Math.min(line16.amountCents, expectedLine20);
          const expectedNetTax = Math.max(0, line16.amountCents - expectedLine20);
          if (expectedCreditsUsed > 0) {
            expect(line22?.amountCents).toBe(expectedCreditsUsed);
          } else {
            expect(line22).toBeUndefined();
          }
          expect(line23.amountCents).toBe(expectedNetTax);
          expect(ga.totalTaxCents).toBe(expectedNetTax);

          const gaResidencyEntry = draft.partYearStates?.find((entry) => entry.state === "GA");
          const exported = mapGa500FieldsPyNr(draft, ga, result, gaResidencyEntry);
          expect(exported.text.L20).toBe(wholeDollarText(expectedLine20));
          expect(exported.text.L22).toBe(wholeDollarText(expectedCreditsUsed));
          expect(exported.text.L23).toBe(wholeDollarText(expectedNetTax));

          const receipt = buildCalculationReceipts(draft, result).receipts.find((item) => item.id === "state.GA");
          if (!receipt) throw new Error("Expected state.GA receipt");
          const line20Step = receipt.steps.find((step) => step.label.includes("Line 20"));
          if (expectedCreditsUsed > 0) {
            expect(line20Step?.amountCents).toBe(-expectedCreditsUsed);
          } else {
            expect(line20Step).toBeUndefined();
          }
        },
      ),
      { numRuns: 50, seed: 20260202 },
    );
  });

  it("caps nonrefundable Schedule 3 credits at gross GA tax and handles zero or tiny ratios with care-only label", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2024, 2025, 2026),
        fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
        fc.integer({ min: 2_000, max: 6_000 }),
        (taxYear, residency, careExpensesDollars) => {
          const zeroRatioDraft = buildPyNrDraft({
            taxYear,
            residency,
            roundingMode: "cents",
            gaWagesDollars: 0,
            otherWagesDollars: 80_000,
            careExpensesDollars,
            youngChildrenUnder6: 2,
            apportionmentRatio: 0,
          });
          const zeroRes = calculateReturn(zeroRatioDraft);
          expect(zeroRes.invariants).toEqual([]);
          const zeroGa = gaRowOf(zeroRes);
          const zeroFedCdcc = zeroRes.federal.childAndDependentCareCreditCents ?? 0;
          const cdccRateNum = taxYear >= 2025 ? 50n : 30n;
          const expectedZeroCdcc = roundRational(zeroFedCdcc, cdccRateNum, 100n, "cents");

          expect(zeroGa.totalTaxCents).toBe(0);
          expect(lineEntry(zeroGa.lines, "16")?.amountCents).toBe(0);
          expect(lineEntry(zeroGa.lines, "20")?.amountCents).toBe(expectedZeroCdcc);
          expect(lineEntry(zeroGa.lines, "20")?.label).toBe("IND-CR child and dependent care credit");
          expect(lineEntry(zeroGa.lines, "22")).toBeUndefined();
          expect(lineEntry(zeroGa.lines, "23")?.amountCents).toBe(0);

          const lowGaIncomeDraft = buildPyNrDraft({
            taxYear,
            residency,
            roundingMode: "cents",
            gaWagesDollars: 2_000,
            otherWagesDollars: 98_000,
            careExpensesDollars,
            youngChildrenUnder6: 1,
          });
          const lowRes = calculateReturn(lowGaIncomeDraft);
          expect(lowRes.invariants).toEqual([]);
          const lowGa = gaRowOf(lowRes);
          const lowGross = lineEntry(lowGa.lines, "16")?.amountCents ?? 0;
          const lowLine20 = lineEntry(lowGa.lines, "20")?.amountCents ?? 0;
          expect(lowLine20).toBeGreaterThan(lowGross);
          expect(lowGa.totalTaxCents).toBe(0);
          expect(lineEntry(lowGa.lines, "23")?.amountCents).toBe(0);
          if (lowGross > 0) {
            expect(lineEntry(lowGa.lines, "22")?.amountCents).toBe(lowGross);
          } else {
            expect(lineEntry(lowGa.lines, "22")).toBeUndefined();
          }
        },
      ),
      { numRuns: 30, seed: 20260203 },
    );
  });

  it("emits care-only label in 2026 when tiny ratio rounds prorated young child credit to zero under wholeDollar mode", () => {
    const draft = buildPyNrDraft({
      taxYear: 2026,
      residency: "nonresident",
      roundingMode: "wholeDollar",
      gaWagesDollars: 100,
      otherWagesDollars: 100_000,
      careExpensesDollars: 3_000,
      youngChildrenUnder6: 1,
      apportionmentRatio: 0.0001,
    });
    const res = calculateReturn(draft);
    expect(res.invariants).toEqual([]);
    const ga = gaRowOf(res);
    const fedCdcc = res.federal.childAndDependentCareCreditCents ?? 0;
    const expectedCdcc = roundRational(fedCdcc, 50n, 100n, "wholeDollar");
    expect(expectedCdcc).toBeGreaterThan(0);
    expect(lineEntry(ga.lines, "20")).toEqual({ line: "20", label: "IND-CR child and dependent care credit", amountCents: expectedCdcc });
    expect(ga.totalTaxCents).toBe(0);
  });

  it("combines unprorated Form IND-CR 202, prorated 2026 Form IND-CR 215, and part-year itemizer credit before capping at gross tax", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
        fc.integer({ min: 40_000, max: 120_000 }),
        fc.integer({ min: 40_000, max: 120_000 }),
        fc.integer({ min: 1_500, max: 6_000 }),
        (residency, gaWagesDollars, otherWagesDollars, careExpensesDollars) => {
          const draft = buildPyNrDraft({
            taxYear: 2026,
            residency,
            roundingMode: "cents",
            gaWagesDollars,
            otherWagesDollars,
            careExpensesDollars,
            youngChildrenUnder6: 2,
            scheduleA: {
              stateAndLocalTaxesCents: d(8_000),
              realEstateTaxesCents: d(4_000),
              mortgageInterestCents: d(16_000),
              charitableCashCents: d(4_000),
            },
          });
          const res = calculateReturn(draft);
          expect(res.invariants).toEqual([]);
          const ga = gaRowOf(res);
          const fedCdcc = res.federal.childAndDependentCareCreditCents ?? 0;
          const expectedCdcc = roundRational(fedCdcc, 50n, 100n, "cents");
          const sch3Bps = roundRatio4Bps(d(gaWagesDollars), d(gaWagesDollars + otherWagesDollars));
          const expectedYoungChild = roundRational(d(500), sch3Bps, 10_000n, "cents");
          const expectedLine20 = expectedCdcc + expectedYoungChild;
          const expectedItemizer = residency === "part_year" ? d(300) : 0;

          const line16 = lineEntry(ga.lines, "16")?.amountCents ?? 0;
          const line19 = lineEntry(ga.lines, "19")?.amountCents ?? 0;
          const line20 = lineEntry(ga.lines, "20")?.amountCents ?? 0;
          const line22 = lineEntry(ga.lines, "22")?.amountCents ?? 0;
          const line23 = lineEntry(ga.lines, "23")?.amountCents ?? 0;

          expect(line19).toBe(expectedItemizer);
          expect(line20).toBe(expectedLine20);
          expect(line22).toBe(Math.min(line16, expectedLine20 + expectedItemizer));
          expect(line23).toBe(Math.max(0, line16 - (expectedLine20 + expectedItemizer)));
          expect(ga.totalTaxCents).toBe(line23);
        },
      ),
      { numRuns: 30, seed: 20260204 },
    );
  });

  it("prorates 2026 young child credit alone with young-child-only label when care expenses are zero", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
        fc.integer({ min: 30_000, max: 100_000 }),
        fc.integer({ min: 30_000, max: 100_000 }),
        fc.integer({ min: 1, max: 3 }),
        (residency, gaWagesDollars, otherWagesDollars, youngChildrenUnder6) => {
          const draft = buildPyNrDraft({
            taxYear: 2026,
            residency,
            roundingMode: "cents",
            gaWagesDollars,
            otherWagesDollars,
            careExpensesDollars: 0,
            youngChildrenUnder6,
          });
          const res = calculateReturn(draft);
          expect(res.invariants).toEqual([]);
          const ga = gaRowOf(res);
          const sch3Bps = roundRatio4Bps(d(gaWagesDollars), d(gaWagesDollars + otherWagesDollars));
          const expectedYoungChild = roundRational(d(250 * youngChildrenUnder6), sch3Bps, 10_000n, "cents");
          const line20 = lineEntry(ga.lines, "20");
          expect(line20).toEqual({ line: "20", label: "IND-CR young child credit", amountCents: expectedYoungChild });
        },
      ),
      { numRuns: 30, seed: 20260205 },
    );
  });

  it("never reports more receipt credit than the Georgia tax it actually offsets", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(...TAX_YEARS),
        fc.constantFrom<"part_year" | "nonresident">("part_year", "nonresident"),
        fc.constantFrom<"cents" | "wholeDollar">("cents", "wholeDollar"),
        (taxYear, residency, roundingMode) => {
          const scenario = {
            taxYear,
            residency,
            roundingMode,
            gaWagesDollars: 2_000,
            otherWagesDollars: 98_000,
            youngChildrenUnder6: 0,
            olderChildren: 2,
          };
          const draft = buildPyNrDraft({ ...scenario, careExpensesDollars: 3_000 });
          const result = calculateReturn(draft);
          const ga = gaRowOf(result);
          const uncreditedTax = gaRowOf(calculateReturn(buildPyNrDraft({ ...scenario, careExpensesDollars: 0 }))).totalTaxCents;
          const creditUsed = uncreditedTax - ga.totalTaxCents;
          expect(creditUsed).toBeGreaterThan(0);
          expect(lineEntry(ga.lines, "20")?.amountCents).toBeGreaterThan(uncreditedTax);

          const receipt = buildCalculationReceipts(draft, result).receipts.find((item) => item.id === "state.GA");
          if (!receipt) throw new Error("Expected state.GA receipt");
          const line20Step = receipt.steps.find((step) => step.label.includes("Line 20"));
          expect(line20Step?.amountCents).toBe(-creditUsed);
        },
      ),
      { numRuns: 20, seed: 20260203 },
    );
  });
});
