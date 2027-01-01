import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { WARNING_CODE_TARGETS, WARNING_PREFIX_TARGETS } from "../../src/ui/shared/review-anchor-registry.js";
import { warningAnchor } from "../../src/ui/shared/review-targets.js";

const US_STATE_AND_DC_CODES = new Set([
  "AK",
  "AL",
  "AR",
  "AZ",
  "CA",
  "CO",
  "CT",
  "DC",
  "DE",
  "FL",
  "GA",
  "HI",
  "IA",
  "ID",
  "IL",
  "IN",
  "KS",
  "KY",
  "LA",
  "MA",
  "MD",
  "ME",
  "MI",
  "MN",
  "MO",
  "MS",
  "MT",
  "NC",
  "ND",
  "NE",
  "NH",
  "NJ",
  "NM",
  "NV",
  "NY",
  "OH",
  "OK",
  "OR",
  "PA",
  "RI",
  "SC",
  "SD",
  "TN",
  "TX",
  "UT",
  "VA",
  "VT",
  "WA",
  "WI",
  "WV",
  "WY",
]);

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
const SUFFIX_CHARS = [...LETTERS, "_"];
const TWO_LETTER_PREFIX = fc.tuple(fc.constantFrom(...LETTERS), fc.constantFrom(...LETTERS)).map(([first, second]) => `${first}${second}`);
const UNMAPPED_SUFFIX = fc.array(fc.constantFrom(...SUFFIX_CHARS), { minLength: 1, maxLength: 10 }).map((chars) => chars.join(""));

function isExplicitlyMapped(code: string): boolean {
  return Object.hasOwn(WARNING_CODE_TARGETS, code) || WARNING_PREFIX_TARGETS.some(([prefix]) => code.startsWith(prefix));
}

describe("Warning anchor routing properties", () => {
  it("routes arbitrary two-letter prefixes with unmapped suffixes to multistate only for US state and DC codes", () => {
    expect(US_STATE_AND_DC_CODES.size).toBe(51);
    fc.assert(
      fc.property(TWO_LETTER_PREFIX, (prefix) => {
        const code = `${prefix}_UNMAPPED_PROPERTY_WARNING`;
        const expected = US_STATE_AND_DC_CODES.has(prefix) ? "review-section-multistate" : undefined;
        expect(warningAnchor(code, null), code).toBe(expected);
      }),
      { numRuns: 800 },
    );
  });

  it("never falls back to multistate for unmapped warnings under non-state two-letter prefixes", () => {
    fc.assert(
      fc.property(TWO_LETTER_PREFIX, UNMAPPED_SUFFIX, (prefix, suffix) => {
        const code = `${prefix}_${suffix}`;
        fc.pre(!isExplicitlyMapped(code));
        const anchor = warningAnchor(code, null);
        if (US_STATE_AND_DC_CODES.has(prefix)) {
          expect(anchor, code).toBe("review-section-multistate");
        } else {
          expect(anchor, code).toBeUndefined();
        }
      }),
      { numRuns: 800 },
    );
  });

  it("routes mapped federal two-letter-prefix warnings to their expected anchors rather than multistate", () => {
    const mapped: readonly (readonly [string, string])[] = [
      ["AT_RISK_LOSS_LIMITED", "review-section-business-rentals"],
      ["SE_HEALTH_INSURANCE_PTC_ITERATION_APPLIED", "review-section-breaks-seHealthInsurance"],
      ["SE_RETIREMENT_CONTRIBUTION_LIMITED", "review-section-breaks-seRetirement"],
    ];
    fc.assert(
      fc.property(fc.constantFrom(...mapped), ([code, expected]) => {
        expect(warningAnchor(code, null), code).toBe(expected);
        expect(warningAnchor(code, null), code).not.toBe("review-section-multistate");
      }),
      { numRuns: 50 },
    );
  });

  it("returns undefined for arbitrary unmapped non-state prefixed codes even when suffix starts with a state-like word", () => {
    const nonStatePrefixes = ["AT", "SE", "ZZ", "XX", "QQ", "ST", "DI", "FO", "HA", "QB", "QO", "W2", "FT", "HS"];
    fc.assert(
      fc.property(fc.constantFrom(...nonStatePrefixes), UNMAPPED_SUFFIX, (prefix, suffix) => {
        const code = `${prefix}_${suffix}`;
        fc.pre(!isExplicitlyMapped(code));
        expect(warningAnchor(code, null), code).toBeUndefined();
      }),
      { numRuns: 500 },
    );
  });
});
