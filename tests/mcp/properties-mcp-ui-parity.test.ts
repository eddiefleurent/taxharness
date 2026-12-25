import { describe, expect, it } from "vitest";
import { type ParityHousehold, runParityReplay, syntheticHouseholds } from "../../scripts/dev/replay-parity.js";
import type { FilingStatus, RoundingMode, StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SeededRng } from "../helpers/property-harness.js";

const d = (dollars: number): number => dollars * 100;
const byId = (id: string) => syntheticHouseholds().find((household) => household.id === id)!;
const replayOne = (id: string) => runParityReplay([byId(id)])[0]!;

describe("UI and MCP parity replay over synthetic households", () => {
  it("replays all five household categories plus the missing-parent 8615 variant with zero discrepancies", () => {
    const results = runParityReplay();
    expect(results.map((r) => r.id)).toEqual([
      "w2-brokerage-md-montgomery",
      "mfj-dependents-schedule-h-1099q",
      "self-employed-qbi-2210-schedule-ai",
      "kiddie-tax-complete-parent",
      "kiddie-tax-missing-parent",
      "part-year-ny-nj",
    ]);
    for (const result of results) {
      expect(result.discrepancies, result.id).toEqual([]);
      expect(result.ui.invariantCodes, result.id).toEqual([]);
      expect(result.mcp.invariantCodes, result.id).toEqual([]);
      for (const key of [
        "agiCents",
        "taxableIncomeCents",
        "incomeTaxCents",
        "otherTaxesCents",
        "totalTaxCents",
        "totalPaymentsCents",
        "refundCents",
        "amountOwedCents",
      ] as const) {
        expect(result.mcp.federal[key], `${result.id} federal.${key}`).toBe(result.ui.federal[key]);
      }
      expect(result.mcp.states.length, result.id).toBe(result.ui.states.length);
      result.ui.states.forEach((state, index) => {
        expect(result.mcp.states[index], `${result.id} state ${state.code}`).toEqual(state);
      });
      expect(result.mcp.readinessStatus, result.id).toBe(result.ui.readinessStatus);
      expect(result.mcp.blockerCodes, result.id).toEqual(result.ui.blockerCodes);
      expect(result.mcp.filingPlan.presentSectionIds, result.id).toEqual(result.ui.filingPlan.presentSectionIds);
      expect(result.mcp.filingPlan.requiredAttachments, result.id).toEqual(result.ui.filingPlan.requiredAttachments);
      expect(result.mcp.filingPlan.statePortalCodes, result.id).toEqual(result.ui.filingPlan.statePortalCodes);
      expect(result.mcp.filingPlan.expectedStates, result.id).toEqual(result.ui.filingPlan.expectedStates);
    }
  });

  it("W-2 + brokerage + MD Montgomery household is ready with a calculated MD return on both paths", () => {
    const result = replayOne("w2-brokerage-md-montgomery");
    expect(result.discrepancies).toEqual([]);
    expect(result.ui.readinessStatus).toBe("ready");
    expect(result.mcp.readinessStatus).toBe("ready");
    expect(result.ui.states.map((s) => s.code)).toEqual(["MD"]);
    expect(result.ui.states[0]!.totalTaxCents).toBeGreaterThan(0);
    expect(result.ui.filingPlan.statePortalCodes).toEqual(["MD"]);
    expect(result.ui.filingPlan.presentSectionIds).toContain("capital_gains");
    expect(result.ui.filingPlan.requiredAttachments).toContain("W-2 Copy B (attach to front of Form 1040)");
    expect(result.ui.filingPlan.readyToFile).toBe(true);
  });

  it("MFJ Schedule H + Form 1099-Q household carries the exact household-employment and 529 additional taxes on both paths", () => {
    const result = replayOne("mfj-dependents-schedule-h-1099q");
    expect(result.discrepancies).toEqual([]);
    expect(result.ui.readinessStatus).toBe("ready");
    expect(result.ui.federal.otherTaxesCents).toBe(d(1_672) + d(200));
    expect(result.mcp.federal.otherTaxesCents).toBe(d(1_672) + d(200));
    const direct = calculateReturn(byId("mfj-dependents-schedule-h-1099q").input);
    expect(direct.federal.scheduleH?.totalTaxCents).toBe(d(1_672));
    expect(direct.federal.form1099Q?.totalTaxableEarningsCents).toBe(d(2_400));
    expect(direct.federal.form1099Q?.totalAdditionalTaxCents).toBe(d(200));
    expect(direct.invariants).toEqual([]);
  });

  it("self-employed Schedule C + QBI + Form 2210 Schedule AI household exercises annualized underpayment on both paths", () => {
    const result = replayOne("self-employed-qbi-2210-schedule-ai");
    expect(result.discrepancies).toEqual([]);
    expect(result.ui.filingPlan.presentSectionIds).toContain("self_employment");
    const direct = calculateReturn(byId("self-employed-qbi-2210-schedule-ai").input);
    expect(direct.federal.scheduleCNetProfitCents).toBe(d(80_000));
    expect(direct.federal.qbiDeductionCents).toBeGreaterThan(0);
    expect(direct.federal.seTaxCents).toBeGreaterThan(0);
    expect(direct.federal.form2210?.scheduleAI?.annualizedIncomeCents).toHaveLength(4);
    expect(direct.federal.form2210?.scheduleAI?.annualizedIncomeCents.every((v) => v > 0)).toBe(true);
    expect(direct.invariants).toEqual([]);
  });

  it("complete-parent kiddie tax is ready while missing-parent kiddie tax is a draft FORM_8615_PARENT_INFO_MISSING blocker on both paths", () => {
    const complete = replayOne("kiddie-tax-complete-parent");
    expect(complete.discrepancies).toEqual([]);
    expect(complete.ui.readinessStatus).toBe("ready");
    expect(complete.ui.blockerCodes).toEqual([]);
    expect(calculateReturn(byId("kiddie-tax-complete-parent").input).federal.form8615?.applies).toBe(true);
    const missing = replayOne("kiddie-tax-missing-parent");
    expect(missing.discrepancies).toEqual([]);
    expect(missing.ui.readinessStatus).toBe("draft");
    expect(missing.mcp.readinessStatus).toBe("draft");
    expect(missing.ui.blockerCodes).toEqual(["FORM_8615_PARENT_INFO_MISSING", "FORM_8615_PARENT_INFO_REQUIRED"]);
    expect(missing.mcp.blockerCodes).toEqual(["FORM_8615_PARENT_INFO_MISSING", "FORM_8615_PARENT_INFO_REQUIRED"]);
    expect(missing.ui.filingPlan.blockingCodes).toContain("FORM_8615_PARENT_INFO_MISSING");
    expect(missing.ui.filingPlan.readyToFile).toBe(false);
    expect(missing.mcp.filingPlan.readyToFile).toBe(false);
    expect(calculateReturn(byId("kiddie-tax-missing-parent").input).warnings.map((w) => w.code)).toContain("FORM_8615_PARENT_INFO_MISSING");
  });

  it("part-year NY + NJ household apportions both states with official portal routing on both paths", () => {
    const result = replayOne("part-year-ny-nj");
    expect(result.discrepancies).toEqual([]);
    expect(result.ui.states.map((s) => s.code).sort()).toEqual(["NJ", "NY"]);
    expect(result.mcp.states.map((s) => s.code).sort()).toEqual(["NJ", "NY"]);
    for (const state of result.ui.states) expect(state.totalTaxCents).toBeGreaterThanOrEqual(0);
    expect(result.ui.filingPlan.statePortalCodes).toEqual(["NJ", "NY"]);
    expect(result.ui.filingPlan.expectedStates.map((s) => String(s.code)).sort()).toEqual(["NJ", "NY"]);
    expect(result.ui.filingPlan.presentSectionIds).toContain("states");
  });
});

describe("randomized UI/MCP parity property", () => {
  it("byte-identical cent totals and blocker sets across statuses, rounding modes, and states", () => {
    const rng = new SeededRng(0x4b12_2025);
    const statuses: FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
    const roundings: RoundingMode[] = ["wholeDollar", "cents"];
    const states: Array<StateCode | "none"> = ["none", "NC", "CA", "MD", "TX", "VA"];
    const seenStatuses = new Set<string>();
    const seenRoundings = new Set<string>();
    const seenStates = new Set<string>();
    for (let i = 0; i < 36; i++) {
      const filingStatus = rng.pick(statuses);
      const roundingMode = rng.pick(roundings);
      const state = rng.pick(states);
      seenStatuses.add(filingStatus);
      seenRoundings.add(roundingMode);
      seenStates.add(state);
      const wages = rng.cents(5_000, 180_000);
      const input: TaxReturnInputDraft = {
        taxYear: rng.pick([2024, 2025] as const),
        filingStatus,
        roundingMode,
        state,
        ...(state === "MD" ? { mdCounty: "Montgomery" as const } : {}),
        federalDependentCredits: { dependents: [] },
        w2s: [
          {
            id: "w2-1",
            owner: "primary",
            employer: "Synthetic Employer",
            ...(state !== "none" ? { state } : {}),
            box1WagesCents: wages,
            box2FedWithheldCents: Math.floor(wages * rng.pick([0, 0.1, 0.2])),
            ...(state !== "none" ? { box16StateWagesCents: wages, box17StateWithheldCents: rng.cents(0, 4_000) } : {}),
          },
        ],
        ...(rng.bool(0.5) ? { form1099Ints: [{ id: "int-1", payer: "Synthetic Bank", box1InterestCents: rng.cents(0, 5_000) }] } : {}),
        ...(rng.bool(0.4) ? { scheduleCNetProfitCents: rng.cents(0, 80_000) } : {}),
      };
      const household: ParityHousehold = { id: `random-${i}`, label: `randomized ${i}`, input };
      const [result] = runParityReplay([household]);
      expect(result!.discrepancies, `case ${i} ${filingStatus}/${roundingMode}/${state}`).toEqual([]);
      expect(result!.ui.invariantCodes, `case ${i}`).toEqual([]);
      expect(result!.mcp.federal).toEqual(result!.ui.federal);
      expect(result!.mcp.states).toEqual(result!.ui.states);
      expect(result!.mcp.blockerCodes).toEqual(result!.ui.blockerCodes);
    }
    expect(seenStatuses.size).toBeGreaterThanOrEqual(3);
    expect(seenRoundings).toEqual(new Set(roundings));
    expect(seenStates.size).toBeGreaterThanOrEqual(4);
  });
});
