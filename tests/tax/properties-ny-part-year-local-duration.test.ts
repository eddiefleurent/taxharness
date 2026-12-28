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
    const cases: ReadonlyArray<readonly [string, 2024 | 2025, Partial<StateResidency>, TaxReturnInputDraft["nyLocalResidency"], boolean]> =
      [
        [
          "sep-dec 4 ok",
          2025,
          { startDate: "2025-09-01", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 4 },
          false,
        ],
        [
          "sep-dec 5 conflict",
          2025,
          { startDate: "2025-09-01", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 5 },
          true,
        ],
        [
          "sep-dec move 2+2 ok",
          2025,
          { startDate: "2025-09-01", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 2, yonkersPartYearResident: true, yonkersMonthsResident: 2 },
          false,
        ],
        [
          "sep-dec move 3+2 conflict",
          2025,
          { startDate: "2025-09-01", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 3, yonkersPartYearResident: true, yonkersMonthsResident: 2 },
          true,
        ],
        [
          "nov16-dec31 1 ok",
          2025,
          { startDate: "2025-11-16", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 1 },
          false,
        ],
        [
          "nov16-dec31 2 conflict",
          2025,
          { startDate: "2025-11-16", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 2 },
          true,
        ],
        [
          "nov16-dec31 move 1+1 ok",
          2025,
          { startDate: "2025-11-16", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 1, yonkersPartYearResident: true, yonkersMonthsResident: 1 },
          false,
        ],
        [
          "nov15-dec31 2 ok",
          2025,
          { startDate: "2025-11-15", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 2 },
          false,
        ],
        [
          "jan1-mar15 2 ok",
          2025,
          { startDate: "2025-01-01", endDate: "2025-03-15" },
          { nycPartYearResident: true, nycMonthsResident: 2 },
          false,
        ],
        [
          "jan1-mar15 3 conflict",
          2025,
          { startDate: "2025-01-01", endDate: "2025-03-15" },
          { nycPartYearResident: true, nycMonthsResident: 3 },
          true,
        ],
        [
          "jan1-mar16 3 ok",
          2025,
          { startDate: "2025-01-01", endDate: "2025-03-16" },
          { nycPartYearResident: true, nycMonthsResident: 3 },
          false,
        ],
        [
          "nonleap feb14 2 conflict",
          2025,
          { startDate: "2025-01-01", endDate: "2025-02-14" },
          { nycPartYearResident: true, nycMonthsResident: 2 },
          true,
        ],
        [
          "nonleap feb15 2 ok",
          2025,
          { startDate: "2025-01-01", endDate: "2025-02-15" },
          { nycPartYearResident: true, nycMonthsResident: 2 },
          false,
        ],
        [
          "leap feb15-dec31 11 ok",
          2024,
          { startDate: "2024-02-15", endDate: "2024-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 11 },
          false,
        ],
        [
          "leap feb16-dec31 11 conflict",
          2024,
          { startDate: "2024-02-16", endDate: "2024-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 11 },
          true,
        ],
        [
          "cross-month jan20-may10 4 ok",
          2025,
          { startDate: "2025-01-20", endDate: "2025-05-10" },
          { nycPartYearResident: true, nycMonthsResident: 4 },
          false,
        ],
        [
          "sep16-dec31 move 1+3 ok",
          2025,
          { startDate: "2025-09-16", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 1, yonkersPartYearResident: true, yonkersMonthsResident: 3 },
          false,
        ],
        [
          "sep16-dec31 single 4 conflict",
          2025,
          { startDate: "2025-09-16", endDate: "2025-12-31" },
          { nycPartYearResident: true, nycMonthsResident: 4 },
          true,
        ],
        [
          "short stay 11d conflict",
          2025,
          { startDate: "2025-09-20", endDate: "2025-09-30" },
          { nycPartYearResident: true, nycMonthsResident: 1 },
          true,
        ],
        ["explicit 0 months conflict", 2025, { residentMonths: 0 }, { nycPartYearResident: true, nycMonthsResident: 1 }, true],
        [
          "dates beat inflated explicit",
          2025,
          { startDate: "2025-09-01", endDate: "2025-12-31", residentMonths: 9 },
          { nycPartYearResident: true, nycMonthsResident: 6 },
          true,
        ],
        [
          "explicit tighter than dates",
          2025,
          { startDate: "2025-01-01", endDate: "2025-12-31", residentMonths: 4 },
          { nycPartYearResident: true, nycMonthsResident: 5 },
          true,
        ],
        ["days-only 122 blocks 8", 2025, { residentDays: 122 }, { nycPartYearResident: true, nycMonthsResident: 8 }, true],
        ["days-only 122 allows 4", 2025, { residentDays: 122 }, { nycPartYearResident: true, nycMonthsResident: 4 }, false],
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
          nycMonths: rng.int(1, 12),
          yonkersMonths: rng.int(1, 12),
        };
      },
      check: ({ taxYear, mode, startDate, endDate, residentMonths, residentDays, nycPart, yonkersPart, nycMonths, yonkersMonths }) => {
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
          ...(yonkersPart ? { yonkersPartYearResident: true, yonkersMonthsResident: yonkersMonths } : {}),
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
        expect(result.invariants).toEqual([]);
        expect(gate.reasons.some((r) => r.code === "NY_PART_YEAR_LOCAL_MONTHS_CONFLICT")).toBe(expectedConflict);
        expect(gate.status).toBe(expectedConflict ? "draft" : "ready");
      },
    });
  });
});
