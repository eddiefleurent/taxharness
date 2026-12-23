import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateFilingInput } from "../../src/tax/states/filing-input.js";
import {
  applyPtetCreditSettlement,
  calculateStateReturn,
  computeStatePtetSummary,
  k1PtetPaidForStateCents,
  k1PtetScopeWarnings,
  ptetAddbackForStateCents,
  ptetExclusionForStateCents,
  resolveOutOfStatePtetForOstc,
} from "../../src/tax/states/index.js";
import { ptetOwnerCreditReceivedCents } from "../../src/tax/states/ptet-settlement.js";
import type { FilingStateCode, StateFederalContext, StateReturnResult } from "../../src/tax/states/types.js";

const math = makeLineMath("cents");

const NON_JOINT_STATUSES = [
  { filingStatus: "mfs" },
  { filingStatus: "single" },
  { filingStatus: "hoh" },
  { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
] as const;

const FIXED_FEDERAL: StateFederalContext = {
  agiCents: 15_000_000,
  taxableIncomeCents: 12_000_000,
  totalFederalTaxCents: 2_500_000,
  federalIncomeTaxCents: 2_500_000,
  federalIncomeTaxAfterCreditsCents: 2_500_000,
  federalNetInvestmentIncomeTaxCents: 0,
  deductionCents: 1_500_000,
  qbiDeductionCents: 0,
  wagesCents: 15_000_000,
  taxableInterestCents: 0,
  ordinaryDividendsCents: 0,
  usTreasuryInterestCents: 0,
  usTreasuryDividendCents: 0,
  netLongTermGainLossCents: 0,
  netShortTermGainLossCents: 0,
  combinedCapitalGainLossCents: 0,
  earnedIncomeCreditCents: 0,
  childAndDependentCareCreditCents: 0,
  childTaxCreditAndOdcCents: 0,
  additionalChildTaxCreditCents: 0,
};

function baseDraft(state: FilingStateCode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfs",
    roundingMode: "cents",
    state,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: 15_000_000,
        box2FedWithheldCents: 2_500_000,
        box17StateWithheldCents: 500_000,
      },
    ],
    ...overrides,
  };
}

function makeParsedK1(
  overrides: Partial<NonNullable<TaxReturnInputDraft["k1s"]>[number]> & { entityName: string },
): NonNullable<ReturnType<typeof TaxReturnInputSchema.parse>["k1s"]>[number] {
  const parsed = TaxReturnInputSchema.parse(baseDraft("CA", { k1s: [overrides] }));
  const first = parsed.k1s?.[0];
  if (!first) throw new Error("Expected parsed K-1");
  return first;
}

describe("stateFilingInput K-1 owner filtering", () => {
  it("strips spouse K-1s on all non-joint statuses while keeping primary and omitted-owner K-1s", () => {
    const k1s: NonNullable<TaxReturnInputDraft["k1s"]> = [
      { id: "k-primary", entityName: "Primary LP", entityType: "P", owner: "primary", nonpassiveIncomeCents: 2_000_000 },
      { id: "k-default", entityName: "Default Owner LP", entityType: "P", nonpassiveIncomeCents: 1_500_000 },
      {
        id: "k-spouse",
        entityName: "Spouse LP",
        entityType: "P",
        owner: "spouse",
        nonpassiveIncomeCents: 3_000_000,
        ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_000_000 }],
      },
    ];

    for (const status of NON_JOINT_STATUSES) {
      const normalized = stateFilingInput(TaxReturnInputSchema.parse(baseDraft("CA", { ...status, k1s })));
      expect(
        normalized.k1s?.map((k1) => k1.id),
        JSON.stringify(status),
      ).toEqual(["k-primary", "k-default"]);
    }

    const mfj = stateFilingInput(TaxReturnInputSchema.parse(baseDraft("CA", { filingStatus: "mfj", k1s })));
    expect(mfj.k1s?.map((k1) => k1.id)).toEqual(["k-primary", "k-default", "k-spouse"]);

    const noK1s = stateFilingInput(TaxReturnInputSchema.parse(baseDraft("CA", { filingStatus: "mfs" })));
    expect(noK1s.k1s).toBeUndefined();
  });
});

describe("Single-state MFS returns exclude spouse K-1 PTET across add-back and exclusion regimes", () => {
  it.each(["CA", "NY", "IL"] as const)(
    "records zero PTET add-back, credit, refund, and carryforward in add-back state %s for spouse K-1 on MFS",
    (state) => {
      const result = calculateReturn(
        baseDraft(state, {
          filingStatus: "mfs",
          k1s: [
            {
              entityName: "Spouse Ventures LLC",
              entityType: "P",
              owner: "spouse",
              nonpassiveIncomeCents: 5_000_000,
              ptetElections: [{ state, entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_000_000 }],
            },
          ],
        }),
      );
      expect(result.state.ptetAddbackCents ?? 0).toBe(0);
      expect(result.state.ptetExclusionCents ?? 0).toBe(0);
      expect(result.state.ptetCreditAppliedCents ?? 0).toBe(0);
      expect(result.state.ptetCreditRefundableCents ?? 0).toBe(0);
      expect(result.state.ptetCreditCarryforwardCents ?? 0).toBe(0);
      expect(result.state.lines.some((line) => line.line.startsWith("PTET-"))).toBe(false);
      expect(result.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(false);
    },
  );

  it.each(["GA", "NC", "WI"] as const)("records zero PTET exclusion and credits in exclusion state %s for spouse K-1 on MFS", (state) => {
    const result = calculateReturn(
      baseDraft(state, {
        filingStatus: "mfs",
        k1s: [
          {
            entityName: "Spouse Exclusion LLC",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state, entityPtetPaidCents: 1_000_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 5_000_000 }],
          },
        ],
      }),
    );
    expect(result.state.ptetAddbackCents ?? 0).toBe(0);
    expect(result.state.ptetExclusionCents ?? 0).toBe(0);
    expect(result.state.ptetCreditAppliedCents ?? 0).toBe(0);
    expect(result.state.ptetCreditRefundableCents ?? 0).toBe(0);
    expect(result.state.ptetCreditCarryforwardCents ?? 0).toBe(0);
    expect(result.state.lines.some((line) => line.line.startsWith("PTET-"))).toBe(false);
    expect(result.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(false);
  });

  it("preserves full spouse K-1 PTET add-back, exclusion, credit, and carryforward on MFJ returns", () => {
    const caMfj = calculateReturn(
      baseDraft("CA", {
        filingStatus: "mfj",
        k1s: [
          {
            entityName: "Spouse CA LLC",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 5_000_000 }],
          },
        ],
      }),
    );
    expect(caMfj.state.ptetAddbackCents).toBe(1_000_000);
    expect(caMfj.state.ptetCreditAppliedCents).toBeGreaterThan(0);
    expect(caMfj.state.ptetCreditCarryforwardCents).toBe(5_000_000 - (caMfj.state.ptetCreditAppliedCents ?? 0));

    const nyMfj = calculateReturn(
      baseDraft("NY", {
        filingStatus: "mfj",
        k1s: [
          {
            entityName: "Spouse NY LLC",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 5_000_000,
            ptetElections: [{ state: "NY", entityPtetPaidCents: 800_000, ownerCreditCents: 3_000_000 }],
          },
        ],
      }),
    );
    expect(nyMfj.state.ptetAddbackCents).toBe(800_000);
    expect(nyMfj.state.ptetCreditRefundableCents).toBe(3_000_000);

    const ncMfj = calculateReturn(
      baseDraft("NC", {
        filingStatus: "mfj",
        k1s: [
          {
            entityName: "Spouse NC LLC",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [{ state: "NC", entityPtetPaidCents: 200_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 4_000_000 }],
          },
        ],
      }),
    );
    expect(ncMfj.state.ptetExclusionCents).toBe(4_000_000);
  });
});

describe("Multi-state apportioned non-joint returns isolate primary and spouse K-1 PTET and OSTC", () => {
  it("applies OSTC PTET only for primary K-1 and ignores spouse K-1 PTET and warnings on MFS", () => {
    const mfsResult = calculateReturn(
      baseDraft("VA", {
        filingStatus: "mfs",
        k1s: [
          {
            entityName: "Primary NY LP",
            entityType: "P",
            owner: "primary",
            nonpassiveIncomeCents: 6_000_000,
            ptetElections: [{ state: "NY", entityPtetPaidCents: 300_000, ownerCreditCents: 300_000 }],
          },
          {
            entityName: "Spouse NJ LP",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 500_000, ownerCreditCents: 500_000 }],
          },
        ],
        partYearStates: [
          {
            state: "VA",
            residency: "full_year",
            otherStateCredits: [
              { otherState: "NY", doubleTaxedIncomeCents: 6_000_000, actualOtherStateTaxPaidCents: 0 },
              { otherState: "NJ", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 0 },
            ],
          },
          { state: "NY", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );

    const va = mfsResult.stateReturns?.find((r) => r.code === "VA");
    const ny = mfsResult.stateReturns?.find((r) => r.code === "NY");
    const nj = mfsResult.stateReturns?.find((r) => r.code === "NJ");
    expect(va?.otherStateTaxCredits.find((c) => c.otherState === "NY")?.entityLevelPtetPaidCents).toBe(300_000);
    expect(va?.otherStateTaxCredits.find((c) => c.otherState === "NJ")?.entityLevelPtetPaidCents ?? 0).toBe(0);
    expect(ny?.ptetAddbackCents).toBe(300_000);
    expect(nj?.ptetAddbackCents ?? 0).toBe(0);
    expect(nj?.ptetCreditAppliedCents ?? 0).toBe(0);
    expect(nj?.ptetCreditRefundableCents ?? 0).toBe(0);
  });

  it("does not emit STATE_OSTC_PTET_SIMILARITY_REVIEW or STATE_OSTC_PTET_DISALLOWED from spouse K-1 on MFS", () => {
    const nyWithSpouseNj = calculateReturn(
      baseDraft("NY", {
        filingStatus: "mfs",
        k1s: [
          {
            entityName: "Spouse NJ LP",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [{ state: "NJ", entityPtetPaidCents: 400_000, ownerCreditCents: 400_000 }],
          },
        ],
        partYearStates: [
          {
            state: "NY",
            residency: "full_year",
            otherStateCredits: [{ otherState: "NJ", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 0 }],
          },
          { state: "NJ", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const ny = nyWithSpouseNj.stateReturns?.find((r) => r.code === "NY");
    expect(ny?.otherStateTaxCreditCents).toBe(0);
    expect(ny?.warnings.some((w) => w.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW")).toBe(false);
    expect(nyWithSpouseNj.warnings.some((w) => w.code === "STATE_PTET_REVIEW")).toBe(false);

    const ncWithSpouseGa = calculateReturn(
      baseDraft("NC", {
        filingStatus: "mfs",
        k1s: [
          {
            entityName: "Spouse GA LP",
            entityType: "P",
            owner: "spouse",
            nonpassiveIncomeCents: 4_000_000,
            ptetElections: [{ state: "GA", entityPtetPaidCents: 350_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 4_000_000 }],
          },
        ],
        partYearStates: [
          {
            state: "NC",
            residency: "full_year",
            otherStateCredits: [{ otherState: "GA", doubleTaxedIncomeCents: 4_000_000, actualOtherStateTaxPaidCents: 0 }],
          },
          { state: "GA", residency: "nonresident", stateSourceIncomeCents: 4_000_000 },
        ],
      }),
    );
    const nc = ncWithSpouseGa.stateReturns?.find((r) => r.code === "NC");
    expect(nc?.otherStateTaxCreditCents).toBe(0);
    expect(nc?.warnings.some((w) => w.code === "STATE_OSTC_PTET_DISALLOWED")).toBe(false);
  });
});

describe("Direct PTET settlement and warning helpers respect filing status", () => {
  const spouseCaK1 = makeParsedK1({
    entityName: "Spouse CA LLC",
    owner: "spouse",
    ptetElections: [{ state: "CA", entityPtetPaidCents: 1_000_000, ownerCreditCents: 1_200_000 }],
  });
  const spouseNcK1 = makeParsedK1({
    entityName: "Spouse NC LLC",
    owner: "spouse",
    ptetElections: [{ state: "NC", entityPtetPaidCents: 400_000, ownerCreditCents: 0, excludedPassThroughIncomeCents: 3_000_000 }],
  });
  const defaultOwnerCaK1 = makeParsedK1({
    entityName: "Omitted Owner CA LLC",
    ptetElections: [{ state: "CA", entityPtetPaidCents: 250_000, ownerCreditCents: 250_000 }],
  });

  const syntheticCaState: StateReturnResult = {
    code: "CA",
    name: "California",
    status: "calculated",
    formName: "Form 540",
    taxableIncomeCents: 10_000_000,
    totalTaxCents: 800_000,
    withholdingCents: 500_000,
    estimatedPaymentsCents: 0,
    refundCents: 0,
    amountOwedCents: 300_000,
    lines: [
      { line: "1", label: "Tax", amountCents: 800_000 },
      { line: "99", label: "State-only amount owed", amountCents: 300_000 },
    ],
    warnings: [],
  };

  it("ignores spouse K-1s across all exported PTET helpers on non-joint filing statuses and keeps omitted-owner K-1s", () => {
    for (const status of NON_JOINT_STATUSES) {
      const caInput = { taxYear: 2025 as const, ...status, k1s: [spouseCaK1] };
      const ncInput = { taxYear: 2025 as const, ...status, k1s: [spouseNcK1] };

      const summary = computeStatePtetSummary(caInput, "CA", math);
      expect(summary.hasElections).toBe(false);
      expect(summary.entityPtetPaidCents).toBe(0);
      expect(summary.ownerCreditCents).toBe(0);
      expect(summary.addbackCents).toBe(0);

      expect(ptetAddbackForStateCents(caInput, "CA", math)).toBe(0);
      expect(ptetExclusionForStateCents(ncInput, "NC", math)).toBe(0);
      expect(k1PtetPaidForStateCents(caInput, "CA", math)).toBe(0);
      expect(ptetOwnerCreditReceivedCents(caInput, "CA", 800_000, math)).toBe(0);

      const ostcWarnings = new Map<FilingStateCode, ReturnType<typeof k1PtetScopeWarnings>>();
      const ostc = resolveOutOfStatePtetForOstc("NY", "CA", caInput, undefined, math, ostcWarnings);
      expect(ostc.reportedPtetPaidCents).toBe(0);
      expect(ostc.eligiblePtetPaidCents).toBe(0);
      expect(ostc.warning).toBeUndefined();
      expect(ostcWarnings.size).toBe(0);

      expect(applyPtetCreditSettlement(syntheticCaState, caInput, math)).toEqual(syntheticCaState);

      const mixedInput = { taxYear: 2025 as const, ...status, k1s: [spouseCaK1, defaultOwnerCaK1] };
      expect(ptetAddbackForStateCents(mixedInput, "CA", math)).toBe(250_000);
      expect(k1PtetPaidForStateCents(mixedInput, "CA", math)).toBe(250_000);
    }

    const mfjCaInput = { taxYear: 2025 as const, filingStatus: "mfj" as const, k1s: [spouseCaK1] };
    expect(ptetAddbackForStateCents(mfjCaInput, "CA", math)).toBe(1_000_000);
    expect(k1PtetPaidForStateCents(mfjCaInput, "CA", math)).toBe(1_000_000);
    expect(ptetOwnerCreditReceivedCents(mfjCaInput, "CA", 800_000, math)).toBe(800_000);
    expect(applyPtetCreditSettlement(syntheticCaState, mfjCaInput, math).ptetCreditAppliedCents).toBe(800_000);
  });

  it("handles k1PtetScopeWarnings so spouse K-1s neither trigger nor suppress primary warnings on non-joint returns", () => {
    const primaryNoPtet = makeParsedK1({ entityName: "Primary No PTET", owner: "primary", nonpassiveIncomeCents: 1_000_000 });
    const spouseNoPtet = makeParsedK1({ entityName: "Spouse No PTET", owner: "spouse", nonpassiveIncomeCents: 1_000_000 });

    for (const status of NON_JOINT_STATUSES) {
      expect(k1PtetScopeWarnings({ taxYear: 2025, state: "CA", partYearStates: undefined, ...status, k1s: [spouseNoPtet] })).toEqual([]);
      const withPrimaryAndSpouseElection = k1PtetScopeWarnings({
        taxYear: 2025,
        state: "CA",
        partYearStates: undefined,
        ...status,
        k1s: [primaryNoPtet, spouseCaK1],
      });
      expect(withPrimaryAndSpouseElection.map((w) => w.code)).toEqual(["STATE_PTET_REVIEW"]);
    }

    expect(
      k1PtetScopeWarnings({ taxYear: 2025, state: "CA", partYearStates: undefined, filingStatus: "mfj", k1s: [spouseNoPtet] }).map(
        (w) => w.code,
      ),
    ).toEqual(["STATE_PTET_REVIEW"]);
    expect(
      k1PtetScopeWarnings({ taxYear: 2025, state: "CA", partYearStates: undefined, filingStatus: "mfj", k1s: [primaryNoPtet, spouseCaK1] }),
    ).toEqual([]);
  });
});

describe("Property tests: spouse K-1 invariance on non-joint state returns", () => {
  it("keeps calculateStateReturn invariant to arbitrary spouse K-1 PTET elections on all non-joint statuses", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...NON_JOINT_STATUSES),
        fc.constantFrom("CA" as const, "NY" as const, "IL" as const, "GA" as const, "NC" as const, "HI" as const),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.integer({ min: 0, max: 10_000_000 }),
        (status, state, paidCents, creditCents, excludedCents) => {
          const base = TaxReturnInputSchema.parse(baseDraft(state, { ...status }));
          const augmented = TaxReturnInputSchema.parse(
            baseDraft(state, {
              ...status,
              k1s: [
                {
                  entityName: "Spouse Arbitrary LP",
                  entityType: "P",
                  owner: "spouse",
                  nonpassiveIncomeCents: 5_000_000,
                  ptetElections: [
                    { state, entityPtetPaidCents: paidCents, ownerCreditCents: creditCents, excludedPassThroughIncomeCents: excludedCents },
                  ],
                },
              ],
            }),
          );
          expect(calculateStateReturn(augmented, FIXED_FEDERAL, math)).toEqual(calculateStateReturn(base, FIXED_FEDERAL, math));
        },
      ),
      { numRuns: 40 },
    );
  });
});
