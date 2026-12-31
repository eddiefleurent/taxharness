import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  buildTraceIndex,
  mirrorGroups,
  mirrorTrace,
  traceForFormLine,
  traceForRow,
  traceRelations,
} from "../../src/ui/shared/form-preview-model.js";

const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;

function buildInput(taxYear: number, wagesCents: number, seProfitCents: number, interestCents: number) {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Synthetic employer",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 1_000_000,
              box5MedicareWagesCents: wagesCents,
            },
          ]
        : [],
    scheduleCNetProfitCents: seProfitCents,
    form1099Ints: interestCents > 0 ? [{ id: "int-1", payer: "Synthetic bank", owner: "primary", box1InterestCents: interestCents }] : [],
  });
}

function schedule2Entries(input: ReturnType<typeof buildInput>, customLines?: []) {
  const result = calculateReturn(input);
  const entries = mirrorGroups(result, input, customLines).find((group) => group.form === "Schedule 2")?.entries ?? [];
  return { result, entries };
}

describe("Form Preview Schedule 2 surtax lines across 2022-2026", () => {
  it("renders exactly 2 Schedule 2 rows (lines 6 and 17b) for a 2026 return with wage Additional Medicare Tax and NIIT", () => {
    const { result, entries } = schedule2Entries(buildInput(2026, 26_000_000, 0, 2_000_000));
    expect(result.federal.additionalMedicareTaxCents).toBeGreaterThan(0);
    expect(result.federal.niitCents).toBeGreaterThan(0);
    expect(entries.map((entry) => entry.line)).toEqual(["6", "17b"]);
    expect(entries.map((entry) => entry.amountCents)).toEqual([result.federal.niitCents, result.federal.additionalMedicareTaxCents]);
  });

  it("resolves every Schedule 2 surtax preview row to a real trace node for both 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const input = buildInput(taxYear, 26_000_000, 0, 2_000_000);
      const { result, entries } = schedule2Entries(input);
      expect(result.federal.additionalMedicareTaxCents).toBeGreaterThan(0);
      expect(result.federal.niitCents).toBeGreaterThan(0);
      const surtaxRows = entries.filter((entry) => /net investment income|additional medicare tax/i.test(entry.label));
      expect(surtaxRows.map((entry) => entry.line)).toEqual(taxYear >= 2026 ? ["6", "17b"] : ["11", "12"]);

      const traces = mirrorTrace(input, result);
      const index = buildTraceIndex(traces);
      for (const row of surtaxRows) {
        const trace = traceForRow(row, index);
        if (!trace) throw new Error(`Missing ${taxYear} Schedule 2 line ${row.line} trace`);
        expect(trace.form).toBe("Schedule 2");
        expect(trace.line).toBe(row.line);
        expect(trace.amountCents).toBe(row.amountCents);
        expect(trace.label.length).toBeGreaterThan(0);
        expect(trace.steps.length).toBeGreaterThan(0);

        const formLineTrace = traceForFormLine(row.form, row.line, index);
        if (!formLineTrace) throw new Error(`Missing ${taxYear} Schedule 2 line ${row.line} form-line trace`);
        expect(formLineTrace.line).toBe(row.line);
        expect(formLineTrace.amountCents).toBe(row.amountCents);
        expect(traceRelations(trace, traces).facts.length).toBeGreaterThan(0);
      }
    }
  });

  it("never emits duplicate Schedule 2 lines or duplicate surtax rows across 2022-2026", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(0, 22_000_000, 30_000_000),
        fc.constantFrom(0, 5_000_000, 25_000_000),
        fc.integer({ min: 100_000, max: 3_000_000 }),
        (taxYear, wagesCents, seProfitCents, interestCents) => {
          const input = buildInput(taxYear, wagesCents, seProfitCents, interestCents);
          for (const customLines of [undefined, [] as []]) {
            const { result, entries } = schedule2Entries(input, customLines);
            const lines = entries.map((entry) => entry.line);
            expect(new Set(lines).size).toBe(lines.length);

            const niitRows = entries.filter((entry) => /net investment income/i.test(entry.label));
            const addlMedRows = entries.filter((entry) => /additional medicare tax/i.test(entry.label));
            const f = result.federal;

            if (f.niitCents > 0) {
              expect(niitRows).toHaveLength(1);
              expect(niitRows[0]!.line).toBe(taxYear >= 2026 ? "6" : "12");
              expect(niitRows[0]!.amountCents).toBe(f.niitCents);
            } else {
              expect(niitRows).toHaveLength(0);
            }

            if (taxYear >= 2026) {
              expect(lines).not.toContain("12");
              const allowedMedLines = new Set(["11", "17b"]);
              for (const row of addlMedRows) {
                expect(allowedMedLines.has(row.line)).toBe(true);
              }
              const medTotal = addlMedRows.reduce((sum, row) => sum + row.amountCents, 0);
              expect(medTotal).toBe(f.additionalMedicareTaxCents);
              if (f.additionalMedicareTaxCents > 0 && seProfitCents === 0) {
                expect(addlMedRows.map((row) => row.line)).toEqual(["17b"]);
              }
              if (f.additionalMedicareTaxCents > 0 && wagesCents === 0) {
                expect(addlMedRows.map((row) => row.line)).toEqual(["11"]);
              }
            } else {
              expect(lines).not.toContain("6");
              expect(lines).not.toContain("17b");
              if (f.additionalMedicareTaxCents > 0) {
                expect(addlMedRows).toHaveLength(1);
                expect(addlMedRows[0]!.line).toBe("11");
                expect(addlMedRows[0]!.amountCents).toBe(f.additionalMedicareTaxCents);
              } else {
                expect(addlMedRows).toHaveLength(0);
              }
            }
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
