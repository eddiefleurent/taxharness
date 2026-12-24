import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(
  state: string,
  wagesDollars: number,
  extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {},
): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id: extra.id ?? "w1",
    owner: extra.owner ?? "primary",
    employer: "Employer",
    state,
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: 0,
    ...extra,
  };
}

function child(age: number) {
  return { age, qualifyingChildUnder17: age < 17, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("State child and dependent care provisions with employer benefits (W-2 box 10)", () => {
  it("HI Schedule X Part II reduces both $10k/$20k cap and expenses by excluded box 10 benefits", () => {
    const oneChild = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "HI",
      roundingMode: "wholeDollar",
      w2s: [w2("HI", 40_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(14_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(6)] },
    });
    expect(oneChild.invariants).toEqual([]);
    expect(lineCents(oneChild.state.lines, "CDCC")).toBe(d(1_100));

    runProperty({
      name: "HI Schedule X Section B/C",
      runs: 25,
      baseSeed: 0x4849_2441,
      generate: (rng) => ({ persons: rng.pick([1, 2] as const), expensesDollars: rng.int(2_000, 22_000), box10Dollars: rng.int(0, 5_000) }),
      check: ({ persons, expensesDollars, box10Dollars }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "HI",
          roundingMode: "wholeDollar",
          w2s: [w2("HI", 40_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(6)) },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const cap = persons >= 2 ? 20_000 : 10_000;
        const line22 = Math.max(0, Math.min(expensesDollars - excluded, cap - excluded));
        const hiAgi = 40_000 + Math.max(0, box10Dollars - excluded);
        const rate = hiAgi <= 40_000 ? 0.22 : hiAgi <= 45_000 ? 0.21 : 0.2;
        expect(lineCents(res.state.lines, "CDCC")).toBe(d(Math.round(line22 * rate)));
      },
    });
  });

  it("ID Form 39R Part B Line 6 reduces both expenses and $12,000 cap by Form 2441 excluded benefits", () => {
    const base = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "ID",
      roundingMode: "wholeDollar",
      w2s: [w2("ID", 60_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const expBound = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "ID",
      roundingMode: "wholeDollar",
      w2s: [w2("ID", 60_000, { box10DependentCareBenefitsCents: d(4_000) })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(base.state.taxableIncomeCents - expBound.state.taxableIncomeCents).toBe(d(6_000));

    const capBound = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "ID",
      roundingMode: "wholeDollar",
      w2s: [w2("ID", 60_000, { box10DependentCareBenefitsCents: d(4_000) })],
      dependentCareExpensesCents: d(15_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(base.state.taxableIncomeCents - capBound.state.taxableIncomeCents).toBe(d(8_000));

    runProperty({
      name: "ID Form 39R Line 6 worksheet",
      runs: 25,
      baseSeed: 0x4944_2441,
      generate: (rng) => ({ expensesDollars: rng.int(2_000, 16_000), box10Dollars: rng.int(0, 5_000) }),
      check: ({ expensesDollars, box10Dollars }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "ID",
          roundingMode: "wholeDollar",
          w2s: [w2("ID", 60_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: 2,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const taxableAdd = Math.max(0, box10Dollars - excluded);
        const expectedDeduction = Math.max(0, Math.min(expensesDollars - excluded, 12_000 - excluded));
        expect(base.state.taxableIncomeCents + d(taxableAdd) - res.state.taxableIncomeCents).toBe(d(expectedDeduction));
      },
    });
  });

  it("VA Schedule ADJ Code 101 deducts Form 2441 Line 6 (net of excluded employer benefits)", () => {
    const capReduced = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: "wholeDollar",
      w2s: [w2("VA", 80_000, { box10DependentCareBenefitsCents: d(4_000) })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(lineCents(capReduced.state.lines, "13")).toBe(d(2_000));

    const expReduced = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      roundingMode: "wholeDollar",
      w2s: [w2("VA", 80_000, { box10DependentCareBenefitsCents: d(1_000) })],
      dependentCareExpensesCents: d(2_500),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(lineCents(expReduced.state.lines, "13")).toBe(d(1_500));

    runProperty({
      name: "VA Code 101 matches Form 2441 Line 6",
      runs: 25,
      baseSeed: 0x5641_2441,
      generate: (rng) => ({ persons: rng.pick([1, 2] as const), expensesDollars: rng.int(1_000, 10_000), box10Dollars: rng.int(0, 5_000) }),
      check: ({ persons, expensesDollars, box10Dollars }) => {
        const res = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "VA",
          roundingMode: "wholeDollar",
          w2s: [w2("VA", 80_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const cap = persons >= 2 ? 6_000 : 3_000;
        const expectedLine6 = Math.max(0, Math.min(expensesDollars - excluded, cap - excluded));
        expect(lineCents(res.state.lines, "13")).toBe(d(expectedLine6));
      },
    });
  });

  it("MD Form 502 Line 9 subtracts Form 2441 Line 6 (net of excluded employer benefits)", () => {
    const base = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      roundingMode: "wholeDollar",
      w2s: [w2("MD", 80_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const capReduced = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      roundingMode: "wholeDollar",
      w2s: [w2("MD", 80_000, { box10DependentCareBenefitsCents: d(4_000) })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(lineCents(base.state.lines, "16") - lineCents(capReduced.state.lines, "16")).toBe(d(2_000));

    runProperty({
      name: "MD Form 502 Line 9 matches Form 2441 Line 6",
      runs: 25,
      baseSeed: 0x4d44_2441,
      generate: (rng) => ({ persons: rng.pick([1, 2] as const), expensesDollars: rng.int(1_000, 10_000), box10Dollars: rng.int(0, 5_000) }),
      check: ({ persons, expensesDollars, box10Dollars }) => {
        const noCare = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "MD",
          roundingMode: "wholeDollar",
          w2s: [w2("MD", 80_000)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const withCare = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "MD",
          roundingMode: "wholeDollar",
          w2s: [w2("MD", 80_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const cap = persons >= 2 ? 6_000 : 3_000;
        const expectedLine6 = Math.max(0, Math.min(expensesDollars - excluded, cap - excluded));
        const taxableDelta = Math.max(0, box10Dollars - excluded);
        expect(lineCents(noCare.state.lines, "16") + d(taxableDelta) - lineCents(withCare.state.lines, "16")).toBe(d(expectedLine6));
      },
    });
  });

  it("WI Schedule WI-2441 subtracts excluded W-2 box 10 benefits from Line 3 expenses without reducing the $10k/$20k cap", () => {
    const base1 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 60_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    const oneChildWithFsa = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 60_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(10_000),
      dependentCareQualifyingPersons: 1,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5)] },
    });
    expect(oneChildWithFsa.federal.childAndDependentCareCreditCents).toBe(0);
    expect(base1.state.totalTaxCents - oneChildWithFsa.state.totalTaxCents).toBe(d(1_000));

    const base2 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 80_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const twoChildrenBelowCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 80_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(12_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(base2.state.totalTaxCents - twoChildrenBelowCap.state.totalTaxCents).toBe(d(1_400));

    const twoChildrenUnreducedCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 100_000, { box10DependentCareBenefitsCents: d(5_000) })],
      dependentCareExpensesCents: d(22_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const base100k = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      w2s: [w2("WI", 100_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(base100k.state.totalTaxCents - twoChildrenUnreducedCap.state.totalTaxCents).toBe(d(3_400));

    runProperty({
      name: "WI Schedule WI-2441 Line 5/6 with box 10",
      runs: 25,
      baseSeed: 0x5749_2441,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025] as const satisfies readonly TaxYear[]),
        persons: rng.pick([1, 2] as const),
        expensesDollars: rng.int(1_000, 24_000),
        box10Dollars: rng.int(0, 5_000),
      }),
      check: ({ taxYear, persons, expensesDollars, box10Dollars }) => {
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const taxableAdd = Math.max(0, box10Dollars - excluded);
        const noCareSameAgi = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "WI",
          roundingMode: "wholeDollar",
          w2s: [w2("WI", 100_000 + taxableAdd)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const withCare = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "WI",
          roundingMode: "wholeDollar",
          w2s: [w2("WI", 100_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const cap = persons >= 2 ? 20_000 : 10_000;
        const line6 = Math.min(Math.max(0, expensesDollars - excluded), cap);
        const expectedCredit = Math.round(line6 * 0.2);
        expect(noCareSameAgi.state.totalTaxCents - withCare.state.totalTaxCents).toBe(d(expectedCredit));
      },
    });
  });

  it("SC SC1040 Line 11 reduces both federal dollar cap and expenses by excluded W-2 box 10 benefits (7% of Form 2441 expense)", () => {
    const base = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "wholeDollar",
      w2s: [w2("SC", 80_000)],
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    const expBound = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "wholeDollar",
      w2s: [w2("SC", 80_000, { box10DependentCareBenefitsCents: d(3_000) })],
      dependentCareExpensesCents: d(4_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(expBound.invariants).toEqual([]);
    expect(base.state.totalTaxCents - expBound.state.totalTaxCents).toBe(d(70));

    const capBound = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "wholeDollar",
      w2s: [w2("SC", 80_000, { box10DependentCareBenefitsCents: d(2_000) })],
      dependentCareExpensesCents: d(8_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(capBound.invariants).toEqual([]);
    expect(base.state.totalTaxCents - capBound.state.totalTaxCents).toBe(d(280));

    runProperty({
      name: "SC SC1040 Line 11 with W-2 box 10 employer benefits",
      runs: 30,
      baseSeed: 0x5343_2441,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025] as const satisfies readonly TaxYear[]),
        persons: rng.pick([1, 2] as const),
        expensesDollars: rng.int(1_000, 10_000),
        box10Dollars: rng.int(0, 5_000),
      }),
      check: ({ taxYear, persons, expensesDollars, box10Dollars }) => {
        const excluded = Math.min(box10Dollars, expensesDollars, 5_000);
        const taxableAdd = Math.max(0, box10Dollars - excluded);
        const noCareSameAgi = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "SC",
          roundingMode: "wholeDollar",
          w2s: [w2("SC", 80_000 + taxableAdd)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const withCare = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "SC",
          roundingMode: "wholeDollar",
          w2s: [w2("SC", 80_000, { box10DependentCareBenefitsCents: d(box10Dollars) })],
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(5)) },
        });
        const cap = persons >= 2 ? 6_000 : 3_000;
        const form2441Eligible = Math.min(Math.max(0, expensesDollars - excluded), Math.max(0, cap - excluded));
        const expectedCredit = Math.round(form2441Eligible * 0.07);
        expect(noCareSameAgi.state.totalTaxCents - withCare.state.totalTaxCents).toBe(d(expectedCredit));
      },
    });
  });
});
