import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  applyPtetCreditSettlement,
  CALCULATED_STATES,
  isPtetActiveInYear,
  PTET_RULES,
  ptetOstcCreditabilityFor,
  ptetRuleFor,
} from "../../src/tax/states/index.js";
import { hasInvestmentOrPassiveIncome } from "../../src/tax/states/other-state-tax-credit.js";
import type { StateReturnResult } from "../../src/tax/states/types.js";

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "CA",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "CA", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_500_000 }],
    ...overrides,
  };
}

describe("Declarative PTET rules registry", () => {
  it("covers all 42 calculated states with valid rule definitions", () => {
    expect(CALCULATED_STATES).toHaveLength(42);
    for (const code of CALCULATED_STATES) {
      const rule = ptetRuleFor(code);
      expect(rule?.state).toBe(code);
      expect(["addback", "exclusion", "none"]).toContain(rule?.addbackTreatment);
      expect(["when_ostc_creditable", "when_ostc_claimed", "all_out_of_state", "none"]).toContain(rule?.outOfStateAddbackTreatment);
      expect(["refundable", "nonrefundable_carryforward", "nonrefundable_no_carryforward", "none"]).toContain(rule?.creditRefundability);
      expect(["allowed", "substantially_similar", "disallowed"]).toContain(rule?.ostcCreditability);
    }
  });

  it("enforces tax-year effective dates and non-PTET states", () => {
    expect(isPtetActiveInYear("CA", 2022)).toBe(true);
    expect(isPtetActiveInYear("NY", 2025)).toBe(true);
    expect(isPtetActiveInYear("NJ", 2025)).toBe(true);
    expect(isPtetActiveInYear("HI", 2022)).toBe(false);
    expect(isPtetActiveInYear("HI", 2023)).toBe(true);
    expect(isPtetActiveInYear("MT", 2022)).toBe(false);
    expect(isPtetActiveInYear("MT", 2023)).toBe(true);
    for (const noPtet of ["DC", "DE", "ME", "ND", "PA", "VT"] as const) {
      expect(PTET_RULES[noPtet]?.hasPtet).toBe(false);
      expect(isPtetActiveInYear(noPtet, 2025)).toBe(false);
    }
  });

  it("classifies out-of-state PTET OSTC creditability accurately", () => {
    expect(ptetOstcCreditabilityFor("VA")).toBe("allowed");
    expect(ptetOstcCreditabilityFor("PA")).toBe("allowed");
    expect(ptetOstcCreditabilityFor("CA")).toBe("substantially_similar");
    expect(ptetOstcCreditabilityFor("NY")).toBe("substantially_similar");
    expect(ptetOstcCreditabilityFor("NJ")).toBe("substantially_similar");
    expect(ptetOstcCreditabilityFor("NC")).toBe("allowed");
    expect(ptetOstcCreditabilityFor("MI")).toBe("disallowed");
  });
});

describe("Home-state PTET add-back and credit settlement (CA, NY, NJ, exclusion states)", () => {
  it("applies CA PTET add-back to AGI, nonrefundable credit, carryforward disclosure, and labeled lines", () => {
    const withoutPtet = calculateReturn(
      baseReturn({
        state: "CA",
        k1s: [{ entityName: "Alpha LLC", entityType: "P", nonpassiveIncomeCents: 10_000_000 }],
        ptetNotElectedConfirmed: true,
      }),
    );
    const withPtet = calculateReturn(
      baseReturn({
        state: "CA",
        k1s: [
          {
            entityName: "Alpha LLC",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 5_000_000 }],
          },
        ],
      }),
    );
    expect(withPtet.state.taxableIncomeCents).toBe(withoutPtet.state.taxableIncomeCents + 1_000_000);
    expect(withPtet.state.ptetAddbackCents).toBe(1_000_000);
    expect(withPtet.state.totalTaxCents).toBe(0);
    expect(withPtet.state.ptetCreditAppliedCents).toBeGreaterThan(0);
    expect(withPtet.state.ptetCreditCarryforwardCents).toBe(5_000_000 - (withPtet.state.ptetCreditAppliedCents ?? 0));
    expect(withPtet.state.ptetCreditRefundableCents).toBeUndefined();
    expect(withPtet.state.lines.some((line) => line.line === "PTET-ADD" && line.amountCents === 1_000_000)).toBe(true);
    expect(withPtet.state.lines.some((line) => line.line === "PTET-CR")).toBe(true);
    expect(withPtet.state.lines.some((line) => line.line === "PTET-CF")).toBe(true);
    expect(withPtet.state.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD")).toBe(true);
  });

  it("applies NY PTET add-back to AGI and refunds excess refundable PTET credit", () => {
    const withoutPtet = calculateReturn(
      baseReturn({
        state: "NY",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [{ entityName: "Hudson Partners", entityType: "P", nonpassiveIncomeCents: 5_000_000 }],
        ptetNotElectedConfirmed: true,
      }),
    );
    const withPtet = calculateReturn(
      baseReturn({
        state: "NY",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "Hudson Partners",
            entityType: "P",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: "NY", entityPtetPaidCents: 800_000, ownerCreditCents: 3_000_000 }],
          },
        ],
      }),
    );
    expect(withPtet.state.taxableIncomeCents).toBe(withoutPtet.state.taxableIncomeCents + 800_000);
    expect(withPtet.state.ptetAddbackCents).toBe(800_000);
    expect(withPtet.state.totalTaxCents).toBeGreaterThan(0);
    expect(withPtet.state.ptetCreditAppliedCents).toBeUndefined();
    expect(withPtet.state.ptetCreditRefundableCents).toBe(3_000_000);
    expect(withPtet.state.refundCents).toBe(3_000_000 - withPtet.state.totalTaxCents);
    expect(withPtet.state.ptetCreditCarryforwardCents).toBeUndefined();
    expect(withPtet.state.lines.some((line) => line.line === "PTET-ADD" && line.amountCents === 800_000)).toBe(true);
    expect(withPtet.state.lines.some((line) => line.line === "71" && line.amountCents === 3_000_000)).toBe(true);
    expect(withPtet.state.lines.some((line) => line.line === "76" && line.amountCents === 3_000_000)).toBe(true);
  });

  it("applies NJ PTET add-back to gross income and refunds excess refundable BAIT/PTET credit", () => {
    const withoutPtet = calculateReturn(
      baseReturn({
        state: "NJ",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NJ", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [{ entityName: "Garden LLC", entityType: "P", nonpassiveIncomeCents: 4_000_000 }],
        ptetNotElectedConfirmed: true,
      }),
    );
    const withPtet = calculateReturn(
      baseReturn({
        state: "NJ",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NJ", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "Garden LLC",
            entityType: "P",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [
              { state: "NJ", entityPtetPaidCents: 600_000, ownerCreditCents: 2_500_000, federalDeductionAddbackCents: 500_000 },
            ],
          },
        ],
      }),
    );
    expect(withPtet.state.taxableIncomeCents).toBe(withoutPtet.state.taxableIncomeCents + 500_000);
    expect(withPtet.state.ptetAddbackCents).toBe(500_000);
    expect(withPtet.state.totalTaxCents).toBe(0);
    expect((withPtet.state.ptetCreditAppliedCents ?? 0) + (withPtet.state.ptetCreditRefundableCents ?? 0)).toBe(2_500_000);
    expect(withPtet.state.lines.some((line) => line.line === "PTET-ADD" && line.amountCents === 500_000)).toBe(true);
    expect(withPtet.state.lines.some((line) => line.line === "PTET-CR" && line.amountCents === 2_500_000)).toBe(true);
  });

  it("excludes pass-through income in exclusion states like NC without owner credit and warns when PTET is inactive in year", () => {
    const ncWithoutPtet = calculateReturn(
      baseReturn({
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [{ entityName: "Tarheel LLC", entityType: "P", nonpassiveIncomeCents: 3_000_000 }],
        ptetNotElectedConfirmed: true,
      }),
    );
    const ncResult = calculateReturn(
      baseReturn({
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "Tarheel LLC",
            entityType: "P",
            nonpassiveIncomeCents: 3_000_000,
            ptetElections: [{ state: "NC", entityPtetPaidCents: 200_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 3_000_000 }],
          },
        ],
      }),
    );
    expect(ncResult.state.ptetAddbackCents).toBeUndefined();
    expect(ncResult.state.ptetExclusionCents).toBe(3_000_000);
    expect(ncResult.state.taxableIncomeCents).toBe(ncWithoutPtet.state.taxableIncomeCents - 3_000_000);
    expect(ncResult.state.ptetCreditAppliedCents).toBeUndefined();
    expect(ncResult.state.ptetCreditCarryforwardCents).toBeUndefined();
    expect(ncResult.state.lines.some((line) => line.line === "PTET-EXCL" && line.amountCents === 3_000_000)).toBe(true);

    const hi2022 = calculateReturn(
      baseReturn({
        taxYear: 2022,
        state: "HI",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "HI", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "Aloha LLC",
            entityType: "P",
            nonpassiveIncomeCents: 2_000_000,
            ptetElections: [{ state: "HI", entityPtetPaidCents: 200_000, ownerCreditCents: 200_000 }],
          },
        ],
      }),
    );
    expect(hi2022.state.ptetCreditAppliedCents).toBeUndefined();
    expect(hi2022.state.warnings.some((w) => w.code === "STATE_PTET_INACTIVE_YEAR")).toBe(true);
  });
});

describe("Multi-state OSTC with out-of-state PTET", () => {
  it("credits out-of-state PTET in an allowed resident state (VA) from K-1 ptetElections", () => {
    const result = calculateReturn(
      baseReturn({
        state: "VA",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "VA", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [
          {
            entityName: "Empire LLC",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: [{ state: "NY", entityPtetPaidCents: 400_000, ownerCreditCents: 400_000 }],
          },
        ],
        partYearStates: [
          {
            state: "VA",
            residency: "full_year",
            otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 0 }],
          },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const va = result.stateReturns?.find((row) => row.code === "VA");
    expect(va?.code).toBe("VA");
    expect(va?.otherStateTaxCreditCents).toBe(400_000);
    expect(va?.otherStateTaxCredits[0]?.entityLevelPtetPaidCents).toBe(400_000);
    expect(va?.warnings.some((w) => w.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW" || w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(false);
  });

  it("credits out-of-state PTET and emits STATE_OSTC_PTET_SIMILARITY_REVIEW in a substantially_similar state (NY)", () => {
    const result = calculateReturn(
      baseReturn({
        state: "NY",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NY", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "NJ", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 0, entityLevelPtetPaidCents: 350_000 },
            ],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const ny = result.stateReturns?.find((row) => row.code === "NY");
    expect(ny?.code).toBe("NY");
    expect(ny?.otherStateTaxCreditCents).toBe(350_000);
    expect(ny?.warnings.some((w) => w.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW")).toBe(true);
  });

  it("allows out-of-state PTET credit in NC without STATE_OSTC_PTET_DISALLOWED under N.C.G.S. 105-153.9(d) / S.L. 2023-12", () => {
    const result = calculateReturn(
      baseReturn({
        state: "NC",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        partYearStates: [
          {
            state: "NC",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "GA", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 0, entityLevelPtetPaidCents: 300_000 },
            ],
          },
          { state: "GA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const nc = result.stateReturns?.find((row) => row.code === "NC");
    expect(nc?.code).toBe("NC");
    expect(nc?.otherStateTaxCreditCents).toBe(300_000);
    expect(nc?.otherStateTaxCredits[0]?.entityLevelPtetPaidCents).toBe(300_000);
    expect(nc?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(false);
    expect(nc?.warnings.some((w) => w.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW")).toBe(false);
  });

  it("disallows out-of-state PTET credit and emits STATE_OSTC_PTET_DISALLOWED in a disallowed state (MI)", () => {
    const result = calculateReturn(
      baseReturn({
        state: "MI",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "MI", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        partYearStates: [
          {
            state: "MI",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "GA", doubleTaxedIncomeCents: 10_000_000, actualOtherStateTaxPaidCents: 0, entityLevelPtetPaidCents: 300_000 },
            ],
          },
          { state: "GA", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      }),
    );
    const mi = result.stateReturns?.find((row) => row.code === "MI");
    expect(mi?.code).toBe("MI");
    expect(mi?.otherStateTaxCreditCents).toBe(0);
    expect(mi?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(true);
  });
});

describe("Advisory PTET scope warnings and hasInvestmentOrPassiveIncome", () => {
  it("detects input.k1s and input.scheduleEProperties in hasInvestmentOrPassiveIncome", () => {
    const wageOnly = TaxReturnInputSchema.parse(baseReturn());
    expect(hasInvestmentOrPassiveIncome(wageOnly)).toBe(false);

    const withK1 = TaxReturnInputSchema.parse(
      baseReturn({ k1s: [{ entityName: "PassThrough LP", entityType: "P", nonpassiveIncomeCents: 100_000 }] }),
    );
    expect(hasInvestmentOrPassiveIncome(withK1)).toBe(true);

    const withScheduleE = TaxReturnInputSchema.parse(
      baseReturn({ scheduleEProperties: [{ name: "Rental 1", rentsReceivedCents: 200_000 }] }),
    );
    expect(hasInvestmentOrPassiveIncome(withScheduleE)).toBe(true);
  });

  it("emits STATE_PTET_REVIEW when k1s are present in a PTET state without PTET elections or confirmation", () => {
    const unconfirmed = calculateReturn(
      baseReturn({ state: "CA", k1s: [{ entityName: "PassThrough LP", entityType: "P", nonpassiveIncomeCents: 500_000 }] }),
    );
    expect(unconfirmed.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(true);

    const confirmed = calculateReturn(
      baseReturn({
        state: "CA",
        k1s: [{ entityName: "PassThrough LP", entityType: "P", nonpassiveIncomeCents: 500_000 }],
        ptetNotElectedConfirmed: true,
      }),
    );
    expect(confirmed.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(false);

    const nonPtetState = calculateReturn(
      baseReturn({
        state: "PA",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: "PA", box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
        k1s: [{ entityName: "Keystone LP", entityType: "P", nonpassiveIncomeCents: 500_000 }],
      }),
    );
    expect(nonPtetState.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(false);
  });
});

describe("Property tests: exact cent conservation in PTET settlement", () => {
  it("conserves every cent across refundable and nonrefundable PTET states", () => {
    const math = makeLineMath("cents");
    fc.assert(
      fc.property(
        fc.constantFrom("CA" as const, "NY" as const, "NJ" as const, "HI" as const, "NC" as const),
        fc.integer({ min: 0, max: 20_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 15_000_000 }),
        fc.integer({ min: 0, max: 15_000_000 }),
        (code, baseTaxCents, withholdingCents, entityPtetPaidCents, ownerCreditCents) => {
          const prevBalance = withholdingCents - baseTaxCents;
          const baseState: StateReturnResult = {
            code,
            name: code,
            status: "calculated",
            formName: "TestForm",
            taxableIncomeCents: 10_000_000,
            totalTaxCents: baseTaxCents,
            withholdingCents,
            estimatedPaymentsCents: 0,
            refundCents: Math.max(0, prevBalance),
            amountOwedCents: Math.max(0, -prevBalance),
            lines: [
              { line: "1", label: "Tax", amountCents: baseTaxCents },
              { line: "99", label: prevBalance >= 0 ? "State-only refund" : "State-only amount owed", amountCents: Math.abs(prevBalance) },
            ],
            warnings: [],
          };
          const settled = applyPtetCreditSettlement(
            baseState,
            {
              taxYear: 2025,
              k1s: [
                {
                  entityName: "Prop LLC",
                  entityType: "P",
                  foreignPartnership: false,
                  basisComputationRequired: false,
                  someNotAtRisk: false,
                  passiveIncomeCents: 0,
                  passiveLossCents: 0,
                  nonpassiveIncomeCents: 0,
                  nonpassiveLossCents: 0,
                  section179Cents: 0,
                  qbiW2WagesCents: 0,
                  qbiUbiaCents: 0,
                  priorSuspendedLossCents: 0,
                  disposedInFull: false,
                  ptetElections: [{ state: code, entityPtetPaidCents, ownerCreditCents }],
                },
              ],
            },
            math,
          );
          const applied = settled.ptetCreditAppliedCents ?? 0;
          const refundable = settled.ptetCreditRefundableCents ?? 0;
          const carryforward = settled.ptetCreditCarryforwardCents ?? 0;
          const mode = PTET_RULES[code]?.creditRefundability;
          if (mode === "none") {
            expect(applied + refundable + carryforward).toBe(0);
          } else if (mode === "nonrefundable_no_carryforward") {
            expect(applied).toBe(Math.min(baseTaxCents, ownerCreditCents));
            expect(refundable).toBe(0);
            expect(carryforward).toBe(0);
          } else {
            expect(applied + refundable + carryforward).toBe(ownerCreditCents);
          }
          expect(settled.totalTaxCents + applied).toBe(baseTaxCents);
          const newBalance = settled.refundCents - settled.amountOwedCents;
          expect(newBalance - prevBalance).toBe(applied + refundable);
          if (mode === "refundable") {
            expect(carryforward).toBe(0);
          } else {
            expect(refundable).toBe(0);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});
