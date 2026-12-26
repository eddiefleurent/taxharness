import { describe, expect, it } from "vitest";
import { MS_80105_FIELDS, mapMs80105Fields } from "../../../src/export/states/ms-field-map.js";
import { MS_80205_FIELDS, mapMs80205Fields } from "../../../src/export/states/pynr-ar-ms-field-maps.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

type FamilyStatus = "qss" | "hoh" | "mfj";

const BOOKLET = {
  qss: { radio: "4", exemptionDollars: 8_000, standardDollars: 3_400 },
  hoh: { radio: "4", exemptionDollars: 8_000, standardDollars: 3_400 },
  mfj: { radio: "1", exemptionDollars: 12_000, standardDollars: 4_600 },
} as const;

const TOP_RATE_PER_MILLE: Record<TaxYear, number> = { 2022: 50, 2023: 50, 2024: 47, 2025: 44, 2026: 40 };

function familyDraft(
  taxYear: TaxYear,
  status: FamilyStatus,
  wagesDollars: number,
  dependents: number,
  residency?: StateResidency,
): TaxReturnInputDraft {
  return {
    taxYear,
    state: "MS",
    filingStatus: status === "hoh" ? "hoh" : "mfj",
    ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
    roundingMode: "cents",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 0,
        state: "MS",
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: 0,
      },
    ],
    federalDependentCredits: {
      dependents: Array.from({ length: dependents }, () => ({
        age: 9,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
      })),
    },
    ...(residency ? { partYearStates: [residency] } : {}),
  };
}

function handTaxCents(taxYear: TaxYear, taxableDollars: number): number {
  const middleBandCents = taxYear === 2022 ? 5_000 * 4 : 0;
  return middleBandCents + ((taxableDollars - 10_000) * TOP_RATE_PER_MILLE[taxYear]) / 10;
}

describe("Mississippi surviving spouse after the year of death files as Head of Family", () => {
  it("applies Form 80-105 line 4 exemption and standard deduction amounts, not the married amounts", () => {
    runProperty({
      name: "MS filing-status exemption and standard deduction by booklet table",
      runs: 90,
      baseSeed: 0x4d53_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["qss", "qss", "hoh", "mfj"] as const),
        wagesDollars: rng.int(40_000, 180_000),
        dependents: rng.int(1, 4),
      }),
      check: ({ taxYear, status, wagesDollars, dependents }) => {
        const { exemptionDollars, standardDollars } = BOOKLET[status];
        const result = calculateReturn(familyDraft(taxYear, status, wagesDollars, dependents));
        const taxableDollars = wagesDollars - standardDollars - exemptionDollars - 1_500 * dependents;
        expect(result.invariants).toEqual([]);
        expect(result.state.lines.find((row) => row.line === "3")?.amountCents).toBe(standardDollars * 100);
        expect(result.state.lines.find((row) => row.line === "4")?.amountCents).toBe((exemptionDollars + 1_500 * dependents) * 100);
        expect(result.state.taxableIncomeCents).toBe(taxableDollars * 100);
        expect(result.state.totalTaxCents).toBe(Math.round(handTaxCents(taxYear, taxableDollars)));
      },
    });
  });

  it("matches a $60,000 one-child 2025 return worked by hand from the booklet", () => {
    const { state } = calculateReturn(familyDraft(2025, "qss", 60_000, 1));
    expect(state.taxableIncomeCents).toBe(4_710_000);
    expect(state.totalTaxCents).toBe(163_240);
  });

  it("checks the Head of Family box and prints $8,000 on line 11 of Form 80-105", () => {
    for (const status of ["qss", "hoh", "mfj"] as const) {
      const input = TaxReturnInputSchema.parse(familyDraft(2025, status, 60_000, 2));
      const result = calculateReturn(input);
      const mapped = mapMs80105Fields(input, result.state, result);
      expect(mapped.checkboxes["Filing St"]).toBe(BOOKLET[status].radio);
      expect(mapped.text[MS_80105_FIELDS.filingStatusExemptionLine11]).toBe(String(BOOKLET[status].exemptionDollars));
      expect(mapped.text[MS_80105_FIELDS.dependentBonusLine10]).toBe("3000");
    }
  });

  it("prorates the Head of Family amounts and checks the same box on Form 80-205", () => {
    const residencies: readonly StateResidency[] = [
      { state: "MS", residency: "nonresident", apportionmentRatio: 0.5 },
      { state: "MS", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", apportionmentRatio: 0.5 },
    ];
    for (const residency of residencies) {
      for (const status of ["qss", "hoh", "mfj"] as const) {
        const { radio, exemptionDollars, standardDollars } = BOOKLET[status];
        const input = TaxReturnInputSchema.parse(familyDraft(2025, status, 60_000, 2, residency));
        const result = calculateReturn(input);
        const { state } = result;
        expect(state.code).toBe("MS");
        expect(state.taxableIncomeCents).toBe((60_000 - standardDollars - exemptionDollars - 3_000) * 50);
        const mapped = mapMs80205Fields(input, state, result, residency);
        expect(mapped.checkboxes[MS_80205_FIELDS.filingStatusCheckbox]).toBe(radio);
        expect(mapped.text[MS_80205_FIELDS.filingStatusExemptionLine11]).toBe(String(exemptionDollars));
        expect(mapped.text[MS_80205_FIELDS.totalDeductions14a]).toBe(String(standardDollars));
      }
    }
  });
});
