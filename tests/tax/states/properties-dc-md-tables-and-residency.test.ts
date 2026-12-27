import { describe, expect, it } from "vitest";
import { mapVa760PyFields, VA_760PY_FIELDS } from "../../../src/export/states/va-pynr-field-maps.js";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { DC_D40_PRINTED_COLUMNS, DC_D40_TAX_TABLE_SOURCE } from "../../fixtures/dc-d40-tax-table-2025.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

type Draft = TaxReturnInputDraft;
type Row = { line: string; amountCents: number };

const usd = (dollars: number) => dollars * 100;
const lineAmount = (lines: readonly Row[], line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;
const DC_STANDARD: Record<TaxYear, number> = { 2022: 12_950, 2023: 13_850, 2024: 14_600, 2025: 15_000, 2026: 15_000 };

const single = (state: "DC" | "MD" | "VA", taxYear: TaxYear, wages: number, extra: Partial<Draft> = {}): Draft => ({
  taxYear,
  filingStatus: "single",
  state,
  roundingMode: "wholeDollar",
  primaryAge: 40,
  w2s: [{ id: "w", owner: "primary", employer: "Co", state, box1WagesCents: usd(wages), box2FedWithheldCents: 0 }],
  ...extra,
});

const PRINTED_DC_ROWS = [
  [49, 0],
  [50, 3],
  [2_500, 101],
  [9_950, 399],
  [10_000, 402],
  [20_049, 1_002],
  [40_000, 2_202],
  [44_950, 2_523],
  [57_500, 3_339],
  [59_999, 3_498],
  [60_000, 3_501],
  [60_050, 3_505],
  [62_500, 3_714],
  [69_950, 4_347],
  [75_000, 4_776],
  [89_999, 6_047],
  [100_000, 6_901],
  [100_001, 6_900],
] as const;

const PRINTED_DC_TABLE = new Map(
  DC_D40_PRINTED_COLUMNS.flatMap(([first, column]) => column.split(" ").map((tax, row) => [first + 50 * row, Number(tax)] as const)),
);
const PRINTED_DC_INCOMES = [...PRINTED_DC_TABLE.keys()];

describe("DC D-40 tax tables for taxable income of $100,000 or less", () => {
  it.each(TAX_YEARS)("matches rows printed in the D-40 booklet for %i", (year) => {
    for (const [taxable, tax] of PRINTED_DC_ROWS) {
      expect(calculateReturn(single("DC", year, DC_STANDARD[year] + taxable)).state.totalTaxCents).toBe(usd(tax));
    }
  });

  it("charges the printed tax anywhere in a $50 row (property)", () => {
    expect(PRINTED_DC_TABLE.size).toBe(601);
    for (const [row, tax] of PRINTED_DC_TABLE) {
      expect(calculateReturn(single("DC", 2025, DC_STANDARD[2025] + row)).state.totalTaxCents, DC_D40_TAX_TABLE_SOURCE).toBe(usd(tax));
    }
    runProperty({
      name: "DC printed tax table",
      runs: 200,
      baseSeed: 0xdc_0050,
      generate: (rng) => {
        const row = rng.pick(PRINTED_DC_INCOMES);
        const cents = row === 100_000 ? 0 : rng.int(0, 4_999);
        return { year: rng.pick(TAX_YEARS), row, cents };
      },
      check: ({ year, row, cents }) => {
        const wagesCents = usd(DC_STANDARD[year] + row) + cents;
        const draft = single("DC", year, 0, { roundingMode: "cents" });
        const result = calculateReturn({ ...draft, w2s: [{ ...draft.w2s![0]!, box1WagesCents: wagesCents }] });
        expect(result.state.taxableIncomeCents).toBe(usd(row) + cents);
        expect(result.state.totalTaxCents).toBe(usd(PRINTED_DC_TABLE.get(row)!));
      },
    });
  });

  it("splits a married couple's $30,000 deduction so neither share starts a new $50 row", () => {
    const couple = calculateReturn(
      single("DC", 2025, 65_000, {
        filingStatus: "mfj",
        spouseAge: 40,
        w2s: [
          { id: "p", owner: "primary", employer: "A", state: "DC", box1WagesCents: usd(65_000), box2FedWithheldCents: 0 },
          { id: "s", owner: "spouse", employer: "B", state: "DC", box1WagesCents: usd(45_000), box2FedWithheldCents: 0 },
        ],
      }),
    );
    const [below, above] = [PRINTED_DC_TABLE.get(39_950)!, PRINTED_DC_TABLE.get(40_000)!];
    expect(below + above).toBeLessThan(2 * above);
    expect(couple.state.totalTaxCents).toBe(usd(below + above));
  });
});

const pension = (dollars: number): Partial<Draft> => ({
  primaryAge: 70,
  form1099Rs: [
    {
      id: "r",
      owner: "primary",
      payer: "Plan",
      box1GrossDistributionCents: usd(dollars),
      box2aTaxableAmountCents: usd(dollars),
      box4FedWithheldCents: 0,
      box7DistributionCode: "7",
      iraSepSimple: false,
    },
  ],
});

describe("Maryland pension exclusion is for residents", () => {
  it("leaves a $30,000 pension in a nonresident's Form 505 income and excludes it for a resident (property)", () => {
    runProperty({
      name: "MD 505 pension exclusion",
      runs: 30,
      baseSeed: 0x505_1009,
      generate: (rng) => ({ year: rng.pick(TAX_YEARS), wages: rng.int(40_000, 90_000), pensionDollars: rng.int(5_000, 34_000) }),
      check: ({ year, wages, pensionDollars }) => {
        const resident = calculateReturn(single("MD", year, wages, pension(pensionDollars)));
        expect(lineAmount(resident.state.lines, "10a")).toBe(usd(pensionDollars));
        expect(lineAmount(resident.state.lines, "16")).toBe(usd(wages));
        const entry: StateResidency = { state: "MD", residency: "nonresident", stateSourceIncomeCents: usd(wages) };
        const nonresident = calculateReturn(single("MD", year, wages, { ...pension(pensionDollars), partYearStates: [entry] }));
        const row = nonresident.stateReturns![0]!;
        expect(lineAmount(row.lines, "505NR 3")).toBe(usd(wages + pensionDollars));
        expect(lineAmount(row.lines, "505NR 8")).toBe(usd(wages));
        const plain = calculateReturn(single("MD", year, wages, { primaryAge: 70, partYearStates: [entry] })).stateReturns![0]!;
        expect(row.totalTaxCents).toBeGreaterThan(plain.totalTaxCents);
      },
    });
  });
});

describe("Maryland earned income credit ignores the federal minimum age and SSN rules", () => {
  const eic = (qualifyingChildrenCount: number, ssn = true): Partial<Draft> => ({
    earnedIncomeCredit: { qualifyingChildrenCount, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: ssn },
  });
  const settled = (draft: Draft) => {
    const { state } = calculateReturn(draft);
    return state.totalTaxCents - (state.refundableCreditsCents ?? 0);
  };

  it("refunds $580 to a 22-year-old with $9,000 of 2025 wages and no federal credit", () => {
    const result = calculateReturn(single("MD", 2025, 9_000, { ...eic(0), primaryAge: 22 }));
    expect(result.federal.earnedIncomeCreditCents).toBe(0);
    expect(result.state.refundableCreditsCents).toBe(usd(580));
  });

  it("gives workers aged 18 to 24 and filers without a work SSN the credit of a 30-year-old (property)", () => {
    runProperty({
      name: "MD EIC age and SSN rules",
      runs: 50,
      baseSeed: 0x704_0003,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        wages: rng.int(2_000, 24_000),
        age: rng.int(18, 24),
        children: rng.int(0, 3),
        county: rng.pick([undefined, "Howard" as const]),
      }),
      check: ({ year, wages, age, children, county }) => {
        const local = county === undefined ? {} : { mdCounty: county };
        const reference = settled(single("MD", year, wages, { ...eic(children), ...local, primaryAge: 30 }));
        expect(settled(single("MD", year, wages, { ...eic(children), ...local, primaryAge: age }))).toBe(reference);
        expect(settled(single("MD", year, wages, { ...eic(children, false), ...local, primaryAge: 30 }))).toBe(reference);
      },
    });
  });

  it("pays a full-year 22-year-old whose return says the federal age and residency test fails", () => {
    const failsFederalAge = { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false, allRequiredSsnsValidForEmployment: true };
    const at = (primaryAge: number) =>
      calculateReturn(single("MD", 2025, 9_000, { earnedIncomeCredit: failsFederalAge, primaryAge })).state;
    expect(at(22).refundableCreditsCents).toBe(usd(580));
    expect(at(30).refundableCreditsCents ?? 0).toBe(0);
    expect(at(70).refundableCreditsCents ?? 0).toBe(0);
    const bothStates: StateResidency[] = [
      { state: "MD", residency: "full_year", stateSourceIncomeCents: usd(9_000) },
      { state: "VA", residency: "nonresident", stateSourceIncomeCents: usd(1_000) },
    ];
    const commuter = calculateReturn(
      single("MD", 2025, 9_000, { earnedIncomeCredit: failsFederalAge, primaryAge: 22, partYearStates: bothStates }),
    );
    expect(commuter.stateReturns!.find(({ code }) => code === "MD")!.refundableCreditsCents).toBe(usd(580));
    const movedIn: StateResidency = { state: "MD", residency: "part_year", stateSourceIncomeCents: usd(9_000), residentDays: 60 };
    const mover = { earnedIncomeCredit: failsFederalAge, primaryAge: 22, partYearStates: [movedIn] };
    expect(calculateReturn(single("MD", 2025, 9_000, mover)).stateReturns![0]!.refundableCreditsCents ?? 0).toBe(0);
    const passes = { ...mover, earnedIncomeCredit: { ...failsFederalAge, meetsAgeAndResidencyRules: true } };
    expect(calculateReturn(single("MD", 2025, 9_000, passes)).stateReturns![0]!.refundableCreditsCents).toBeGreaterThan(0);
  });

  it("counts elected combat pay and Medicaid waiver pay as the federal credit does (property)", () => {
    runProperty({
      name: "MD EIC elected earned income",
      runs: 40,
      baseSeed: 0x704_0112,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        wages: rng.int(1_000, 6_000),
        extra: rng.int(500, 6_000),
        code: rng.pick(["Q", "II"] as const),
        elected: rng.bool(),
        age: rng.int(18, 24),
      }),
      check: ({ year, wages, extra, code, elected, age }) => {
        const draft = (primaryAge: number): Draft => {
          const base = single("MD", year, wages, { ...eic(0), primaryAge });
          return {
            ...base,
            includeCombatPayInEarnedIncome: elected,
            includeMedicaidWaiverInEarnedIncome: elected,
            w2s: base.w2s!.map((w2) => ({ ...w2, box12: [{ code, amountCents: usd(extra) }] })),
          };
        };
        expect(settled(draft(age))).toBe(settled(draft(30)));
        if (elected) expect(settled(draft(age))).toBeLessThanOrEqual(settled(single("MD", year, wages, { ...eic(0), primaryAge: age })));
      },
    });
  });

  it("gives no credit to a filer who excludes foreign earned income on Form 2555", () => {
    const excluded = single("MD", 2025, 9_000, { ...eic(0), primaryAge: 22, form2555: { foreignEarnedIncomeExclusionCents: usd(1_000) } });
    expect(calculateReturn(excluded).state.refundableCreditsCents ?? 0).toBe(0);
  });

  it("keeps the maximum age, dependent, and investment income limits", () => {
    const without = settled(single("MD", 2025, 9_000));
    expect(settled(single("MD", 2025, 9_000, { ...eic(0), primaryAge: 65 }))).toBe(settled(single("MD", 2025, 9_000, { primaryAge: 65 })));
    expect(settled(single("MD", 2025, 9_000, { ...eic(0), primaryAge: 22, primaryClaimable: true }))).toBe(
      settled(single("MD", 2025, 9_000, { primaryAge: 22, primaryClaimable: true })),
    );
    expect(
      settled(
        single("MD", 2025, 9_000, {
          earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: false, allRequiredSsnsValidForEmployment: true },
        }),
      ),
    ).toBe(without);
  });
});

describe("Virginia Form 760PY line 14", () => {
  it("prints the Schedule ADJ deductions the engine subtracts", () => {
    const entry: StateResidency = { state: "VA", residency: "part_year", stateSourceIncomeCents: usd(40_000), residentDays: 183 };
    const input = single("VA", 2025, 80_000, { vaScheduleAdj: { deductionsCents: usd(2_000) }, partYearStates: [entry] });
    const result = calculateReturn(input);
    const row = result.stateReturns![0]!;
    const { text, warnings } = mapVa760PyFields(input, row, result);
    expect(lineAmount(row.lines, "14")).toBe(usd(1_000));
    expect(text[VA_760PY_FIELDS.scheduleDeductions]).toBe("1000");
    const at = (field: string) => Number(text[field] ?? "0");
    expect(at(VA_760PY_FIELDS.vagi) - at(VA_760PY_FIELDS.standardDeduction) - at(VA_760PY_FIELDS.proratedExemptions) - 1_000).toBe(
      at(VA_760PY_FIELDS.taxableIncome),
    );
    expect(warnings.join(" ")).not.toContain("SCHEDULE_ADJ");
  });
});
