import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../../src/export/states/ut-ar-field-maps.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("AR_CREDITS_BUNDLED warning reflects actual personal tax credits", () => {
  it("reports the actual Line 34 personal credit amount across filing statuses and dependents", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfj", "hoh") as fc.Arbitrary<"single" | "mfj" | "hoh">,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1_500_000, max: 2_800_000 }),
        (filingStatus, depCount, wagesCents) => {
          const dependents = Array.from({ length: depCount }, () => ({ qualifyingChildUnder17: true as const, age: 5 }));
          const input = TaxReturnInputSchema.parse({
            taxYear: 2025,
            filingStatus,
            state: "AR",
            roundingMode: "wholeDollar",
            ...(depCount > 0
              ? { federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents } }
              : {}),
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Synthetic Employer",
                box1WagesCents: wagesCents,
                box2FedWithheldCents: 100_000,
                state: "AR",
                box16StateWagesCents: wagesCents,
                box17StateWithheldCents: 50_000,
              },
            ],
          });
          const result = calculateReturn(input);
          const ar = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
          const mapped = mapArAr1000fFields(input, ar, result);
          const bundled = mapped.warnings.find((w) => w.startsWith("AR_CREDITS_BUNDLED:"));
          const line34 = Number(mapped.text[AR_AR1000F_FIELDS.personalCredits34] ?? "0");
          const line36 = Number(mapped.text[AR_AR1000F_FIELDS.otherCredits36] ?? "0");
          const expectedBoxes = (filingStatus === "mfj" || filingStatus === "hoh" ? 2 : 1) + depCount;
          if (line36 > 0) {
            expect(line34).toBe(expectedBoxes * 29);
            expect(bundled).toContain(`$${line34} personal tax credit`);
            expect(bundled).toContain(`$${line36}`);
            if (line34 !== 29) {
              expect(bundled).not.toContain("$29 personal tax credit");
            }
          } else {
            expect(bundled).toBeUndefined();
          }
        },
      ),
      { numRuns: 50 },
    );
  });

  it("uses singular for $29 and plural for multi-box personal credits when other credits exist", () => {
    const cases: Array<{ filingStatus: "single" | "mfj" | "hoh"; depCount: number; expectedPersonal: number; expectedPhrase: string }> = [
      { filingStatus: "single", depCount: 0, expectedPersonal: 29, expectedPhrase: "the $29 personal tax credit totaling" },
      { filingStatus: "mfj", depCount: 0, expectedPersonal: 58, expectedPhrase: "the $58 personal tax credits totaling" },
      { filingStatus: "hoh", depCount: 1, expectedPersonal: 87, expectedPhrase: "the $87 personal tax credits totaling" },
    ];
    for (const c of cases) {
      const dependents = Array.from({ length: c.depCount }, () => ({ qualifyingChildUnder17: true as const, age: 6 }));
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: c.filingStatus,
        state: "AR",
        roundingMode: "wholeDollar",
        ...(c.depCount > 0
          ? { federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents } }
          : {}),
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 150_000,
            state: "AR",
            box16StateWagesCents: 2_000_000,
            box17StateWithheldCents: 50_000,
          },
        ],
      });
      const result = calculateReturn(input);
      const ar = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
      const mapped = mapArAr1000fFields(input, ar, result);
      const line36 = Number(mapped.text[AR_AR1000F_FIELDS.otherCredits36] ?? "0");
      expect(line36).toBeGreaterThan(0);
      expect(Number(mapped.text[AR_AR1000F_FIELDS.personalCredits34])).toBe(c.expectedPersonal);
      const bundled = mapped.warnings.find((w) => w.startsWith("AR_CREDITS_BUNDLED:"));
      expect(bundled).toContain(c.expectedPhrase);
    }
  });
});
