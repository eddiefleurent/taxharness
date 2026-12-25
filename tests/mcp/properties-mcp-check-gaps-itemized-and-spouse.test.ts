import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { d } from "../../src/tax/core/index.js";

type GapsPayload = {
  clues: Array<{ id: string; title: string; detail: string }>;
  itemizedGap: {
    standardDeductionCents: number;
    currentItemizedCents: number;
    remainingToBeatStandardCents: number;
    likelyItemizing: boolean;
  };
  opportunities: Array<{ id: string; title: string; reason: string; status: string }>;
};

function checkGaps(input: Record<string, unknown>): GapsPayload {
  const res = dispatchReasoningTool("taxharness_check_gaps", { input });
  expect(res.isError).not.toBe(true);
  return JSON.parse(res.content[0]?.text ?? "{}") as GapsPayload;
}

describe("Property: taxharness_check_gaps itemized proximity, MFS spouseItemizes, and MFJ spouse SE income", () => {
  it("does not emit itemized opportunity claiming close-to-standard when far below the standard deduction", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 20_000 }), (itemizedDollars) => {
        const gaps = checkGaps({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "PA",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            { id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(90_000), box2FedWithheldCents: d(9_000) },
            { id: "w2", owner: "spouse", employer: "Co2", box1WagesCents: d(60_000), box2FedWithheldCents: d(6_000) },
          ],
          scheduleA: { charitableCashCents: d(itemizedDollars) },
        });
        expect(gaps.itemizedGap.standardDeductionCents).toBe(d(31_500));
        expect(gaps.itemizedGap.remainingToBeatStandardCents).toBe(d(31_500 - itemizedDollars));
        expect(gaps.itemizedGap.likelyItemizing).toBe(false);
        expect(gaps.opportunities.find((opp) => opp.id === "itemized")).toBeUndefined();
      }),
      { numRuns: 20 },
    );

    const closeGaps = checkGaps({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "GA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(90_000), box2FedWithheldCents: d(9_000) }],
      scheduleA: { mortgageInterestCents: d(28_500) },
    });
    const closeOpp = closeGaps.opportunities.find((opp) => opp.id === "itemized");
    expect(closeOpp?.id).toBe("itemized");
    expect(closeOpp?.reason).toContain("close");
  });

  it("reports $0 standard deduction and forced itemizing when MFS spouseItemizes is true", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 25_000 }), (itemizedDollars) => {
        const gaps = checkGaps({
          taxYear: 2025,
          filingStatus: "mfs",
          spouseItemizes: true,
          state: "OH",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
          ...(itemizedDollars > 0 ? { scheduleA: { charitableCashCents: d(itemizedDollars) } } : {}),
        });
        expect(gaps.itemizedGap.standardDeductionCents).toBe(0);
        expect(gaps.itemizedGap.remainingToBeatStandardCents).toBe(0);
        expect(gaps.itemizedGap.likelyItemizing).toBe(true);
        const opp = gaps.opportunities.find((o) => o.id === "itemized");
        expect(opp?.id).toBe("itemized");
        expect(opp?.reason).not.toContain("close to");
      }),
      { numRuns: 15 },
    );
  });

  it("suppresses mfj_single_earner_w2 when the other spouse has 1099-NEC, Schedule C, or SE income", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1_000, max: 120_000 }), (seDollars) => {
        const base = {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "PA",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(80_000), box2FedWithheldCents: d(9_000) }],
        };

        const withNec = checkGaps({
          ...base,
          form1099Necs: [{ id: "nec-1", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: d(seDollars) }],
        });
        expect(withNec.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withSchCBusiness = checkGaps({
          ...base,
          scheduleCBusinesses: [{ id: "biz-1", owner: "spouse", businessName: "Studio", grossReceiptsCents: d(seDollars) }],
        });
        expect(withSchCBusiness.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withSpouseSchC = checkGaps({ ...base, spouseScheduleCNetProfitCents: d(seDollars) });
        expect(withSpouseSchC.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withLegacyK1Se = checkGaps({
          ...base,
          k1s: [{ entityName: "Spouse LLP", entityType: "P", owner: "spouse", selfEmploymentEarningsCents: d(seDollars) }],
        });
        expect(withLegacyK1Se.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withLegacyK1Ordinary = checkGaps({
          ...base,
          k1s: [{ entityName: "Spouse Partnership", entityType: "P", owner: "spouse", nonpassiveIncomeCents: d(seDollars) }],
        });
        expect(withLegacyK1Ordinary.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withDetailedK1Se = checkGaps({
          ...base,
          scheduleK1s: [
            { id: "k1-1", entityName: "Spouse Advisory LP", form: "1065", owner: "spouse", selfEmploymentEarningsCents: d(seDollars) },
          ],
        });
        expect(withDetailedK1Se.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withDetailedK1Ordinary = checkGaps({
          ...base,
          scheduleK1s: [
            { id: "k1-2", entityName: "Spouse General LP", form: "1065", owner: "spouse", ordinaryBusinessCents: d(seDollars) },
          ],
        });
        expect(withDetailedK1Ordinary.clues.map((c) => c.id)).not.toContain("mfj_single_earner_w2");

        const withSCorpK1 = checkGaps({
          ...base,
          k1s: [{ entityName: "Spouse S-Corp", entityType: "S", owner: "spouse", nonpassiveIncomeCents: d(seDollars) }],
        });
        expect(withSCorpK1.clues.map((c) => c.id)).toContain("mfj_single_earner_w2");
      }),
      { numRuns: 15 },
    );

    const trueSingleEarner = checkGaps({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "PA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(80_000), box2FedWithheldCents: d(9_000) }],
    });
    expect(trueSingleEarner.clues.map((c) => c.id)).toContain("mfj_single_earner_w2");
  });
});
