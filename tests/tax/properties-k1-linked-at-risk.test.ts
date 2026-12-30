import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.js";

const units = fc.integer({ min: 1, max: 500 });

function linked(k1: Record<string, number | boolean>, activity: Record<string, unknown>) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    w2s: [{ id: "w", employer: "Employer", owner: "primary", box1WagesCents: 8000000, box2FedWithheldCents: 0 }],
    scheduleK1s: [{ id: "k", entityName: "E", form: "1120S", materialParticipation: true, ...k1 }],
    sCorpBases: [{ id: "b", entityName: "E", k1Id: "k", beginningStockBasisCents: 1000000 }],
    atRiskActivities: [{ id: "a", activityName: "E", k1Id: "k", ...activity }],
  });
}

describe("Form 6198 linked activity loss attribution", () => {
  it("accounts for every ordinary loss dollar as deducted or suspended with no at-risk investment", () => {
    fc.assert(
      fc.property(units, (n) => {
        const half = n * 100;
        const result = calculateReturn(linked({ ordinaryBusinessCents: -2 * half }, { ordinaryIncomeCents: half }));
        expect(result.federal.form6198s?.[0]).toMatchObject({ line1OrdinaryCents: -half, carryoverOutCents: half });
        expect(result.federal.scheduleK1Waterfall?.rows[0]?.nonpassiveNetCents).toBe(-half);
      }),
      { numRuns: 20 },
    );
  });

  it("shares room equally when the remaining ordinary loss equals the separate deductions", () => {
    fc.assert(
      fc.property(units, (n) => {
        const out = expandScheduleK1s(
          linked(
            { ordinaryBusinessCents: -4 * n },
            { ordinaryIncomeCents: 2 * n, otherDeductionsCents: 2 * n, beginningAtRiskCents: 2 * n },
          ),
        );
        expect(out.input.k1s?.[0]?.nonpassiveLossCents).toBe(3 * n);
      }),
    );
  });

  it("keeps a separate disposition loss off the K-1 and shares limited room proportionately", () => {
    fc.assert(
      fc.property(units, (n) => {
        for (const share of [1, 2]) {
          const out = expandScheduleK1s(
            linked({ netLongTermCapitalGainCents: -2 * n }, { dispositionGainLossCents: -6 * n, beginningAtRiskCents: 4 * n * share }),
          );
          expect(out.input.k1LongTermCapitalGainCents).toBe(-n * share);
        }
      }),
    );
  });

  it("deducts released preference losses once and applies passive limits", () => {
    fc.assert(
      fc.property(units, (n) => {
        const loss = n * 100;
        const activity = {
          beginningAtRiskCents: loss,
          priorYearNondeductibleCents: loss,
          priorYearCarryovers: { taxPreferenceCents: loss },
        };
        const active = calculateReturn(linked({}, activity));
        expect(active.federal.form6198s?.[0]?.carryoverOutCents).toBe(0);
        expect(active.federal.agiCents).toBe(8000000 - loss);
        expect(active.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_ITEMS_NOT_ROUTED");
        const passive = calculateReturn(linked({ materialParticipation: false }, activity));
        expect(passive.federal.scheduleK1Waterfall?.rows[0]?.passiveSuspendedCents).toBe(loss);
      }),
      { numRuns: 20 },
    );
  });
});
