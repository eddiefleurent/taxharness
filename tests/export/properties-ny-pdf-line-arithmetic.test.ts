import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { fillTemplateDocument } from "../../src/export/pdf/pdf-merge.js";
import { mapNyIt201Fields, mapNyIt203Fields } from "../../src/export/states/ny-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(import.meta.dirname, "../../assets/forms/2025/states");

const taxableRefund = (cents: number): Partial<TaxReturnInputDraft> => ({
  form1099Gs: [{ id: "g", box2StateLocalRefundCents: cents }],
  priorYearItemizedDeductions: true,
  priorYearSaltPaidCents: 400_000,
  priorYearSaltCapCents: 1_000_000,
  priorYearItemizedExcessOverStandardCents: 900_000,
});

function draft(rng: SeededRng, extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft {
  const dependents = rng.int(0, 3);
  const wages = rng.int(8_000, 160_000);
  return {
    taxYear: 2025,
    filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
    state: "NY",
    roundingMode: "wholeDollar",
    primaryAge: 66,
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wages * 100,
        box2FedWithheldCents: 0,
        state: "NY",
        box17StateWithheldCents: rng.int(0, 5_000) * 100,
      },
    ],
    form1099Ints: [{ id: "i", payer: "Synthetic Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: rng.int(0, 900) * 100 }],
    ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: rng.int(0, 30_000) * 100 }],
    ...taxableRefund(rng.int(0, 2_000) * 100),
    form1099Rs: [{ id: "r", payer: "Synthetic Pension", box1GrossDistributionCents: rng.int(0, 25_000) * 100, box7DistributionCode: "7" }],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: Array.from({ length: dependents }, (_, index) => ({
        age: index * 4 + 1,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
    nyModifications: { helpInterestCents: rng.int(0, 400) * 100 },
    nyAlimonyPaidSubtractionCents: rng.int(0, 1_000) * 100,
    dependentCareExpensesCents: dependents > 0 ? rng.int(0, 3_000) * 100 : 0,
    dependentCareQualifyingPersons: Math.min(dependents, 2),
    ...extra,
  };
}

function numbersOf(text: Record<string, string>) {
  return (field: string): number => Number((text[field] ?? "0").replaceAll(",", ""));
}

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

function it201(input: TaxReturnInputDraft) {
  const result = calculateReturn(TaxReturnInputSchema.parse(input));
  return mapNyIt201Fields(input, result.state, result);
}

function it203(input: TaxReturnInputDraft) {
  const parsed = TaxReturnInputSchema.parse(input);
  const result = calculateReturn(parsed);
  const row = result.stateReturns?.find((entry) => entry.code === "NY");
  if (!row) throw new Error("Missing the New York return");
  return mapNyIt203Fields(input, row, result, parsed.partYearStates?.[0]);
}

const PART_YEAR: Partial<TaxReturnInputDraft> = {
  nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
  partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
};

function withNewJerseyWages(input: TaxReturnInputDraft, dollars: number): TaxReturnInputDraft {
  const cents = dollars * 100;
  const w2 = {
    id: "nj",
    owner: "primary" as const,
    employer: "Synthetic Two",
    box1WagesCents: cents,
    box2FedWithheldCents: 0,
    state: "NJ" as const,
  };
  return {
    ...input,
    w2s: [...(input.w2s ?? []), w2],
    partYearStates: [
      { state: "NY", residency: "part_year", apportionmentRatio: 0.8 },
      { state: "NJ", residency: "nonresident", stateSourceIncomeCents: cents },
    ],
  };
}

describe("printed Form IT-201 lines add up", () => {
  it("follows the arithmetic printed on the form", () => {
    runProperty({
      name: "NY_IT201_PRINTED_ARITHMETIC",
      runs: 60,
      baseSeed: 0x2012_0025,
      generate: (rng) =>
        draft(rng, {
          nyLocalResidency: rng.pick([
            { nycFullYearResident: true },
            { nycPartYearResident: true, nycMonthsResident: 6 },
            { yonkersFullYearResident: true },
          ]),
        }),
      check: (input) => {
        const at = numbersOf(it201(input).text);
        const line = (key: string) => at(`Line${key}`);
        expect(sum(["25", "26", "27", "28", "29", "30", "31"].map(line))).toBe(line("32"));
        expect(line("24") - line("32")).toBe(line("33"));
        expect(Math.max(0, line("33") - line("34"))).toBe(line("35"));
        expect(Math.max(0, line("35") - line("36"))).toBe(line("37"));
        expect(sum(["40", "41", "42"].map(line))).toBe(line("43"));
        expect(Math.max(0, line("39") - line("43"))).toBe(line("44"));
        expect(line("44") + line("45")).toBe(line("46"));
        expect(Math.max(0, line("52") - line("53"))).toBe(line("54"));
        const payments = ["63", "64", "65", "66", "67", "68", "69", "69a", "70", "70a", "71", "72", "73", "74", "75"];
        expect(sum(payments.map(line))).toBe(line("76"));
      },
    });
  });

  it("prints the state refund, the city care credit and the elimination credit", () => {
    const base = { ...PART_YEAR, partYearStates: undefined };
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 2_740_100, box2FedWithheldCents: 0 }],
      ...taxableRefund(50_000),
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 2, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      dependentCareExpensesCents: 300_000,
      dependentCareQualifyingPersons: 1,
    };
    const partYear = it201({ ...input, ...base });
    expect(partYear.text.Line25).toBe("500");
    expect(partYear.text.Line53).toBe("235");
    expect(partYear.warnings.filter((warning) => warning.includes("HAND_ENTRY"))).toEqual([]);
    const fullYear = it201({ ...input, dependentCareExpensesCents: 0, nyLocalResidency: { nycFullYearResident: true } });
    expect(Number(fullYear.text.Line70a)).toBeGreaterThan(0);
  });

  it("prints part-year NYC EIC on Form IT-201 line 70 and Form IT-203 line 61 for 0-month stays with independent NY AGI", () => {
    const baseShortStay: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic Employer",
          state: "NY",
          box1WagesCents: 1_000_000,
          box2FedWithheldCents: 0,
          box16StateWagesCents: 1_000_000,
          box17StateWithheldCents: 20_000,
          box19NycWithheldCents: 10_000,
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 0,
        nycPartYearTaxableIncomeCents: 200_000,
        nycPartYearNyAgiCents: 250_000,
      },
    };
    const mapped201 = it201(baseShortStay);
    const at201 = numbersOf(mapped201.text);
    expect(mapped201.text.Line70).toBe("41");
    expect(mapped201.text.Line69).toBeUndefined();
    expect(mapped201.text.Line69a).toBe("3");
    expect(
      sum(["63", "64", "65", "66", "67", "68", "69", "69a", "70", "70a", "71", "72", "73", "74", "75"].map((k) => at201(`Line${k}`))),
    ).toBe(at201("Line76"));

    const mapped201Zero = it201({ ...baseShortStay, nyLocalResidency: { ...baseShortStay.nyLocalResidency, nycPartYearNyAgiCents: 0 } });
    expect(mapped201Zero.text.Line70).toBeUndefined();
    expect(at201("Line76") - numbersOf(mapped201Zero.text)("Line76")).toBe(41);

    const partYearStates: TaxReturnInputDraft["partYearStates"] = [
      { state: "NY", residency: "part_year", startDate: "2025-09-20", endDate: "2025-09-30", apportionmentRatio: 0.25 },
      { state: "NJ", residency: "part_year", startDate: "2025-01-01", endDate: "2025-09-19", apportionmentRatio: 0.75, residentMonths: 9 },
    ];
    const mapped203 = it203({ ...baseShortStay, partYearStates });
    const mapped203Zero = it203({
      ...baseShortStay,
      partYearStates,
      nyLocalResidency: { ...baseShortStay.nyLocalResidency, nycPartYearNyAgiCents: 0 },
    });
    const at203 = numbersOf(mapped203.text);
    const at203Zero = numbersOf(mapped203Zero.text);
    expect(mapped203.text["60 dollars"]).toBeUndefined();
    expect(mapped203.text["60a dollars"]).toBe("3");
    expect(at203("61 dollars") - at203Zero("61 dollars")).toBe(41);
    expect(sum(["60", "60a", "60b", "61", "62", "63", "64", "65"].map((k) => at203(`${k} dollars`)))).toBe(at203("66 dollars"));
  });
});

describe("printed Form IT-203 lines add up", () => {
  it("follows the arithmetic printed on the form", () => {
    runProperty({
      name: "NY_IT203_PRINTED_ARITHMETIC",
      runs: 60,
      baseSeed: 0x2032_0025,
      generate: (rng) => (rng.bool() ? draft(rng, PART_YEAR) : withNewJerseyWages(draft(rng, PART_YEAR), rng.int(5_000, 60_000))),
      check: (input) => {
        const at = numbersOf(it203(input).text);
        const line = (key: string) => at(`${key} dollars`);
        const federal = (key: string) => at(`federal ${key} dollars`);
        expect(sum(["24", "25", "26", "27", "28", "29"].map(federal))).toBe(federal("30"));
        expect(line("32")).toBe(federal("31"));
        expect(Math.max(0, line("32") - line("33"))).toBe(line("34"));
        expect(Math.max(0, line("34") - line("35"))).toBe(line("36"));
        expect(Math.max(0, line("38") - line("39"))).toBe(line("40"));
        expect(Math.max(0, line("40") - line("41"))).toBe(line("42"));
        expect(Math.max(0, line("42") - line("43"))).toBe(line("44"));
        expect(line("46") - line("47")).toBe(line("48"));
        expect(line("48") + line("49")).toBe(line("50"));
        expect(line("51") - line("52")).toBe(line("52a"));
        expect(line("50") + line("55") + line("56") + line("57")).toBe(line("58"));
        expect(sum(["60", "60a", "60b", "61", "62", "63", "64", "65"].map(line))).toBe(line("66"));
      },
    });
  });
});

describe("Form IT-203 credits and deductions", () => {
  const separate = (extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus: "mfs",
    state: "NY",
    roundingMode: "wholeDollar",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic Employer", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
    ...PART_YEAR,
    ...extra,
  });

  it("prints the credit for tax paid to another state on line 47", () => {
    const base = separate({ filingStatus: "single" });
    const credited = it203(withNewJerseyWages(base, 40_000)).text;
    expect(Number(credited["47 dollars"])).toBeGreaterThan(0);
    expect(it203(base).text["47 dollars"]).toBeUndefined();
  });

  it("still prints lines 33 to 35 when a separate filer has no deduction", () => {
    const text = it203(
      separate({
        spouseItemizes: true,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [{ age: 8, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      }),
    ).text;
    expect(text["33 dollars"]).toBe("0");
    expect(text["34 dollars"]).toBe("60000");
    expect(text["35 dollars"]).toBe("1000");
    expect(text["36 dollars"]).toBe("59000");
  });
});

describe("official 2025 New York templates", () => {
  const cases = [
    ["ny_it201", "NY Form IT-201", (rng: SeededRng) => it201(draft(rng, { nyLocalResidency: { nycFullYearResident: true } }))],
    ["ny_it203", "NY Form IT-203", (rng: SeededRng) => it203(draft(rng, PART_YEAR))],
  ] as const;

  it.each(cases)("fills every mapped field of %s and reads the same text back", async (key, label, mapped) => {
    const path = resolve(FORMS_DIR, `${key}.pdf`);
    if (!existsSync(path)) return;
    const values: ReturnType<typeof it201>[] = [];
    runProperty({
      name: `NY_TEMPLATE_${key}`,
      runs: 3,
      baseSeed: 0x2025_0001,
      generate: mapped,
      check: (value) => void values.push(value),
    });
    for (const value of values) {
      const filled = await fillTemplateDocument(readFileSync(path), label, value, false, true);
      expect(filled.diagnostics).toEqual([]);
      for (const [field, text] of Object.entries(value.text)) expect(filled.readback.text[field], field).toBe(text);
    }
  });
});
