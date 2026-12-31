import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

type StatusCase = FilingStatus | "qss";

const STATUS_CASES: readonly StatusCase[] = ["single", "hoh", "mfs", "mfj", "qss"];

const w2 = (id: string, owner: "primary" | "spouse", cents: number) => ({
  id,
  owner,
  employer: "Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: 0,
});

const otherDep = (age: number) => ({ age, qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

function statusOverrides(status: StatusCase): Partial<TaxReturnInputDraft> {
  if (status === "qss") return { filingStatus: "mfj", qualifyingSurvivingSpouse: true };
  return { filingStatus: status };
}

function mtDraft(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state: "MT", taxYear, filingStatus: "single", roundingMode: "cents", ...overrides };
}

function lineOf(result: ReturnType<typeof calculateReturn>, line: string) {
  return result.state.lines.find((row) => row.line === line);
}

function mtSevenBracketOracle(taxYear: 2022 | 2023, taxableCents: number): number {
  const edges =
    taxYear === 2022
      ? [330_000, 580_000, 890_000, 1_200_000, 1_540_000, 1_980_000]
      : [360_000, 630_000, 970_000, 1_300_000, 1_680_000, 2_160_000];
  const rates = [10_000n, 20_000n, 30_000n, 40_000n, 50_000n, 60_000n, 67_500n];
  let prev = 0;
  let totalMillionths = 0n;
  for (let i = 0; i < rates.length; i += 1) {
    const cap = edges[i] ?? Number.POSITIVE_INFINITY;
    const slice = Math.max(0, Math.min(taxableCents, cap) - prev);
    totalMillionths += BigInt(slice) * (rates[i] ?? 0n);
    if (taxableCents <= cap) break;
    prev = cap;
  }
  return Number((totalMillionths + 500_000n) / 1_000_000n);
}

function mtStdDeductionOracle(taxYear: 2022 | 2023, status: StatusCase, agiCents: number): number {
  const jointBounds = status === "mfj" || status === "hoh" || status === "qss";
  const bounds =
    taxYear === 2022
      ? jointBounds
        ? { min: d(4_520), max: d(10_180) }
        : { min: d(2_260), max: d(5_090) }
      : jointBounds
        ? { min: d(4_920), max: d(11_080) }
        : { min: d(2_460), max: d(5_540) };
  const twentyPercent = Number((BigInt(agiCents) * 20n + 50n) / 100n);
  return Math.min(bounds.max, Math.max(bounds.min, twentyPercent));
}

function expectedExemptionCountOracle(
  status: StatusCase,
  primaryAge: number,
  spouseAge: number,
  primaryBlind: boolean,
  spouseBlind: boolean,
  dependents: number,
): number {
  const joint = status === "mfj";
  const filers = joint ? 2 : 1;
  const seniors = (primaryAge >= 65 ? 1 : 0) + (joint && spouseAge >= 65 ? 1 : 0);
  const blind = (primaryBlind ? 1 : 0) + (joint && spouseBlind ? 1 : 0);
  return filers + dependents + seniors + blind;
}

describe("MT 2022-2023 senior and blind personal exemptions", () => {
  it("matches statutory Line EX, taxable income, and tax across all filing statuses, ages, blindness, and dependents", () => {
    const perExemption: Record<2022 | 2023, number> = { 2022: d(2_710), 2023: d(2_960) };
    for (const taxYear of [2022, 2023] as const) {
      for (const status of STATUS_CASES) {
        runProperty({
          name: `MT ${taxYear} ${status} senior+blind exemptions`,
          runs: 15,
          baseSeed: 0x4d54_6500 + taxYear * 31 + status.charCodeAt(0) * 7 + status.length,
          generate: (rng) => ({
            wagesCents: rng.cents(5_000, 140_000, false),
            primaryAge: rng.pick([35, 64, 65, 72]),
            spouseAge: rng.pick([35, 64, 65, 72]),
            primaryBlind: rng.bool(),
            spouseBlind: rng.bool(),
            depCount: rng.int(0, 3),
          }),
          check: ({ wagesCents, primaryAge, spouseAge, primaryBlind, spouseBlind, depCount }) => {
            const dependents = Array.from({ length: depCount }, (_, idx) => otherDep(20 + idx));
            const result = calculateReturn(
              mtDraft(taxYear, {
                ...statusOverrides(status),
                primaryAge,
                spouseAge,
                primaryBlind,
                spouseBlind,
                w2s: [w2("p", "primary", wagesCents)],
                ...(depCount > 0 ? { federalDependentCredits: { primaryTin: "work_ssn", dependents } } : {}),
              }),
            );
            const expectedCount = expectedExemptionCountOracle(status, primaryAge, spouseAge, primaryBlind, spouseBlind, depCount);
            const expectedExCents = expectedCount * perExemption[taxYear];
            const stdDedCents = mtStdDeductionOracle(taxYear, status, wagesCents);
            const fedTaxCapCents = status === "mfj" ? d(10_000) : d(5_000);
            const fedTaxDedCents = Math.min(fedTaxCapCents, Math.max(0, result.federal.incomeTaxCents));
            const expectedDedCents = Math.max(stdDedCents, fedTaxDedCents);
            const expectedTaxableCents = Math.max(0, wagesCents - expectedDedCents - expectedExCents);
            const exLine = lineOf(result, "EX");
            expect(exLine?.amountCents).toBe(expectedExCents);
            expect(exLine?.label).toBe(`Montana personal exemptions (${expectedCount})`);
            expect(lineOf(result, "6")).toBeUndefined();
            expect(result.state.taxableIncomeCents).toBe(expectedTaxableCents);
            expect(result.state.totalTaxCents).toBe(mtSevenBracketOracle(taxYear, expectedTaxableCents));
          },
        });
      }
    }
  });

  it("reduces $80,000 wage tax by exact statutory amounts, ignores spouse flags on non-joint returns, and clamps taxable income at zero", () => {
    const expectedSavings: Record<2022 | 2023, { singleOne: number; singleSecond: number; mfjFour: number; perEx: number }> = {
      2022: { singleOne: 18_292, singleSecond: 18_293, mfjFour: 73_170, perEx: d(2_710) },
      2023: { singleOne: 19_980, singleSecond: 19_980, mfjFour: 79_920, perEx: d(2_960) },
    };
    for (const taxYear of [2022, 2023] as const) {
      const wages = [w2("p", "primary", d(80_000))];
      const singleBase = calculateReturn(mtDraft(taxYear, { primaryAge: 64, w2s: wages }));
      const singleSenior = calculateReturn(mtDraft(taxYear, { primaryAge: 65, w2s: wages }));
      const singleBlind = calculateReturn(mtDraft(taxYear, { primaryAge: 64, primaryBlind: true, w2s: wages }));
      const singleBoth = calculateReturn(mtDraft(taxYear, { primaryAge: 65, primaryBlind: true, w2s: wages }));
      expect(singleBase.state.totalTaxCents - singleSenior.state.totalTaxCents).toBe(expectedSavings[taxYear].singleOne);
      expect(singleBase.state.totalTaxCents - singleBlind.state.totalTaxCents).toBe(expectedSavings[taxYear].singleOne);
      expect(singleSenior.state.totalTaxCents - singleBoth.state.totalTaxCents).toBe(expectedSavings[taxYear].singleSecond);
      expect(lineOf(singleBoth, "EX")?.amountCents).toBe(3 * expectedSavings[taxYear].perEx);

      const mfjBase = calculateReturn(mtDraft(taxYear, { filingStatus: "mfj", primaryAge: 64, spouseAge: 64, w2s: wages }));
      const mfjAll = calculateReturn(
        mtDraft(taxYear, { filingStatus: "mfj", primaryAge: 65, spouseAge: 65, primaryBlind: true, spouseBlind: true, w2s: wages }),
      );
      expect(lineOf(mfjAll, "EX")?.amountCents).toBe(6 * expectedSavings[taxYear].perEx);
      expect(mfjBase.state.totalTaxCents - mfjAll.state.totalTaxCents).toBe(expectedSavings[taxYear].mfjFour);

      for (const nonJoint of ["single", "hoh", "mfs", "qss"] as const) {
        const clean = calculateReturn(mtDraft(taxYear, { ...statusOverrides(nonJoint), primaryAge: 64, w2s: wages }));
        const withSpouseFlags = calculateReturn(
          mtDraft(taxYear, { ...statusOverrides(nonJoint), primaryAge: 64, spouseAge: 70, spouseBlind: true, w2s: wages }),
        );
        expect(lineOf(withSpouseFlags, "EX")?.amountCents).toBe(lineOf(clean, "EX")?.amountCents);
        expect(withSpouseFlags.state.totalTaxCents).toBe(clean.state.totalTaxCents);
      }

      const clamped = calculateReturn(
        mtDraft(taxYear, {
          filingStatus: "mfj",
          primaryAge: 70,
          spouseAge: 68,
          primaryBlind: true,
          spouseBlind: true,
          w2s: [w2("p", "primary", d(12_000))],
        }),
      );
      expect(lineOf(clamped, "EX")?.amountCents).toBe(6 * expectedSavings[taxYear].perEx);
      expect(clamped.state.taxableIncomeCents).toBe(0);
      expect(clamped.state.totalTaxCents).toBe(0);
    }
  });

  it("keeps 2024-2026 returns unchanged and reflects updated 2022-2023 resident tax in part-year apportionment", () => {
    const line6Amounts: Record<2024 | 2025 | 2026, number> = { 2024: d(5_500), 2025: d(5_660), 2026: d(5_810) };
    const schedA = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: d(35_000),
      realEstateTaxesCents: 0,
      charitableCashCents: 0,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    };
    for (const taxYear of [2024, 2025, 2026] as const) {
      const senior = calculateReturn(mtDraft(taxYear, { primaryAge: 67, w2s: [w2("p", "primary", d(80_000))], scheduleA: schedA }));
      const seniorBlind = calculateReturn(
        mtDraft(taxYear, { primaryAge: 67, primaryBlind: true, w2s: [w2("p", "primary", d(80_000))], scheduleA: schedA }),
      );
      expect(lineOf(senior, "EX")).toBeUndefined();
      expect(lineOf(senior, "6")?.amountCents).toBe(line6Amounts[taxYear]);
      expect(lineOf(seniorBlind, "EX")).toBeUndefined();
      expect(lineOf(seniorBlind, "6")?.amountCents).toBe(line6Amounts[taxYear]);
      expect(seniorBlind.state.totalTaxCents).toBe(senior.state.totalTaxCents);
    }

    for (const taxYear of [2022, 2023] as const) {
      const baseInput = {
        filingStatus: "mfj" as const,
        primaryAge: 68,
        spouseAge: 66,
        primaryBlind: true,
        spouseBlind: true,
        w2s: [w2("p", "primary", d(80_000))],
      };
      const fullYear = calculateReturn(mtDraft(taxYear, baseInput));
      const partYear = calculateReturn(
        mtDraft(taxYear, { ...baseInput, partYearStates: [{ state: "MT", residency: "part_year", stateSourceIncomeCents: d(40_000) }] }),
      );
      const mtRow = partYear.stateReturns?.find((row) => row.code === "MT");
      const expectedHalfTax = Math.round(fullYear.state.totalTaxCents / 2);
      expect(mtRow?.totalTaxCents).toBe(expectedHalfTax);
    }
  });
});
