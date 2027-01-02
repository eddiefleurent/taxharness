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
            amountCents: -Math.min(renterCents, stateLineCents(claimedResult, "12")),
            statute: "Wis. Stat. § 71.07(9)",
          });

          const eicReductionCents = Math.min(eicCents, stateLineCents(claimedResult, "22"));
          const eicStep = claimedReceipt.steps.find((step) => step.label.includes("Line 30"));
          expect(eicStep?.amountCents ?? 0).toBe(0 - eicReductionCents);
          expect(claimedReceipt.inputs.find((item) => item.factId === "state.WI.earned_income_credit")?.amountCents).toBe(eicCents);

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
            label: `Path2College 529 plan deduction (Schedule 1 Line ${taxYear >= 2026 ? 10 : 9})`,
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
            label:
              taxYear === 2026
                ? "Subtract Georgia child and dependent care and young child credits (Form 500 Line 20)"
                : "Subtract Georgia child and dependent care credit (Form 500 Line 20)",
            amountCents: -Math.min(cdccCents, stateLineCents(claimedResult, "16") - stateLineCents(claimedResult, "23") - itemizerCents),
            statute: taxYear === 2026 ? "O.C.G.A. §§ 48-7-29.10, 48-7-29.27" : "O.C.G.A. § 48-7-29.10",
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

  it("labels a 2026 GA Line 20 young-child credit without care expenses as young-child only", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 65_000, max: 140_000 }), (children, wagesDollars) => {
        const draft = gaDraft(2026, "single", wagesDollars, {
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: Array.from({ length: children }, () => ({ age: 3, qualifyingChildUnder17: true })),
          },
        });
        const receipt = stateReceiptById(draft, "state.GA");
        expect(receipt.steps.find((step) => step.label.includes("Line 20"))).toEqual({
          label: "Subtract Georgia young child credit (Form 500 Line 20)",
          amountCents: -d(250 * children),
          statute: "O.C.G.A. § 48-7-29.27",
        });
        expect(receipt.steps.some((step) => step.label.includes("dependent care"))).toBe(false);
      }),
      { numRuns: 10 },
    );
  });

  it("records the Path2College 529 deduction on part-year GA returns", () => {
    fc.assert(
      fc.property(fc.constantFrom<TaxYear>(2025, 2026), fc.integer({ min: 500, max: 4_000 }), (taxYear, contribDollars) => {
        const draft = gaDraft(taxYear, "single", 90_000, {
          ga529ContributionCents: d(contribDollars),
          partYearStates: [{ state: "GA", residency: "part_year", apportionmentRatio: 0.5 }],
        });
        const receipt = stateReceiptById(draft, "state.GA");
        expect(receipt.inputs.find((item) => item.factId === "state.GA.path2college_529")?.amountCents).toBe(d(contribDollars));
        expect(receipt.notes.some((note) => note.includes("O.C.G.A. § 48-7-27(a)(11.1)"))).toBe(true);
      }),
      { numRuns: 10 },
    );
  });

  it("records the prorated school property tax credit from WI Form 1NPR line 43c without double-subtracting", () => {
    fc.assert(
      fc.property(fc.constantFrom<TaxYear>(2025, 2026), fc.integer({ min: 3_000, max: 14_000 }), (taxYear, rentDollars) => {
        const draft = wiDraft(taxYear, "single", 60_000, {
          wiRentPaidCents: d(rentDollars),
          partYearStates: [{ state: "WI", residency: "part_year", apportionmentRatio: 0.5 }],
        });
        const result = calculateReturn(draft);
        const wi = result.stateReturns?.find((row) => row.code === "WI");
        const credit = wi?.lines.find((line) => line.line === "43c")?.amountCents;
        expect(credit).toBeGreaterThan(0);
        const receipt = stateReceiptById(draft, "state.WI");
        expect(receipt.inputs.find((item) => item.factId === "state.WI.school_property_tax_credit")).toEqual({
          factId: "state.WI.school_property_tax_credit",
          label: "Prorated school property tax credit (Form 1NPR Line 43c)",
          amountCents: credit,
          statute: "Wis. Stat. § 71.07(9)",
        });
        expect(receipt.steps.some((step) => step.statute === "Wis. Stat. § 71.07(9)")).toBe(false);
        const before = receipt.steps.find((step) => step.label.startsWith("Apportioned"))?.amountCents ?? 0;
        const subtractions = receipt.steps.filter((step) => step.label.startsWith("Subtract"));
        expect(
          Math.max(
            0,
            subtractions.reduce((sum, step) => sum + step.amountCents, before),
          ),
        ).toBe(wi?.totalTaxCents);
      }),
      { numRuns: 10 },
    );
  });

  it("never reports WI credit reductions above the tax they offset", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<TaxYear>(2025, 2026),
        fc.integer({ min: 12_000, max: 35_000 }),
        fc.integer({ min: 1_000, max: 14_000 }),
        fc.integer({ min: 0, max: 3 }),
        (taxYear, wagesDollars, rentDollars, qualifyingChildrenCount) => {
          const draft = wiDraft(taxYear, "single", wagesDollars, {
            wiRentPaidCents: d(rentDollars),
            earnedIncomeCredit: { qualifyingChildrenCount, allRequiredSsnsValidForEmployment: true },
          });
          const result = calculateReturn(draft);
          const reducedCents = stateReceiptById(draft, "state.WI")
            .steps.filter((step) => step.statute?.startsWith("Wis. Stat. § 71.07(9"))
            .reduce((sum, step) => sum - step.amountCents, 0);
          expect(reducedCents).toBeLessThanOrEqual(stateLineCents(result, "12") - result.state.totalTaxCents);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("keeps the WI earned income credit when an other-state credit is also claimed", () => {
    fc.assert(
      fc.property(fc.constantFrom<TaxYear>(2025, 2026), fc.integer({ min: 24_000, max: 34_000 }), (taxYear, wagesDollars) => {
        const base = wiDraft(taxYear, "single", wagesDollars, {
          earnedIncomeCredit: { qualifyingChildrenCount: 3, allRequiredSsnsValidForEmployment: true },
        });
        const draft: TaxReturnInputDraft = {
          ...base,
          partYearStates: [
            { state: "WI", residency: "full_year" },
            { state: "CO", residency: "nonresident", stateSourceIncomeCents: d(10_000) },
          ],
        };
        const wi = calculateReturn(draft).stateReturns?.find((row) => row.code === "WI");
        if (!wi) throw new Error("Missing WI return");
        expect(wi.otherStateTaxCreditCents).toBeGreaterThan(0);
        const receipt = stateReceiptById(draft, "state.WI");
        const claimed = receipt.inputs.find((item) => item.factId === "state.WI.earned_income_credit");
        expect(claimed?.amountCents).toBe(stateLineCents(calculateReturn(base), "30"));
        const before = receipt.steps.find((step) => step.label.startsWith("Apportioned"))?.amountCents ?? 0;
        const credits = receipt.steps.filter((step) => step.label.startsWith("Subtract"));
        expect(
          Math.max(
            0,
            credits.reduce((sum, step) => sum + step.amountCents, before),
          ),
        ).toBe(wi.totalTaxCents);
        expect(receipt.steps.some((step) => step.statute === "Wis. Stat. § 71.07(9e)")).toBe(true);
      }),
      { numRuns: 10 },
    );
  });
});
