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

  it("TY2026 CA, MN, HI, and AR apply pre-OBBBA $5,000 ($2,500 MFS) IRC 129 add-back and credit cap", () => {
    const caZeroedFederal = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "CA",
      roundingMode: "wholeDollar",
      w2s: [
        w2("CA", 50_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(6_000) }),
        w2("CA", 40_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(6_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(caZeroedFederal.invariants).toEqual([]);
    expect(caZeroedFederal.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineCents(caZeroedFederal.state.lines, "40")).toBe(d(68));
    expect(lineCents(caZeroedFederal.state.lines, "Sch CA 1e")).toBe(d(1_000));

    const mnZeroedFederal = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      roundingMode: "wholeDollar",
      w2s: [
        w2("MN", 30_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("MN", 30_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
    });
    expect(mnZeroedFederal.invariants).toEqual([]);
    expect(mnZeroedFederal.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineCents(mnZeroedFederal.state.lines, "M1M-129")).toBe(d(2_500));
    expect(lineCents(mnZeroedFederal.state.lines, "22")).toBe(d(200));

    const hiZeroedFederal = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "HI",
      roundingMode: "wholeDollar",
      w2s: [
        w2("HI", 45_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("HI", 45_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(12_000),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(hiZeroedFederal.invariants).toEqual([]);
    expect(hiZeroedFederal.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineCents(hiZeroedFederal.state.lines, "IRC129-ADD")).toBe(d(2_500));
    expect(lineCents(hiZeroedFederal.state.lines, "CDCC")).toBe(d(1_050));

    const arZeroedFederal = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "AR",
      roundingMode: "wholeDollar",
      w2s: [
        w2("AR", 45_000, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(7_500) }),
        w2("AR", 45_000, { id: "s", owner: "spouse" }),
      ],
      dependentCareExpensesCents: d(7_500),
      dependentCareQualifyingPersons: 2,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [child(5), child(8)] },
    });
    expect(arZeroedFederal.invariants).toEqual([]);
    expect(arZeroedFederal.federal.childAndDependentCareCreditCents).toBe(0);
    expect(lineCents(arZeroedFederal.state.lines, "IRC129-ADD")).toBe(d(2_500));
    expect(lineCents(arZeroedFederal.state.lines, "7")).toBe(d(29 * 4 + 40));

    runProperty({
      name: "TY2026 CA, MN, HI, AR match $5,000/$2,500-cap equivalent across MFJ, Single, and MFS",
      runs: 60,
      baseSeed: 0x2026_0129,
      generate: (rng) => {
        const state = rng.pick(["CA", "MN", "HI", "AR"] as const);
        const mode = rng.pick(["mfj", "single", "mfs", "mfs_exception"] as const);
        const filingStatus = mode === "mfs_exception" ? "mfs" : mode;
        const mfsException = mode === "mfs_exception";
        const preObbbaCap = filingStatus === "mfs" && !mfsException ? 2_500 : 5_000;
        const federalCap = filingStatus === "mfs" && !mfsException ? 3_750 : 7_500;
        const excessDollars = rng.int(50, Math.floor((federalCap - preObbbaCap) / 2)) * 2;
        const box10Dollars = preObbbaCap + excessDollars;
        const persons = rng.pick([1, 2] as const);
        const expensesDollars = rng.int(box10Dollars, box10Dollars + 8_000);
        const primaryWagesDollars = state === "MN" ? rng.int(26_000, 30_000) : rng.int(42_000, 52_000);
        const spouseWagesDollars = filingStatus === "mfj" ? (state === "MN" ? rng.int(26_000, 30_000) : rng.int(34_000, 40_000)) : 0;
        return {
          state,
          filingStatus,
          mfsException,
          preObbbaCap,
          box10Dollars,
          persons,
          expensesDollars,
          primaryWagesDollars:
            filingStatus === "mfj" ? primaryWagesDollars : state === "MN" ? rng.int(52_000, 60_000) : rng.int(76_000, 90_000),
          spouseWagesDollars,
        };
      },
      check: ({
        state,
        filingStatus,
        mfsException,
        preObbbaCap,
        box10Dollars,
        persons,
        expensesDollars,
        primaryWagesDollars,
        spouseWagesDollars,
      }) => {
        const excessDollars = box10Dollars - preObbbaCap;
        const buildW2s = (box10: number) => [
          w2(state, primaryWagesDollars, { id: "p", owner: "primary", box10DependentCareBenefitsCents: d(box10) }),
          ...(filingStatus === "mfj" ? [w2(state, spouseWagesDollars, { id: "s", owner: "spouse" })] : []),
        ];
        const shared: Omit<TaxReturnInputDraft, "w2s"> = {
          taxYear: 2026,
          filingStatus,
          state,
          roundingMode: "wholeDollar",
          dependentCareExpensesCents: d(expensesDollars),
          dependentCareQualifyingPersons: persons,
          dependentCareMfsException: mfsException,
          ...(state === "MN"
            ? {}
            : { federalDependentCredits: { primaryTin: "work_ssn", dependents: Array.from({ length: persons }, () => child(6)) } }),
        };
        const withExcessFsa = calculateReturn({ ...shared, w2s: buildW2s(box10Dollars) });
        const cappedEquivalent = calculateReturn({
          ...shared,
          w2s: buildW2s(preObbbaCap),
          form1099Ints: [
            {
              id: "i1",
              owner: filingStatus === "mfj" ? "joint" : "primary",
              payer: "Bank",
              box1InterestCents: d(excessDollars),
              box3UsTreasuryInterestCents: 0,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            },
          ],
        });
        expect(withExcessFsa.invariants).toEqual([]);
        expect(cappedEquivalent.invariants).toEqual([]);
        expect(withExcessFsa.state.taxableIncomeCents).toBe(cappedEquivalent.state.taxableIncomeCents);
        expect(withExcessFsa.state.totalTaxCents).toBe(cappedEquivalent.state.totalTaxCents);
        expect(withExcessFsa.state.refundableCreditsCents ?? 0).toBe(cappedEquivalent.state.refundableCreditsCents ?? 0);
      },
    });
  });
});
