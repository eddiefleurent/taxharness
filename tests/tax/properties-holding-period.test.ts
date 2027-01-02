import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dayNumber, inferHoldingPeriod, parseDate, parseHoldingPeriod } from "../../src/tax/holding-period.js";

function utcDayOracle(year: number, month: number, day: number): number {
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000);
}

function formatIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function validCalendarDateArb(): fc.Arbitrary<{ year: number; month: number; day: number }> {
  return fc
    .record({
      year: fc.integer({ min: 1600, max: 2400 }),
      month: fc.integer({ min: 1, max: 12 }),
      dayIndex: fc.integer({ min: 1, max: 31 }),
    })
    .map(({ year, month, dayIndex }) => {
      const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      return { year, month, day: Math.min(dayIndex, maxDay) };
    });
}

describe("holding-period independent properties", () => {
  it("dayNumber agrees with Date.UTC epoch day oracle across centuries and advances by 1 per calendar day", () => {
    fc.assert(
      fc.property(validCalendarDateArb(), ({ year, month, day }) => {
        const iso = formatIso(year, month, day);
        const expected = utcDayOracle(year, month, day);
        expect(dayNumber(iso)).toBe(expected);
        expect(parseDate(iso)).toEqual({ year, month, day });

        const next = new Date(Date.UTC(year, month - 1, day + 1));
        const nextIso = formatIso(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
        expect(dayNumber(nextIso)).toBe(expected + 1);
      }),
    );

    expect(dayNumber("1970-01-01")).toBe(0);
    expect(dayNumber("1969-12-31")).toBe(-1);
    expect(dayNumber("2000-02-29")).toBe(utcDayOracle(2000, 2, 29));
    expect(dayNumber("1900-02-29")).toBeUndefined();
    expect(dayNumber("2100-02-29")).toBeUndefined();
    expect(dayNumber(undefined)).toBeUndefined();
  });

  it("parseDate accepts padded ISO, unpadded ISO, and US formats while rejecting invalid dates and separators", () => {
    fc.assert(
      fc.property(validCalendarDateArb(), ({ year, month, day }) => {
        const usSlash = `${month}/${day}/${year}`;
        const usDash = `${month}-${day}-${year}`;
        const isoUnpadded = `${year}-${month}-${day}`;
        expect(parseDate(usSlash)).toEqual({ year, month, day });
        expect(parseDate(usDash)).toEqual({ year, month, day });
        expect(parseDate(isoUnpadded)).toEqual({ year, month, day });
        expect(dayNumber(usSlash)).toBe(utcDayOracle(year, month, day));
      }),
    );

    expect(parseDate("06/15/69")).toEqual({ year: 2069, month: 6, day: 15 });
    expect(parseDate("06/15/70")).toEqual({ year: 1970, month: 6, day: 15 });
    expect(parseDate("0100-01-01")).toEqual({ year: 100, month: 1, day: 1 });
    expect(parseDate("0099-12-31")).toBeUndefined();
    expect(parseDate("2023-02-29")).toBeUndefined();
    expect(parseDate("2024-04-31")).toBeUndefined();
    expect(parseDate("2024-13-01")).toBeUndefined();
    expect(parseDate("2024-06-15x")).toBeUndefined();
    expect(parseDate("2024,06-15")).toBeUndefined();
    expect(parseDate("2024-06.15")).toBeUndefined();
  });

  it("inferHoldingPeriod enforces IRC 1222(3) >1-year boundary, IRC 1223(9) inherited rule, and monotonicity", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1980, max: 2050 }),
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 1, max: 28 }),
        (year, month, day) => {
          const acquired = formatIso(year, month, day);
          const anniversary = formatIso(year + 1, month, day);
          const dayAfter = new Date(Date.UTC(year + 1, month - 1, day + 1));
          const longDate = formatIso(dayAfter.getUTCFullYear(), dayAfter.getUTCMonth() + 1, dayAfter.getUTCDate());
          const dayBefore = new Date(Date.UTC(year, month - 1, day - 1));
          const beforeAcq = formatIso(dayBefore.getUTCFullYear(), dayBefore.getUTCMonth() + 1, dayBefore.getUTCDate());

          expect(inferHoldingPeriod(acquired, beforeAcq)).toBeUndefined();
          expect(inferHoldingPeriod(acquired, acquired)).toBe("short");
          expect(inferHoldingPeriod(acquired, anniversary)).toBe("short");
          expect(inferHoldingPeriod(acquired, longDate)).toBe("long");
        },
      ),
    );

    expect(inferHoldingPeriod("2024-02-29", "2025-02-28")).toBe("short");
    expect(inferHoldingPeriod("2024-02-29", "2025-03-01")).toBe("long");
    expect(inferHoldingPeriod("INHERITED", "2025-01-01")).toBe("long");
    expect(inferHoldingPeriod("Inherited", "invalid-date")).toBe("long");
    expect(inferHoldingPeriod("bad", "2025-01-01")).toBeUndefined();
  });

  it("parseHoldingPeriod classifies short, long, inherited, and unrecognized labels", () => {
    for (const label of ["short", "SHORT-TERM", "ST", "S", "Holding Period: Short", "< 1 year", "less than 1 year"]) {
      expect(parseHoldingPeriod(label)).toBe("short");
    }
    for (const label of ["INHERITED", "long", "LONG-TERM", "LT", "L", "Holding Period: Long", "> 1 year", "more than 1 year"]) {
      expect(parseHoldingPeriod(label)).toBe("long");
    }
    for (const label of ["", "unknown", "medium", "shortish", "longish"]) {
      expect(parseHoldingPeriod(label)).toBeUndefined();
    }
  });
});
