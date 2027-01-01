import { describe, expect, it } from "vitest";
import type { StateResidency, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { resolvePartYearResidentDays } from "../../src/tax/states/move-dates.js";
import { oracleDayNumber, runProperty } from "../helpers/property-harness.js";

const MS_PER_DAY = 86_400_000;
const QUALIFYING_CHILD = { age: 8, tin: "work_ssn" as const, meetsCitizenshipRequirement: true, qualifyingChildUnder17: true };

function oracleDaysInYear(taxYear: number): number {
  return Math.round((Date.UTC(taxYear + 1, 0, 1) - Date.UTC(taxYear, 0, 1)) / MS_PER_DAY);
}

function oracleIsoDate(taxYear: number, zeroBasedDayIndex: number): string {
  const dt = new Date(Date.UTC(taxYear, 0, 1 + zeroBasedDayIndex));
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function oracleInclusiveDays(startDate: string, endDate: string): number {
  const start = oracleDayNumber(startDate);
  const end = oracleDayNumber(endDate);
  if (start === undefined || end === undefined) throw new Error(`Invalid date pair: ${startDate}..${endDate}`);
  return end - start + 1;
}

function makePartYearDraft(
  state: "VA" | "ID" | "DC" | "MA",
  taxYear: TaxYear,
  stateEntry: Partial<StateResidency>,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const wagesCents = 10_000_000;
  const ratio = stateEntry.apportionmentRatio ?? 0.5;
  const stateWagesCents = Math.round(wagesCents * ratio);
  const otherWagesCents = wagesCents - stateWagesCents;
  const otherRatio = Number((1 - ratio).toFixed(6));
  return {
    taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents: state === "ID" ? [QUALIFYING_CHILD] : [],
    },
    partYearStates: [
      { state, residency: "part_year", apportionmentRatio: ratio, ...stateEntry },
      { state: "TX", residency: "part_year", apportionmentRatio: otherRatio },
    ],
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Primary State Employer",
        box1WagesCents: stateWagesCents,
        box2FedWithheldCents: 1_000_000,
        state,
        box16StateWagesCents: stateWagesCents,
        box17StateWithheldCents: 200_000,
      },
      {
        id: "w2",
        owner: "primary",
        employer: "Texas Employer",
        box1WagesCents: otherWagesCents,
        box2FedWithheldCents: 1_000_000,
        state: "TX",
        box16StateWagesCents: otherWagesCents,
        box17StateWithheldCents: 0,
      },
    ],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    ...overrides,
  };
}

function stateRow(result: ReturnType<typeof calculateReturn>, code: "VA" | "ID" | "DC" | "MA") {
  const row = result.stateReturns?.find((item) => item.code === code);
  if (!row) throw new Error(`Missing state return for ${code}`);
  return row;
}

describe("part-year resident-day derivation from move dates", () => {
  it("clears VA_RESIDENCY_DAYS_REQUIRED and matches explicit residentDays=181 for 2025-01-01..2025-06-30", () => {
    const startDate = "2025-01-01";
    const endDate = "2025-06-30";
    const expectedDays = oracleInclusiveDays(startDate, endDate);
    expect(expectedDays).toBe(181);

    const byDatesDraft = makePartYearDraft("VA", 2025, { startDate, endDate, apportionmentRatio: 0.6 });
    const byDaysDraft = makePartYearDraft("VA", 2025, { residentDays: expectedDays, apportionmentRatio: 0.6 });

    const byDates = calculateReturn(byDatesDraft);
    const byDays = calculateReturn(byDaysDraft);
    const vaByDates = stateRow(byDates, "VA");
    const vaByDays = stateRow(byDays, "VA");

    expect(byDates.invariants).toEqual([]);
    expect(vaByDates.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
    expect(filingReadiness(byDatesDraft, byDates).status).toBe("ready");
    expect(vaByDates.totalTaxCents).toBe(vaByDays.totalTaxCents);
    expect(vaByDates.taxableIncomeCents).toBe(vaByDays.taxableIncomeCents);
  });

  it("clears ID_CTC_RESIDENCY_DAYS_REQUIRED and matches explicit residentDays=181 for 2025-01-01..2025-06-30", () => {
    const startDate = "2025-01-01";
    const endDate = "2025-06-30";
    const expectedDays = oracleInclusiveDays(startDate, endDate);
    expect(expectedDays).toBe(181);

    const byDatesDraft = makePartYearDraft("ID", 2025, { startDate, endDate, apportionmentRatio: 0.6 });
    const byDaysDraft = makePartYearDraft("ID", 2025, { residentDays: expectedDays, apportionmentRatio: 0.6 });

    const byDates = calculateReturn(byDatesDraft);
    const byDays = calculateReturn(byDaysDraft);
    const idByDates = stateRow(byDates, "ID");
    const idByDays = stateRow(byDays, "ID");

    expect(byDates.invariants).toEqual([]);
    expect(idByDates.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(false);
    expect(filingReadiness(byDatesDraft, byDates).status).toBe("ready");
    expect(idByDates.totalTaxCents).toBe(idByDays.totalTaxCents);
    expect(idByDates.lines.find((l) => l.line === "4a")?.amountCents).toBe(idByDays.lines.find((l) => l.line === "4a")?.amountCents);
    expect(idByDates.lines.find((l) => l.line === "4a")?.amountCents).toBeGreaterThan(0);
  });

  it("matches explicit residentDays=90 for part-year DC on 2025-01-01..2025-03-31 instead of income ratio fallback", () => {
    const startDate = "2025-01-01";
    const endDate = "2025-03-31";
    const expectedDays = oracleInclusiveDays(startDate, endDate);
    expect(expectedDays).toBe(90);

    const byDatesDraft = makePartYearDraft("DC", 2025, { startDate, endDate, apportionmentRatio: 0.7 });
    const byDaysDraft = makePartYearDraft("DC", 2025, { residentDays: expectedDays, apportionmentRatio: 0.7 });
    const ratioOnlyDraft = makePartYearDraft("DC", 2025, { apportionmentRatio: 0.7 });

    const byDates = calculateReturn(byDatesDraft);
    const byDays = calculateReturn(byDaysDraft);
    const ratioOnly = calculateReturn(ratioOnlyDraft);

    const dcByDates = stateRow(byDates, "DC");
    const dcByDays = stateRow(byDays, "DC");
    const dcRatioOnly = stateRow(ratioOnly, "DC");

    expect(byDates.invariants).toEqual([]);
    expect(dcByDates.totalTaxCents).toBe(dcByDays.totalTaxCents);
    expect(dcByDates.taxableIncomeCents).toBe(dcByDays.taxableIncomeCents);
    expect(dcByDates.totalTaxCents).not.toBe(dcRatioOnly.totalTaxCents);
  });

  it("Property: VA, ID, DC, and MA move-date returns match explicit residentDays across regular and leap years", () => {
    runProperty({
      name: "part-year move dates match explicit residentDays",
      runs: 60,
      baseSeed: 0x51a7_2025,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025] as const);
        const yearDays = oracleDaysInYear(taxYear);
        const startIdx = rng.int(0, yearDays - 1);
        const endIdx = rng.int(startIdx, yearDays - 1);
        const startDate = oracleIsoDate(taxYear, startIdx);
        const endDate = oracleIsoDate(taxYear, endIdx);
        const state = rng.pick(["VA", "ID", "DC", "MA"] as const);
        const apportionmentRatio = rng.int(20, 80) / 100;
        return { taxYear, startDate, endDate, state, apportionmentRatio };
      },
      check: ({ taxYear, startDate, endDate, state, apportionmentRatio }) => {
        const oracleDays = oracleInclusiveDays(startDate, endDate);
        expect(resolvePartYearResidentDays({ startDate, endDate }, taxYear)).toBe(oracleDays);

        const extraEntry: Partial<StateResidency> = state === "ID" ? { residentMonths: 6 } : {};
        const byDatesDraft = makePartYearDraft(state, taxYear, { startDate, endDate, apportionmentRatio, ...extraEntry });
        const byDaysDraft = makePartYearDraft(state, taxYear, { residentDays: oracleDays, apportionmentRatio, ...extraEntry });

        const byDates = calculateReturn(byDatesDraft);
        const byDays = calculateReturn(byDaysDraft);
        const rowByDates = stateRow(byDates, state);
        const rowByDays = stateRow(byDays, state);

        expect(byDates.invariants).toEqual([]);
        expect(rowByDates.totalTaxCents).toBe(rowByDays.totalTaxCents);
        expect(rowByDates.taxableIncomeCents).toBe(rowByDays.taxableIncomeCents);
        expect(rowByDates.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
        expect(rowByDates.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(false);
        expect(rowByDates.warnings.some((w) => w.code === "MA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
        if (state === "ID") {
          expect(rowByDates.lines.find((l) => l.line === "4a")?.amountCents).toBe(
            rowByDays.lines.find((l) => l.line === "4a")?.amountCents,
          );
        }
      },
    });
  });

  it("handles leap-year 2024 move dates spanning Feb 29 accurately against 366 days across VA, ID, DC, and MA", () => {
    const startDate = "2024-02-01";
    const endDate = "2024-03-31";
    const expectedDays = oracleInclusiveDays(startDate, endDate);
    expect(oracleDaysInYear(2024)).toBe(366);
    expect(expectedDays).toBe(60);

    for (const state of ["VA", "ID", "DC", "MA"] as const) {
      const extraEntry: Partial<StateResidency> = state === "ID" ? { residentMonths: 2 } : {};
      const byDatesDraft = makePartYearDraft(state, 2024, { startDate, endDate, apportionmentRatio: 0.75, ...extraEntry });
      const byDaysDraft = makePartYearDraft(state, 2024, { residentDays: expectedDays, apportionmentRatio: 0.75, ...extraEntry });

      const byDates = calculateReturn(byDatesDraft);
      const byDays = calculateReturn(byDaysDraft);
      const rowByDates = stateRow(byDates, state);
      const rowByDays = stateRow(byDays, state);

      expect(byDates.invariants).toEqual([]);
      expect(rowByDates.totalTaxCents).toBe(rowByDays.totalTaxCents);
      expect(rowByDates.taxableIncomeCents).toBe(rowByDays.taxableIncomeCents);
      expect(filingReadiness(byDatesDraft, byDates).status).toBe("ready");
    }
  });

  it("Property: explicit residentDays takes precedence over move dates in VA, ID, DC, and MA", () => {
    runProperty({
      name: "explicit residentDays override precedence",
      runs: 48,
      baseSeed: 0x0e0e_2025,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025] as const);
        const yearDays = oracleDaysInYear(taxYear);
        const startIdx = rng.int(0, 60);
        const endIdx = rng.int(startIdx + 10, 120);
        const startDate = oracleIsoDate(taxYear, startIdx);
        const endDate = oracleIsoDate(taxYear, endIdx);
        const overrideDays = rng.pick([0, rng.int(200, yearDays)] as const);
        const state = rng.pick(["VA", "ID", "DC", "MA"] as const);
        return { taxYear, startDate, endDate, overrideDays, state };
      },
      check: ({ taxYear, startDate, endDate, overrideDays, state }) => {
        expect(resolvePartYearResidentDays({ residentDays: overrideDays, startDate, endDate }, taxYear)).toBe(overrideDays);

        const extraEntry: Partial<StateResidency> = state === "ID" ? { residentMonths: 6 } : {};
        const bothDraft = makePartYearDraft(state, taxYear, {
          residentDays: overrideDays,
          startDate,
          endDate,
          apportionmentRatio: 0.5,
          ...extraEntry,
        });
        const explicitOnlyDraft = makePartYearDraft(state, taxYear, { residentDays: overrideDays, apportionmentRatio: 0.5, ...extraEntry });

        const both = calculateReturn(bothDraft);
        const explicitOnly = calculateReturn(explicitOnlyDraft);
        const rowBoth = stateRow(both, state);
        const rowExplicit = stateRow(explicitOnly, state);

        expect(rowBoth.totalTaxCents).toBe(rowExplicit.totalTaxCents);
        expect(rowBoth.taxableIncomeCents).toBe(rowExplicit.taxableIncomeCents);
      },
    });
  });

  it("still blocks VA and ID when both residentDays and valid in-year move dates are missing or invalid", () => {
    const invalidCases: Array<Partial<StateResidency>> = [
      {},
      { startDate: "2025-01-01" },
      { endDate: "2025-06-30" },
      { startDate: "2025-08-01", endDate: "2025-07-01" },
      { startDate: "2024-12-15", endDate: "2025-06-30" },
    ];

    for (const invalidDates of invalidCases) {
      expect(resolvePartYearResidentDays(invalidDates, 2025)).toBeUndefined();
    }

    const vaDraft = makePartYearDraft("VA", 2025, { apportionmentRatio: 0.5 });
    const vaResult = calculateReturn(vaDraft);
    const vaReadiness = filingReadiness(vaDraft, vaResult);
    const vaWarning = stateRow(vaResult, "VA").warnings.find((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED");
    expect(vaWarning?.message).toContain("move dates");
    expect(vaReadiness.status).toBe("draft");
    expect(vaReadiness.reasons.some((r) => r.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(true);
    const vaStep = vaReadiness.manualSteps.find((s) => s.code === "VA_RESIDENCY_DAYS_REQUIRED");
    expect(vaStep?.message).toContain("move dates");

    const idDraft = makePartYearDraft("ID", 2025, { apportionmentRatio: 0.5 });
    const idResult = calculateReturn(idDraft);
    const idReadiness = filingReadiness(idDraft, idResult);
    const idWarning = stateRow(idResult, "ID").warnings.find((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED");
    expect(idWarning?.message).toContain("move dates");
    expect(idReadiness.status).toBe("draft");
    expect(idReadiness.reasons.some((r) => r.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(true);
    const idStep = idReadiness.manualSteps.find((s) => s.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED");
    expect(idStep?.message).toContain("move dates");
  });
});
