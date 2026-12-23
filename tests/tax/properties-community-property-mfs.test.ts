import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type Form8958Input, type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { verifyStateWithholdingInvariants } from "../../src/tax/invariants.js";
import { scopeFences } from "../../src/tax/scope-fences.js";
import {
  communityPropertyMfsStateLines,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
} from "../../src/tax/states/community-property.js";
import { runProperty } from "../helpers/property-harness.js";

const CP_INCOME_TAX_STATES = ["AZ", "CA", "ID", "LA", "NM", "WI"] as const;
const COMMON_LAW_STATES = ["NY", "NC", "VA", "IL"] as const;

function mfsDraft(state: StateCode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  const wagesCents = 80_000_00;
  const fedWithheldCents = 22_000_00;
  return {
    taxYear: 2025,
    filingStatus: "mfs",
    spouseItemizes: false,
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: fedWithheldCents,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 3_000_00,
      },
    ],
    ...overrides,
  };
}

function balancedFederalForm8958(wagesCents: number, fedWithheldCents: number, extra: Partial<Form8958Input> = {}): Form8958Input {
  return {
    spouseAllocationConfirmed: true,
    wages: { totalCents: wagesCents * 2, taxpayerCents: wagesCents, spouseCents: wagesCents },
    taxesWithheld: { totalCents: fedWithheldCents * 2, taxpayerCents: fedWithheldCents, spouseCents: fedWithheldCents },
    ...extra,
  };
}

describe("Community-property MFS rounding, domicile gating, CP lines, and estimated-payment splits", () => {
  it("rounds odd-dollar community withholding and estimated payments to whole dollars in wholeDollar mode and preserves exact cents in exactCents mode across AZ, CA, ID, LA, NM, and WI", () => {
    runProperty({
      name: "Odd-dollar community withholding and estimated payment rounding",
      runs: 60,
      baseSeed: 2025_8958_1,
      generate: (rng) => {
        const state = rng.pick(CP_INCOME_TAX_STATES);
        const oddDollarsWh = rng.int(1_000, 9_000) * 2 + 1;
        const communityWhCents = oddDollarsWh * 100 + rng.pick([-1, 0, 1]);
        const oddDollarsEst = rng.int(200, 4_000) * 2 + 1;
        const communityEstCents = oddDollarsEst * 100 + rng.pick([-1, 0, 1]);
        return { state, communityWhCents, communityEstCents };
      },
      check: ({ state, communityWhCents, communityEstCents }) => {
        const wagesCents = 80_000_00;
        const fedWithheldCents = 22_000_00;
        const reportedWhCents = Math.trunc(communityWhCents / 2);
        const reportedEstCents = Math.trunc(communityEstCents / 2);
        const expectedRawWhTaxpayer = Math.ceil(communityWhCents / 2);
        const expectedRawEstTaxpayer = Math.ceil(communityEstCents / 2);

        const form8958 = balancedFederalForm8958(wagesCents, fedWithheldCents, {
          stateWithholding: { [state]: { ownershipItems: [{ ownership: "community", amountCents: communityWhCents }] } },
          stateEstimatedPayments: { [state]: { ownershipItems: [{ ownership: "community", amountCents: communityEstCents }] } },
        });
        const baseOverrides: Partial<TaxReturnInputDraft> = {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme",
              state,
              box1WagesCents: wagesCents,
              box2FedWithheldCents: fedWithheldCents,
              box16StateWagesCents: wagesCents,
              box17StateWithheldCents: reportedWhCents,
            },
          ],
          stateEstimatedPaymentsCents: { [state]: reportedEstCents },
          form8958,
        };

        const wholeDraft = mfsDraft(state, { ...baseOverrides, roundingMode: "wholeDollar" });
        const wholeResult = calculateReturn(wholeDraft);
        expect(wholeResult.invariants).toEqual([]);
        expect(wholeResult.state.withholdingCents).toBe(expectedDollars(expectedRawWhTaxpayer));
        expect(wholeResult.state.estimatedPaymentsCents).toBe(expectedDollars(expectedRawEstTaxpayer));
        expect(wholeResult.state.withholdingCents % 100).toBe(0);
        expect(wholeResult.state.estimatedPaymentsCents % 100).toBe(0);
        expect(wholeResult.state.refundCents % 100).toBe(0);
        expect(wholeResult.state.amountOwedCents % 100).toBe(0);
        const wholeCpLine = wholeResult.state.lines.find((line) => line.line === "CP");
        expect(wholeCpLine?.line).toBe("CP");
        expect(wholeCpLine?.amountCents).toBe(expectedDollars(expectedRawWhTaxpayer));
        expect((wholeCpLine?.amountCents ?? 1) % 100).toBe(0);
        expect(filingReadiness(wholeDraft, wholeResult).status).toBe("ready");

        const exactDraft = mfsDraft(state, { ...baseOverrides, roundingMode: "cents" });
        const exactResult = calculateReturn(exactDraft);
        expect(exactResult.invariants).toEqual([]);
        expect(exactResult.state.withholdingCents).toBe(expectedRawWhTaxpayer);
        expect(exactResult.state.estimatedPaymentsCents).toBe(expectedRawEstTaxpayer);
        const exactCpLine = exactResult.state.lines.find((line) => line.line === "CP");
        expect(exactCpLine?.amountCents).toBe(expectedRawWhTaxpayer);

        const parsedWhole = TaxReturnInputSchema.parse(wholeDraft);
        const directCpLines = communityPropertyMfsStateLines(
          parsedWhole,
          state,
          { form8958: wholeResult.federal.form8958 },
          makeLineMath("wholeDollar"),
        );
        expect(directCpLines[0]?.amountCents).toBe(expectedDollars(expectedRawWhTaxpayer));
      },
    });
  });

  it("verifies state withholding and estimated-payment invariants with federal context and math, failing when conservation breaks or federal Form 8958 is incomplete", () => {
    for (const state of CP_INCOME_TAX_STATES) {
      const wagesCents = 80_000_00;
      const fedWithheldCents = 22_000_00;
      const draft = mfsDraft(state, {
        roundingMode: "wholeDollar",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            state,
            box1WagesCents: wagesCents,
            box2FedWithheldCents: fedWithheldCents,
            box16StateWagesCents: wagesCents,
            box17StateWithheldCents: 1_500_00,
          },
        ],
        stateEstimatedPaymentsCents: { [state]: 500_00 },
        form8958: balancedFederalForm8958(wagesCents, fedWithheldCents, {
          stateWithholding: { [state]: { ownershipItems: [{ ownership: "community", amountCents: 3_001_00 }] } },
          stateEstimatedPayments: { [state]: { ownershipItems: [{ ownership: "community", amountCents: 1_001_00 }] } },
        }),
      });
      const parsed = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(draft);
      const federal = { form8958: result.federal.form8958 };
      const math = makeLineMath("wholeDollar");

      const whRec = reconcileStateCommunityWithholding(parsed, state, federal);
      const estRec = reconcileStateCommunityEstimatedPayments(parsed, state, federal);
      expect(whRec.isComplete).toBe(true);
      expect(estRec.isComplete).toBe(true);
      expect(sumSafeCents([whRec.taxpayerCents, whRec.spouseCents])).toBe(whRec.totalCents);
      expect(sumSafeCents([estRec.taxpayerCents, estRec.spouseCents])).toBe(estRec.totalCents);
      expect(verifyStateWithholdingInvariants(parsed, result.state, undefined, federal, math)).toEqual([]);

      const missingFederalViolations = verifyStateWithholdingInvariants(parsed, result.state, undefined, undefined, math);
      expect(missingFederalViolations.map((v) => v.code)).toContain("STATE_COMMUNITY_PROPERTY_WITHHOLDING_CONSERVATION");
      expect(missingFederalViolations.map((v) => v.code)).toContain("STATE_COMMUNITY_PROPERTY_ESTIMATED_PAYMENTS_CONSERVATION");

      const corruptedWh = { ...result.state, withholdingCents: result.state.withholdingCents + 100 };
      expect(verifyStateWithholdingInvariants(parsed, corruptedWh, undefined, federal, math).map((v) => v.code)).toContain(
        "STATE_COMMUNITY_PROPERTY_WITHHOLDING_CONSERVATION",
      );

      const corruptedEst = { ...result.state, estimatedPaymentsCents: result.state.estimatedPaymentsCents + 100 };
      expect(verifyStateWithholdingInvariants(parsed, corruptedEst, undefined, federal, math).map((v) => v.code)).toContain(
        "STATE_COMMUNITY_PROPERTY_ESTIMATED_PAYMENTS_CONSERVATION",
      );
    }
  });

  it("does not trigger COMMUNITY_PROPERTY_FORM_8958_REQUIRED or STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED for common-law residents with nonresident community-property W-2s or partYearStates entries", () => {
    runProperty({
      name: "Common-law resident with nonresident community-property wages",
      runs: 24,
      baseSeed: 2025_8958_2,
      generate: (rng) => ({
        homeState: rng.pick(COMMON_LAW_STATES),
        workState: rng.pick(CP_INCOME_TAX_STATES),
        homeWagesCents: rng.int(40_000, 90_000) * 100,
        workWagesCents: rng.int(10_000, 40_000) * 100,
      }),
      check: ({ homeState, workState, homeWagesCents, workWagesCents }) => {
        const totalWages = sumSafeCents([homeWagesCents, workWagesCents]);
        const nonresidentDraft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfs",
          spouseItemizes: false,
          roundingMode: "wholeDollar",
          state: homeState,
          partYearStates: [
            { state: homeState, residency: "full_year", stateSourceIncomeCents: totalWages },
            { state: workState, residency: "nonresident", stateSourceIncomeCents: workWagesCents },
          ],
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Home Employer",
              state: homeState,
              box1WagesCents: homeWagesCents,
              box2FedWithheldCents: Math.round(homeWagesCents * 0.28),
              box16StateWagesCents: homeWagesCents,
              box17StateWithheldCents: 3_000_00,
            },
            {
              id: "w2",
              owner: "primary",
              employer: "Remote CP Employer",
              state: workState,
              box1WagesCents: workWagesCents,
              box2FedWithheldCents: Math.round(workWagesCents * 0.28),
              box16StateWagesCents: workWagesCents,
              box17StateWithheldCents: 1_500_00,
            },
          ],
        };
        const result = calculateReturn(nonresidentDraft);
        expect(result.invariants).toEqual([]);
        const fences = scopeFences(nonresidentDraft, result);
        expect(fences.reasons.map((r) => r.code)).not.toContain("COMMUNITY_PROPERTY_FORM_8958_REQUIRED");
        const nrReturn = result.stateReturns?.find((entry) => entry.code === workState);
        expect(nrReturn?.code).toBe(workState);
        expect(nrReturn?.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
        expect(nrReturn?.lines.some((line) => line.line === "CP")).toBe(false);

        const singleStateWithCpW2: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfs",
          spouseItemizes: false,
          roundingMode: "wholeDollar",
          state: homeState,
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Remote CP Employer",
              state: workState,
              box1WagesCents: workWagesCents,
              box2FedWithheldCents: Math.round(workWagesCents * 0.28),
              box16StateWagesCents: workWagesCents,
              box17StateWithheldCents: 1_500_00,
            },
          ],
        };
        const singleStateResult = calculateReturn(singleStateWithCpW2);
        expect(scopeFences(singleStateWithCpW2, singleStateResult).reasons.map((r) => r.code)).not.toContain(
          "COMMUNITY_PROPERTY_FORM_8958_REQUIRED",
        );
      },
    });
  });

  it("preserves the CP withholding line in rendered statutory part-year MFS returns across all six community-property income-tax states", () => {
    for (const cpState of CP_INCOME_TAX_STATES) {
      const wagesCents = 80_000_00;
      const fedWithheldCents = 22_000_00;
      const communityWhCents = 4_001_00;
      const expectedRoundedWh = expectedDollars(Math.ceil(communityWhCents / 2));
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfs",
        spouseItemizes: false,
        roundingMode: "wholeDollar",
        state: cpState,
        partYearStates: [
          { state: "NY", residency: "part_year", startDate: "2025-01-01", endDate: "2025-06-30", stateSourceIncomeCents: 40_000_00 },
          { state: cpState, residency: "part_year", startDate: "2025-07-01", endDate: "2025-12-31", stateSourceIncomeCents: 40_000_00 },
        ],
        federalDependentCredits: { dependents: [] },
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "NY Employer",
            state: "NY",
            box1WagesCents: 40_000_00,
            box2FedWithheldCents: 11_000_00,
            box16StateWagesCents: 40_000_00,
            box17StateWithheldCents: 2_000_00,
          },
          {
            id: "w2",
            owner: "primary",
            employer: "CP Employer",
            state: cpState,
            box1WagesCents: 40_000_00,
            box2FedWithheldCents: 11_000_00,
            box16StateWagesCents: 40_000_00,
            box17StateWithheldCents: 2_000_00,
          },
        ],
        form8958: balancedFederalForm8958(wagesCents, fedWithheldCents, {
          stateWithholding: { [cpState]: { ownershipItems: [{ ownership: "community", amountCents: communityWhCents }] } },
        }),
      };

      const result = calculateReturn(draft);
      expect(result.invariants).toEqual([]);
      const cpReturn = result.stateReturns?.find((entry) => entry.code === cpState);
      expect(cpReturn?.code).toBe(cpState);
      expect(cpReturn?.withholdingCents).toBe(expectedRoundedWh);
      const cpLine = cpReturn?.lines.find((line) => line.line === "CP");
      expect(cpLine?.line).toBe("CP");
      expect(cpLine?.amountCents).toBe(expectedRoundedWh);
      expect(cpReturn?.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
    }
  });

  it("blocks readiness when community-property MFS state estimated payments are missing, unbalanced, or under-reported, and clears when balanced", () => {
    for (const state of CP_INCOME_TAX_STATES) {
      const wagesCents = 80_000_00;
      const fedWithheldCents = 22_000_00;
      const reportedEstCents = 2_000_00;
      const baseForm = balancedFederalForm8958(wagesCents, fedWithheldCents, {
        stateWithholding: { [state]: { totalCents: 6_000_00, taxpayerCents: 3_000_00, spouseCents: 3_000_00 } },
      });
      const makeDraft = (stateEstimatedPayments?: Form8958Input["stateEstimatedPayments"]): TaxReturnInputDraft =>
        mfsDraft(state, {
          stateEstimatedPaymentsCents: { [state]: reportedEstCents },
          form8958: { ...baseForm, ...(stateEstimatedPayments ? { stateEstimatedPayments } : {}) },
        });

      const missingDraft = makeDraft();
      const missingResult = calculateReturn(missingDraft);
      expect(missingResult.invariants).toEqual([]);
      expect(missingResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
      expect(filingReadiness(missingDraft, missingResult).status).toBe("draft");

      const unbalancedDraft = makeDraft({ [state]: { totalCents: 4_000_00, taxpayerCents: 2_000_00, spouseCents: 2_000_01 } });
      const unbalancedResult = calculateReturn(unbalancedDraft);
      expect(unbalancedResult.invariants).toEqual([]);
      expect(unbalancedResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
      expect(filingReadiness(unbalancedDraft, unbalancedResult).status).toBe("draft");

      const shortDraft = makeDraft({ [state]: { totalCents: reportedEstCents - 1, taxpayerCents: reportedEstCents - 1, spouseCents: 0 } });
      const shortResult = calculateReturn(shortDraft);
      expect(shortResult.invariants).toEqual([]);
      expect(shortResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(true);
      expect(filingReadiness(shortDraft, shortResult).status).toBe("draft");

      const balancedDraft = makeDraft({ [state]: { totalCents: 4_001_00, taxpayerCents: 2_000_50, spouseCents: 2_000_50 } });
      const balancedResult = calculateReturn(balancedDraft);
      expect(balancedResult.invariants).toEqual([]);
      expect(balancedResult.state.estimatedPaymentsCents).toBe(2_001_00);
      expect(balancedResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_SPLITTING_UNMODELED")).toBe(false);
      expect(balancedResult.state.warnings.some((w) => w.code === "STATE_COMMUNITY_PROPERTY_MFS_ATTACH")).toBe(true);
      expect(filingReadiness(balancedDraft, balancedResult).status).toBe("ready");
    }
  });
});

function expectedDollars(cents: number): number {
  return Math.round(cents / 100) * 100;
}
