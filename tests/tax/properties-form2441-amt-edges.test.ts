import { describe, expect, it } from "vitest";
import { ExtractedForm1099DivSchema, toEngine1099Div } from "../../src/ai/extracted.js";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const wage = (box1WagesCents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `w-${owner}`,
  owner,
  employer: "Synthetic employer",
  box1WagesCents,
  box2FedWithheldCents: 0,
});

const overlapWarning = "FORM_2441_OVERLAPPING_DEEMED_MONTHS";
const bondReview = "FORM_6251_PRIVATE_ACTIVITY_BOND_REVIEW";

describe("Form 2441 deemed earned income", () => {
  it("attributes overlapping months to a single spouse and preserves each spouse's actual earnings", () => {
    runProperty({
      name: "form-2441-overlapping-student-or-disabled-months",
      runs: 280,
      baseSeed: 0x2441_0004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryMonths: rng.pick([12, rng.int(0, 12), rng.int(0, 12)]),
        spouseMonths: rng.pick([12, rng.int(0, 12), rng.int(0, 12)]),
        primaryWages: rng.pick([0, rng.int(1, 600_000), rng.int(600_000, 8_000_000)]),
        spouseWages: rng.pick([0, rng.int(1, 600_000), rng.int(600_000, 8_000_000)]),
        qualifyingPersons: rng.int(1, 3),
      }),
      check: ({ taxYear, roundingMode, primaryMonths, spouseMonths, primaryWages, spouseWages, qualifyingPersons }) => {
        const input = (primary: number, spouse: number): TaxReturnInputDraft => ({
          taxYear,
          filingStatus: "mfj",
          roundingMode,
          state: "none",
          w2s: [wage(primaryWages), wage(spouseWages, "spouse")],
          dependentCareQualifyingPersons: qualifyingPersons,
          dependentCareExpensesCents: 650_000,
          employerDependentCareBenefitsCents: 500_000,
          dependentCarePrimaryStudentOrDisabledMonths: primary,
          dependentCareSpouseStudentOrDisabledMonths: spouse,
        });
        const result = calculateReturn(input(primaryMonths, spouseMonths));
        const form = result.federal.form2441!;
        const overlap = primaryMonths + spouseMonths > 12;
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((w) => w.code === overlapWarning)).toBe(overlap);
        if (!overlap) {
          const actual = calculateReturn(input(0, 0)).federal.form2441!;
          const deemed = qualifyingPersons === 1 ? 25_000 : 50_000;
          expect(form.primaryEarnedIncomeCents).toBe(Math.max(actual.primaryEarnedIncomeCents, primaryMonths * deemed));
          expect(form.spouseEarnedIncomeCents).toBe(Math.max(actual.spouseEarnedIncomeCents, spouseMonths * deemed));
          expect(form.earnedIncomeLimitCents).toBe(Math.min(form.primaryEarnedIncomeCents, form.spouseEarnedIncomeCents));
          return;
        }
        const primaryOnlyOverlap = calculateReturn(input(primaryMonths, 12 - primaryMonths)).federal.form2441!;
        const spouseOnlyOverlap = calculateReturn(input(12 - spouseMonths, spouseMonths)).federal.form2441!;
        expect([primaryOnlyOverlap, spouseOnlyOverlap]).toContainEqual(form);
        expect(form.earnedIncomeLimitCents).toBe(
          Math.max(primaryOnlyOverlap.earnedIncomeLimitCents, spouseOnlyOverlap.earnedIncomeLimitCents),
        );
      },
    });
  });

  it.each([1, 2])("follows Publication 503 for 12 shared months and %i qualifying persons", (qualifyingPersons) => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      dependentCareQualifyingPersons: qualifyingPersons,
      dependentCareExpensesCents: 500_000,
      employerDependentCareBenefitsCents: 500_000,
      dependentCarePrimaryStudentOrDisabledMonths: 12,
      dependentCareSpouseStudentOrDisabledMonths: 12,
    });
    expect(result.federal.form2441).toMatchObject({
      earnedIncomeLimitCents: 0,
      eligibleExpensesCents: 0,
      excludedEmployerBenefitsCents: 0,
    });
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: overlapWarning }));
    expect(result.invariants).toEqual([]);
  });
});

describe("Form 6251 specified private activity bond interest", () => {
  it("includes 1099-DIV Box 13 from extraction in the rounded line 2g total and AMT", () => {
    runProperty({
      name: "form-6251-1099-div-box-13-sum-and-monotonicity",
      runs: 240,
      baseSeed: 0x6251_0013,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        roundingMode: rng.pick(ROUNDING_MODES),
        wages: rng.cents(30_000, 320_000),
        topLevel: rng.pick([0, rng.int(1, 2_000_000)]),
        intBox9: rng.pick([0, rng.int(1, 5_000_000)]),
        divBox13: Array.from({ length: rng.int(1, 3) }, () => rng.int(100, 12_000_000)),
        increase: rng.int(1, 10_000_000),
      }),
      check: ({ taxYear, filingStatus, roundingMode, wages, topLevel, intBox9, divBox13, increase }) => {
        const base = {
          taxYear,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [wage(wages)],
          privateActivityBondInterestCents: topLevel,
          form1099Ints: [
            {
              id: "int",
              payer: "Synthetic bank",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: intBox9,
              box9PrivateActivityBondInterestCents: intBox9,
            },
          ],
        } satisfies TaxReturnInputDraft;
        const input = (extra: number | null): TaxReturnInputDraft => ({
          ...base,
          form1099Divs: divBox13.map((cents, index) =>
            toEngine1099Div(
              ExtractedForm1099DivSchema.parse({
                id: `div-${index}`,
                payer: "Synthetic fund",
                exemptInterestDividendsCents: cents + increase,
                box13SpecifiedPrivateActivityBondInterestCents: extra === null ? null : cents + (index === 0 ? extra : 0),
              }),
            ),
          ),
        });
        const initial = input(0);
        const lower = calculateReturn(initial);
        const upper = calculateReturn(input(increase));
        const blank = calculateReturn(input(null));
        const unrounded = topLevel + intBox9 + divBox13.reduce((sum, cents) => sum + cents, 0);
        const round = (cents: number) => (roundingMode === "wholeDollar" ? 100 * Math.round(cents / 100) : cents);
        expect(lower.federal.form6251?.privateActivityBondInterestCents).toBe(round(unrounded));
        expect(upper.federal.form6251?.privateActivityBondInterestCents).toBe(round(unrounded + increase));
        expect(lower.federal.taxExemptInterestCents).toBe(blank.federal.taxExemptInterestCents);
        expect(lower.federal.incomeTaxCents).toBe(blank.federal.incomeTaxCents);
        expect(upper.federal.form6251!.amtiCents).toBeGreaterThanOrEqual(lower.federal.form6251!.amtiCents);
        expect(upper.federal.amtCents).toBeGreaterThanOrEqual(lower.federal.amtCents);
        expect(scopeFences(initial, lower).reasons).toContainEqual(expect.objectContaining({ code: bondReview }));
        expect(scopeFences(initial, lower).manualSteps).not.toContainEqual(expect.objectContaining({ code: bondReview }));
        expect(scopeFences({ ...initial, privateActivityBondAmtConfirmed: true }, lower).reasons).not.toContainEqual(
          expect.objectContaining({ code: bondReview }),
        );
        expect([lower.invariants, upper.invariants, blank.invariants]).toEqual([[], [], []]);
      },
    });
  });

  it("requests manual review for a positive Box 13 amount that rounds to zero", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      form1099Divs: [
        {
          id: "div",
          payer: "Synthetic fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: 49,
          box13SpecifiedPrivateActivityBondInterestCents: 49,
        },
      ],
    };
    const result = calculateReturn(input);
    expect(result.federal.form6251).toBeUndefined();
    expect(scopeFences(input, result).reasons).toContainEqual(expect.objectContaining({ code: bondReview }));
    expect(scopeFences({ ...input, privateActivityBondAmtConfirmed: true }, result).reasons).not.toContainEqual(
      expect.objectContaining({ code: bondReview }),
    );
    expect(result.invariants).toEqual([]);
  });
});
