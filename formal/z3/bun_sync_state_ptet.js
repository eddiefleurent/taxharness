import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { applyPtetCreditSettlement, computeStatePtetSummary, resolveOutOfStatePtetForOstc } from "../../src/tax/states/ptet-settlement.ts";

const { settlementRows, ostcRows } = await Bun.stdin.json();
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

console.log(checked);
