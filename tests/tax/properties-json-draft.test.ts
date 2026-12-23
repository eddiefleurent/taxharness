import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { diffTopLevelFields } from "../../src/ui/draft/use-json-draft.js";

const FILING_STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const STATES = ["NC", "CA", "NY", "TX", "none"] as const;

const w2Arb = fc.record({
  id: fc.stringMatching(/^w2-[a-z0-9]{1,8}$/),
  owner: fc.constantFrom("primary" as const, "spouse" as const),
  employer: fc.stringMatching(/^[A-Za-z0-9 ]{1,16}$/),
  box1WagesCents: fc.integer({ min: 0, max: 50_000_000 }),
  box2FedWithheldCents: fc.integer({ min: 0, max: 15_000_000 }),
});

const draftArb: fc.Arbitrary<TaxReturnInputDraft> = fc.record({
  taxYear: fc.constantFrom(2024 as const, 2025 as const),
  filingStatus: fc.constantFrom(...FILING_STATUSES),
  state: fc.constantFrom(...STATES),
  roundingMode: fc.constantFrom("cents" as const, "wholeDollar" as const),
  fedEstimatedPaymentsCents: fc.option(fc.integer({ min: 0, max: 10_000_000 }), { nil: undefined }),
  w2s: fc.array(w2Arb, { maxLength: 3 }),
});

function canonicalJson(value: unknown): string {
  if (value === undefined) return "undefined";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

function oracleDiffKeys(a: TaxReturnInputDraft, b: TaxReturnInputDraft): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const aMap = new Map(Object.entries(a));
  const bMap = new Map(Object.entries(b));
  return [...keys].filter((key) => canonicalJson(aMap.get(key)) !== canonicalJson(bMap.get(key))).sort();
}

describe("diffTopLevelFields properties", () => {
  it("matches an independent canonical-JSON top-level key oracle", () => {
    fc.assert(
      fc.property(draftArb, draftArb, (base, live) => {
        const actual = diffTopLevelFields(base, live).sort();
        const expected = oracleDiffKeys(base, live);
        expect(actual).toEqual(expected);
      }),
      { numRuns: 100 },
    );
  });

  it("is reflexive (zero changed fields when comparing identical drafts) and symmetric", () => {
    fc.assert(
      fc.property(draftArb, draftArb, (a, b) => {
        expect(diffTopLevelFields(a, structuredClone(a))).toEqual([]);
        expect(diffTopLevelFields(a, b).sort()).toEqual(diffTopLevelFields(b, a).sort());
      }),
      { numRuns: 100 },
    );
  });
});
