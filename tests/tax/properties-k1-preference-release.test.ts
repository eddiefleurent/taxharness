import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const WAGES = 20_000_000;
const AMPLE = 100_000_000;

type Release = "basis" | "atRisk";

function k1Return(boxes: Record<string, unknown>, release: Release, preferenceCents: number, realEstateProfessional = false) {
  return calculateReturn(
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      realEstateProfessional,
      w2s: [{ id: "w", employer: "Employer", owner: "primary", box1WagesCents: WAGES, box2FedWithheldCents: 0 }],
      sCorpBases: [
        {
          id: "b",
          entityName: "E",
          k1Id: "k",
          beginningStockBasisCents: AMPLE,
          losses: { section59e: { currentCents: 0, carryoverCents: release === "basis" ? preferenceCents : 0 } },
        },
      ],
      atRiskActivities: [
        {
          id: "a",
          activityName: "E",
          k1Id: "k",
          beginningAtRiskCents: AMPLE,
          ...(release === "atRisk" && {
            priorYearNondeductibleCents: preferenceCents,
            priorYearCarryovers: { taxPreferenceCents: preferenceCents },
          }),
        },
      ],
      scheduleK1s: [{ id: "k", entityName: "E", form: "1120S", materialParticipation: true, ...boxes }],
    }),
  ).federal;
}

const release = fc.constantFrom<Release>("basis", "atRisk");
const cents = fc.integer({ min: 1, max: 5_000_000 });

describe("Schedule K-1 released tax preference losses", () => {
  it("reduces the qualified business income of an active K-1 exactly as a smaller business profit would", async () => {
    await fc.assert(
      fc.property(release, cents, cents, (path, a, b) => {
        const [income, preference] = [Math.max(a, b), Math.min(a, b)];
        const released = k1Return({ ordinaryBusinessCents: income, qbiIncomeCents: income }, path, preference);
        const net = income - preference;
        const netted = k1Return({ ordinaryBusinessCents: net, qbiIncomeCents: net }, path, 0);
        expect(released.scheduleK1Waterfall?.rows[0]?.qbiCents).toBe(net);
        expect(released.agiCents).toBe(netted.agiCents);
        expect(released.qbiDeductionCents).toBe(netted.qbiDeductionCents);
        expect(released.totalTaxCents).toBe(netted.totalTaxCents);
      }),
      { numRuns: 100 },
    );
  });

  it("holds a rental-only K-1 release to the passive limits unless the owner is a real estate professional", async () => {
    await fc.assert(
      fc.property(
        release,
        fc.constantFrom("netRentalRealEstateCents", "otherNetRentalCents"),
        cents,
        cents,
        fc.boolean(),
        (path, box, income, preference, professional) => {
          const result = k1Return({ [box]: income }, path, preference, professional);
          const net = income - preference;
          const row = result.scheduleK1Waterfall?.rows[0];
          expect(result.agiCents).toBe(WAGES + (professional ? net : Math.max(0, net)));
          expect(row?.passiveSuspendedCents).toBe(professional ? 0 : Math.max(0, -net));
          expect(row?.nonpassiveNetCents).toBe(professional ? net : 0);
        },
      ),
      { numRuns: 200 },
    );
  });
});
