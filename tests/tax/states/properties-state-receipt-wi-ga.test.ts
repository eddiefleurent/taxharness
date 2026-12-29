import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { buildCalculationReceipts, type CalculationReceipt } from "../../../src/tax/receipts.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function stateReceiptById(input: TaxReturnInputDraft, id: string): CalculationReceipt {
  const result = calculateReturn(input);
  const receipt = buildCalculationReceipts(input, result).receipts.find((item) => item.id === id);
  if (!receipt) throw new Error(`Missing receipt ${id}`);
  return receipt;
}

function stateLineCents(result: ReturnType<typeof calculateReturn>, lineCode: string): number {
  return result.state.lines.find((line) => line.line === lineCode)?.amountCents ?? 0;
}

function wiDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "WI",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w-wi",
        owner: "primary",
        employer: "Synthetic WI Employer",
        state: "WI",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.round(wagesDollars * 0.1)),
        box16StateWagesCents: d(wagesDollars),
        box17StateWithheldCents: d(Math.round(wagesDollars * 0.04)),
      },
    ],
    ...extra,
  };
}

function gaDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesDollars: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "GA",
    roundingMode: "cents",
    w2s: [
      {
        id: "w-ga",
        owner: "primary",
        employer: "Synthetic GA Employer",
        state: "GA",
        box1WagesCents: d(wagesDollars),
        box2FedWithheldCents: d(Math.round(wagesDollars * 0.14)),
        box16StateWagesCents: d(wagesDollars),
        box17StateWithheldCents: d(Math.round(wagesDollars * 0.05)),
      },
    ],
    ...extra,
  };
}

describe("Property: WI and GA statutory calculation receipt steps", () => {
  it("records WI renter credit (16a) and EIC (30) as negative statutory steps when claimed and omits them when $0", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.integer({ min: 1_000, max: 14_000 }),
        fc.boolean(),
        fc.integer({ min: 18_000, max: 35_000 }),
        fc.integer({ min: 1, max: 3 }),
        async (taxYear, rentDollars, heatIncluded, wagesDollars, qualifyingChildrenCount) => {
          const claimedDraft = wiDraft(taxYear, "single", wagesDollars, {
            wiRentPaidCents: d(rentDollars),
            wiRentHeatIncluded: heatIncluded,
            earnedIncomeCredit: { qualifyingChildrenCount, allRequiredSsnsValidForEmployment: true },
          });
          const claimedResult = calculateReturn(claimedDraft);
          const renterCents = stateLineCents(claimedResult, "16a");
          const eicCents = stateLineCents(claimedResult, "30");
          const claimedReceipt = buildCalculationReceipts(claimedDraft, claimedResult).receipts.find((item) => item.id === "state.WI");
          if (!claimedReceipt) throw new Error("Missing state.WI receipt");

          expect(renterCents).toBeGreaterThan(0);
          expect(eicCents).toBeGreaterThan(0);

          const renterStep = claimedReceipt.steps.find((step) => step.label.includes("Line 16a"));
          expect(renterStep).toEqual({
            label: "Subtract renter's school property tax credit (Form 1 Line 16a)",
            amountCents: -renterCents,
            statute: "Wis. Stat. § 71.07(9)",
          });

          const eicStep = claimedReceipt.steps.find((step) => step.label.includes("Line 30"));
          expect(eicStep).toEqual({
            label: "Subtract Wisconsin earned income credit (Form 1 Line 30)",
            amountCents: -eicCents,
            statute: "Wis. Stat. § 71.07(9e)",
          });

          const absentDraft = wiDraft(taxYear, "single", 75_000);
          const absentReceipt = stateReceiptById(absentDraft, "state.WI");
          expect(absentReceipt.steps.some((step) => step.statute === "Wis. Stat. § 71.07(9)")).toBe(false);
          expect(absentReceipt.steps.some((step) => step.statute === "Wis. Stat. § 71.07(9e)")).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("records GA Path2College 529 (S1 9), eligible itemizer credit (line 19), and CDCC (line 20) with statutes when claimed and omits them when $0", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.integer({ min: 500, max: 6_000 }),
        fc.integer({ min: 1_000, max: 6_000 }),
        fc.integer({ min: 65_000, max: 140_000 }),
        async (taxYear, contribDollars, careDollars, wagesDollars) => {
          const claimedDraft = gaDraft(taxYear, "single", wagesDollars, {
            ga529ContributionCents: d(contribDollars),
            scheduleA: {
              stateAndLocalTaxesCents: d(8_000),
              realEstateTaxesCents: d(4_000),
              mortgageInterestCents: d(18_000),
              charitableCashCents: d(4_000),
            },
            dependentCareExpensesCents: d(careDollars),
            dependentCareQualifyingPersons: 2,
            federalDependentCredits: {
              primaryTin: "work_ssn",
              dependents: [
                { age: 4, qualifyingChildUnder17: true },
                { age: 8, qualifyingChildUnder17: true },
              ],
            },
          });
          const claimedResult = calculateReturn(claimedDraft);
          const ga529Cents = stateLineCents(claimedResult, "S1 9");
          const itemizerCents = stateLineCents(claimedResult, "19");
          const cdccCents = stateLineCents(claimedResult, "20");
          const claimedReceipt = buildCalculationReceipts(claimedDraft, claimedResult).receipts.find((item) => item.id === "state.GA");
          if (!claimedReceipt) throw new Error("Missing state.GA receipt");

          expect(ga529Cents).toBeGreaterThan(0);
          expect(itemizerCents).toBeGreaterThan(0);
          expect(cdccCents).toBeGreaterThan(0);

          const ga529Input = claimedReceipt.inputs.find((item) => item.factId === "state.GA.path2college_529");
          expect(ga529Input).toEqual({
            factId: "state.GA.path2college_529",
            label: "Path2College 529 plan deduction (Schedule 1 Line 9)",
            amountCents: ga529Cents,
            statute: "O.C.G.A. § 48-7-27(a)(11.1)",
          });
          expect(claimedReceipt.notes.some((note) => note.includes("O.C.G.A. § 48-7-27(a)(11.1)"))).toBe(true);

          const itemizerStep = claimedReceipt.steps.find((step) => step.label.includes("Line 19"));
          expect(itemizerStep).toEqual({
            label: "Subtract Georgia eligible itemizer tax credit (Form 500 Line 19)",
            amountCents: -itemizerCents,
            statute: "O.C.G.A. § 48-7-20",
          });

          const cdccStep = claimedReceipt.steps.find((step) => step.label.includes("Line 20"));
          expect(cdccStep).toEqual({
            label: "Subtract Georgia child and dependent care credit (Form 500 Line 20)",
            amountCents: -cdccCents,
            statute: "O.C.G.A. § 48-7-29.10",
          });

          const absentDraft = gaDraft(taxYear, "single", 75_000);
          const absentReceipt = stateReceiptById(absentDraft, "state.GA");
          expect(absentReceipt.inputs.some((item) => item.factId === "state.GA.path2college_529")).toBe(false);
          expect(absentReceipt.notes.some((note) => note.includes("O.C.G.A. § 48-7-27(a)(11.1)"))).toBe(false);
          expect(absentReceipt.steps.some((step) => step.label.includes("Line 19"))).toBe(false);
          expect(absentReceipt.steps.some((step) => step.statute === "O.C.G.A. § 48-7-29.10")).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });
});
