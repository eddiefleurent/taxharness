import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const d = (dollars: number) => dollars * 100;

function gaRowOf(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "GA");
  if (!row) throw new Error("Expected GA stateReturns row");
  return row;
}

function lineCents(lines: readonly { line: string; amountCents: number }[], line: string): number {
  const found = lines.find((item) => item.line === line);
  if (!found) throw new Error(`Missing line ${line}`);
  return found.amountCents;
}

function gaProgressiveTaxCents(taxableCents: number, filingStatus: FilingStatus): number {
  const bounds =
    filingStatus === "single"
      ? [75_000, 225_000, 375_000, 525_000, 700_000]
      : filingStatus === "mfs"
        ? [50_000, 150_000, 250_000, 350_000, 500_000]
        : [100_000, 300_000, 500_000, 700_000, 1_000_000];
  const rates = [0.01, 0.02, 0.03, 0.04, 0.05, 0.0575];
  let prev = 0;
  let tax = 0;
  for (let i = 0; i < bounds.length; i++) {
    const upper = bounds[i] ?? 0;
    if (taxableCents <= prev) break;
    tax += Math.round(Math.max(0, Math.min(taxableCents, upper) - prev) * (rates[i] ?? 0));
    prev = upper;
  }
  if (taxableCents > prev) tax += Math.round((taxableCents - prev) * (rates[rates.length - 1] ?? 0));
  return tax;
}

function gaOracleTaxCents(taxableCents: number, taxYear: TaxYear, filingStatus: FilingStatus): number {
  if (taxYear === 2024) return Math.round(taxableCents * 0.0539);
  if (taxYear === 2025) return Math.round(taxableCents * 0.0519);
  if (taxYear === 2026) return Math.round(taxableCents * 0.0499);
  return gaProgressiveTaxCents(taxableCents, filingStatus);
}

describe("Georgia Form 500 Schedule 3 Line 7 retirement and tips/overtime exclusions", () => {
  it("applies nonresident senior retirement exclusion on Line 7 for 2022-2026 without sheltering GA wages with out-of-state pensions", () => {
    const cases: readonly {
      taxYear: TaxYear;
      filingStatus: FilingStatus;
      gaWages: number;
      pension: number;
      expectedDedExemp: number;
      expectedColCExcl: number;
      expectedColAExcl: number;
      spouseAge?: number;
      spouseGaWages?: number;
      spousePension?: number;
    }[] = [
      {
        taxYear: 2022,
        filingStatus: "single",
        gaWages: d(100_000),
        pension: d(65_000),
        expectedDedExemp: d(5_400 + 1_300 + 2_700),
        expectedColCExcl: d(4_000),
        expectedColAExcl: d(65_000),
      },
      {
        taxYear: 2023,
        filingStatus: "single",
        gaWages: d(100_000),
        pension: d(65_000),
        expectedDedExemp: d(5_400 + 1_300 + 2_700),
        expectedColCExcl: d(4_000),
        expectedColAExcl: d(65_000),
      },
      {
        taxYear: 2024,
        filingStatus: "mfj",
        gaWages: d(100_000),
        pension: d(65_000),
        spouseAge: 66,
        spouseGaWages: 0,
        spousePension: d(65_000),
        expectedDedExemp: d(24_000),
        expectedColCExcl: d(5_000),
        expectedColAExcl: d(130_000),
      },
      {
        taxYear: 2025,
        filingStatus: "single",
        gaWages: d(100_000),
        pension: d(65_000),
        expectedDedExemp: d(12_000),
        expectedColCExcl: d(5_000),
        expectedColAExcl: d(65_000),
      },
      {
        taxYear: 2025,
        filingStatus: "mfj",
        gaWages: d(50_000),
        pension: d(65_000),
        spouseAge: 66,
        spouseGaWages: d(50_000),
        spousePension: d(65_000),
        expectedDedExemp: d(24_000),
        expectedColCExcl: d(10_000),
        expectedColAExcl: d(130_000),
      },
      {
        taxYear: 2026,
        filingStatus: "single",
        gaWages: d(100_000),
        pension: d(65_000),
        expectedDedExemp: d(15_000),
        expectedColCExcl: d(5_000),
        expectedColAExcl: d(65_000),
      },
    ];

    for (const c of cases) {
      const totalGaWages = c.gaWages + (c.spouseGaWages ?? 0);
      const totalPension = c.pension + (c.spousePension ?? 0);
      const input: TaxReturnInputDraft = {
        taxYear: c.taxYear,
        filingStatus: c.filingStatus,
        state: "FL",
        roundingMode: "cents",
        primaryAge: 67,
        ...(c.spouseAge !== undefined ? { spouseAge: c.spouseAge } : {}),
        w2s: [
          {
            id: "w-primary",
            owner: "primary",
            employer: "GA Corp",
            box1WagesCents: c.gaWages,
            box2FedWithheldCents: 0,
            state: "GA",
            box17StateWithheldCents: 0,
          },
          ...(c.spouseGaWages
            ? [
                {
                  id: "w-spouse",
                  owner: "spouse" as const,
                  employer: "GA Corp 2",
                  box1WagesCents: c.spouseGaWages,
                  box2FedWithheldCents: 0,
                  state: "GA",
                  box17StateWithheldCents: 0,
                },
              ]
            : []),
        ],
        form1099Rs: [
          {
            id: "r-primary",
            payer: "FL Pension",
            box1GrossDistributionCents: c.pension,
            box2aTaxableAmountCents: c.pension,
            box7DistributionCode: "7",
            iraSepSimple: false,
            owner: "primary",
            state: "FL",
          },
          ...(c.spousePension
            ? [
                {
                  id: "r-spouse",
                  payer: "FL Pension 2",
                  box1GrossDistributionCents: c.spousePension,
                  box2aTaxableAmountCents: c.spousePension,
                  box7DistributionCode: "7",
                  iraSepSimple: false,
                  owner: "spouse" as const,
                  state: "FL",
                },
              ]
            : []),
        ],
        partYearStates: [
          { state: "FL", residency: "full_year" },
          { state: "GA", residency: "nonresident", stateSourceIncomeCents: totalGaWages },
        ],
      };

      const result = calculateReturn(input);
      const ga = gaRowOf(result);
      const expected8A = totalGaWages + totalPension - c.expectedColAExcl;
      const expected8C = totalGaWages - c.expectedColCExcl;
      const expectedRatioBps = Math.round((expected8C / expected8A) * 10_000);
      const expectedProratedDed = Math.round((c.expectedDedExemp * expectedRatioBps) / 10_000);
      const expectedTaxable = Math.max(0, expected8C - expectedProratedDed);
      const expectedTax = gaOracleTaxCents(expectedTaxable, c.taxYear, c.filingStatus);

      expect(lineCents(ga.lines, "Sch 3 8A"), `${c.taxYear} ${c.filingStatus} 8A`).toBe(expected8A);
      expect(lineCents(ga.lines, "Sch 3 8C"), `${c.taxYear} ${c.filingStatus} 8C`).toBe(expected8C);
      expect(lineCents(ga.lines, "Sch 3 10"), `${c.taxYear} ${c.filingStatus} 10`).toBe(c.expectedDedExemp);
      expect(lineCents(ga.lines, "Sch 3 12"), `${c.taxYear} ${c.filingStatus} 12`).toBe(expectedProratedDed);
      expect(lineCents(ga.lines, "Sch 3 13"), `${c.taxYear} ${c.filingStatus} 13`).toBe(expectedTaxable);
      expect(ga.totalTaxCents, `${c.taxYear} ${c.filingStatus} tax`).toBe(expectedTax);
      expect(result.invariants).toEqual([]);
    }
  });

  it("subtracts part-year Georgia-period retirement income directly in Column C without proration and emits advisory warning when unseparated", () => {
    const basePartYear = (pensionState?: string): TaxReturnInputDraft => ({
      taxYear: 2025,
      filingStatus: "single",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w-fl",
          owner: "primary",
          employer: "FL Co",
          box1WagesCents: d(65_000),
          box2FedWithheldCents: 0,
          state: "FL",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "GA Pension",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          ...(pensionState ? { state: pensionState } : {}),
        },
      ],
      partYearStates: [
        { state: "GA", residency: "part_year", stateSourceIncomeCents: d(65_000), residentDays: 183 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: d(65_000), residentDays: 182 },
      ],
    });

    const separatedResult = calculateReturn(basePartYear("GA"));
    const separatedGa = gaRowOf(separatedResult);
    expect(lineCents(separatedGa.lines, "Sch 3 8A")).toBe(d(65_000));
    expect(lineCents(separatedGa.lines, "Sch 3 8C")).toBe(0);
    expect(lineCents(separatedGa.lines, "Sch 3 10")).toBe(d(12_000));
    expect(lineCents(separatedGa.lines, "Sch 3 13")).toBe(0);
    expect(separatedGa.totalTaxCents).toBe(0);
    expect(separatedGa.warnings.some((w) => w.code === "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW")).toBe(false);
    expect(separatedResult.invariants).toEqual([]);

    const unseparatedResult = calculateReturn(basePartYear(undefined));
    const unseparatedGa = gaRowOf(unseparatedResult);
    expect(lineCents(unseparatedGa.lines, "Sch 3 8A")).toBe(d(65_000));
    expect(lineCents(unseparatedGa.lines, "Sch 3 8C")).toBe(d(65_000));
    expect(lineCents(unseparatedGa.lines, "Sch 3 13")).toBe(d(53_000));
    expect(unseparatedGa.totalTaxCents).toBe(gaOracleTaxCents(d(53_000), 2025, "single"));
    expect(unseparatedGa.warnings.some((w) => w.code === "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW")).toBe(true);
    expect(unseparatedResult.invariants).toEqual([]);
  });

  it("separates Georgia-period vs non-Georgia-period 1099-R distributions for part-year residents", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w-ga",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(50_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r-ga",
          payer: "GA Pension",
          box1GrossDistributionCents: d(30_000),
          box2aTaxableAmountCents: d(30_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "GA",
        },
        {
          id: "r-fl",
          payer: "FL Pension",
          box1GrossDistributionCents: d(35_000),
          box2aTaxableAmountCents: d(35_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "FL",
        },
      ],
      partYearStates: [
        { state: "GA", residency: "part_year", stateSourceIncomeCents: d(80_000), residentDays: 183 },
        { state: "FL", residency: "part_year", stateSourceIncomeCents: d(35_000), residentDays: 182 },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(50_000));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(45_000));
    expect(lineCents(ga.lines, "Sch 3 10")).toBe(d(12_000));
    expect(lineCents(ga.lines, "Sch 3 12")).toBe(d(10_800));
    expect(lineCents(ga.lines, "Sch 3 13")).toBe(d(34_200));
    expect(ga.totalTaxCents).toBe(gaOracleTaxCents(d(34_200), 2025, "single"));
    expect(ga.warnings.some((w) => w.code === "GA_PART_YEAR_RETIREMENT_EXCLUSION_REVIEW")).toBe(false);
    expect(result.warnings.some((w) => w.code === "STATE_APPORTIONMENT_RATIO_TOTAL")).toBe(false);
  });

  it("handles mixed-age MFJ nonresidents where only the non-qualifying spouse earns GA wages", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "FL",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 55,
      w2s: [
        {
          id: "w-spouse",
          owner: "spouse",
          employer: "GA Co",
          box1WagesCents: d(100_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r-primary",
          payer: "FL Pension",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "FL",
        },
      ],
      partYearStates: [
        { state: "FL", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(100_000) },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(100_000));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(100_000));
    expect(lineCents(ga.lines, "Sch 3 10")).toBe(d(24_000));
    expect(lineCents(ga.lines, "Sch 3 12")).toBe(d(24_000));
    expect(lineCents(ga.lines, "Sch 3 13")).toBe(d(76_000));
    expect(ga.totalTaxCents).toBe(gaOracleTaxCents(d(76_000), 2025, "mfj"));
  });

  it("applies 2026 tips and overtime exclusions on Schedule 3 Line 7 without folding into Line 10", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      primaryAge: 35,
      w2s: [
        {
          id: "w-ga",
          owner: "primary",
          employer: "GA Hospitality",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
        {
          id: "w-fl",
          owner: "primary",
          employer: "FL Hospitality",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: 0,
          state: "FL",
          box17StateWithheldCents: 0,
        },
      ],
      obbbDeductions: { qualifiedTipsCents: d(1_750), qualifiedOvertimeCents: d(1_750) },
      partYearStates: [
        { state: "FL", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(60_000) },
      ],
    };

    const result = calculateReturn(input);
    const ga = gaRowOf(result);
    expect(lineCents(ga.lines, "Sch 3 8A")).toBe(d(96_500));
    expect(lineCents(ga.lines, "Sch 3 8C")).toBe(d(57_900));
    expect(lineCents(ga.lines, "Sch 3 10")).toBe(d(15_000));
    expect(lineCents(ga.lines, "Sch 3 12")).toBe(d(9_000));
    expect(lineCents(ga.lines, "Sch 3 13")).toBe(d(48_900));
    expect(ga.totalTaxCents).toBe(gaOracleTaxCents(d(48_900), 2026, "single"));
  });

  it("handles explicit apportionmentRatio without double subtraction and clamps zero Line 8A cleanly", () => {
    const ratioInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Pension",
          box1GrossDistributionCents: d(60_000),
          box2aTaxableAmountCents: d(60_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
      ],
      partYearStates: [
        { state: "GA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 },
        { state: "FL", residency: "part_year", apportionmentRatio: 0.5, residentDays: 183 },
      ],
    };

    const ratioResult = calculateReturn(ratioInput);
    const ratioGa = gaRowOf(ratioResult);
    expect(lineCents(ratioGa.lines, "Sch 3 8A")).toBe(d(75_000));
    expect(lineCents(ratioGa.lines, "Sch 3 8C")).toBe(d(37_500));
    expect(lineCents(ratioGa.lines, "Sch 3 10")).toBe(d(12_000));
    expect(lineCents(ratioGa.lines, "Sch 3 12")).toBe(d(6_000));
    expect(lineCents(ratioGa.lines, "Sch 3 13")).toBe(d(31_500));
    expect(ratioGa.totalTaxCents).toBe(gaOracleTaxCents(d(31_500), 2025, "single"));

    const zero8AInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "FL",
      roundingMode: "cents",
      primaryAge: 67,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(5_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "FL Pension",
          box1GrossDistributionCents: d(60_000),
          box2aTaxableAmountCents: d(60_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
          state: "FL",
        },
      ],
      partYearStates: [
        { state: "FL", residency: "full_year" },
        { state: "GA", residency: "nonresident", stateSourceIncomeCents: d(5_000) },
      ],
    };

    const zero8AResult = calculateReturn(zero8AInput);
    const zero8AGa = gaRowOf(zero8AResult);
    expect(lineCents(zero8AGa.lines, "Sch 3 8A")).toBe(0);
    expect(lineCents(zero8AGa.lines, "Sch 3 8C")).toBe(0);
    expect(lineCents(zero8AGa.lines, "Sch 3 13")).toBe(0);
    expect(zero8AGa.totalTaxCents).toBe(0);
    expect(Number.isFinite(zero8AGa.apportionmentRatio)).toBe(true);
  });

  it("keeps full-year Georgia resident Form 500 calculations unchanged", () => {
    const fullYearInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "GA",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 66,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "GA Co",
          box1WagesCents: d(100_000),
          box2FedWithheldCents: 0,
          state: "GA",
          box17StateWithheldCents: 0,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Pension 1",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "primary",
        },
        {
          id: "r2",
          payer: "Pension 2",
          box1GrossDistributionCents: d(65_000),
          box2aTaxableAmountCents: d(65_000),
          box7DistributionCode: "7",
          iraSepSimple: false,
          owner: "spouse",
        },
      ],
    };

    const result = calculateReturn(fullYearInput);
    expect(result.state.formName).toBe("Form 500");
    expect(lineCents(result.state.lines, "10")).toBe(d(100_000));
    expect(lineCents(result.state.lines, "11")).toBe(d(24_000));
    expect(lineCents(result.state.lines, "15c")).toBe(d(76_000));
    expect(result.state.totalTaxCents).toBe(gaOracleTaxCents(d(76_000), 2025, "mfj"));
  });
});
