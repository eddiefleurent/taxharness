import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

type Payload = ReturnType<typeof JSON.parse>;

function validate(input: unknown): Payload {
  return JSON.parse(dispatchToolCall("taxharness_validate", { input }).content[0]?.text ?? "{}") as Payload;
}

const BASE = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
};
const KNOWN = new Set(Object.keys(TaxReturnInputSchema.shape));
const unknownKey = fc
  .stringMatching(/^[a-z][A-Za-z0-9]{2,20}$/)
  .filter((key) => !KNOWN.has(key) && key !== "constructor" && key !== "toString");

describe("taxharness_validate never silently drops fields", () => {
  it("rejects and names any unknown top-level key", () => {
    fc.assert(
      fc.property(unknownKey, fc.integer(), (key, value) => {
        const payload = validate({ ...BASE, [key]: value });
        expect(payload.ok).toBe(false);
        expect(payload.unknownKeys.map((entry: Payload) => entry.key)).toContain(key);
      }),
      { numRuns: 60 },
    );
  });

  it("rejects and names any unknown key nested in a W-2", () => {
    fc.assert(
      fc.property(unknownKey, (key) => {
        const w2s = [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, [key]: 1 }];
        const payload = validate({ ...BASE, w2s });
        expect(payload.ok).toBe(false);
        expect(payload.unknownKeys).toContainEqual(expect.objectContaining({ path: "w2s.0", key }));
      }),
      { numRuns: 60 },
    );
  });

  it("accepts every payload whose keys are all in the schema", () => {
    fc.assert(
      fc.property(fc.subarray(["primaryAge", "spouseAge"] as const), fc.integer({ min: 18, max: 90 }), (keys, age) => {
        const input = { ...BASE, ...Object.fromEntries(keys.map((key) => [key, age])) };
        expect(validate(input).ok).toBe(true);
      }),
      { numRuns: 30 },
    );
  });
});

describe("whole-dollar unit hint", () => {
  it("fires field and summary hints for positive W-2 box 1 amounts below $10,000 without failing validation", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 5_000_000 }), (cents) => {
        const w2s = [{ id: "w2-1", owner: "primary", employer: "Example", box1WagesCents: cents, box2FedWithheldCents: 0 }];
        const payload = validate({ ...BASE, w2s });
        expect(payload.ok).toBe(true);
        const flagged = cents > 0 && cents < 1_000_000;
        expect(payload.hints.some((hint: string) => hint.startsWith("W-2 #1 box1WagesCents is"))).toBe(flagged);
        expect(payload.hints.some((hint: string) => hint.startsWith("Summary:"))).toBe(flagged);
        expect(payload.hints.length).toBe(flagged ? 2 : 0);
      }),
      { numRuns: 80 },
    );
  });
});
