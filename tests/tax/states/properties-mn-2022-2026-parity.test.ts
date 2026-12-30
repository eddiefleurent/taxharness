import { describe, expect, it } from "vitest";
import { RESIDENCY_FORM_SOURCES } from "../../../src/export/states/acroform-packet-residency-sources.js";
import { mapMnM1FieldsPyNr } from "../../../src/export/states/pynr-mn-ut-field-maps.js";
import { MN_M1NR_FIELDS, mapMnM1NrFields } from "../../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { MN_M1_FIELDS, mapMnM1Fields } from "../../../src/export/states/wi-mn-field-maps.js";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const CREDIT_YEARS = [2023, 2024, 2025, 2026] as const;
const d = (dollars: number): number => Math.round(dollars * 100);

function wages(dollars: number, extra: { owner?: "primary" | "spouse"; state?: string } = {}) {
  const { owner = "primary", state = "MN" } = extra;
  return {
    id: `w-${owner}-${state}-${dollars}`,
    owner,
    employer: "Synthetic Employer",
    state,
    box1WagesCents: d(dollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(dollars),
  };
}

function draft(taxYear: TaxYear, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  return { taxYear, state: "MN", filingStatus: "single", roundingMode: "cents", ...extra };
}

type StateRow = TaxCalculationResult["state"];
const line = (state: Pick<StateRow, "lines">, id: string): number => state.lines.find((row) => row.line === id)?.amountCents ?? 0;

function refundableCreditsUsed(state: StateRow): number {
  const tax = line(state, "10") + line(state, "M1MT") + line(state, "8") - line(state, "M1MA");
  return tax - state.totalTaxCents + (state.refundableCreditsCents ?? 0);
}

function allocated(input: TaxReturnInputDraft, residency: "part_year" | "nonresident", sourceDollars: number) {
  const result = calculateReturn({ ...input, partYearStates: [{ state: "MN", residency, stateSourceIncomeCents: d(sourceDollars) }] });
  return result.stateReturns!.find((row) => row.code === "MN")!;
}

const child = (age: number, id = `c${age}`) => ({ id, name: "Child", age, qualifyingChildUnder17: age < 17 });
const roster = (...ages: number[]) => ({ federalDependentCredits: { dependents: ages.map((age, index) => child(age, `c${index}`)) } });

describe("Minnesota Form M1 parity with the 2022-2026 schedules", () => {
  it("uses the 2022 Minnesota standard deduction of $12,900 rather than the federal amount", () => {
    const expected = { single: 12_900, mfs: 12_900, hoh: 19_400, mfj: 25_800 } as const;
    for (const filingStatus of ["single", "mfs", "hoh", "mfj"] as const) {
      const { state } = calculateReturn(draft(2022, { filingStatus, w2s: [wages(60_000)] }));
      expect(line(state, "4")).toBe(d(expected[filingStatus]));
      expect(state.taxableIncomeCents).toBe(d(60_000 - expected[filingStatus]));
    }
  });

  it("computes the 2022 working family credit from the Schedule M1WFC table", () => {
    const published = [
      [9_350, 0, 293],
      [9_350, 1, 874],
      [9_350, 2, 1_029],
      [9_350, 3, 1_169],
      [45_050, 3, 951],
    ] as const;
    for (const [income, children, credit] of published) {
      const { state } = calculateReturn(
        draft(2022, { primaryAge: 40, w2s: [wages(income)], ...roster(...Array.from({ length: children }, () => 8)) }),
      );
      expect(refundableCreditsUsed(state)).toBe(d(credit));
    }
    const joint = calculateReturn(draft(2022, { filingStatus: "mfj", primaryAge: 40, spouseAge: 40, w2s: [wages(45_050)], ...roster(8) }));
    expect(refundableCreditsUsed(joint.state)).toBe(d(297));
  });

  it("applies the $970 amount for one qualifying older child in 2024", () => {
    const { state } = calculateReturn(draft(2024, { primaryAge: 45, w2s: [wages(9_220)], ...roster(18) }));
    expect(refundableCreditsUsed(state)).toBe(d(368.8 + 970));
  });

  it("phases out the Schedule M1CWFC credit on earned income net of half of self-employment tax", () => {
    runProperty({
      name: "M1CWFC lines 1 through 15 for sole proprietors",
      runs: 40,
      baseSeed: 0x4d_4e_01,
      generate: (rng) => ({ taxYear: rng.pick(CREDIT_YEARS), profit: rng.int(20_000, 60_000), children: rng.int(1, 3) }),
      check: ({ taxYear, profit, children }) => {
        const result = calculateReturn(
          draft(taxYear, { primaryAge: 40, scheduleCNetProfitCents: d(profit), ...roster(...Array.from({ length: children }, () => 9)) }),
        );
        const line2 = result.federal.agiCents;
        const form = {
          2023: { line3: 8_750, line11: 29_500, perChild: 1_750 },
          2024: { line3: 9_220, line11: 31_090, perChild: 1_750 },
          2025: { line3: 9_480, line11: 31_950, perChild: 1_750 },
          2026: { line3: 9_690, line11: 32_680, perChild: 1_800 },
        }[taxYear];
        const line9 = Math.min(line2, d(form.line3)) * 0.04 + children * d(form.perChild);
        const line15 = Math.max(0, line9 - Math.max(0, line2 - d(form.line11)) * 0.12);
        expect(Math.abs(refundableCreditsUsed(result.state) - line15)).toBeLessThanOrEqual(2);
      },
    });
  });

  it("denies the child and working family credits when an eligibility test on the schedule fails", () => {
    const limits = { 2022: 10_300, 2023: 11_000, 2024: 11_600, 2025: 11_950, 2026: 12_200 } as const;
    for (const taxYear of YEARS) {
      const base = draft(taxYear, { primaryAge: 40, w2s: [wages(10_000)], ...roster(8) });
      const interest = (dollars: number) => ({ form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(dollars) }] });
      const used = (input: TaxReturnInputDraft) => refundableCreditsUsed(calculateReturn(input).state);
      expect(used({ ...base, ...interest(limits[taxYear]) })).toBeGreaterThan(0);
      expect(used({ ...base, ...interest(limits[taxYear] + 1) })).toBe(0);
      expect(used({ ...base, filingStatus: "mfs" })).toBe(0);
      expect(
        used({ ...base, filingStatus: "mfs", earnedIncomeCredit: { qualifyingChildrenCount: 1, mfsSeparatedSpouseException: true } }),
      ).toBeGreaterThan(0);
      const childless = (age: number, extra: Partial<TaxReturnInputDraft> = {}) =>
        used(draft(taxYear, { primaryAge: age, w2s: [wages(6_000)], ...extra }));
      expect([18, 19, 64, 65].map((age) => childless(age) > 0)).toEqual([false, true, true, false]);
      expect(childless(22, { primaryClaimable: true })).toBe(0);
    }
  });

  it("follows Schedule M1CD lines 7 through 13", () => {
    const threshold = { 2022: 55_300, 2023: 59_210, 2024: 62_410, 2025: 64_150, 2026: 65_610 } as const;
    runProperty({
      name: "Schedule M1CD",
      runs: 120,
      baseSeed: 0x4d_4e_02,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        agi: rng.int(14_000, 90_000),
        persons: rng.pick([1, 2] as const),
        expenses: rng.int(500, 7_000),
      }),
      check: ({ taxYear, agi, persons, expenses }) => {
        const base = draft(taxYear, { primaryAge: 70, w2s: [wages(agi)] });
        const care = { dependentCareExpensesCents: d(expenses), dependentCareQualifyingPersons: persons };
        const without = calculateReturn(base).state;
        const withCare = calculateReturn({ ...base, ...care }).state;
        const line4 = Math.min(expenses, persons * 3_000);
        const line6 = 35 - Math.min(15, Math.max(0, Math.ceil((agi - 15_000) / 2_000)));
        const line7 = d(line4 * line6) / 100;
        const line8 = d(persons * 600) - d(agi - threshold[taxYear]) * 0.05;
        const line9 = agi <= threshold[taxYear] ? line7 : Math.max(0, Math.min(line7, line8));
        expect(Math.abs(refundableCreditsUsed(withCare) - refundableCreditsUsed(without) - line9)).toBeLessThanOrEqual(1);
      },
    });
  });

  it("allocates the dependent care credit by Minnesota earned income for nonresidents and part-year residents", () => {
    const input = draft(2024, {
      primaryAge: 70,
      w2s: [wages(20_000), wages(30_000, { state: "IA" })],
      form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(10_000) }],
      dependentCareExpensesCents: d(3_000),
      dependentCareQualifyingPersons: 1,
    });
    const { dependentCareExpensesCents: _expenses, dependentCareQualifyingPersons: _persons, ...noCare } = input;
    for (const residency of ["nonresident", "part_year"] as const) {
      const before = allocated(noCare, residency, 20_000);
      const after = allocated(input, residency, 20_000);
      expect(before.totalTaxCents - after.totalTaxCents).toBe(d(600 * 0.4));
    }
  });

  it("keeps taxable Social Security in the Schedule M1NR denominator after 2023", () => {
    for (const taxYear of YEARS) {
      const input = draft(taxYear, {
        primaryAge: 68,
        w2s: [wages(40_000)],
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000) }],
      });
      const { federal, state } = calculateReturn(input);
      const subtraction = line(state, "3a");
      expect(subtraction).toBeGreaterThan(0);
      const row = allocated(input, "part_year", 40_000);
      const line29 = federal.agiCents - (taxYear <= 2023 ? subtraction : 0);
      expect(line(row, "M1NR 26")).toBe(line29);
      expect(row.apportionmentRatio).toBeCloseTo(d(40_000) / line29, 5);
    }
  });

  it("leaves the charitable subtraction out of the Schedule M1NR denominator", () => {
    const input = draft(2025, { w2s: [wages(80_000)], obbbDeductions: { nonItemizerCharitableCashCents: d(5_000) } });
    expect(line(calculateReturn(input).state, "3b")).toBeGreaterThan(0);
    expect(line(allocated(input, "part_year", 40_000), "M1NR 26")).toBe(d(80_000));
  });

  it("gives nonresidents the marriage credit share on Schedule M1MA line 21", () => {
    const input = draft(2024, { filingStatus: "mfj", w2s: [wages(60_000), wages(60_000, { owner: "spouse" })] });
    const full = line(calculateReturn(input).state, "M1MA");
    expect(full).toBeGreaterThan(0);
    for (const residency of ["nonresident", "part_year"] as const) {
      expect(line(allocated(input, residency, 60_000), "M1MA")).toBe(Math.round(full / 2));
    }
  });

  it("owes no tax when part-year Minnesota income is below the filing minimum but still prorates the refundable credit", () => {
    const minimum = { 2022: 12_900, 2023: 13_825, 2024: 14_575, 2025: 14_950, 2026: 15_300 } as const;
    for (const taxYear of YEARS) {
      const input = draft(taxYear, { primaryAge: 70, w2s: [wages(100_000)] });
      for (const residency of ["nonresident", "part_year"] as const) {
        expect(allocated(input, residency, minimum[taxYear] - 1).totalTaxCents).toBe(0);
        expect(allocated(input, residency, minimum[taxYear]).totalTaxCents).toBeGreaterThan(0);
      }
      const family = draft(taxYear, { primaryAge: 40, w2s: [wages(20_000)], ...roster(8) });
      expect(allocated(family, "part_year", 10_000).refundableCreditsCents ?? 0).toBeGreaterThan(d(500));
    }
  });

  it("subtracts a taxable state income tax refund on Form M1 line 6", () => {
    for (const taxYear of YEARS) {
      const base = draft(taxYear, { w2s: [wages(80_000)] });
      const input: TaxReturnInputDraft = {
        ...base,
        form1099Gs: [{ id: "g", payerName: "State", box2StateLocalRefundCents: d(1_200), box3RefundYear: taxYear - 1 }],
        priorYearItemizedDeductions: true,
        priorYearSaltPaidCents: d(9_000),
        priorYearItemizedExcessOverStandardCents: d(9_000),
      };
      const result = calculateReturn(input);
      expect(result.federal.agiCents).toBe(d(81_200));
      expect(result.state.taxableIncomeCents).toBe(calculateReturn(base).state.taxableIncomeCents);
      const text = mapMnM1Fields(input, result.state, result).text;
      expect(text[MN_M1_FIELDS.stateRefund]).toBe("1200");
      expect(Number(text[MN_M1_FIELDS.afterAdditions]) - Number(text[MN_M1_FIELDS.totalSubtractions])).toBe(
        result.state.taxableIncomeCents / 100,
      );
    }
  });

  it("prints full-year Form M1 lines 4 through 10 for part-year filers and nonresidents", () => {
    for (const residency of ["part_year", "nonresident"] as const) {
      for (const source of [40_000, 5_000]) {
        const entry = { state: "MN" as const, residency, stateSourceIncomeCents: d(source) };
        const input: TaxReturnInputDraft = {
          ...draft(2025, { w2s: [wages(80_000)], obbbDeductions: { nonItemizerCharitableCashCents: d(2_500) } }),
          form1099Gs: [{ id: "g", payerName: "State", box2StateLocalRefundCents: d(1_200), box3RefundYear: 2024 }],
          priorYearItemizedDeductions: true,
          priorYearSaltPaidCents: d(9_000),
          priorYearItemizedExcessOverStandardCents: d(9_000),
          partYearStates: [entry],
        };
        const result = calculateReturn(input);
        const row = result.stateReturns!.find((item) => item.code === "MN")!;
        const m1 = mapMnM1FieldsPyNr(input, row, result, entry).text;
        const m1nr = mapMnM1NrFields(input, row, result, entry).text;
        expect(m1[MN_M1_FIELDS.deduction]).toBe("14950");
        expect(m1[MN_M1_FIELDS.stateRefund]).toBe("1200");
        expect(m1[MN_M1_FIELDS.subtractions]).toBe("1000");
        expect(m1[MN_M1_FIELDS.taxableIncome]).toBe(String(81_200 - 14_950 - 1_200 - 1_000));
        expect(m1nr[MN_M1NR_FIELDS.worldwideAgi]).toBe("81200");
        expect(m1nr[MN_M1NR_FIELDS.mnAgi]).toBe(source === 5_000 ? "0" : "40000");
        expect(Number(m1nr[MN_M1NR_FIELDS.formM1Line12])).toBe(Number(m1[MN_M1_FIELDS.tax]));
      }
    }
  });

  it("subtracts all income on Form M1 when a North Dakota resident has only exempt Minnesota wages", () => {
    const entries = [
      { state: "ND" as const, residency: "full_year" as const },
      { state: "MN" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(60_000) },
    ];
    const input: TaxReturnInputDraft = {
      ...draft(2025, { w2s: [wages(60_000)] }),
      state: "ND",
      partYearStates: entries,
      form1099Gs: [{ id: "g", payerName: "State", box2StateLocalRefundCents: d(1_200), box3RefundYear: 2024 }],
      priorYearItemizedDeductions: true,
      priorYearSaltPaidCents: d(9_000),
      priorYearItemizedExcessOverStandardCents: d(9_000),
    };
    const result = calculateReturn(input);
    const row = result.stateReturns!.find((item) => item.code === "MN")!;
    expect(row.totalTaxCents).toBe(0);
    const m1 = mapMnM1FieldsPyNr(input, row, result, entries[1]).text;
    expect(m1[MN_M1_FIELDS.afterAdditions]).toBe("61200");
    expect(m1[MN_M1_FIELDS.subtractions]).toBe("60000");
    expect(m1[MN_M1_FIELDS.totalSubtractions]).toBe("61200");
    expect(m1[MN_M1_FIELDS.stateRefund]).toBe("1200");
    expect(m1[MN_M1_FIELDS.taxableIncome]).toBe("0");
  });

  it("compares an imported Schedule M1NR line 28 with the amount that prints there", () => {
    for (const source of [5_000, 40_000]) {
      const entry = { state: "MN" as const, residency: "nonresident" as const, stateSourceIncomeCents: d(source) };
      const input: TaxReturnInputDraft = { ...draft(2025, { w2s: [wages(80_000)] }), partYearStates: [entry] };
      const result = calculateReturn(input);
      const row = result.stateReturns!.find((item) => item.code === "MN")!;
      const imported = RESIDENCY_FORM_SOURCES.find((form) => form.key === "mn_m1nr")!.lines.find(
        (item) => item.field === MN_M1NR_FIELDS.mnAgi,
      )!;
      expect(mapMnM1NrFields(input, row, result, entry).text[MN_M1NR_FIELDS.mnAgi]).toBe(String(line(row, imported.line) / 100));
    }
  });

  it("limits the standard deduction of a filer another taxpayer can claim", () => {
    const worksheet = { 2022: [1_150, 350], 2023: [1_200, 350], 2024: [1_300, 400], 2025: [1_250, 350], 2026: [1_300, 350] } as const;
    for (const taxYear of YEARS) {
      const [minimum, addon] = worksheet[taxYear];
      for (const earned of [0, 5_000]) {
        const { state } = calculateReturn(
          draft(taxYear, {
            primaryClaimable: true,
            w2s: earned > 0 ? [wages(earned)] : [],
            form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: d(9_000) }],
          }),
        );
        expect(line(state, "4")).toBe(d(Math.max(minimum, earned + addon)));
        expect(state.taxableIncomeCents).toBe(d(9_000 + earned - Math.max(minimum, earned + addon)));
      }
    }
  });

  it("adds the student loan interest deduction back in the Social Security worksheet", () => {
    const input = draft(2022, {
      primaryAge: 70,
      w2s: [wages(55_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000) }],
      studentLoanInterest: { interestPaidCents: d(1_000) },
    });
    const { federal, state } = calculateReturn(input);
    const deduction = federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0;
    expect(deduction).toBeGreaterThan(0);
    const provisional = federal.agiCents - d(24_000 * 0.85) + d(12_000) + deduction;
    expect(line(state, "3a")).toBe(Math.round(d(4_260) - 0.2 * (provisional - d(64_670))));
  });

  it("denies mortgage interest and property tax on Schedule M1MT", () => {
    const input = draft(2024, {
      w2s: [wages(200_000)],
      isoBargainElementCents: d(150_000),
      scheduleA: { mortgageInterestCents: d(20_000), realEstateTaxesCents: d(8_000), charitableCashCents: d(6_000) },
    });
    const { state } = calculateReturn(input);
    const line17 = 200_000 + 150_000 - 6_000;
    const exemption = 69_530 - 0.25 * (line17 - 112_500);
    const tentative = (line17 - exemption) * 0.0675;
    expect(line(state, "M1MT")).toBe(d(tentative) - line(state, "10"));
  });
});
