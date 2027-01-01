import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchCrossCheck, MAX_FILED_TEXT_CHARS } from "../../src/mcp/core/cross-check-tool.js";
import { parseFiled1040LinesFromText } from "../../src/tax/index.js";

const money = (cents: number): string => (cents / 100).toFixed(2);
const amounts = fc.integer({ min: 100_000, max: 5_000_000 });
const input = { taxYear: 2025, filingStatus: "single", state: "none" };

function errorOf(args: Record<string, unknown>): { error: string; hints?: string[] } {
  const result = dispatchCrossCheck(args);
  expect(result.isError).toBe(true);
  const [block] = result.content;
  return JSON.parse(block?.type === "text" ? block.text : "{}") as { error: string; hints?: string[] };
}

describe("filed 1040 excerpts with digits inside the label", () => {
  it("reads a single excerpt whose official label cites a form, schedule or box", async () => {
    const excerpts = [
      ["Line 13b Additional deductions from Schedule 1-A, line 38", "line13ScheduleOneADeductionCents"],
      ["Line 13a Qualified business income deduction from Form 8995 or Form 8995-A", "line13QbiDeductionCents"],
      ["Line 1a Total amount from Form(s) W-2, box 1", "line1aWagesCents"],
    ] as const;
    await fc.assert(
      fc.property(fc.constantFrom(...excerpts), amounts, fc.constantFrom(": ", "   "), ([label, key], cents, separator) => {
        expect(parseFiled1040LinesFromText(`${label}${separator}${money(cents)}`)).toEqual({ [key]: cents });
      }),
      { numRuns: 40, seed: 849 },
    );
  });

  it("never reports a label reference or box number as the amount of a blank row", async () => {
    const blanks = [
      "Line 13b Additional deductions from Schedule 1-A, line 38",
      "Line 13b Additional deductions from Schedule 1-A, line 38 . . . . 13",
      "13 Qualified business income deduction from Form 8995 or Form 8995-A . . . . 13",
      "Line 1a Total amount from Form(s) W-2, box 1",
    ];
    for (const blank of blanks) expect(parseFiled1040LinesFromText(blank)).toEqual({});
  });
});

describe("wrapped neighbouring labels", () => {
  const scheduleOneA = "Additional deductions from Schedule 1-A, line 38 . . . .".split(" ");
  const qbi = "Qualified business income deduction from Form 8995 . . . .".split(" ");

  it("never moves an amount into the blank row above a label wrapped at any word", async () => {
    await fc.assert(
      fc.property(fc.boolean(), fc.nat(), amounts, (blankIsQbi, cut, cents) => {
        const [blank, filled] = blankIsQbi ? [qbi, scheduleOneA] : [scheduleOneA, qbi];
        const split = 1 + (cut % 6);
        const text = [
          "Form 1040 2025",
          `13a ${blank.join(" ")} 13a`,
          `13b ${filled.slice(0, split).join(" ")}`,
          `${filled.slice(split).join(" ")} 13b ${money(cents)}`,
        ].join("\n");
        const parsed = parseFiled1040LinesFromText(text);
        expect(blankIsQbi ? parsed.line13QbiDeductionCents : parsed.line13ScheduleOneADeductionCents).toBeUndefined();
      }),
      { numRuns: 60, seed: 850 },
    );
  });
});

describe("cross-check argument guidance", () => {
  it("names the Schedule C destination even when no Form 1040 line was recognized", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("Schedule C net profit", "31 Net profit or (loss)"), amounts, (label, cents) => {
        const payload = errorOf({ input, filedText: `${label}: ${money(cents)}` });
        expect(payload.error).toContain("0 Form 1040 lines");
        expect(payload.hints?.join(" ")).toContain("taxharness_second_opinion");
      }),
      { numRuns: 10, seed: 851 },
    );
  });

  it("rejects oversized filedText before scanning it for Schedule C hints", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: MAX_FILED_TEXT_CHARS + 1, max: 400_000 }), (length) => {
        const filedText = "schedule c ".repeat(Math.ceil(length / 11)).slice(0, length);
        const payload = errorOf({ input, filedText });
        expect(payload.error).toBe(`filedText must be a string of at most ${MAX_FILED_TEXT_CHARS} characters.`);
      }),
      { numRuns: 5, seed: 853 },
    );
  });

  it("blames a mistyped includeAll, not the tax input", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.integer(), fc.constant(null), fc.constant({}), fc.constant([])),
        amounts,
        (includeAll, cents) => {
          const payload = errorOf({ input, filedLines: { "24": cents }, includeAll });
          expect(payload.error).toBe("includeAll must be a boolean.");
        },
      ),
      { numRuns: 30, seed: 852 },
    );
  });
});
