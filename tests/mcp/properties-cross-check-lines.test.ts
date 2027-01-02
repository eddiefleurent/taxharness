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

function wageReturn(taxYear: 2024 | 2025 | 2026, boxes: number[], tipsCents = 0, withheldCents = 0): TaxReturnInputDraft {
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
      box2FedWithheldCents: index === 0 ? withheldCents : 0,
    })),
    obbbDeductions: { qualifiedTipsCents: tipsCents },
  };
}

const ACCEPTED_LINES = {
  2024: ["1a", "1z", "2b", "3a", "3b", "7", "9", "10", "11", "12", "13", "15", "16", "23", "24", "25d", "33", "34", "37", "38"],
  2025: ["1a", "1z", "2b", "3a", "3b", "7a", "9", "10", "11a", "12e", "13a", "13b", "15", "16", "23", "24", "25d", "33", "34", "37", "38"],
  2026: [
    "1a",
    "1z",
    "2b",
    "3a",
    "3b",
    "7a",
    "9",
    "10",
    "11a",
    "12e",
    "12f",
    "13a",
    "13b",
    "15",
    "16",
    "23",
    "24c",
    "25d",
    "33",
    "34",
    "37",
    "38",
  ],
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

  it("parses standard IRS line 33 and 34 layouts without cross-line bleed across 2024-2026", async () => {
    const layouts = fc.constantFrom(
      "omittedOverpaid" as const,
      "wrappedOverpaidWithBox" as const,
      "wrappedOverpaidNoBox" as const,
      "blank33Above34" as const,
      "blank34EndingFromLine33" as const,
    );
    await fc.assert(
      fc.property(
        years,
        fc.integer({ min: dollars(40_000), max: dollars(150_000) }),
        fc.integer({ min: dollars(500), max: dollars(10_000) }),
        layouts,
        (taxYear, wagesCents, refundCents, layout) => {
          const baseTaxCents = calculateReturn(TaxReturnInputSchema.parse(wageReturn(taxYear, [wagesCents]))).federal.totalTaxCents;
          const paymentsCents = baseTaxCents + refundCents;
          const input = wageReturn(taxYear, [wagesCents], 0, paymentsCents);
          const line33Populated = `33 Add lines 25d, 26, and 32. These are your total payments   ${money(paymentsCents)}`;
          const line33Blank = "33 Add lines 25d, 26, and 32 . . . 33";
          const line34Omitted = `34 If line 33 is more than line 24, subtract line 24 from line 33   ${money(refundCents)}`;
          const line34Blank = "34 If line 33 is more than line 24, subtract line 24 from line 33";
          const body =
            layout === "omittedOverpaid"
              ? [line33Populated, line34Omitted]
              : layout === "wrappedOverpaidWithBox"
                ? [
                    line33Populated,
                    "34 If line 33 is more than line 24, subtract line 24 from line 33.",
                    `   This is the amount you overpaid . . . . 34   ${money(refundCents)}`,
                  ]
                : layout === "wrappedOverpaidNoBox"
                  ? [
                      line33Populated,
                      "34 If line 33 is more than line 24, subtract line 24 from line 33.",
                      `   This is the amount you overpaid   ${money(refundCents)}`,
                    ]
                  : layout === "blank33Above34"
                    ? [line33Blank, line34Omitted]
                    : [line33Populated, line34Blank];
          const filedText = [`Form 1040 ${taxYear}`, ...body].join("\n");
          const parsed = parseFiled1040LinesFromText(filedText);
          const expected33 = layout === "blank33Above34" ? undefined : paymentsCents;
          const expected34 = layout === "blank34EndingFromLine33" ? undefined : refundCents;
          expect(parsed.line33TotalPaymentsCents).toBe(expected33);
          expect(parsed.line34RefundCents).toBe(expected34);
          const payload = crossCheck({ input, filedText });
          expect(payload.summary.mismatchCount).toBe(0);
          expect(payload.summary.matchedCount).toBe((expected33 === undefined ? 0 : 1) + (expected34 === undefined ? 0 : 1));
          if (expected33 !== undefined) {
            expect(payload.rows.find((row) => row.line === "33")).toMatchObject({ filedCents: paymentsCents, status: "match" });
          } else {
            expect(payload.missingLines).toContain("33");
          }
          if (expected34 !== undefined) {
            expect(payload.rows.find((row) => row.line === "34")).toMatchObject({ filedCents: refundCents, status: "match" });
          } else {
            expect(payload.missingLines).toContain("34");
          }
          const snippet = `Line 33 Total payments: ${money(paymentsCents)}`;
          expect(parseFiled1040LinesFromText(snippet)).toEqual({ line33TotalPaymentsCents: paymentsCents });
          const snippetPayload = crossCheck({ input, filedText: snippet });
          expect(snippetPayload.rows).toMatchObject([{ line: "33", filedCents: paymentsCents, status: "match" }]);
          expect(snippetPayload.summary.mismatchCount).toBe(0);
        },
      ),
      { numRuns: 50, seed: 3334 },
    );
  });

  it("rejects blank box markers with colon or pipe while preserving genuine $33 and $34 amounts", async () => {
    await fc.assert(
      fc.property(
        years,
        fc.constantFrom("33" as const, "34" as const),
        fc.constantFrom("colon" as const, "pipe" as const, "plain" as const),
        fc.constantFrom(". . . . ", "... ", ".. "),
        (taxYear, lineId, cue, leader) => {
          const instruction =
            lineId === "33"
              ? "Add lines 25d, 26, and 32. These are your total payments"
              : "If line 33 is more than line 24, subtract line 24 from line 33";
          const prefix = cue === "colon" ? `Line ${lineId}: ` : cue === "pipe" ? `| Line ${lineId} | ` : `${lineId} `;
          const suffix = cue === "pipe" ? " |" : "";
          const blankText = [`Form 1040 ${taxYear}`, `${prefix}${instruction} ${leader}${lineId}${suffix}`].join("\n");
          const blankParsed = parseFiled1040LinesFromText(blankText);
          const key = lineId === "33" ? "line33TotalPaymentsCents" : "line34RefundCents";
          expect(blankParsed[key]).toBeUndefined();
          const blankWithContext = [
            `Form 1040 ${taxYear}`,
            "Line 1a W-2 box 1 wages: 50,000.00",
            `${prefix}${instruction} ${leader}${lineId}${suffix}`,
          ].join("\n");
          const blankPayload = crossCheck({ input: wageReturn(taxYear, [dollars(50_000)]), filedText: blankWithContext });
          expect(blankPayload.missingLines).toContain(lineId);
          expect(blankPayload.summary.mismatchCount).toBe(0);

          const genuine = Number(lineId);
          const genuineCents = dollars(genuine);
          const validVariants = [
            `${prefix}${instruction} ${leader}${lineId}   ${genuine}${suffix}`,
            `${prefix}${instruction} ${leader}$${genuine}${suffix}`,
            `${prefix}${instruction} ${leader}${genuine}.00${suffix}`,
            `Line ${lineId}: ${lineId === "33" ? "Total payments" : "Amount you overpaid"}: ${genuine}`,
            `| ${lineId} | ${lineId === "33" ? "Total payments" : "Amount you overpaid"} | ${genuine} |`,
            `${lineId} ${instruction}   ${genuine}`,
          ];
          for (const row of validVariants) {
            expect(parseFiled1040LinesFromText([`Form 1040 ${taxYear}`, row].join("\n"))[key]).toBe(genuineCents);
          }
        },
      ),
      { numRuns: 36, seed: 3434 },
    );
  });

  it("reads unadorned one- and two-digit whole-dollar amounts on lines 33 and 34 without capturing blanks", async () => {
    await fc.assert(
      fc.property(
        years,
        fc.integer({ min: 0, max: 99 }),
        fc.constantFrom("33" as const, "34" as const),
        fc.constantFrom("idOnly" as const, "lineWord" as const),
        (taxYear, wholeDollars, lineId, lead) => {
          const instruction =
            lineId === "33"
              ? "Add lines 25d, 26, and 32. These are your total payments"
              : "If line 33 is more than line 24, subtract line 24 from line 33";
          const prefix = lead === "lineWord" ? `Line ${lineId}` : lineId;
          const cents = dollars(wholeDollars);
          const key = lineId === "33" ? "line33TotalPaymentsCents" : "line34RefundCents";
          const text = [`Form 1040 ${taxYear}`, `${prefix} ${instruction}   ${wholeDollars}`].join("\n");
          expect(parseFiled1040LinesFromText(text)[key]).toBe(cents);

          const blanks = [
            "Form 1040 2025",
            "33 Add lines 25d, 26, and 32",
            "34 If line 33 is more than line 24, subtract line 24 from line 33",
            "9 Add lines 1z, 2b, 3b, 4b, 5b, 6b, 7, and 8",
          ].join("\n");
          expect(parseFiled1040LinesFromText(blanks)).toEqual({});
        },
      ),
      { numRuns: 60, seed: 3375 },
    );
  });

  it("keeps wrapped line 34 refund references attached while preserving boundaries for new rows", async () => {
    await fc.assert(
      fc.property(
        years,
        fc.integer({ min: 1, max: 10_000 }),
        fc.constantFrom("beforeLine33" as const, "afterLine33" as const, "beforeLine24" as const),
        (taxYear, wholeDollars, breakKind) => {
          const cents = dollars(wholeDollars);
          const body =
            breakKind === "beforeLine33"
              ? ["34 If line 33 is more than line 24, subtract line 24 from", `line 33 . . . 34   ${wholeDollars}`]
              : breakKind === "afterLine33"
                ? ["34 If line 33 is more than line 24, subtract line 24 from line", `33 . . . 34   ${wholeDollars}`]
                : ["34 If line 33 is more than", `line 24, subtract line 24 from line 33 . . . 34   ${wholeDollars}`];
          expect(parseFiled1040LinesFromText([`Form 1040 ${taxYear}`, ...body].join("\n")).line34RefundCents).toBe(cents);

          const blankBeforePopulated33 = [
            `Form 1040 ${taxYear}`,
            "34 If line 33 is more than line 24, subtract line 24 from",
            `line 33 . . . 33   ${wholeDollars}`,
          ].join("\n");
          expect(parseFiled1040LinesFromText(blankBeforePopulated33).line34RefundCents).toBeUndefined();

          const blankBeforeNewRow = [
            `Form 1040 ${taxYear}`,
            "34 If line 33 is more than line 24, subtract line 24 from",
            `Line 33: Total payments   ${wholeDollars}`,
          ].join("\n");
          const boundaryParsed = parseFiled1040LinesFromText(blankBeforeNewRow);
          expect(boundaryParsed.line34RefundCents).toBeUndefined();
          expect(boundaryParsed.line33TotalPaymentsCents).toBe(cents);
        },
      ),
      { numRuns: 45, seed: 3403 },
    );
  });

  it("keeps wrapped Schedule 1-A line 13 deductions attached across line 38 without bleeding from line 38", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(2025 as const, 2026 as const),
        fc.integer({ min: 1, max: 25_000 }),
        fc.boolean(),
        (taxYear, wholeDollars, withComma) => {
          const box = taxYear === 2025 ? "13b" : "13a";
          const cents = dollars(wholeDollars);
          const comma = withComma ? "," : "";
          const wrapped = [
            `Form 1040 ${taxYear}`,
            `${box} Additional deductions from Schedule 1-A${comma}`,
            `line 38 . . . . ${box}   ${wholeDollars}`,
          ].join("\n");
          expect(parseFiled1040LinesFromText(wrapped).line13ScheduleOneADeductionCents).toBe(cents);

          const payload = crossCheck({ input: wageReturn(taxYear, [dollars(80_000)], cents), filedText: wrapped });
          expect(payload.rows).toMatchObject([{ line: box, filedCents: cents, status: "match" }]);
          expect(payload.summary.mismatchCount).toBe(0);

          const bleed = [
            `Form 1040 ${taxYear}`,
            `${box} Additional deductions from Schedule 1-A${comma}`,
            `38 Estimated tax penalty . . . . 38   ${wholeDollars}`,
          ].join("\n");
          const bleedParsed = parseFiled1040LinesFromText(bleed);
          expect(bleedParsed.line13ScheduleOneADeductionCents).toBeUndefined();
          expect(bleedParsed.line38PenaltyCents).toBe(cents);

          const bleedLineRef = [
            `Form 1040 ${taxYear}`,
            `${box} Additional deductions from Schedule 1-A${comma}`,
            `line 38 . . . . 38   ${wholeDollars}`,
          ].join("\n");
          expect(parseFiled1040LinesFromText(bleedLineRef).line13ScheduleOneADeductionCents).toBeUndefined();
        },
      ),
      { numRuns: 40, seed: 1338 },
    );
  });
});
