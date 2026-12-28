import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { StateResidency, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (value: number): number => value * 100;

function mcpPayload(tool: "taxharness_validate" | "taxharness_calculate", input: TaxReturnInputDraft) {
  return JSON.parse(dispatchToolCall(tool, { input }).content[0]?.text ?? "{}") as {
    filingReadiness?: string;
    blockingReasons?: Array<{ code: string; message: string }>;
  };
}

function nyPartYearDraft(
  taxYear: 2024 | 2025,
  nyExtra: Partial<StateResidency>,
  nyLocalResidency: TaxReturnInputDraft["nyLocalResidency"],
  njExtra: Partial<StateResidency> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "NY",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "NY",
        box1WagesCents: dollars(120_000),
        box2FedWithheldCents: dollars(20_000),
        box16StateWagesCents: dollars(120_000),
        box17StateWithheldCents: dollars(6_000),
      },
    ],
    partYearStates: [
      { state: "NY", residency: "part_year", apportionmentRatio: 0.5, ...nyExtra },
      { state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6, ...njExtra },
    ],
    nyLocalResidency,
  };
}

function isoDate(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function monthDays(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function oracleDateBounds(year: number, startDate: string, endDate: string): { single: number; combined: number } {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const counts = new Array<number>(12).fill(0);
  for (let ms = startMs; ms <= endMs; ms += 86_400_000) {
    const monthIndex = new Date(ms).getUTCMonth();
    counts[monthIndex] = (counts[monthIndex] ?? 0) + 1;
  }
  let num = 0n;
  let den = 1n;
  for (let m = 1; m <= 12; m++) {
    const c = BigInt(counts[m - 1] ?? 0);
    if (c === 0n) continue;
    const dLen = BigInt(monthDays(year, m));
    num = num * dLen + c * den;
    den *= dLen;
  }
  const q = Number(num / den);
  const r = num % den;
  const single = 2n * r > den ? q + 1 : q;
  const combined = num <= den ? single : r === 0n ? q : q + 1;
  return { single, combined };
}

function oracleDayBounds(year: number, residentDays: number): { single: number; combined: number } {
  const jan1 = Date.UTC(year, 0, 1);
  const totalDays = Math.round((Date.UTC(year + 1, 0, 1) - jan1) / 86_400_000);
  if (residentDays <= 0) return { single: 0, combined: 0 };
  if (residentDays >= totalDays) return { single: 12, combined: 12 };
  let bestSingle = 0;
  let bestCombined = 0;
  for (let offset = 0; offset + residentDays <= totalDays; offset++) {
    const start = new Date(jan1 + offset * 86_400_000).toISOString().slice(0, 10);
    const end = new Date(jan1 + (offset + residentDays - 1) * 86_400_000).toISOString().slice(0, 10);
    const bounds = oracleDateBounds(year, start, end);
    if (bounds.single > bestSingle) bestSingle = bounds.single;
    if (bounds.combined > bestCombined) bestCombined = bounds.combined;
  }
  return { single: bestSingle, combined: bestCombined };
}

function complementDates(year: number, startDate: string, endDate: string): Partial<StateResidency> {
  const startMs = Date.parse(`${startDate}T00:00:00Z`);
  const endMs = Date.parse(`${endDate}T00:00:00Z`);
  const jan1 = Date.UTC(year, 0, 1);
  const dec31 = Date.UTC(year, 11, 31);
  if (startMs > jan1) return { startDate: isoDate(year, 1, 1), endDate: new Date(startMs - 86_400_000).toISOString().slice(0, 10) };
  if (endMs < dec31) return { startDate: new Date(endMs + 86_400_000).toISOString().slice(0, 10), endDate: isoDate(year, 12, 31) };
  return {};
}

describe("NY part-year local duration bounds against authoritative state periods", () => {
  it("blocks dates-only Sep-Dec NY residency claiming 8 NYC months across readiness and MCP", () => {
    const draft = nyPartYearDraft(
      2025,
      { startDate: "2025-09-01", endDate: "2025-12-31", apportionmentRatio: 0.33 },
      { nycPartYearResident: true, nycMonthsResident: 8 },
      { startDate: "2025-01-01", endDate: "2025-08-31", apportionmentRatio: 0.67, residentMonths: 8 },
    );
    const result = calculateReturn(draft);
    const gate = filingReadiness(draft, result);
    expect(result.invariants).toEqual([]);
    expect(gate.status).toBe("draft");
    expect(gate.reasons.map((r) => r.code)).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");

    for (const tool of ["taxharness_validate", "taxharness_calculate"] as const) {
      const payload = mcpPayload(tool, draft);
      expect(payload.filingReadiness).toBe("draft");
      expect(payload.blockingReasons?.map((r) => r.code)).toContain("NY_PART_YEAR_LOCAL_MONTHS_CONFLICT");
    }
  });

  it("enforces NY Form IT-360.1 half-month, leap-year, short-stay, move-between-cities, explicit-month, and resident-day boundaries", () => {
    const span = (startDate: string, endDate: string): Partial<StateResidency> => ({ startDate, endDate });
    const nyc = (nycMonthsResident: number): TaxReturnInputDraft["nyLocalResidency"] => ({ nycPartYearResident: true, nycMonthsResident });
    const both = (nycMonthsResident: number, yonkersMonthsResident: number): TaxReturnInputDraft["nyLocalResidency"] => ({
      nycPartYearResident: true,
      nycMonthsResident,
      yonkersPartYearResident: true,
      yonkersMonthsResident,
    });
    const cases: ReadonlyArray<readonly [string, 2024 | 2025, Partial<StateResidency>, TaxReturnInputDraft["nyLocalResidency"], boolean]> =
      [
        ["sep-dec 4 ok", 2025, span("2025-09-01", "2025-12-31"), nyc(4), false],
        ["sep-dec 5 conflict", 2025, span("2025-09-01", "2025-12-31"), nyc(5), true],
        ["sep-dec move 2+2 ok", 2025, span("2025-09-01", "2025-12-31"), both(2, 2), false],
        ["sep-dec move 3+2 conflict", 2025, span("2025-09-01", "2025-12-31"), both(3, 2), true],
        ["nov16-dec31 1 ok", 2025, span("2025-11-16", "2025-12-31"), nyc(1), false],
        ["nov16-dec31 2 conflict", 2025, span("2025-11-16", "2025-12-31"), nyc(2), true],
        ["nov16-dec31 move 1+1 ok", 2025, span("2025-11-16", "2025-12-31"), both(1, 1), false],
        ["nov15-dec31 2 ok", 2025, span("2025-11-15", "2025-12-31"), nyc(2), false],
        ["jan1-mar15 2 ok", 2025, span("2025-01-01", "2025-03-15"), nyc(2), false],
        ["jan1-mar15 3 conflict", 2025, span("2025-01-01", "2025-03-15"), nyc(3), true],
        ["jan1-mar16 3 ok", 2025, span("2025-01-01", "2025-03-16"), nyc(3), false],
        ["nonleap feb14 2 conflict", 2025, span("2025-01-01", "2025-02-14"), nyc(2), true],
        ["nonleap feb15 2 ok", 2025, span("2025-01-01", "2025-02-15"), nyc(2), false],
        ["leap feb15-dec31 11 ok", 2024, span("2024-02-15", "2024-12-31"), nyc(11), false],
        ["leap feb16-dec31 11 conflict", 2024, span("2024-02-16", "2024-12-31"), nyc(11), true],
        ["cross-month jan20-may10 4 ok", 2025, span("2025-01-20", "2025-05-10"), nyc(4), false],
        ["sep16-dec31 move 1+3 ok", 2025, span("2025-09-16", "2025-12-31"), both(1, 3), false],
        ["sep16-dec31 single 4 conflict", 2025, span("2025-09-16", "2025-12-31"), nyc(4), true],
        ["short stay 11d conflict", 2025, span("2025-09-20", "2025-09-30"), nyc(1), true],
        ["sep16-30 exact half 15d conflict", 2025, span("2025-09-16", "2025-09-30"), nyc(1), true],
        ["sep15-30 16d 1 ok", 2025, span("2025-09-15", "2025-09-30"), nyc(1), false],
        ["jan1-15 15d conflict", 2025, span("2025-01-01", "2025-01-15"), nyc(1), true],
        ["jan1-16 16d 1 ok", 2025, span("2025-01-01", "2025-01-16"), nyc(1), false],
        ["nonleap feb1-14 exact half conflict", 2025, span("2025-02-01", "2025-02-14"), nyc(1), true],
        ["nonleap feb1-15 15d 1 ok", 2025, span("2025-02-01", "2025-02-15"), nyc(1), false],
        ["leap feb1-14 14d conflict", 2024, span("2024-02-01", "2024-02-14"), nyc(1), true],
        ["leap feb1-15 15d 1 ok", 2024, span("2024-02-01", "2024-02-15"), nyc(1), false],
        ["cross-month sep23-oct7 <=half conflict", 2025, span("2025-09-23", "2025-10-07"), nyc(1), true],
        ["cross-month sep23-oct8 >half 1 ok", 2025, span("2025-09-23", "2025-10-08"), nyc(1), false],
        [
          "short stay 11d 0m explicit income ok",
          2025,
          span("2025-09-20", "2025-09-30"),
          { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(4_000) },
          false,
        ],
        [
          "short stay 11d 0m yonkers explicit bps ok",
          2025,
          span("2025-09-20", "2025-09-30"),
          { yonkersPartYearResident: true, yonkersMonthsResident: 0, yonkersIncomePercentageBps: 300 },
          false,
        ],
        [
          "short stay 11d 0m both cities explicit ok",
          2025,
          span("2025-09-20", "2025-09-30"),
          { ...both(0, 0), nycPartYearTaxableIncomeCents: dollars(2_000), yonkersIncomePercentageBps: 150 },
          false,
        ],
        ["explicit 0 months conflict", 2025, { residentMonths: 0 }, nyc(1), true],
        [
          "explicit 0 months 0m explicit income ok",
          2025,
          { residentMonths: 0 },
          { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: 0 },
          false,
        ],
        ["dates beat inflated explicit", 2025, { ...span("2025-09-01", "2025-12-31"), residentMonths: 9 }, nyc(6), true],
        ["explicit tighter than dates", 2025, { ...span("2025-01-01", "2025-12-31"), residentMonths: 4 }, nyc(5), true],
        ["days-only 122 blocks 8", 2025, { residentDays: 122 }, nyc(8), true],
        ["days-only 122 allows 4", 2025, { residentDays: 122 }, nyc(4), false],
        ["days-only yonkers 5 conflict", 2025, { residentDays: 122 }, { yonkersPartYearResident: true, yonkersMonthsResident: 5 }, true],
      ];
    for (const [label, taxYear, nyExtra, local, conflict] of cases) {
      const njDates = nyExtra.startDate && nyExtra.endDate ? complementDates(taxYear, nyExtra.startDate, nyExtra.endDate) : {};
      const draft = nyPartYearDraft(taxYear, nyExtra, local, njDates);
      const result = calculateReturn(draft);
      const gate = filingReadiness(draft, result);
      expect(result.invariants, label).toEqual([]);
      expect(
        gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT"),
        label,
      ).toBe(conflict);
      expect(gate.status, label).toBe(conflict ? "draft" : "ready");
    }

    for (const badDates of [
      { startDate: "2025-12-31", endDate: "2025-09-01" },
      { startDate: "2024-09-01", endDate: "2024-12-31" },
    ]) {
      const draft = nyPartYearDraft(2025, badDates, { nycPartYearResident: true, nycMonthsResident: 4 });
      const result = calculateReturn(draft);
      expect(result.warnings.some((w) => w.code === "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT")).toBe(false);
    }
  });

  it("matches the independent calendar oracle across dates-only, explicit months, resident days, and combined bounds", () => {
    runProperty({
      name: "ny-part-year-authoritative-state-periods",
      baseSeed: 20250916,
      runs: 60,
      generate: (rng) => {
        const taxYear = rng.pick([2024, 2025] as const);
        const total = taxYear === 2024 ? 366 : 365;
        const a = rng.int(0, total - 1);
        const b = rng.int(0, total - 1);
        const lo = Math.min(a, b);
        const hi = Math.max(a, b);
        const jan1 = Date.UTC(taxYear, 0, 1);
        return {
          taxYear,
          mode: rng.pick(["dates_only", "explicit_months", "days_only", "dates_and_months"] as const),
          startDate: new Date(jan1 + lo * 86_400_000).toISOString().slice(0, 10),
          endDate: new Date(jan1 + hi * 86_400_000).toISOString().slice(0, 10),
          residentMonths: rng.int(0, 12),
          residentDays: rng.int(0, total),
          nycPart: rng.bool(),
          yonkersPart: rng.bool(),
          nycMonths: rng.int(0, 12),
          yonkersMonths: rng.int(0, 12),
          nycExplicitIncome: rng.bool(),
          yonkersExplicitAlloc: rng.bool(),
        };
      },
      check: ({
        taxYear,
        mode,
        startDate,
        endDate,
        residentMonths,
        residentDays,
        nycPart,
        yonkersPart,
        nycMonths,
        yonkersMonths,
        nycExplicitIncome,
        yonkersExplicitAlloc,
      }) => {
        if (!nycPart && !yonkersPart) return;
        const nyExtra: Partial<StateResidency> =
          mode === "dates_only"
            ? { startDate, endDate }
            : mode === "explicit_months"
              ? { residentMonths }
              : mode === "days_only"
                ? { residentDays }
                : { startDate, endDate, residentMonths };
        const draft = nyPartYearDraft(taxYear, nyExtra, {
          ...(nycPart ? { nycPartYearResident: true, nycMonthsResident: nycMonths } : {}),
          ...(nycPart && nycExplicitIncome ? { nycPartYearTaxableIncomeCents: dollars(3_600) } : {}),
          ...(yonkersPart ? { yonkersPartYearResident: true, yonkersMonthsResident: yonkersMonths } : {}),
          ...(yonkersPart && yonkersExplicitAlloc ? { yonkersIncomePercentageBps: 300 } : {}),
        });
        const result = calculateReturn(draft);
        const gate = filingReadiness(draft, result);
        const bounds =
          mode === "dates_only"
            ? oracleDateBounds(taxYear, startDate, endDate)
            : mode === "explicit_months"
              ? { single: residentMonths, combined: residentMonths }
              : mode === "days_only"
                ? oracleDayBounds(taxYear, residentDays)
                : (() => {
                    const db = oracleDateBounds(taxYear, startDate, endDate);
                    return { single: Math.min(db.single, residentMonths), combined: Math.min(db.combined, residentMonths) };
                  })();
        const expectedConflict =
          (nycPart && yonkersPart && nycMonths + yonkersMonths > bounds.combined) ||
          (nycPart && nycMonths > bounds.single) ||
          (yonkersPart && yonkersMonths > bounds.single);
        const expectedIncomeRequired =
          (nycPart && nycMonths === 0 && !nycExplicitIncome) || (yonkersPart && yonkersMonths === 0 && !yonkersExplicitAlloc);
        expect(result.invariants).toEqual([]);
        expect(gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT")).toBe(expectedConflict);
        expect(gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_INCOME_REQUIRED")).toBe(expectedIncomeRequired);
        expect(gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED")).toBe(false);
        expect(gate.status).toBe(expectedConflict || expectedIncomeRequired ? "draft" : "ready");
      },
    });
  });

  it("handles Sep 20-30 0-month stays safely across readiness, MCP, local income preservation, and no full-year fallback", () => {
    const nyDates = { startDate: "2025-09-20", endDate: "2025-09-30", apportionmentRatio: 0.03 };
    const njDates = { startDate: "2025-01-01", endDate: "2025-09-19", apportionmentRatio: 0.97, residentMonths: 9 };

    const missingMonths = nyPartYearDraft(
      2025,
      nyDates,
      { nycPartYearResident: true, nycPartYearTaxableIncomeCents: dollars(4_000) },
      njDates,
    );
    const missingGate = filingReadiness(missingMonths, calculateReturn(missingMonths));
    expect(missingGate.status).toBe("draft");
    expect(missingGate.reasons.map((r) => r.code)).toContain("NY_PART_YEAR_LOCAL_MONTHS_REQUIRED");
    expect(missingGate.reasons.map((r) => r.code)).not.toContain("NY_PART_YEAR_LOCAL_INCOME_REQUIRED");
    expect(mcpPayload("taxharness_validate", missingMonths).blockingReasons?.map((r) => r.code)).toContain(
      "NY_PART_YEAR_LOCAL_MONTHS_REQUIRED",
    );

    const zeroNoIncome = nyPartYearDraft(2025, nyDates, { nycPartYearResident: true, nycMonthsResident: 0 }, njDates);
    const zeroNoIncomeRes = calculateReturn(zeroNoIncome);
    const zeroNoIncomeGate = filingReadiness(zeroNoIncome, zeroNoIncomeRes);
    const nyZeroNoIncome = zeroNoIncomeRes.stateReturns?.find((r) => r.code === "NY");
    expect(zeroNoIncomeGate.status).toBe("draft");
    expect(zeroNoIncomeGate.reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    expect(nyZeroNoIncome?.localTaxCents).toBe(0);
    expect(nyZeroNoIncome?.lines.some((l) => l.line === "60")).toBe(false);
    for (const tool of ["taxharness_validate", "taxharness_calculate"] as const) {
      const payload = mcpPayload(tool, zeroNoIncome);
      expect(payload.filingReadiness).toBe("draft");
      expect(payload.blockingReasons?.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    }

    const zeroWithIncome = nyPartYearDraft(
      2025,
      nyDates,
      { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(4_000) },
      njDates,
    );
    const zeroWithIncomeRes = calculateReturn(zeroWithIncome);
    const nyWithIncome = zeroWithIncomeRes.stateReturns?.find((r) => r.code === "NY");
    const expectedNycTax = Math.round(4_025 * 0.03078) * 100;
    expect(filingReadiness(zeroWithIncome, zeroWithIncomeRes).status).toBe("ready");
    expect(nyWithIncome?.localTaxCents).toBe(expectedNycTax);
    expect(nyWithIncome?.lines.find((l) => l.line === "360.1-nyc")?.amountCents).toBe(expectedNycTax);
    expect(nyWithIncome?.lines.some((l) => l.line === "60")).toBe(false);
    expect(nyWithIncome?.lines.find((l) => l.line === "60a")?.amountCents).toBe(Math.round(4_000 * 0.00171) * 100);
    for (const tool of ["taxharness_validate", "taxharness_calculate"] as const) {
      expect(mcpPayload(tool, zeroWithIncome).filingReadiness).toBe("ready");
    }

    const lowAgiShortStay: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "NY",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          state: "NY",
          box1WagesCents: dollars(10_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: dollars(10_000),
          box17StateWithheldCents: dollars(200),
          box19NycWithheldCents: dollars(100),
        },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 0, nycPartYearTaxableIncomeCents: dollars(2_000) },
    };
    const lowAgiOmittedRes = calculateReturn(lowAgiShortStay);
    const lowAgiOmittedGate = filingReadiness(lowAgiShortStay, lowAgiOmittedRes);
    expect(lowAgiOmittedGate.status).toBe("draft");
    expect(lowAgiOmittedGate.reasons.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    expect(lowAgiOmittedGate.reasons[0]?.message).toContain("nycPartYearNyAgiCents");
    expect(lowAgiOmittedRes.state.lines.some((l) => l.line === "70")).toBe(false);
    for (const tool of ["taxharness_validate", "taxharness_calculate"] as const) {
      const payload = mcpPayload(tool, lowAgiShortStay);
      expect(payload.filingReadiness).toBe("draft");
      expect(payload.blockingReasons?.map((r) => r.code)).toEqual(["NY_PART_YEAR_LOCAL_INCOME_REQUIRED"]);
    }

    const lowAgiWithNycAgi: TaxReturnInputDraft = {
      ...lowAgiShortStay,
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 0,
        nycPartYearTaxableIncomeCents: dollars(2_000),
        nycPartYearNyAgiCents: dollars(2_500),
      },
    };
    const lowAgiRes = calculateReturn(lowAgiWithNycAgi);
    expect(filingReadiness(lowAgiWithNycAgi, lowAgiRes).status).toBe("ready");
    expect(lowAgiRes.state.lines.find((l) => l.line === "47")?.amountCents).toBe(dollars(2_000));
    expect(lowAgiRes.state.lines.some((l) => l.line === "48")).toBe(false);
    expect(lowAgiRes.state.lines.some((l) => l.line === "69")).toBe(false);
    expect(lowAgiRes.state.lines.find((l) => l.line === "70")?.amountCents).toBe(dollars(41));
    expect(lowAgiRes.state.lines.find((l) => l.line === "69a")?.amountCents).toBe(Math.round(2_000 * 0.00171) * 100);
    expect(lowAgiRes.state.localTaxCents).toBe(Math.round(2_025 * 0.03078) * 100);
    expect(lowAgiRes.state.localWithholdingCents).toBe(dollars(100));
    for (const tool of ["taxharness_validate", "taxharness_calculate"] as const) {
      expect(mcpPayload(tool, lowAgiWithNycAgi).filingReadiness).toBe("ready");
    }

    const lowAgiZeroNycAgi: TaxReturnInputDraft = {
      ...lowAgiShortStay,
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 0,
        nycPartYearTaxableIncomeCents: dollars(2_000),
        nycPartYearNyAgiCents: 0,
      },
    };
    const lowAgiZeroRes = calculateReturn(lowAgiZeroNycAgi);
    expect(filingReadiness(lowAgiZeroNycAgi, lowAgiZeroRes).status).toBe("ready");
    expect(lowAgiZeroRes.state.lines.some((l) => l.line === "70")).toBe(false);

    const seShortStay = calculateReturn({
      ...lowAgiShortStay,
      w2s: [],
      scheduleCNetProfitCents: dollars(80_000),
      earnedIncomeCredit: undefined,
    });
    expect(seShortStay.state.lines.some((l) => l.line === "54b")).toBe(false);
    expect(seShortStay.warnings.some((w) => w.code === "NY_MCTMT_ALLOCATION_ESTIMATE")).toBe(true);

    const yonkersZeroNoAlloc = nyPartYearDraft(2025, nyDates, { yonkersPartYearResident: true, yonkersMonthsResident: 0 }, njDates);
    const yonkersZeroNoAllocRes = calculateReturn(yonkersZeroNoAlloc);
    expect(filingReadiness(yonkersZeroNoAlloc, yonkersZeroNoAllocRes).reasons.map((r) => r.code)).toEqual([
      "NY_PART_YEAR_LOCAL_INCOME_REQUIRED",
    ]);
    expect(yonkersZeroNoAllocRes.stateReturns?.find((r) => r.code === "NY")?.localTaxCents).toBe(0);

    const yonkersZeroWithNetTax = nyPartYearDraft(
      2025,
      nyDates,
      { yonkersPartYearResident: true, yonkersMonthsResident: 0, yonkersPartYearNetStateTaxCents: dollars(200) },
      njDates,
    );
    const yonkersZeroWithNetTaxRes = calculateReturn(yonkersZeroWithNetTax);
    expect(filingReadiness(yonkersZeroWithNetTax, yonkersZeroWithNetTaxRes).status).toBe("ready");
    expect(yonkersZeroWithNetTaxRes.stateReturns?.find((r) => r.code === "NY")?.localTaxCents).toBe(Math.round(200 * 0.1675) * 100);
  });
});
