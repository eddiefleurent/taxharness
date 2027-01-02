import * as fc from "fast-check";
import { expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";

it("caps the 2025 Form 43 food credit after line 43 and applies it before line 46, without offsetting line 52", () => {
  return fc.assert(
    fc.property(fc.integer({ min: 0, max: 1_400 }), fc.constantFrom(0, 0.5, 1), fc.boolean(), (over, otherShare, child) => {
      const idSourceCents = 100 * (15_750 / 2 + 4_811 + over);
      const otherSourceCents = Math.round(idSourceCents * otherShare);
      const result = calculateReturn({
        taxYear: 2025,
        state: "ID",
        filingStatus: "single",
        roundingMode: "cents",
        w2s: [{ id: "w", employer: "Employer", owner: "primary", box1WagesCents: idSourceCents * 2, box2FedWithheldCents: 0, state: "ID" }],
        ...(child
          ? {
              federalDependentCredits: {
                dependents: [{ age: 8, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
              },
            }
          : {}),
        partYearStates: [
          {
            state: "ID",
            residency: "part_year",
            stateSourceIncomeCents: idSourceCents,
            residentMonths: 6,
            residentDays: 181,
            ...(otherSourceCents > 0
              ? {
                  otherStateCredits: [
                    { otherState: "NY", doubleTaxedIncomeCents: otherSourceCents, actualOtherStateTaxPaidCents: 100_000 },
                  ],
                }
              : {}),
          },
          ...(otherSourceCents > 0
            ? [{ state: "NY" as const, residency: "nonresident" as const, stateSourceIncomeCents: otherSourceCents }]
            : []),
        ],
      });
      const row = result.stateReturns?.find(({ code }) => code === "ID");
      const incomeTaxCents = Math.round((over * 53) / 10);
      const expectedOtherCreditCents = Math.round(incomeTaxCents * otherShare);
      expect(row?.otherStateTaxCreditCents ?? 0).toBe(expectedOtherCreditCents);
      expect(row?.lines.find(({ line }) => line === "4b")?.amountCents).toBe(incomeTaxCents - expectedOtherCreditCents);
      expect(row?.lines.find(({ line }) => line === "4a")?.amountCents).toBe(0);
      expect(row?.totalTaxCents).toBe(1_000);
      expect(row?.refundableCreditsCents ?? 0).toBe(0);
    }),
    {
      examples: [
        [0, 0, false],
        [500, 1, false],
        [500, 0, true],
      ],
    },
  );
});
