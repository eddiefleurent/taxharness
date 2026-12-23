import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { formatUsd } from "../../src/export/transfer-sheet.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { updateRowField } from "../../src/ui/review/review-edits.js";
import { SummaryCards } from "../../src/ui/review/SummaryCards.js";
import { lineEditTargets } from "../../src/ui/shared/provenance-edit-targets.js";
import { QBI_ANCHOR } from "../../src/ui/shared/review-anchor-registry.js";
import { makeRandomReturn, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

function makeCareReturn(rng: SeededRng) {
  const base = makeRandomReturn(rng);
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const w2s = (base.w2s ?? []).map((w2) => ({ ...w2, box10DependentCareBenefitsCents: rng.bool(0.5) ? rng.cents(0, 6_000) : 0 }));
  return {
    base: { ...base, taxYear, filingStatus, w2s, itemizedDeductionsCents: 0 } as TaxReturnInputDraft,
    expenses: rng.bool(0.8) ? rng.cents(0, 9_000) : 0,
    employer: rng.bool(0.3) ? rng.cents(0, 3_000) : 0,
    persons: rng.bool(0.7) ? rng.int(0, 4) : undefined,
    mfsException: rng.bool(0.5),
    primaryMonths: rng.int(0, 12),
    spouseMonths: rng.int(0, 12),
    tips: rng.bool(0.6) ? rng.cents(0, 30_000) : 0,
    overtime: rng.bool(0.6) ? rng.cents(0, 15_000) : 0,
    auto: rng.bool(0.5) ? rng.cents(0, 12_000) : 0,
    charity: rng.bool(0.5) ? rng.cents(0, 3_000) : 0,
    primary65: rng.bool(0.4),
    spouse65: rng.bool(0.4),
  };
}

type CareCase = ReturnType<typeof makeCareReturn>;

const OBBB_FIRST_TAX_YEAR = 2025;
const OBBB_NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR = 2026;

function applyEdits(c: CareCase): TaxReturnInputDraft {
  const obbbEmpty = !c.tips && !c.overtime && !c.auto && !c.charity && !c.primary65 && !c.spouse65;
  return {
    ...c.base,
    dependentCareExpensesCents: c.expenses,
    employerDependentCareBenefitsCents: c.employer,
    ...(c.persons === undefined ? {} : { dependentCareQualifyingPersons: c.persons }),
    dependentCareMfsException: c.mfsException,
    dependentCarePrimaryStudentOrDisabledMonths: c.primaryMonths,
    dependentCareSpouseStudentOrDisabledMonths: c.spouseMonths,
    ...(obbbEmpty
      ? {}
      : {
          obbbDeductions: {
            qualifiedTipsCents: c.tips,
            qualifiedOvertimeCents: c.overtime,
            primaryAge65OrOlder: c.primary65,
            spouseAge65OrOlder: c.spouse65,
            qualifiedAutoLoanInterestCents: c.auto,
            nonItemizerCharitableCashCents: c.charity,
          },
        }),
  };
}

describe("Form 2441, W-2 Box 10, and OBBB Schedule 1-A results", () => {
  it("Property: W-2 Box 10 amounts feed Form 2441 employer benefits exactly", () => {
    runProperty({
      name: "w2 box10 feeds form2441",
      runs: 40,
      baseSeed: 0x2441_0010,
      generate: (rng) => {
        const c = makeCareReturn(rng);
        return { c, index: rng.int(0, Math.max(0, (c.base.w2s?.length ?? 1) - 1)), box10: rng.cents(0, 5_000) };
      },
      check: ({ c, index, box10 }) => {
        let next = applyEdits(c);
        if ((next.w2s?.length ?? 0) > 0) next = updateRowField(next, "w2s", index, "box10DependentCareBenefitsCents", box10);
        expect(TaxReturnInputSchema.safeParse(next).success).toBe(true);
        const countedBox10 = sumSafeCents(
          (next.w2s ?? [])
            .filter((w) => next.filingStatus === "mfj" || w.owner !== "spouse")
            .map((w) => w.box10DependentCareBenefitsCents ?? 0),
        );
        const result = calculateReturn(next);
        const f2441 = result.federal.form2441;
        if (c.expenses === 0 && c.employer === 0 && countedBox10 === 0) {
          expect(f2441).toBeUndefined();
          expect(result.federal.childAndDependentCareCreditCents).toBe(0);
        } else {
          const expected = sumSafeCents([c.employer, countedBox10]);
          const actual = f2441?.employerDependentCareBenefitsCents ?? -1;
          if (next.roundingMode === "cents") expect(actual).toBe(expected);
          else expect(Math.abs(actual - expected)).toBeLessThanOrEqual(100);
          expect(result.federal.childAndDependentCareCreditCents).toBe(f2441?.creditCents);
        }
      },
    });
  });

  it("Property: OBBB deductions are $0 through 2024, exclude charity in 2025, and recompute live into SummaryCards", () => {
    runProperty({
      name: "obbb year gating and summary cards",
      runs: 60,
      baseSeed: 0x2441_0020,
      generate: makeCareReturn,
      check: (c) => {
        const next = applyEdits(c);
        const year = next.taxYear;
        const result = calculateReturn(next);
        const f = result.federal;
        const obbb = f.obbbDeductions;
        expect(f.obbbDeductionsCents).toBeGreaterThanOrEqual(0);
        if (year < OBBB_FIRST_TAX_YEAR) expect(f.obbbDeductionsCents).toBe(0);
        if (obbb) {
          expect(f.obbbDeductionsCents).toBe(obbb.totalDeductionCents);
          if (year < OBBB_NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR) expect(obbb.nonItemizerCharitableDeductionCents).toBe(0);
        }

        const summary = renderToStaticMarkup(createElement(SummaryCards, { result }));
        const charityCents = year >= OBBB_NON_ITEMIZER_CHARITY_FIRST_TAX_YEAR ? (obbb?.nonItemizerCharitableDeductionCents ?? 0) : 0;
        const scheduleOneACents = f.obbbDeductionsCents - charityCents;
        expect(summary.includes('data-testid="summary-obbb-card"')).toBe(scheduleOneACents > 0);
        expect(summary.includes('data-testid="summary-charity-card"')).toBe(charityCents > 0);
        expect(summary.includes('data-testid="summary-form2441-card"')).toBe(f.childAndDependentCareCreditCents > 0);
        if (scheduleOneACents > 0) expect(summary).toContain(`${formatUsd(scheduleOneACents)}</div><div class="meta">Tips`);
        if (charityCents > 0) expect(summary).toContain(`${formatUsd(charityCents)}</div><div class="meta">Cash gifts`);
        if (f.childAndDependentCareCreditCents > 0) expect(summary).toContain(formatUsd(f.childAndDependentCareCreditCents));
      },
    });
  });

  it("computes Form 2441 with W-2 Box 10 and OBBB deductions together and shows both summary cards", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "NC",
      w2s: [
        {
          id: "w2-a",
          employer: "Acme",
          owner: "primary",
          box1WagesCents: 4_000_000,
          box2FedWithheldCents: 300_000,
          box3SsWagesCents: 4_000_000,
          socialSecurityTaxWithheldCents: 248_000,
          box5MedicareWagesCents: 4_000_000,
          box6MedicareWithheldCents: 58_000,
          box10DependentCareBenefitsCents: 150_000,
        },
      ],
      dependentCareExpensesCents: 500_000,
      dependentCareQualifyingPersons: 1,
      obbbDeductions: {
        qualifiedTipsCents: 600_000,
        qualifiedOvertimeCents: 0,
        primaryAge65OrOlder: true,
        spouseAge65OrOlder: false,
        qualifiedAutoLoanInterestCents: 0,
        nonItemizerCharitableCashCents: 50_000,
      },
    };
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(result.federal.obbbDeductionsCents).toBeGreaterThan(0);
    const summary = renderToStaticMarkup(createElement(SummaryCards, { result }));
    expect(summary).toContain('data-testid="summary-form2441-card"');
    expect(summary).toContain('data-testid="summary-obbb-card"');
  });
});

describe("Form 1040 deduction line edit targets follow the line's meaning, not its number", () => {
  const trace = (line: string, label: string) => ({ form: "Form 1040", line, label, amountCents: 100, given: [], assumed: [], steps: [] });
  it.each([
    ["13a", "Additional deductions (Schedule 1-A)", "review-section-obbb"],
    ["13b", "Additional deductions (Schedule 1-A)", "review-section-obbb"],
    ["13b", "Qualified business income deduction (Form 8995)", QBI_ANCHOR],
    ["13a", "Qualified business income deduction (Form 8995)", QBI_ANCHOR],
  ])("line %s labelled %s opens %s", (line, label, anchor) => {
    const target = trace(line, label);
    expect(lineEditTargets(target, [target]).map((t) => t.anchor)).toEqual([anchor]);
  });
});
