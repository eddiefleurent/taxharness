import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchCrossCheck } from "../../src/mcp/core/cross-check-tool.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { comparablePacketLines, packetKey, parseFiled1040LinesFromText } from "../../src/tax/index.js";

const dollars = (amount: number): number => amount * 100;
const money = (cents: number): string => (cents / 100).toFixed(2);

interface Row {
  line: string;
  taxHarnessCents: number;
  filedCents: number | null;
  status: string;
}

interface Payload {
  rows: Row[];
  missingLines: string[];
  hints?: string[];
  summary: { matchedCount: number; mismatchCount: number; missingCount: number };
}

function crossCheck(args: Record<string, unknown>): Payload {
  const result = dispatchCrossCheck(args);
  expect(result.isError).toBeUndefined();
  return result.structuredContent as unknown as Payload;
}

function wageReturn(taxYear: 2024 | 2025 | 2026, boxes: number[], tipsCents = 0): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: boxes.map((box1WagesCents, index) => ({
      id: `w${index}`,
      owner: "primary",
      employer: "Synthetic Co",
      box1WagesCents,
      box2FedWithheldCents: 0,
    })),
    obbbDeductions: { qualifiedTipsCents: tipsCents },
  };
}

const ACCEPTED_LINES = {
  2024: ["1a", "1z", "2b", "3a", "3b", "7", "9", "10", "11", "12", "13", "15", "16", "23", "24", "25d", "33", "34", "37", "38"],
  2025: ["1a", "1z", "2b", "3a", "3b", "7a", "9", "10", "11a", "12e", "13a", "13b", "15", "16", "23", "24", "25d", "33", "34", "37", "38"],
  2026: ["1a", "1z", "2b", "3a", "3b", "7a", "9", "10", "11a", "12e", "13a", "13b", "15", "16", "23", "24c", "25d", "33", "34", "37", "38"],
} as const;

const years = fc.constantFrom(2024 as const, 2025 as const, 2026 as const);

describe("cross-check Form 1040 lines and compact rows", () => {
  it("returns only compared rows and lists every other accepted line, unless includeAll is set", () => {
    fc.assert(
      fc.property(years, fc.uniqueArray(fc.nat({ max: 20 }), { maxLength: 6 }), (taxYear, picks) => {
        const accepted: readonly string[] = ACCEPTED_LINES[taxYear];
        const provided = [...new Set(picks.map((pick) => accepted[pick % accepted.length]!))];
        const args = { input: wageReturn(taxYear, [dollars(50_000)]), filedLines: Object.fromEntries(provided.map((line) => [line, 0])) };
        const compact = crossCheck(args);
        const full = crossCheck({ ...args, includeAll: true });
        expect(compact.rows.map((row) => row.line).sort()).toEqual([...provided].sort());
        expect([...compact.rows.map((row) => row.line), ...compact.missingLines].sort()).toEqual([...accepted].sort());
        expect(full.rows.map((row) => row.line).sort()).toEqual([...accepted].sort());
        expect(full.summary).toEqual(compact.summary);
      }),
      { numRuns: 40, seed: 1040 },
    );
  });

  it("compares line 1a to the sum of W-2 box 1 and 2025/2026 tips to the Schedule 1-A line for that year", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(2025 as const, 2026 as const),
        fc.array(fc.integer({ min: dollars(1_000), max: dollars(40_000) }), { minLength: 1, maxLength: 3 }),
        fc.integer({ min: dollars(100), max: dollars(20_000) }),
        (taxYear, boxes, tipsCents) => {
          const scheduleOneALine = taxYear === 2025 ? "13b" : "13a";
          const wages = boxes.reduce((total, box) => total + box, 0);
          const tips = Math.min(tipsCents, wages);
          const payload = crossCheck({ input: wageReturn(taxYear, boxes, tips), filedLines: { "1a": wages, [scheduleOneALine]: tips } });
          expect(payload.summary).toMatchObject({ matchedCount: 2, mismatchCount: 0 });
          expect(payload.hints?.join(" ")).toContain(`line ${scheduleOneALine} is Schedule 1-A`);
        },
      ),
      { numRuns: 30, seed: 1399 },
    );
  });

  it("ties line 23 to line 24 minus line 16 and line 38 into line 37 for a self-employed filer", () => {
    fc.assert(
      fc.property(years, fc.integer({ min: dollars(20_000), max: dollars(90_000) }), (taxYear, receiptsCents) => {
        const input: TaxReturnInputDraft = {
          ...wageReturn(taxYear, []),
          scheduleCBusinesses: [{ id: "b1", businessName: "Consulting", grossReceiptsCents: receiptsCents }],
          form2210: { priorYearTaxCents: dollars(30_000), priorYearAgiCents: dollars(80_000) },
        };
        const rows = crossCheck({ input, includeAll: true, filedLines: {} }).rows;
        const amount = (line: string) => rows.find((row) => row.line === line)!.taxHarnessCents;
        const totalTaxLine = taxYear >= 2026 ? "24c" : "24";
        expect(amount("23")).toBeGreaterThan(0);
        expect(amount("23")).toBe(amount(totalTaxLine) - amount("16"));
        expect(amount("37")).toBe(amount(totalTaxLine) - amount("33") + amount("38"));
      }),
      { numRuns: 20, seed: 2338 },
    );
  });

  it("never reads a neighbouring line into a blank QBI or Schedule 1-A line", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.integer({ min: dollars(1_000), max: dollars(50_000) }), (is2026, qbiBlank, cents) => {
        const [qbiBox, oneABox] = is2026 ? ["13b", "13a"] : ["13a", "13b"];
        const qbi = `${qbiBox} Qualified business income deduction from Form 8995 or Form 8995-A . . . . ${qbiBox}`;
        const oneA = `${oneABox} Additional deductions from Schedule 1-A, line 38 . . . . ${oneABox}`;
        const filled = (text: string) => `${text}   ${money(cents)}`;
        const body = qbiBlank ? [qbi, filled(oneA)] : [oneA, filled(qbi)];
        const context = [
          `Line 9 Total income: ${money(cents)}`,
          `Line 24 Total tax: ${money(cents)}`,
          `Line 33 Total payments: ${money(cents)}`,
        ];
        const parsed = parseFiled1040LinesFromText([`Form 1040 ${is2026 ? 2026 : 2025}`, ...body, ...context].join("\n"));
        expect(parsed.line13QbiDeductionCents).toBe(qbiBlank ? undefined : cents);
        expect(parsed.line13ScheduleOneADeductionCents).toBe(qbiBlank ? cents : undefined);
      }),
      { numRuns: 40, seed: 1313 },
    );
  });

  it("reads a short headerless snippet only when every line is a labeled 1040 line reference", () => {
    fc.assert(
      fc.property(fc.integer({ min: dollars(1_000), max: dollars(90_000) }), (cents) => {
        const snippet = `Line 24 Total tax: ${money(cents)}`;
        expect(parseFiled1040LinesFromText(snippet)).toEqual({ line24TotalTaxCents: cents });
        expect(parseFiled1040LinesFromText(`Form W-2 Wage and Tax Statement\n${snippet}`)).toEqual({});
        expect(parseFiled1040LinesFromText(`Line 24: ${money(cents)}`)).toEqual({});
      }),
      { numRuns: 20, seed: 2424 },
    );
  });

  it("keeps every second-opinion Form 1040 packet line unique after adding the new lines", () => {
    fc.assert(
      fc.property(years, fc.integer({ min: dollars(20_000), max: dollars(90_000) }), (taxYear, receiptsCents) => {
        const input = TaxReturnInputSchema.parse({
          ...wageReturn(taxYear, [dollars(30_000)]),
          scheduleCBusinesses: [{ id: "b1", businessName: "Consulting", grossReceiptsCents: receiptsCents }],
          form2210: { priorYearTaxCents: dollars(30_000), priorYearAgiCents: dollars(80_000) },
        });
        const keys = comparablePacketLines(input, calculateReturn(input))
          .filter((row) => row.form === "Form 1040")
          .map(packetKey);
        expect(new Set(keys).size).toBe(keys.length);
      }),
      { numRuns: 20, seed: 3801 },
    );
  });
});
