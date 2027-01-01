import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { evaluateSection501c18d, SECTION_501C18D_ANNUAL_LIMIT_CENTS } from "../../src/tax/core/section-501c18d.js";

type W2Item = NonNullable<TaxReturnInputDraft["w2s"]>[number];

function makeW2(owner: "primary" | "spouse", employer: string, wages: number, codeH: number): W2Item {
  return {
    id: `${owner}-${employer}`,
    owner,
    employer,
    box1WagesCents: wages,
    box2FedWithheldCents: 0,
    box12: codeH > 0 ? [{ code: "H", amountCents: codeH }] : [],
  };
}

describe("section-501c18d independent properties", () => {
  it("returns undefined when no eligible owner has code H contributions", () => {
    const math = makeLineMath("cents");
    expect(evaluateSection501c18d([], true, math)).toBeUndefined();
    expect(evaluateSection501c18d([makeW2("primary", "Acme", 1_000_000, 0)], true, math)).toBeUndefined();
    expect(evaluateSection501c18d([makeW2("spouse", "Acme", 1_000_000, 500_000)], false, math)).toBeUndefined();
  });

  it("enforces $7,000 per-owner annual cap, 25% employer compensation cap, excess offset, and rounding consistency", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        fc.boolean(),
        fc.constantFrom("cents" as const, "wholeDollar" as const),
        (pWages1, pCodeH1, pWages2, pCodeH2, sWages, sCodeH, pExcess, sExcess, includesSpouse, mode) => {
          const math = makeLineMath(mode);
          const w2s: W2Item[] = [
            makeW2("primary", "Employer A", pWages1, pCodeH1),
            makeW2("primary", "Employer B", pWages2, pCodeH2),
            makeW2("spouse", "Employer C", sWages, sCodeH),
          ];
          const result = evaluateSection501c18d(w2s, includesSpouse, math, {
            primary: pExcess,
            spouse: { section501c18dExcessCents: sExcess },
          });
          const activeContributions = pCodeH1 + pCodeH2 + (includesSpouse ? sCodeH : 0);
          if (activeContributions === 0) {
            expect(result).toBeUndefined();
            return;
          }
          if (!result) {
            throw new Error("expected Section 501(c)(18)(D) result when active contributions > 0");
          }
          const maxOwners = includesSpouse ? 2 : 1;
          expect(result.contributionsCents).toBe(activeContributions);
          expect(result.preRoundingDeductionCents).toBeGreaterThanOrEqual(0);
          expect(result.preRoundingDeductionCents).toBeLessThanOrEqual(SECTION_501C18D_ANNUAL_LIMIT_CENTS * maxOwners);
          expect(result.preRoundingDeductionCents).toBeLessThanOrEqual(result.contributionsCents);
          expect(result.preRoundingDeductionCents).toBeLessThanOrEqual(result.compensationLimitCents);
          expect(result.deductionCents).toBe(math.line(result.preRoundingDeductionCents));
          expect(result.schedule1Line24fCents).toBe(result.deductionCents);
        },
      ),
    );
  });

  it("merges duplicate W-2 rows for the same employer case-insensitively and ignores excess beyond contributions", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        (w1, w2, c1, c2) => {
          const math = makeLineMath("cents");
          const split = evaluateSection501c18d(
            [makeW2("primary", "  union trust ", w1, c1), makeW2("primary", "UNION TRUST", w2, c2)],
            false,
            math,
          );
          const merged = evaluateSection501c18d([makeW2("primary", "Union Trust", w1 + w2, c1 + c2)], false, math);
          expect(split).toEqual(merged);
          const wiped = evaluateSection501c18d([makeW2("primary", "Union Trust", w1 + w2, c1 + c2)], false, math, {
            primary: c1 + c2 + 10_000,
          });
          expect(wiped?.deductionCents).toBe(0);
        },
      ),
    );
  });

  it("is monotonic in excess reduction: higher excess never increases the deduction", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: 1, max: 1_200_000 }),
        fc.integer({ min: 0, max: 1_200_000 }),
        fc.integer({ min: 0, max: 1_200_000 }),
        (wages, codeH, e1, e2) => {
          const math = makeLineMath("cents");
          const lo = Math.min(e1, e2);
          const hi = Math.max(e1, e2);
          const rLo = evaluateSection501c18d([makeW2("primary", "Union", wages, codeH)], false, math, { primary: lo });
          const rHi = evaluateSection501c18d([makeW2("primary", "Union", wages, codeH)], false, math, { primary: hi });
          expect(rHi!.deductionCents).toBeLessThanOrEqual(rLo!.deductionCents);
        },
      ),
    );
  });
});
