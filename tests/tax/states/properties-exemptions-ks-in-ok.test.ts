import { describe, expect, it } from "vitest";
import { mapKsK40FieldsPyNr } from "../../../src/export/states/pynr-ia-ks-mo-field-maps.js";
import { mapKsK40Fields } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import type { TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../../helpers/property-harness.js";

type Status = "single" | "mfj" | "hoh" | "mfs";
const STATUSES: readonly Status[] = ["single", "mfj", "hoh", "mfs"];

const wages = (dollars: number) => [
  { id: "w", owner: "primary" as const, employer: "Synthetic Employer", box1WagesCents: dollars * 100, box2FedWithheldCents: 0 },
];
const child = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });
const family = (ages: readonly number[]) => ({ dependents: ages.map(child), primaryTin: "work_ssn" as const, specialSituations: false });
const lineOf = (draft: TaxReturnInputDraft, line: string) =>
  calculateReturn(draft).state.lines.find((row) => row.line === line)?.amountCents ?? 0;

describe("Kansas additional exemption for a child born in the tax year (2025 K-40)", () => {
  const ksDraft = (taxYear: TaxYear, status: Status, ages: readonly number[]): TaxReturnInputDraft => ({
    taxYear,
    state: "KS",
    filingStatus: status,
    roundingMode: "cents",
    w2s: wages(120_000),
    federalDependentCredits: family(ages),
  });

  it("allows a second $2,320 for each newborn dependent from 2025", () => {
    expect(lineOf(ksDraft(2025, "mfj", [0, 3]), "4")).toBe(2_528_000);
    expect(lineOf(ksDraft(2025, "mfj", [1, 3]), "4")).toBe(2_296_000);
    expect(lineOf(ksDraft(2024, "mfj", [0, 3]), "4")).toBe(2_296_000);
  });

  it("recognizes a newborn from the birth year when no age is given", () => {
    const { age: _age, ...undated } = child(0);
    const withBirthYear = (birthYear: number): TaxReturnInputDraft => ({
      ...ksDraft(2025, "mfj", []),
      federalDependentCredits: { ...family([]), dependents: [{ ...undated, eicDetails: { birthYear } }] },
    });
    expect(lineOf(withBirthYear(2025), "4")).toBe(2_296_000);
    expect(lineOf(withBirthYear(2024), "4")).toBe(2_064_000);
  });

  it("prints the newborn count and amount in their own K-40 boxes", () => {
    const draft = ksDraft(2025, "mfj", [0, 0, 5]);
    const result = calculateReturn(draft);
    const { text } = mapKsK40Fields(draft, result.state, result);
    expect(text["Enter the number of children you may claim as a dependent who were born in this tax year"]).toBe("2");
    expect(text["multiply number of dependents by $2,320 and enter total here_1"]).toBe("4640");
    expect(text["Total Kansas Exemption Amount. Add all amounts and enter result here"]).toBe("29920");
  });

  it("raises the exemption by exactly $2,320 per newborn and never by another age", () => {
    runProperty({
      name: "ks-newborn-exemption",
      runs: 150,
      baseSeed: 20261229,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025, 2026] as const),
        status: rng.pick(STATUSES),
        ages: Array.from({ length: rng.int(1, 6) }, () => rng.int(0, 4)),
      }),
      check: ({ taxYear, status, ages }) => {
        const filer = { single: 9_160, mfs: 9_160, mfj: 18_320, hoh: 11_480 }[status];
        const newborns = taxYear >= 2025 ? ages.filter((age) => age === 0).length : 0;
        expect(lineOf(ksDraft(taxYear, status, ages), "4")).toBe((filer + 2_320 * (ages.length + newborns)) * 100);
      },
    });
  });
});

describe("Kansas K-40 newborn exemption for part-year and nonresident filers", () => {
  const RESIDENCIES = ["part_year", "nonresident"] as const;
  const BOXES = {
    newbornCount: "Enter the number of children you may claim as a dependent who were born in this tax year",
    newbornAmount: "multiply number of dependents by $2,320 and enter total here_1",
    exemptionsTotal: "Total Kansas Exemption Amount. Add all amounts and enter result here",
    line4: "4 standard deduction or itemized deductions",
    line5: "5 exemption allowance, x number of exemptions claimed",
    line6: "6 total dudecutions, add lines 4 and 5",
    line7: "7 taxable income, subtract line6 from line 3; if less than zero enter 0",
  } as const;
  const printedK40 = (
    residency: (typeof RESIDENCIES)[number],
    taxYear: TaxYear,
    wageDollars: number,
    ages: readonly number[],
    ratio = 0.5,
  ) => {
    const residencyEntry = { state: "KS" as const, residency, apportionmentRatio: ratio };
    const draft: TaxReturnInputDraft = {
      taxYear,
      state: "KS",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: wages(wageDollars),
      federalDependentCredits: family(ages),
      partYearStates: [residencyEntry],
    };
    const result = calculateReturn(draft);
    const state = result.stateReturns?.find((row) => row.code === "KS") ?? result.state;
    const { text } = mapKsK40FieldsPyNr(draft, state, result, residencyEntry);
    return Object.fromEntries(Object.entries(BOXES).map(([key, field]) => [key, text[field]]));
  };

  it.each(RESIDENCIES)(
    "prints the full deduction and exemption for a 2025 single %s filer earning 50,000 dollars with one newborn",
    (residency) => {
      expect(printedK40(residency, 2025, 50_000, [0])).toEqual({
        newbornCount: "1",
        newbornAmount: "2320",
        exemptionsTotal: "13800",
        line4: "3605",
        line5: "13800",
        line6: "17405",
        line7: "32595",
      });
    },
  );

  it("prints the same deductions for any wages, children and Kansas share, including no taxable income", () => {
    runProperty({
      name: "ks-pynr-newborn-k40",
      runs: 100,
      baseSeed: 20261232,
      generate: (rng) => ({
        residency: rng.pick(RESIDENCIES),
        taxYear: rng.pick([2024, 2025] as const),
        wageDollars: rng.int(5_000, 120_000),
        ages: Array.from({ length: rng.int(0, 4) }, () => rng.int(0, 2)),
        ratio: rng.int(1, 9) / 10,
      }),
      check: ({ residency, taxYear, wageDollars, ages, ratio }) => {
        const newborns = taxYear >= 2025 ? ages.filter((age) => age === 0).length : 0;
        const exemption = 9_160 + 2_320 * (ages.length + newborns);
        const printed = printedK40(residency, taxYear, wageDollars, ages, ratio);
        expect(printed.newbornCount).toBe(newborns > 0 ? String(newborns) : undefined);
        expect(printed.newbornAmount).toBe(newborns > 0 ? String(2_320 * newborns) : undefined);
        expect(printed.line4).toBe("3605");
        expect(printed.line5).toBe(String(exemption));
        expect(printed.exemptionsTotal).toBe(String(exemption));
        expect(printed.line7).toBe(String(Math.max(0, wageDollars - 3_605 - exemption)));
      },
    });
  });
});

describe("Indiana dependent child exemptions (Schedule 3 lines 2, 3 and 6)", () => {
  type InChild = ReturnType<typeof child> & { adoptedInTaxYear?: boolean; eicDetails?: { relationship: string } };
  const inDraft = (taxYear: TaxYear, dependents: readonly InChild[]): TaxReturnInputDraft => ({
    taxYear,
    state: "IN",
    filingStatus: "single",
    roundingMode: "cents",
    w2s: wages(80_000),
    federalDependentCredits: { ...family([]), dependents: [...dependents] },
  });
  const exemptions = (taxYear: TaxYear, dependents: readonly InChild[]) =>
    80_000 - calculateReturn(inDraft(taxYear, dependents)).state.taxableIncomeCents / 100;

  it("allows $3,000 instead of $1,500 in the year a child is born, from 2023", () => {
    expect(exemptions(2022, [child(0)])).toBe(3_500);
    expect(exemptions(2023, [child(0)])).toBe(5_000);
    expect(exemptions(2025, [child(0)])).toBe(5_000);
    expect(exemptions(2025, [child(1)])).toBe(3_500);
  });

  it("adds $3,000 for an adopted child to the $1,500 child exemption", () => {
    expect(exemptions(2025, [{ ...child(6), adoptedInTaxYear: true }])).toBe(6_500);
    expect(exemptions(2022, [{ ...child(6), adoptedInTaxYear: true }])).toBe(6_500);
    expect(exemptions(2025, [{ ...child(0), adoptedInTaxYear: true }])).toBe(8_000);
  });

  it("keeps the adopted child exemption in the years after the adoption", () => {
    for (const relationship of ["Adopted child", "adopted son", "adopted-daughter"]) {
      expect(exemptions(2025, [{ ...child(6), eicDetails: { relationship } }])).toBe(6_500);
    }
    expect(exemptions(2025, [{ ...child(6), eicDetails: { relationship: "son" } }])).toBe(3_500);
    expect(exemptions(2025, [{ ...child(25), qualifyingChildUnder17: false, adoptedInTaxYear: true }])).toBe(2_000);
  });

  it("totals Schedule 3 for any mix of newborn, adopted and other children", () => {
    runProperty({
      name: "in-schedule-3-children",
      runs: 150,
      baseSeed: 20261230,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        children: Array.from({ length: rng.int(1, 5) }, () => ({ age: rng.int(0, 3), adopted: rng.pick([true, false]) })),
      }),
      check: ({ taxYear, children }) => {
        const boxE = children.length;
        const boxF = taxYear >= 2023 ? children.filter(({ age }) => age === 0).length : 0;
        const adoptedCount = children.filter(({ adopted }) => adopted).length;
        const schedule3 = 1_000 + 1_000 * boxE + 1_500 * (boxE + boxF) + 3_000 * adoptedCount;
        expect(
          exemptions(
            taxYear,
            children.map(({ age, adopted }) => ({ ...child(age), adoptedInTaxYear: adopted })),
          ),
        ).toBe(schedule3);
      },
    });
  });
});

describe("Oklahoma itemized deductions start from the limited federal Schedule A (Schedule 511-D)", () => {
  type Amounts = { property: number; mortgage: number; income?: number; charity?: number };
  const okDraft = (taxYear: TaxYear, status: "single" | "mfj" | "mfs", a: Amounts): TaxReturnInputDraft => ({
    taxYear,
    state: "OK",
    filingStatus: status,
    roundingMode: "cents",
    electItemized: true,
    w2s: wages(150_000),
    scheduleA: {
      stateAndLocalTaxesCents: (a.income ?? 0) * 100,
      realEstateTaxesCents: a.property * 100,
      mortgageInterestCents: a.mortgage * 100,
      charitableCashCents: (a.charity ?? 0) * 100,
    },
  });
  const deduction = (taxYear: TaxYear, status: "single" | "mfj" | "mfs", a: Amounts) =>
    150_000 - (status === "mfj" ? 2_000 : 1_000) - calculateReturn(okDraft(taxYear, status, a)).state.taxableIncomeCents / 100;

  it("deducts property tax only up to the federal state and local tax limit", () => {
    expect(deduction(2024, "single", { property: 16_000, mortgage: 5_000 })).toBe(15_000);
    expect(deduction(2024, "mfs", { property: 16_000, mortgage: 5_000 })).toBe(10_000);
    expect(deduction(2024, "single", { property: 9_000, mortgage: 6_000 })).toBe(15_000);
    expect(deduction(2025, "single", { property: 16_000, mortgage: 500 })).toBe(16_500);
  });

  it("follows Schedule 511-D when property tax alone reaches the federal limit", () => {
    runProperty({
      name: "ok-schedule-511d",
      runs: 150,
      baseSeed: 20261231,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024] as const),
        status: rng.pick(["single", "mfj", "mfs"] as const),
        property: rng.int(10_000, 30_000),
        mortgage: rng.int(0, 15_000),
        income: rng.int(0, 12_000),
        charity: rng.int(1, 20_000),
      }),
      check: ({ taxYear, status, ...amounts }) => {
        const line1 = amounts.mortgage + amounts.charity + (status === "mfs" ? 5_000 : 10_000);
        const line6 = line1 - amounts.charity;
        const okItemized = line6 > 17_000 ? 17_000 + amounts.charity : line1;
        const okStandard = status === "mfj" ? 12_700 : 6_350;
        expect(deduction(taxYear, status, amounts)).toBe(Math.max(okStandard, okItemized));
      },
    });
  });
});
