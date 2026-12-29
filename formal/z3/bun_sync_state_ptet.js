import { makeLineMath } from "../../src/tax/core/line-math.ts";
import {
  computeOutOfStatePtetAddback,
  reconcilePtetAddbackSettlement,
  withConfirmedOstcStates,
} from "../../src/tax/states/ptet-out-of-state.ts";
import { applyPtetCreditSettlement, computeStatePtetSummary, resolveOutOfStatePtetForOstc } from "../../src/tax/states/ptet-settlement.ts";

const { settlementRows = [], ostcRows = [], outOfStateRows = [], reconcileRows = [] } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of settlementRows) {
  const math = makeLineMath(vector.mode);
  const balance = vector.prevRefundCents - vector.prevOwedCents;
  const baseState = {
    code: vector.state,
    name: vector.state,
    status: "calculated",
    residency: "full_year",
    taxableIncomeCents: vector.preTaxCents * 10,
    totalTaxCents: vector.preTaxCents,
    withheldCents: vector.preTaxCents + balance,
    estimatedPaymentsCents: 0,
    refundCents: vector.prevRefundCents,
    amountOwedCents: vector.prevOwedCents,
    ...(vector.prevRefundableCreditsCents > 0 ? { refundableCreditsCents: vector.prevRefundableCreditsCents } : {}),
    lines: [
      {
        line: "99",
        label: balance >= 0 ? `${vector.state} refund` : `${vector.state} amount owed`,
        amountCents: Math.abs(balance),
      },
    ],
    warnings: [],
  };
  const input = {
    taxYear: vector.taxYear,
    k1s: vector.hasElections
      ? [
          {
            id: "k1-z3",
            entityName: "Z3 LP",
            entityType: "P",
            owner: "primary",
            ordinaryIncomeCents: 0,
            netRentalIncomeCents: 0,
            guaranteedPaymentsCents: 0,
            interestCents: 0,
            ordinaryDividendsCents: 0,
            qualifiedDividendsCents: 0,
            shortTermCapGainCents: 0,
            longTermCapGainCents: 0,
            section179DeductionCents: 0,
            selfEmploymentEarningsCents: 0,
            qbiIncomeCents: 0,
            qbiW2WagesCents: 0,
            qbiUbiaCents: 0,
            isSstb: false,
            ptetElections: [
              {
                state: vector.state,
                entityPtetPaidCents: vector.addbackRawCents,
                ownerCreditCents: vector.ownerCreditCents,
                federalDeductionAddbackCents: vector.addbackRawCents,
              },
            ],
          },
        ]
      : [],
  };
  const summary = computeStatePtetSummary(input, vector.state, math);
  const settled = applyPtetCreditSettlement(baseState, input, math);
  const actual = {
    addbackCents: summary.addbackCents,
    appliedToTaxCents: settled.ptetCreditAppliedCents ?? 0,
    excessRefundableCents: settled.ptetCreditRefundableCents ?? 0,
    carryforwardCents: settled.ptetCreditCarryforwardCents ?? 0,
    totalBenefitCents: (settled.ptetCreditAppliedCents ?? 0) + (settled.ptetCreditRefundableCents ?? 0),
    newTotalTaxCents: settled.totalTaxCents,
    newRefundableCreditsCents: settled.refundableCreditsCents ?? 0,
    newRefundCents: settled.refundCents,
    newAmountOwedCents: settled.amountOwedCents,
    inactiveWarning: settled.warnings.some((w) => w.code === "STATE_PTET_INACTIVE_YEAR") ? 1 : 0,
    carryforwardWarning: settled.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD") ? 1 : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State PTET settlement ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

for (const { vector, expected } of ostcRows) {
  const math = makeLineMath(vector.mode);
  const res = resolveOutOfStatePtetForOstc(vector.claimingState, vector.otherState, { k1s: [] }, vector.reportedCents, math);
  const actual = {
    reportedPtetPaidCents: res.reportedPtetPaidCents,
    eligiblePtetPaidCents: res.eligiblePtetPaidCents,
    warnDisallowed: res.warning?.code === "STATE_OSTC_PTET_DISALLOWED" ? 1 : 0,
    warnSimilar: res.warning?.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW" ? 1 : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State PTET OSTC ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

function makeK1(id, owner, elections) {
  return {
    id,
    entityName: `Z3 ${id}`,
    entityType: "P",
    owner,
    ordinaryIncomeCents: 0,
    netRentalIncomeCents: 0,
    guaranteedPaymentsCents: 0,
    interestCents: 0,
    ordinaryDividendsCents: 0,
    qualifiedDividendsCents: 0,
    shortTermCapGainCents: 0,
    longTermCapGainCents: 0,
    section179DeductionCents: 0,
    selfEmploymentEarningsCents: 0,
    qbiIncomeCents: 0,
    qbiW2WagesCents: 0,
    qbiUbiaCents: 0,
    isSstb: false,
    ptetElections: elections,
  };
}

for (const { vector, expected } of outOfStateRows) {
  const math = makeLineMath(vector.mode);
  const primaryElections = [];
  if (vector.k1InStateCents > 0) {
    primaryElections.push({
      state: vector.inStateElectionState ?? vector.state,
      entityPtetPaidCents: vector.k1InStateCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1InStateCents,
    });
  }
  if (vector.k1APrimaryCents > 0 || vector.k1APrimaryPresent) {
    primaryElections.push({
      state: vector.sourceAElectionState ?? vector.sourceA,
      entityPtetPaidCents: vector.k1APrimaryCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1APrimaryCents,
    });
  }
  if (vector.k1BPrimaryCents > 0 || vector.k1BPrimaryPresent) {
    primaryElections.push({
      state: vector.sourceB,
      entityPtetPaidCents: vector.k1BPrimaryCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1BPrimaryCents,
    });
  }
  const k1s = [];
  if (primaryElections.length > 0) k1s.push(makeK1("k1-p", "primary", primaryElections));
  if (vector.k1ASpouseCents > 0 || vector.k1ASpousePresent) {
    k1s.push(
      makeK1("k1-s", "spouse", [
        {
          state: vector.sourceAElectionState ?? vector.sourceA,
          entityPtetPaidCents: vector.k1ASpouseCents,
          ownerCreditCents: 0,
          federalDeductionAddbackCents: vector.k1ASpouseCents,
        },
      ]),
    );
  }
  const otherStateCredits = [];
  if (vector.ostcACents > 0) {
    otherStateCredits.push({ otherState: vector.sourceA, incomeTaxedCents: 1_000_000, taxPaidCents: 0, entityLevelPtetPaidCents: vector.ostcACents });
  }
  if (vector.ostcBCents > 0) {
    otherStateCredits.push({ otherState: vector.sourceB, incomeTaxedCents: 1_000_000, taxPaidCents: 0, entityLevelPtetPaidCents: vector.ostcBCents });
  }
  const baseInput = {
    taxYear: 2025,
    filingStatus: vector.filingStatus,
    state: vector.state,
    partYearStates: [{ state: vector.state, residency: vector.residency, otherStateCredits }],
    k1s,
  };
  const confirmed = new Set();
  if (vector.confirmedA) confirmed.add(vector.sourceA);
  if (vector.confirmedB) confirmed.add(vector.sourceB);
  const res = vector.useHelper
    ? computeOutOfStatePtetAddback(withConfirmedOstcStates(baseInput, confirmed), vector.state, math)
    : computeOutOfStatePtetAddback(baseInput, vector.state, math, confirmed);
  if (vector.useHelper && vector.treatment === 1 && confirmed.size > 0) {
    const unscoped = computeOutOfStatePtetAddback(baseInput, vector.state, math);
    if (unscoped.outOfStateAddbackCents !== 0) {
      throw new Error(`withConfirmedOstcStates mutated baseInput for ${JSON.stringify(vector)}`);
    }
  }
  const actual = {
    outOfStateAddbackCents: res.outOfStateAddbackCents,
    ostcOnlyA: res.ostcOnlyStates.includes(vector.sourceA) ? 1 : 0,
    ostcOnlyB: res.ostcOnlyStates.includes(vector.sourceB) ? 1 : 0,
    ostcOnlyCount: res.ostcOnlyStates.length,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State PTET out-of-state ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

for (const { vector, expected } of reconcileRows) {
  const combinedTotal = vector.inStateAddbackCents + vector.outOfStateAddbackCents;
  const lines = vector.hasCombinedLine
    ? [{ line: "PTET-ADD", label: `${vector.state} PTET addback`, amountCents: combinedTotal }]
    : [];
  const stateObj = { code: vector.state, ptetAddbackCents: vector.appliedAddbackCents, lines };
  const res = reconcilePtetAddbackSettlement(stateObj, vector.inStateAddbackCents, vector.outOfStateAddbackCents, vector.ostcOnlyStates);
  const actual = {
    appliedAddbackCents: res.addbackFields.ptetAddbackCents ?? 0,
    appliedInStateCents: res.addbackFields.inStatePtetAddbackCents ?? 0,
    appliedOutOfStateCents: res.addbackFields.outOfStatePtetAddbackCents ?? 0,
    ostcOnlyWarning: res.ostcOnlyWarnings.some((w) => w.code === "STATE_OSTC_PTET_ADDBACK_REVIEW") ? 1 : 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State PTET reconcile ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  if (vector.hasCombinedLine && actual.appliedOutOfStateCents > 0) {
    const lineSum = res.reconciledLines.reduce((acc, row) => acc + row.amountCents, 0);
    if (lineSum !== actual.appliedInStateCents + actual.appliedOutOfStateCents) {
      throw new Error(`State PTET reconcile line sum ${lineSum} != ${actual.appliedInStateCents + actual.appliedOutOfStateCents}`);
    }
    if (!res.reconciledLines.some((row) => row.line === "PTET-OOS-ADD" && row.amountCents === actual.appliedOutOfStateCents)) {
      throw new Error(`State PTET reconcile missing PTET-OOS-ADD line for ${JSON.stringify(vector)}`);
    }
  }
  checked++;
}

console.log(checked);
