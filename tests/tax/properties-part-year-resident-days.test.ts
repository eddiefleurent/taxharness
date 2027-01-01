import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { resolvePartYearResidentDays } from "../../src/tax/states/move-dates.js";
import { runProperty } from "../helpers/property-harness.js";

const MS_PER_DAY = 86_400_000;

function oracleDaysInYear(year: number): number {
  const start = Date.UTC(year, 0, 1);
  const next = Date.UTC(year + 1, 0, 1);
  return Math.round((next - start) / MS_PER_DAY);
}

function oracleIsoDate(year: number, dayIndex1Based: number): string {
  const dt = new Date(Date.UTC(year, 0, dayIndex1Based));
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function oracleInclusiveDays(startDate: string, endDate: string): number {
  const [sy, sm, sd] = startDate.split("-").map(Number);
  const [ey, em, ed] = endDate.split("-").map(Number);
  const startMs = Date.UTC(sy!, sm! - 1, sd!);
  const endMs = Date.UTC(ey!, em! - 1, ed!);
  return Math.round((endMs - startMs) / MS_PER_DAY) + 1;
}

function makePartYearInput(
  state: "VA" | "ID" | "DC" | "MA",
  taxYear: 2024 | 2025 | 2026,
  wagesCents: number,
  entry: { apportionmentRatio: number; startDate?: string; endDate?: string; residentDays?: number; residentMonths?: number },
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.15),
        state,
        box16StateWagesCents: Math.round(wagesCents * entry.apportionmentRatio),
        box17StateWithheldCents: Math.round(wagesCents * entry.apportionmentRatio * 0.05),
      },
    ],
    form1099Ints: [],
    form1099Divs: [],
    capitalLots: [],
    partYearStates: [
      { state, residency: "part_year", ...entry },
      { state: "TX", residency: "part_year", apportionmentRatio: Number((1 - entry.apportionmentRatio).toFixed(4)) },
    ],
    ...extra,
  };
}

function singleChildDraft(): Partial<TaxReturnInputDraft> {
  return {
    federalDependentCredits: {
      primaryTin: "work_ssn",
      dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
    },
  };
}

describe("part-year resident days derived from move dates", () => {
  it("matches explicit residentDays and clears blockers for VA, ID, and DC acceptance cases", () => {
    const vaByDates = calculateReturn(
      makePartYearInput("VA", 2025, 10_000_000, { apportionmentRatio: 0.6, startDate: "2025-01-01", endDate: "2025-06-30" }),
    );
    const vaByDays = calculateReturn(makePartYearInput("VA", 2025, 10_000_000, { apportionmentRatio: 0.6, residentDays: 181 }));
    const vaDatesState = vaByDates.stateReturns!.find((r) => r.code === "VA")!;
    const vaDaysState = vaByDays.stateReturns!.find((r) => r.code === "VA")!;
    expect(vaDatesState.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
    expect(vaDatesState.totalTaxCents).toBe(vaDaysState.totalTaxCents);
    expect(vaDatesState.taxableIncomeCents).toBe(vaDaysState.taxableIncomeCents);

    const idByDates = calculateReturn(
      makePartYearInput(
        "ID",
        2025,
        10_000_000,
        { apportionmentRatio: 0.6, startDate: "2025-01-01", endDate: "2025-06-30" },
        singleChildDraft(),
      ),
    );
    const idByDays = calculateReturn(
      makePartYearInput("ID", 2025, 10_000_000, { apportionmentRatio: 0.6, residentDays: 181 }, singleChildDraft()),
    );
    const idDatesState = idByDates.stateReturns!.find((r) => r.code === "ID")!;
    const idDaysState = idByDays.stateReturns!.find((r) => r.code === "ID")!;
    expect(idDatesState.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(false);
    expect(idDatesState.totalTaxCents).toBe(idDaysState.totalTaxCents);
    expect(idDatesState.lines.find((l) => l.line === "4a")?.amountCents).toBe(idDaysState.lines.find((l) => l.line === "4a")?.amountCents);

    const dcByDates = calculateReturn(
      makePartYearInput("DC", 2025, 10_000_000, { apportionmentRatio: 0.6, startDate: "2025-01-01", endDate: "2025-03-31" }),
    );
    const dcByDays = calculateReturn(makePartYearInput("DC", 2025, 10_000_000, { apportionmentRatio: 0.6, residentDays: 90 }));
    const dcNoDays = calculateReturn(makePartYearInput("DC", 2025, 10_000_000, { apportionmentRatio: 0.6 }));
    const dcDatesState = dcByDates.stateReturns!.find((r) => r.code === "DC")!;
    const dcDaysState = dcByDays.stateReturns!.find((r) => r.code === "DC")!;
    const dcFallbackState = dcNoDays.stateReturns!.find((r) => r.code === "DC")!;
    expect(dcDatesState.totalTaxCents).toBe(dcDaysState.totalTaxCents);
    expect(dcDatesState.totalTaxCents).not.toBe(dcFallbackState.totalTaxCents);
  });

  it("Property: move-date-only part-year returns match explicit oracle residentDays across regular and leap years", () => {
    runProperty({
      name: "part-year move-date resident-days parity",
      runs: 60,
      baseSeed: 0x7a12_2025,
      generate: (rng) => {
        const state = rng.pick(["VA", "ID", "DC", "MA"] as const);
        const taxYear = state === "ID" ? rng.pick([2024, 2025] as const) : rng.pick([2024, 2025, 2026] as const);
        const totalDays = oracleDaysInYear(taxYear);
        const startDoy = rng.int(1, totalDays - 1);
        const endDoy = rng.int(startDoy, totalDays);
        const startDate = oracleIsoDate(taxYear, startDoy);
        const endDate = oracleIsoDate(taxYear, endDoy);
        const wagesCents = rng.int(40_000, 180_000) * 100;
        const apportionmentRatio = Number((rng.int(20, 80) / 100).toFixed(2));
        return { state, taxYear, startDate, endDate, wagesCents, apportionmentRatio };
      },
      check: ({ state, taxYear, startDate, endDate, wagesCents, apportionmentRatio }) => {
        const expectedDays = oracleInclusiveDays(startDate, endDate);
        const extra = state === "ID" ? singleChildDraft() : {};
        const byDates = calculateReturn(makePartYearInput(state, taxYear, wagesCents, { apportionmentRatio, startDate, endDate }, extra));
        const byExplicitDays = calculateReturn(
          makePartYearInput(
            state,
            taxYear,
            wagesCents,
            state === "ID"
              ? { apportionmentRatio, startDate, endDate, residentDays: expectedDays }
              : { apportionmentRatio, residentDays: expectedDays },
            extra,
          ),
        );
        expect(byDates.invariants).toEqual([]);
        const datesRow = byDates.stateReturns!.find((r) => r.code === state)!;
        const daysRow = byExplicitDays.stateReturns!.find((r) => r.code === state)!;
        expect(datesRow.totalTaxCents).toBe(daysRow.totalTaxCents);
        expect(datesRow.taxableIncomeCents).toBe(daysRow.taxableIncomeCents);
        expect(datesRow.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
        expect(datesRow.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(false);
        expect(datesRow.warnings.some((w) => w.code === "MA_RESIDENCY_DAYS_REQUIRED")).toBe(false);
      },
    });
  });

  it("Property: explicit residentDays takes precedence over conflicting move dates in VA, ID, DC, and MA", () => {
    runProperty({
      name: "explicit residentDays precedence",
      runs: 40,
      baseSeed: 0x7a12_2026,
      generate: (rng) => {
        const state = rng.pick(["VA", "ID", "DC", "MA"] as const);
        const taxYear = state === "ID" ? rng.pick([2024, 2025] as const) : rng.pick([2024, 2025, 2026] as const);
        const totalDays = oracleDaysInYear(taxYear);
        const startDate = oracleIsoDate(taxYear, 1);
        const endDate = oracleIsoDate(taxYear, 30);
        const overrideDays = rng.int(120, totalDays - 30);
        return { state, taxYear, startDate, endDate, overrideDays };
      },
      check: ({ state, taxYear, startDate, endDate, overrideDays }) => {
        const extra = state === "ID" ? singleChildDraft() : {};
        const withBoth = calculateReturn(
          makePartYearInput(
            state,
            taxYear,
            10_000_000,
            { apportionmentRatio: 0.6, startDate, endDate, residentDays: overrideDays, ...(state === "ID" ? { residentMonths: 6 } : {}) },
            extra,
          ),
        );
        const daysOnly = calculateReturn(
          makePartYearInput(
            state,
            taxYear,
            10_000_000,
            { apportionmentRatio: 0.6, residentDays: overrideDays, ...(state === "ID" ? { residentMonths: 6 } : {}) },
            extra,
          ),
        );
        const bothRow = withBoth.stateReturns!.find((r) => r.code === state)!;
        const daysRow = daysOnly.stateReturns!.find((r) => r.code === state)!;
        expect(bothRow.totalTaxCents).toBe(daysRow.totalTaxCents);
        expect(bothRow.taxableIncomeCents).toBe(daysRow.taxableIncomeCents);
      },
    });
  });

  it("preserves blocking warnings when both residentDays and valid in-year move dates are missing", () => {
    const va = calculateReturn(makePartYearInput("VA", 2025, 10_000_000, { apportionmentRatio: 0.5 }));
    const vaRow = va.stateReturns!.find((r) => r.code === "VA")!;
    expect(vaRow.warnings.some((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")).toBe(true);
    expect(vaRow.warnings.find((w) => w.code === "VA_RESIDENCY_DAYS_REQUIRED")?.message).toContain("move dates");

    const id = calculateReturn(makePartYearInput("ID", 2025, 10_000_000, { apportionmentRatio: 0.5 }, singleChildDraft()));
    const idRow = id.stateReturns!.find((r) => r.code === "ID")!;
    expect(idRow.warnings.some((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")).toBe(true);
    expect(idRow.warnings.find((w) => w.code === "ID_CTC_RESIDENCY_DAYS_REQUIRED")?.message).toContain("move dates");
    expect(idRow.lines.find((l) => l.line === "4a")?.amountCents).toBe(0);

    const ma = calculateReturn(makePartYearInput("MA", 2025, 10_000_000, { apportionmentRatio: 0.5 }));
    const maRow = ma.stateReturns!.find((r) => r.code === "MA")!;
    expect(maRow.warnings.some((w) => w.code === "MA_RESIDENCY_DAYS_REQUIRED")).toBe(true);

    const invalidCases = [
      { startDate: "2025-01-01" },
      { startDate: "2024-01-01", endDate: "2025-06-30" },
      { startDate: "2025-08-01", endDate: "2025-07-01" },
    ] as const;

    for (const badDates of invalidCases) {
      expect(resolvePartYearResidentDays(badDates, 2025)).toBeUndefined();
      const vaInvalid = calculateReturn(makePartYearInput("VA", 2025, 10_000_000, { apportionmentRatio: 0.5, ...badDates }));
      expect(vaInvalid.warnings.some((w) => w.code === "STATE_APPORTIONMENT_INCOMPLETE")).toBe(true);
      const idInvalid = calculateReturn(
        makePartYearInput("ID", 2025, 10_000_000, { apportionmentRatio: 0.5, ...badDates }, singleChildDraft()),
      );
      expect(idInvalid.warnings.some((w) => w.code === "STATE_APPORTIONMENT_INCOMPLETE")).toBe(true);
    }
  });
});
