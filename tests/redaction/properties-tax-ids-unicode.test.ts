import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isCallerLabelKey } from "../../src/redaction/diagnostic-catalog.js";
import { foldForDetection } from "../../src/redaction/normalize.js";
import { containsUnmaskedTin, redactUnmaskedTins } from "../../src/redaction/tax-ids.js";

const SPACES = [
  " ",
  "\u0085",
  "\u00a0",
  "\u1680",
  "\u2000",
  "\u2001",
  "\u2002",
  "\u2003",
  "\u2004",
  "\u2005",
  "\u2006",
  "\u2007",
  "\u2008",
  "\u2009",
  "\u200a",
  "\u2028",
  "\u2029",
  "\u202f",
  "\u205f",
  "\u3000",
  "\ufeff",
  "\t",
] as const;
const DASHES = ["-", ".", "\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212", "\uff0d", "\uff0e"] as const;
const LABEL_KEYS = ["businessName", "businessAddress", "debtorName", "propertyName", "employerName", "box20LocalityName"] as const;

function styledDigits(digits: readonly number[], fullWidth: readonly boolean[]): string {
  return digits.map((digit, index) => String.fromCharCode((fullWidth[index] ? 0xff10 : 0x30) + digit)).join("");
}

describe("Unicode TIN folding and redaction", () => {
  it("folds every Unicode whitespace form and full-width dash/dot one code unit at a time", () => {
    fc.assert(
      fc.property(fc.constantFrom(...SPACES), (space) => {
        const text = `a${space}b`;
        const folded = foldForDetection(text);
        expect(folded).toBe("a b");
        expect(folded).toHaveLength(text.length);
      }),
    );
    for (const dash of DASHES) {
      const text = `a${dash}b`;
      const folded = foldForDetection(text);
      const expected = dash === "." || dash === "\uff0e" ? "a.b" : "a-b";
      expect(folded).toBe(expected);
      expect(folded).toHaveLength(text.length);
    }
  });

  it("keeps line breaks so stacked figures are never joined into a taxpayer identifier", () => {
    const group = (length: number) => fc.stringMatching(new RegExp(`^[1-9]{${length}}$`));
    fc.assert(
      fc.property(group(3), group(2), group(4), fc.constantFrom("\n", "\r", "\r\n"), (first, second, third, breakText) => {
        const text = ["Wages", first, second, third].join(breakText);
        expect(containsUnmaskedTin(text)).toBe(false);
        expect(redactUnmaskedTins(text)).toBe(text);
      }),
    );
  });

  it("detects and redacts SSN/EIN values with full-width digits, dashes, dots, and Unicode spacing", () => {
    const digits = fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 9, maxLength: 9 });
    const widths = fc.array(fc.boolean(), { minLength: 9, maxLength: 9 });
    const pad = fc.array(fc.constantFrom(...SPACES), { minLength: 0, maxLength: 2 }).map((items) => items.join(""));
    const separator = fc.tuple(fc.constantFrom(...DASHES), pad, pad).map(([dash, left, right]) => `${left}${dash}${right}`);
    const sample = fc.record({ kind: fc.constantFrom("SSN", "EIN"), digits, widths, first: separator, second: separator });
    fc.assert(
      fc.property(sample, ({ kind, digits: values, widths: fullWidth, first, second }) => {
        const styled = styledDigits(values, fullWidth);
        const value =
          kind === "SSN"
            ? `${styled.slice(0, 3)}${first}${styled.slice(3, 5)}${second}${styled.slice(5)}`
            : `${styled.slice(0, 2)}${first}${styled.slice(2)}`;
        const text = `Ref ${value} end`;
        expect(foldForDetection(text)).toHaveLength(text.length);
        expect(containsUnmaskedTin(text)).toBe(true);
        const redacted = redactUnmaskedTins(text);
        expect(redacted).toContain("[redacted]");
        expect(/[\d\uff10-\uff19]/.test(redacted)).toBe(false);
      }),
      { numRuns: 150 },
    );
  });

  it("detects and redacts plain-space Unicode-separated SSNs", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 9, maxLength: 9 }),
        fc.array(fc.boolean(), { minLength: 9, maxLength: 9 }),
        fc.array(fc.constantFrom(...SPACES), { minLength: 1, maxLength: 3 }),
        (digits, fullWidth, spaces) => {
          const styled = styledDigits(digits, fullWidth);
          const gap = spaces.join("");
          const text = `id ${styled.slice(0, 3)}${gap}${styled.slice(3, 5)}${gap}${styled.slice(5)} end`;
          expect(containsUnmaskedTin(text)).toBe(true);
          expect(redactUnmaskedTins(text)).not.toMatch(/[\d\uff10-\uff19]/);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("caller label redaction catalog coverage", () => {
  it("recognizes the newly covered business, property, debtor, employer, and locality fields", () => {
    fc.assert(
      fc.property(fc.constantFrom(...LABEL_KEYS), (key) => {
        expect(isCallerLabelKey(key)).toBe(true);
      }),
      { numRuns: LABEL_KEYS.length },
    );
  });
});
