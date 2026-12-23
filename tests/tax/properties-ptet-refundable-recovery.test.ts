import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyPtetCreditSettlement, PTET_RULES } from "../../src/tax/states/index.js";
import type { FilingStateCode, StateReturnResult } from "../../src/tax/states/types.js";

const NONREFUNDABLE_PTET_STATES = ["HI", "CA", "AZ", "MO", "UT", "WV"] as const;

function makeSyntheticState(params: {
  code: FilingStateCode;
  preRefundableTaxCents: number;
  refundableTotalCents: number;
  withholdingCents?: number;
  estimatedPaymentsCents?: number;
  owedLine?: string;
  refundLine?: string;
  formName?: string;
}): { state: StateReturnResult; absorbedRefundableCents: number; excessRefundableCents: number } {
  const {
    code,
    preRefundableTaxCents,
    refundableTotalCents,
    withholdingCents = 0,
    estimatedPaymentsCents = 0,
    owedLine = "Balance due",
    refundLine = "Refund",
    formName = "TestForm",
  } = params;
  const absorbedRefundableCents = Math.min(preRefundableTaxCents, refundableTotalCents);
  const postRefundableTaxCents = Math.max(0, preRefundableTaxCents - refundableTotalCents);
  const excessRefundableCents = Math.max(0, refundableTotalCents - preRefundableTaxCents);
  const balanceCents = withholdingCents + estimatedPaymentsCents + excessRefundableCents - postRefundableTaxCents;
  const isRefund = balanceCents >= 0;
  return {
    absorbedRefundableCents,
    excessRefundableCents,
    state: {
      code,
      name: code,
      status: "calculated",
      formName,
      taxableIncomeCents: preRefundableTaxCents * 20,
      totalTaxCents: postRefundableTaxCents,
      withholdingCents,
      estimatedPaymentsCents,
      ...(excessRefundableCents > 0 ? { refundableCreditsCents: excessRefundableCents } : {}),
      refundCents: Math.max(0, balanceCents),
      amountOwedCents: Math.max(0, -balanceCents),
      lines: [
        { line: "Tax", label: `${code} income tax`, amountCents: postRefundableTaxCents },
        {
          line: isRefund ? refundLine : owedLine,
          label: `${code} ${isRefund ? "refund" : "amount owed"}`,
          amountCents: Math.abs(balanceCents),
        },
      ],
      warnings: [],
    },
  };
}

function makePtetInput(state: FilingStateCode, ownerCreditCents: number, entityPtetPaidCents = ownerCreditCents) {
  return {
    taxYear: 2025 as const,
    k1s: [
      {
        entityName: `${state} Pass-Through LLC`,
        entityType: "P" as const,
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
        ptetElections: [{ state, entityPtetPaidCents, ownerCreditCents }],
      },
    ],
  };
}

function assertBalanceReconciles(state: StateReturnResult): void {
  expect(state.totalTaxCents).toBeGreaterThanOrEqual(0);
  expect(state.refundCents).toBeGreaterThanOrEqual(0);
  expect(state.amountOwedCents).toBeGreaterThanOrEqual(0);
  expect(state.refundCents === 0 || state.amountOwedCents === 0).toBe(true);
  const netBalance = state.refundCents - state.amountOwedCents;
  const expectedNet =
    state.withholdingCents +
    (state.localWithholdingCents ?? 0) +
    state.estimatedPaymentsCents +
    (state.refundableCreditsCents ?? 0) +
    (state.paymentsAdjustmentCents ?? 0) -
    state.totalTaxCents;
  expect(netBalance).toBe(expectedNet);
}

describe("PTET freed refundable credit benchmarks (HI and CA)", () => {
  it("applies full $1,100 HI PTET credit and recovers $950 freed refundable credits on the Hawaii benchmark", () => {
    const math = makeLineMath("cents");
    const { state, absorbedRefundableCents } = makeSyntheticState({
      code: "HI",
      preRefundableTaxCents: 120_000,
      refundableTotalCents: 105_000,
    });
    expect(state.totalTaxCents).toBe(15_000);
    expect(absorbedRefundableCents).toBe(105_000);

    const settled = applyPtetCreditSettlement(state, makePtetInput("HI", 110_000), math, {
      eligibleTaxCents: 120_000,
      absorbedRefundableCreditsCents: absorbedRefundableCents,
    });

    expect(settled.ptetCreditAppliedCents).toBe(110_000);
    expect(settled.ptetCreditCarryforwardCents).toBeUndefined();
    expect(settled.ptetCreditRefundableCents).toBeUndefined();
    expect(settled.totalTaxCents).toBe(0);
    expect(settled.refundableCreditsCents).toBe(95_000);
    expect(settled.refundCents).toBe(95_000);
    expect(settled.amountOwedCents).toBe(0);
    const balanceLine = settled.lines.at(-1);
    expect(balanceLine?.line).toBe("Refund");
    expect(balanceLine?.label).toBe("HI refund");
    expect(balanceLine?.amountCents).toBe(95_000);
    assertBalanceReconciles(settled);
  });

  it("applies $450 CA PTET credit, records $50 carryforward, and increases refund by $450 on the California benchmark", () => {
    const math = makeLineMath("cents");
    const { state, absorbedRefundableCents, excessRefundableCents } = makeSyntheticState({
      code: "CA",
      preRefundableTaxCents: 45_000,
      refundableTotalCents: 180_000,
      owedLine: "114",
      refundLine: "115",
      formName: "Form 540",
    });
    expect(state.totalTaxCents).toBe(0);
    expect(absorbedRefundableCents).toBe(45_000);
    expect(excessRefundableCents).toBe(135_000);
    expect(state.refundCents).toBe(135_000);

    const settled = applyPtetCreditSettlement(state, makePtetInput("CA", 50_000), math, {
      eligibleTaxCents: 45_000,
      absorbedRefundableCreditsCents: absorbedRefundableCents,
    });

    expect(settled.ptetCreditAppliedCents).toBe(45_000);
    expect(settled.ptetCreditCarryforwardCents).toBe(5_000);
    expect(settled.ptetCreditRefundableCents).toBeUndefined();
    expect(settled.totalTaxCents).toBe(0);
    expect(settled.refundableCreditsCents).toBe(180_000);
    expect(settled.refundCents).toBe(180_000);
    expect(settled.amountOwedCents).toBe(0);
    const balanceLine = settled.lines.at(-1);
    expect(balanceLine?.line).toBe("115");
    expect(balanceLine?.amountCents).toBe(180_000);
    assertBalanceReconciles(settled);
  });

  it("recovers freed refundable credits end-to-end on Hawaii Form N-11 and Form N-15", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "HI",
      w2s: [{ id: "w1", owner: "primary", employer: "Aloha Co", state: "HI", box1WagesCents: 2_200_000, box2FedWithheldCents: 0 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn" }] },
      k1s: [{ entityName: "Maui LLC", entityType: "P", nonpassiveIncomeCents: 200_000 }],
      ptetNotElectedConfirmed: true,
    };
    const withoutPtet = calculateReturn(baseDraft);
    expect(withoutPtet.state.refundableCreditsCents ?? 0).toBeGreaterThan(0);

    const withPtet = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: false,
      k1s: [
        {
          entityName: "Maui LLC",
          entityType: "P",
          nonpassiveIncomeCents: 200_000,
          ptetElections: [{ state: "HI", entityPtetPaidCents: 0, ownerCreditCents: 200_000, federalDeductionAddbackCents: 0 }],
        },
      ],
    });
    expect(withPtet.state.ptetCreditAppliedCents).toBeGreaterThan(0);
    expect(withPtet.state.totalTaxCents).toBe(0);
    const netBefore = withoutPtet.state.refundCents - withoutPtet.state.amountOwedCents;
    const netAfter = withPtet.state.refundCents - withPtet.state.amountOwedCents;
    expect(netAfter - netBefore).toBe(withPtet.state.ptetCreditAppliedCents);
    assertBalanceReconciles(withPtet.state);

    const partYearWithoutPtet = calculateReturn({
      ...baseDraft,
      partYearStates: [
        { state: "HI", residency: "part_year", stateSourceIncomeCents: 1_800_000, residentDays: 300 },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 600_000 },
      ],
    });
    const partYearWithPtet = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: false,
      k1s: [
        {
          entityName: "Maui LLC",
          entityType: "P",
          nonpassiveIncomeCents: 200_000,
          ptetElections: [{ state: "HI", entityPtetPaidCents: 0, ownerCreditCents: 200_000, federalDeductionAddbackCents: 0 }],
        },
      ],
      partYearStates: [
        { state: "HI", residency: "part_year", stateSourceIncomeCents: 1_800_000, residentDays: 300 },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 600_000 },
      ],
    });
    const hiPyBefore = partYearWithoutPtet.stateReturns?.find((row) => row.code === "HI");
    const hiPyAfter = partYearWithPtet.stateReturns?.find((row) => row.code === "HI");
    expect(hiPyBefore?.code).toBe("HI");
    expect(hiPyAfter?.code).toBe("HI");
    expect(hiPyAfter?.ptetCreditAppliedCents ?? 0).toBeGreaterThan(0);
    expect(hiPyAfter?.totalTaxCents).toBe(0);
    expect((hiPyAfter?.refundCents ?? 0) - (hiPyBefore?.refundCents ?? 0)).toBe(hiPyAfter?.ptetCreditAppliedCents ?? 0);
    if (hiPyAfter) assertBalanceReconciles(hiPyAfter);
  });

  it("recovers freed CalEITC and YCTC end-to-end on California Form 540 and Form 540NR", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "CA",
      w2s: [{ id: "w1", owner: "primary", employer: "Bay Co", state: "CA", box1WagesCents: 2_500_000, box2FedWithheldCents: 0 }],
      caScheduleCaAdditionsCents: 1_800_000,
      federalDependentCredits: { dependents: [{ age: 3, qualifyingChildUnder17: true, tin: "work_ssn" }] },
      k1s: [{ entityName: "Pacific LLC", entityType: "P", nonpassiveIncomeCents: 300_000 }],
      ptetNotElectedConfirmed: true,
    };
    const withoutPtet = calculateReturn(baseDraft);
    const withPtet = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: false,
      k1s: [
        {
          entityName: "Pacific LLC",
          entityType: "P",
          nonpassiveIncomeCents: 300_000,
          ptetElections: [{ state: "CA", entityPtetPaidCents: 0, ownerCreditCents: 100_000, federalDeductionAddbackCents: 0 }],
        },
      ],
    });
    const applied = withPtet.state.ptetCreditAppliedCents ?? 0;
    const carryforward = withPtet.state.ptetCreditCarryforwardCents ?? 0;
    expect(withoutPtet.state.totalTaxCents).toBe(0);
    expect(withoutPtet.state.refundCents).toBeGreaterThan(0);
    expect(applied).toBeGreaterThan(0);
    expect(applied + carryforward).toBe(100_000);
    expect(withPtet.state.totalTaxCents).toBe(0);
    expect(withPtet.state.refundCents - withoutPtet.state.refundCents).toBe(applied);
    assertBalanceReconciles(withPtet.state);

    const nrBefore = calculateReturn({
      ...baseDraft,
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: 2_000_000 },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 700_000 },
      ],
    });
    const nrAfter = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: false,
      k1s: [
        {
          entityName: "Pacific LLC",
          entityType: "P",
          nonpassiveIncomeCents: 300_000,
          ptetElections: [{ state: "CA", entityPtetPaidCents: 0, ownerCreditCents: 100_000, federalDeductionAddbackCents: 0 }],
        },
      ],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: 2_000_000 },
        { state: "TX", residency: "part_year", stateSourceIncomeCents: 700_000 },
      ],
    });
    const caNrBefore = nrBefore.stateReturns?.find((row) => row.code === "CA");
    const caNrAfter = nrAfter.stateReturns?.find((row) => row.code === "CA");
    expect(caNrAfter?.formName).toBe("Form 540NR");
    expect(caNrAfter?.ptetCreditAppliedCents ?? 0).toBeGreaterThan(0);
    expect((caNrAfter?.ptetCreditAppliedCents ?? 0) + (caNrAfter?.ptetCreditCarryforwardCents ?? 0)).toBe(100_000);
    const nrNetBefore = (caNrBefore?.refundCents ?? 0) - (caNrBefore?.amountOwedCents ?? 0);
    const nrNetAfter = (caNrAfter?.refundCents ?? 0) - (caNrAfter?.amountOwedCents ?? 0);
    expect(nrNetAfter - nrNetBefore).toBe(caNrAfter?.ptetCreditAppliedCents ?? 0);
    if (caNrAfter) assertBalanceReconciles(caNrAfter);
  });

  it("recovers freed Arizona increased excise tax credit on Form 140 when AZ PTET credit is applied", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      spouseItemizes: true,
      roundingMode: "cents",
      state: "AZ",
      w2s: [{ id: "w1", owner: "primary", employer: "Sonora Co", state: "AZ", box1WagesCents: 800_000, box2FedWithheldCents: 0 }],
      k1s: [{ entityName: "Cactus LLC", entityType: "P", nonpassiveIncomeCents: 200_000 }],
      ptetNotElectedConfirmed: true,
    };
    const withoutPtet = calculateReturn(baseDraft);
    const withPtet = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: false,
      k1s: [
        {
          entityName: "Cactus LLC",
          entityType: "P",
          nonpassiveIncomeCents: 200_000,
          ptetElections: [{ state: "AZ", entityPtetPaidCents: 0, ownerCreditCents: 30_000, federalDeductionAddbackCents: 0 }],
        },
      ],
    });
    expect(withoutPtet.state.totalTaxCents).toBe(22_500);
    expect(withPtet.state.ptetCreditAppliedCents).toBe(25_000);
    expect(withPtet.state.ptetCreditCarryforwardCents).toBe(5_000);
    expect(withPtet.state.totalTaxCents).toBe(0);
    expect(withPtet.state.refundableCreditsCents).toBe(2_500);
    expect(withPtet.state.refundCents).toBe(2_500);
    assertBalanceReconciles(withPtet.state);
  });
});

describe("Multistate OSTC-before-PTET ordering and zero-refundable-credit guardrails", () => {
  it("deducts OSTC from pre-refundable PTET eligible tax first without double counting freed refundable credits", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "HI",
      w2s: [{ id: "w1", owner: "primary", employer: "Aloha Co", state: "HI", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: { dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn" }] },
      k1s: [
        {
          entityName: "Pacific Partners",
          entityType: "P",
          nonpassiveIncomeCents: 500_000,
          ptetElections: [{ state: "HI", entityPtetPaidCents: 0, ownerCreditCents: 300_000, federalDeductionAddbackCents: 0 }],
        },
      ],
      partYearStates: [
        {
          state: "HI",
          residency: "full_year",
          otherStateCredits: [{ otherState: "CA", doubleTaxedIncomeCents: 500_000, actualOtherStateTaxPaidCents: 30_000 }],
        },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 500_000 },
      ],
    };
    const withoutPtet = calculateReturn({
      ...baseDraft,
      ptetNotElectedConfirmed: true,
      k1s: [{ entityName: "Pacific Partners", entityType: "P", nonpassiveIncomeCents: 500_000 }],
    });
    const withPtet = calculateReturn(baseDraft);
    const hiBefore = withoutPtet.stateReturns?.find((row) => row.code === "HI");
    const hiAfter = withPtet.stateReturns?.find((row) => row.code === "HI");
    expect(hiBefore?.code).toBe("HI");
    expect(hiAfter?.code).toBe("HI");
    const ostcCents = hiAfter?.otherStateTaxCreditCents ?? 0;
    const ostcEligibleCents = hiAfter?.ostcEligibleTaxCents ?? 0;
    expect(ostcCents).toBeGreaterThan(0);
    expect(ostcEligibleCents).toBeGreaterThan(ostcCents);
    expect(hiAfter?.ptetCreditAppliedCents).toBe(Math.min(300_000, ostcEligibleCents - ostcCents));
    expect(hiAfter?.totalTaxCents).toBe(0);
    const hiNetBefore = (hiBefore?.refundCents ?? 0) - (hiBefore?.amountOwedCents ?? 0);
    const hiNetAfter = (hiAfter?.refundCents ?? 0) - (hiAfter?.amountOwedCents ?? 0);
    expect(hiNetAfter - hiNetBefore).toBe(hiAfter?.ptetCreditAppliedCents ?? 0);
    if (hiAfter) assertBalanceReconciles(hiAfter);
  });

  it("never generates refundable cash from nonrefundable PTET credits when refundable credits are zero", () => {
    for (const code of NONREFUNDABLE_PTET_STATES) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: code,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", state: code, box1WagesCents: 8_000_000, box2FedWithheldCents: 0 }],
        k1s: [
          {
            entityName: `${code} LLC`,
            entityType: "P",
            nonpassiveIncomeCents: 2_000_000,
            ptetElections: [{ state: code, entityPtetPaidCents: 100_000, ownerCreditCents: 5_000_000 }],
          },
        ],
      });
      expect(result.state.totalTaxCents, `${code} total tax`).toBe(0);
      expect(result.state.refundableCreditsCents, `${code} refundable credits`).toBeUndefined();
      expect(result.state.refundCents, `${code} refund`).toBe(0);
      expect(result.state.amountOwedCents, `${code} amount owed`).toBe(0);
      assertBalanceReconciles(result.state);
    }
  });

  it("keeps refundable PTET states and exclusion-only PTET states unchanged", () => {
    const math = makeLineMath("cents");
    for (const code of ["CO", "NJ", "NY"] as const) {
      const { state, absorbedRefundableCents } = makeSyntheticState({
        code,
        preRefundableTaxCents: 120_000,
        refundableTotalCents: 105_000,
      });
      const settled = applyPtetCreditSettlement(state, makePtetInput(code, 110_000), math, {
        eligibleTaxCents: code === "NY" ? 0 : 120_000,
        absorbedRefundableCreditsCents: absorbedRefundableCents,
      });
      const expectedApplied = code === "NY" ? 0 : 15_000;
      const expectedExcess = 110_000 - expectedApplied;
      expect(settled.ptetCreditAppliedCents ?? 0).toBe(expectedApplied);
      expect(settled.ptetCreditRefundableCents).toBe(expectedExcess);
      expect(settled.ptetCreditCarryforwardCents).toBeUndefined();
      assertBalanceReconciles(settled);
    }
    for (const code of ["NC", "GA"] as const) {
      const { state, absorbedRefundableCents } = makeSyntheticState({
        code,
        preRefundableTaxCents: 120_000,
        refundableTotalCents: 105_000,
      });
      const settled = applyPtetCreditSettlement(state, makePtetInput(code, 110_000), math, {
        eligibleTaxCents: 120_000,
        absorbedRefundableCreditsCents: absorbedRefundableCents,
      });
      expect(settled.ptetCreditAppliedCents).toBeUndefined();
      expect(settled.ptetCreditRefundableCents).toBeUndefined();
      expect(settled.totalTaxCents).toBe(15_000);
      expect(settled.amountOwedCents).toBe(15_000);
      assertBalanceReconciles(settled);
    }
  });
});

describe("Property tests: independent oracle for freed refundable credit recovery across all 6 nonrefundable PTET states", () => {
  it("satisfies exact tax, freed refundable credit, carryforward, and balance reconciliation invariants", () => {
    const math = makeLineMath("cents");
    fc.assert(
      fc.property(
        fc.constantFrom(...NONREFUNDABLE_PTET_STATES),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.integer({ min: 0, max: 2_500_000 }),
        fc.integer({ min: 0, max: 2_500_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        (code, baseEligibleTaxCents, nonEligibleTaxCents, refundableTotalCents, ownerCreditCents, withholdingCents) => {
          const preRefundableTaxCents = baseEligibleTaxCents + nonEligibleTaxCents;
          const { state, absorbedRefundableCents, excessRefundableCents } = makeSyntheticState({
            code,
            preRefundableTaxCents,
            refundableTotalCents,
            withholdingCents,
          });
          const settled = applyPtetCreditSettlement(state, makePtetInput(code, ownerCreditCents), math, {
            eligibleTaxCents: baseEligibleTaxCents,
            absorbedRefundableCreditsCents: absorbedRefundableCents,
          });

          const expectedApplied = Math.min(baseEligibleTaxCents, ownerCreditCents);
          const expectedFreed = Math.max(0, expectedApplied - state.totalTaxCents);
          const expectedNewTax = Math.max(0, state.totalTaxCents - expectedApplied);
          const expectedRefundable = excessRefundableCents + expectedFreed;
          const mode = PTET_RULES[code]?.creditRefundability;
          const expectedCarryforward = mode === "nonrefundable_carryforward" ? ownerCreditCents - expectedApplied : 0;

          expect(expectedFreed).toBeLessThanOrEqual(absorbedRefundableCents);
          expect(settled.ptetCreditAppliedCents ?? 0).toBe(expectedApplied);
          expect(settled.ptetCreditRefundableCents ?? 0).toBe(0);
          expect(settled.ptetCreditCarryforwardCents ?? 0).toBe(expectedCarryforward);
          expect(settled.totalTaxCents).toBe(expectedNewTax);
          expect(settled.refundableCreditsCents ?? 0).toBe(expectedRefundable);
          assertBalanceReconciles(settled);
        },
      ),
      { numRuns: 150 },
    );
  });

  it("never frees refundable credits beyond the absorbedRefundableCreditsCents bound even if eligibleTaxCents is inflated", () => {
    const math = makeLineMath("cents");
    fc.assert(
      fc.property(
        fc.constantFrom(...NONREFUNDABLE_PTET_STATES),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        fc.integer({ min: 0, max: 2_000_000 }),
        (code, postTaxCents, absorbedBoundCents, inflatedEligibleTaxCents, ownerCreditCents) => {
          const baseState: StateReturnResult = {
            code,
            name: code,
            status: "calculated",
            formName: "TestForm",
            taxableIncomeCents: 10_000_000,
            totalTaxCents: postTaxCents,
            withholdingCents: 0,
            estimatedPaymentsCents: 0,
            refundCents: 0,
            amountOwedCents: postTaxCents,
            lines: [{ line: "Balance due", label: `${code} amount owed`, amountCents: postTaxCents }],
            warnings: [],
          };
          const settled = applyPtetCreditSettlement(baseState, makePtetInput(code, ownerCreditCents), math, {
            eligibleTaxCents: inflatedEligibleTaxCents,
            absorbedRefundableCreditsCents: absorbedBoundCents,
          });
          const freed = settled.refundableCreditsCents ?? 0;
          expect(freed).toBeLessThanOrEqual(absorbedBoundCents);
          if (absorbedBoundCents === 0) {
            expect(freed).toBe(0);
            expect(settled.refundCents).toBe(0);
          }
          assertBalanceReconciles(settled);
        },
      ),
      { numRuns: 100 },
    );
  });
});
