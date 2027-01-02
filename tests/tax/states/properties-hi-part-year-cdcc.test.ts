import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { hiN15FieldsForYear } from "../../../src/export/states/hi-n15-fields.js";
import { mapHiN15Fields } from "../../../src/export/states/pynr-hi-id-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../../src/export/states/state-acroform-registry.js";
import { d } from "../../../src/tax/core/index.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj"];

function hiRatePercent(agiDollars: number): number {
  if (agiDollars <= 25_000) return 25;
  if (agiDollars <= 30_000) return 24;
  if (agiDollars <= 35_000) return 23;
  if (agiDollars <= 40_000) return 22;
  if (agiDollars <= 45_000) return 21;
  if (agiDollars <= 50_000) return 20;
  return 15;
}

function oracleHiCdccCents(agiDollars: number, careDollars: number, qualifyingPersons: 1 | 2): number {
  const capDollars = qualifyingPersons >= 2 ? 20_000 : 10_000;
  const eligibleDollars = Math.min(careDollars, capDollars);
  return Math.round(eligibleDollars * hiRatePercent(agiDollars));
}

function buildDraft(params: {
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  primaryWagesCents: number;
  spouseWagesCents?: number;
  careExpensesCents: number;
  qualifyingPersons: 1 | 2;
  residency?: "part_year" | "nonresident";
  apportionmentRatio?: number;
  residentDays?: number;
  withholdingCents?: number;
  roundingMode?: "cents" | "wholeDollar";
}): TaxReturnInputDraft {
  const joint = params.filingStatus === "mfj";
  const spouseWages = joint ? (params.spouseWagesCents ?? params.primaryWagesCents) : 0;
  const deps = Array.from({ length: params.qualifyingPersons }, (_, i) => ({
    age: i === 0 ? 4 : 7,
    qualifyingChildUnder17: true,
    meetsCitizenshipRequirement: true,
    tin: "work_ssn" as const,
  }));
  return {
    taxYear: params.taxYear,
    filingStatus: params.filingStatus,
    state: "HI",
    roundingMode: params.roundingMode ?? "cents",
    w2s: [
      {
        id: "w-p",
        owner: "primary",
        employer: "Example Primary",
        state: "HI",
        box1WagesCents: params.primaryWagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: params.withholdingCents ?? 0,
      },
      ...(joint
        ? [
            {
              id: "w-s",
              owner: "spouse" as const,
              employer: "Example Spouse",
              state: "HI" as const,
              box1WagesCents: spouseWages,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : []),
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      ...(joint ? { spouseTin: "work_ssn" as const } : {}),
      specialSituations: false,
      dependents: deps,
    },
    dependentCareExpensesCents: params.careExpensesCents,
    dependentCareQualifyingPersons: params.qualifyingPersons,
    ...(params.residency
      ? {
          partYearStates: [
            {
              state: "HI" as const,
              residency: params.residency,
              apportionmentRatio: params.apportionmentRatio ?? 0.25,
              ...(params.residentDays !== undefined ? { residentDays: params.residentDays } : {}),
            },
          ],
        }
      : {}),
  };
}

function hiRow(result: ReturnType<typeof calculateReturn>) {
  const row = result.stateReturns?.find((entry) => entry.code === "HI");
  if (!row) throw new Error("Missing HI stateReturns row");
  return row;
}

function netLiabilityCents(row: { totalTaxCents: number; refundableCreditsCents?: number }): number {
  return row.totalTaxCents - (row.refundableCreditsCents ?? 0);
}

function effectiveCdccCents(
  params: Omit<Parameters<typeof buildDraft>[0], "careExpensesCents">,
  careExpensesCents: number,
): { creditCents: number; withRes: ReturnType<typeof calculateReturn>; withoutRes: ReturnType<typeof calculateReturn> } {
  const withRes = calculateReturn(buildDraft({ ...params, careExpensesCents }));
  const withoutRes = calculateReturn(buildDraft({ ...params, careExpensesCents: 0 }));
  const withRow = params.residency ? hiRow(withRes) : withRes.state;
  const withoutRow = params.residency ? hiRow(withoutRes) : withoutRes.state;
  return { creditCents: netLiabilityCents(withoutRow) - netLiabilityCents(withRow), withRes, withoutRes };
}

describe("Hawaii Form N-15 part-year CDCC without income-ratio proration", () => {
  it("gives a 25%-ratio part-year filer the full $3,000 refundable CDCC across tax years 2022-2026", () => {
    for (const taxYear of YEARS) {
      const { creditCents, withRes } = effectiveCdccCents(
        {
          taxYear,
          filingStatus: "single",
          primaryWagesCents: d(100_000),
          qualifyingPersons: 2,
          residency: "part_year",
          apportionmentRatio: 0.25,
          residentDays: 91,
        },
        d(20_000),
      );
      const row = hiRow(withRes);
      expect(withRes.invariants).toEqual([]);
      expect(creditCents).toBe(d(3_000));
      expect(row.totalTaxCents).toBe(0);
      expect(row.refundableCreditsCents ?? 0).toBeGreaterThan(0);
      expect(row.warnings.map((w) => w.code)).toContain("HI_PART_YEAR_CDCC_RESIDENCY_EXPENSES");
      expect(row.warnings.map((w) => w.code)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");

      const draft = buildDraft({
        taxYear,
        filingStatus: "single",
        primaryWagesCents: d(100_000),
        careExpensesCents: d(20_000),
        qualifyingPersons: 2,
        residency: "part_year",
        apportionmentRatio: 0.25,
        residentDays: 91,
      });
      const plan = planStatePdfExports(draft, withRes).find((p) => p.code === "HI");
      const spec = plan?.specs[0];
      if (!plan || !spec) throw new Error("Missing HI Form N-15 export plan");
      const mapped = mapHiN15Fields(draft, row, withRes, plan.residency);
      const fields = hiN15FieldsForYear(taxYear);
      expect(Number.parseInt(mapped.text[fields.refund64a] ?? "NaN", 10)).toBe(Math.round(row.refundCents / 100));
      expect(Number.parseInt(mapped.text[fields.balance53] ?? "NaN", 10)).toBe(
        Math.round((row.totalTaxCents - (row.refundableCreditsCents ?? 0)) / 100),
      );
      reconcileStateReadback(spec, mapped, draft, row, withRes, plan.residency);
    }
  });

  it("stacks unprorated part-year CDCC with unprorated Form N-311 food/excise credit when residentDays > 9 months", () => {
    const common = {
      taxYear: 2025 as const,
      filingStatus: "single" as const,
      primaryWagesCents: d(24_000),
      qualifyingPersons: 1 as const,
      residency: "part_year" as const,
      apportionmentRatio: 0.25,
    };
    const withBoth = hiRow(calculateReturn(buildDraft({ ...common, careExpensesCents: d(10_000), residentDays: 300 })));
    const foodOnly = hiRow(calculateReturn(buildDraft({ ...common, careExpensesCents: 0, residentDays: 300 })));
    const cdccOnly = hiRow(calculateReturn(buildDraft({ ...common, careExpensesCents: d(10_000), residentDays: 200 })));
    const neither = hiRow(calculateReturn(buildDraft({ ...common, careExpensesCents: 0, residentDays: 200 })));
    expect(netLiabilityCents(neither) - netLiabilityCents(foodOnly)).toBe(d(340));
    expect(netLiabilityCents(neither) - netLiabilityCents(cdccOnly)).toBe(d(2_500));
    expect(netLiabilityCents(neither) - netLiabilityCents(withBoth)).toBe(d(2_840));
  });

  it("keeps Form N-15 standard deduction and personal exemption proration intact when CDCC is claimed", () => {
    const result = calculateReturn(
      buildDraft({
        taxYear: 2025,
        filingStatus: "single",
        primaryWagesCents: d(100_000),
        careExpensesCents: d(20_000),
        qualifyingPersons: 2,
        residency: "part_year",
        apportionmentRatio: 0.25,
        residentDays: 91,
      }),
    );
    const row = hiRow(result);
    const dedLine = row.lines.find((line) => line.line === "40b/42b");
    expect(dedLine?.amountCents).toBe(Math.round((d(4_400) + 3 * d(1_144)) * 0.25));
    expect(row.taxableIncomeCents).toBe(d(25_000) - (dedLine?.amountCents ?? 0));
  });

  it("keeps Form N-15 reconciliation valid when unprorated CDCC only partially offsets tax", () => {
    const draft = buildDraft({
      taxYear: 2025,
      filingStatus: "single",
      primaryWagesCents: d(120_000),
      careExpensesCents: d(10_000),
      qualifyingPersons: 1,
      residency: "part_year",
      apportionmentRatio: 0.75,
      residentDays: 200,
    });
    const result = calculateReturn(draft);
    const row = hiRow(result);
    expect(row.totalTaxCents).toBeGreaterThan(0);
    expect(row.refundableCreditsCents ?? 0).toBe(0);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "HI");
    const spec = plan?.specs[0];
    if (!plan || !spec) throw new Error("Missing HI Form N-15 export plan");
    const mapped = mapHiN15Fields(draft, row, result, plan.residency);
    reconcileStateReadback(spec, mapped, draft, row, result, plan.residency);
  });

  it("property: part-year resident HI CDCC is invariant to the income ratio and equals full-year CDCC", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...STATUSES),
        fc.integer({ min: 25_000, max: 140_000 }),
        fc.integer({ min: 1_000, max: 25_000 }),
        fc.constantFrom<1 | 2>(1, 2),
        fc.integer({ min: 5, max: 99 }),
        fc.integer({ min: 5, max: 99 }),
        (taxYear, filingStatus, primaryDollars, careDollars, qualifyingPersons, ratioAPct, ratioBPct) => {
          const joint = filingStatus === "mfj";
          const agiDollars = joint ? primaryDollars * 2 : primaryDollars;
          const expectedCents = oracleHiCdccCents(agiDollars, careDollars, qualifyingPersons);
          const common = {
            taxYear,
            filingStatus,
            primaryWagesCents: d(primaryDollars),
            ...(joint ? { spouseWagesCents: d(primaryDollars) } : {}),
            qualifyingPersons,
          };
          const fy = effectiveCdccCents(common, d(careDollars));
          const pyA = effectiveCdccCents(
            { ...common, residency: "part_year", apportionmentRatio: ratioAPct / 100, residentDays: 180 },
            d(careDollars),
          );
          const pyB = effectiveCdccCents(
            { ...common, residency: "part_year", apportionmentRatio: ratioBPct / 100, residentDays: 180 },
            d(careDollars),
          );
          const py100 = effectiveCdccCents({ ...common, residency: "part_year", apportionmentRatio: 1, residentDays: 180 }, d(careDollars));
          expect(fy.creditCents).toBe(expectedCents);
          expect(pyA.creditCents).toBe(expectedCents);
          expect(pyB.creditCents).toBe(expectedCents);
          expect(py100.creditCents).toBe(expectedCents);
          expect(pyA.creditCents).toBe(pyB.creditCents);
          expect(pyA.creditCents).toBe(py100.creditCents);
          expect(pyA.creditCents).toBe(fy.creditCents);
          expect(pyA.withRes.invariants).toEqual([]);
        },
      ),
      { numRuns: 100, seed: 0x4849_cdcc },
    );
  });

  it("property: nonresident HI CDCC remains $0 across years, statuses, incomes, care expenses, and ratios", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...STATUSES),
        fc.integer({ min: 25_000, max: 140_000 }),
        fc.integer({ min: 1_000, max: 25_000 }),
        fc.constantFrom<1 | 2>(1, 2),
        fc.integer({ min: 5, max: 100 }),
        (taxYear, filingStatus, primaryDollars, careDollars, qualifyingPersons, ratioPct) => {
          const joint = filingStatus === "mfj";
          const { creditCents, withRes } = effectiveCdccCents(
            {
              taxYear,
              filingStatus,
              primaryWagesCents: d(primaryDollars),
              ...(joint ? { spouseWagesCents: d(primaryDollars) } : {}),
              qualifyingPersons,
              residency: "nonresident",
              apportionmentRatio: ratioPct / 100,
            },
            d(careDollars),
          );
          expect(creditCents).toBe(0);
          expect(withRes.state.lines.find((line) => line.line === "CDCC")?.amountCents ?? 0).toBe(0);
          expect(hiRow(withRes).refundableCreditsCents ?? 0).toBe(0);
          expect(withRes.invariants).toEqual([]);
        },
      ),
      { numRuns: 80, seed: 0x4849_cdcd },
    );
  });

  it("keeps full-year HI CDCC unchanged and blocks MFS without exception", () => {
    for (const taxYear of YEARS) {
      const mfs = effectiveCdccCents(
        {
          taxYear,
          filingStatus: "mfs",
          primaryWagesCents: d(60_000),
          qualifyingPersons: 2,
          residency: "part_year",
          apportionmentRatio: 0.25,
          residentDays: 91,
        },
        d(20_000),
      );
      expect(mfs.creditCents).toBe(0);
      const fy = effectiveCdccCents({ taxYear, filingStatus: "single", primaryWagesCents: d(100_000), qualifyingPersons: 2 }, d(20_000));
      expect(fy.creditCents).toBe(d(3_000));
    }
  });
});
