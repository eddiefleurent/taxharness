import { describe, expect, it } from "vitest";
import { isSummaryRow } from "../../src/pipeline/multi-account-summary.js";
import { isCalendarDate, isRecord } from "../../src/tax/core/guards.js";
import { dateIssue } from "../../src/ui/review/multi-state-edits.js";

describe("shared guard compatibility", () => {
  it.each([true, false])("preserves array-backed summary evidence (%s) without admitting arrays as records", (isSummary) => {
    const row = Object.assign([], { isSummary });
    expect(isSummaryRow(row)).toBe(isSummary);
    expect(isRecord(row)).toBe(false);
  });

  it.each([
    ["0004-02-29", true],
    ["0099-02-29", false],
    ["1900-02-29", false],
    ["2000-02-29", true],
  ] as const)("distinguishes out-of-year dates from malformed dates for %s", (date, valid) => {
    expect(dateIssue(date, 2025)).toBe(valid ? "Use a date in tax year 2025." : "Enter a real date as YYYY-MM-DD.");
  });

  it("keeps the numeric PDF and TXF guard strict for two-digit years", () => {
    expect(isCalendarDate(4, 2, 29)).toBe(false);
  });
});
