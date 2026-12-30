import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { BASIS_LOSS_CATEGORIES } from "../../src/tax/core/schemas-pass-through.ts";
import { calculateForm6198 } from "../../src/tax/form-6198.ts";
import { calculateForm7203, calculatePartnershipBasis } from "../../src/tax/form-7203.ts";
import { calculateForm8801, deferralPreferencesCents, exclusionItemInputs, form8801Fields, isoDispositionWarnings } from "../../src/tax/form-8801.ts";

function losses(pairs) {
  return Object.fromEntries(pairs.map(([currentCents, carryoverCents], i) => [BASIS_LOSS_CATEGORIES[i], { currentCents, carryoverCents }]));
}

function pick(rows, field, n) {
  return rows.slice(0, n).map((row) => row[field]);
}

function form7203(c) {
  const n = c.losses.length;
  if (c.kind === "partnership") {
    const r = calculatePartnershipBasis({
      id: "p", entityName: "P", beginningBasisCents: c.begin, contributionsCents: c.contrib, liabilityIncreaseCents: c.liabUp,
      liabilityDecreaseCents: c.liabDown, incomeCents: c.income, distributionsCents: c.dist, nondeductibleExpensesCents: c.nonded,
      losses: losses(c.losses), interestHeldOverOneYear: true,
    });
    return { gain: r.section731GainCents, ending: r.endingBasisCents, allowed: pick(r.losses, "allowedFromStockCents", n), carry: pick(r.losses, "carryoverOutCents", n) };
  }
  const r = calculateForm7203({
    id: "s", entityName: "S", beginningStockBasisCents: c.begin, capitalContributionsCents: c.contrib, stockHeldOverOneYear: true,
    increases: { ordinaryBusinessIncomeCents: c.increase }, distributionsCents: c.dist, nondeductibleExpensesCents: c.nonded,
    oilGasDepletionCents: 0, businessCreditBasisReductionCents: 0, nondeductibleCarryoverCents: c.nondedCarry ?? 0, otherDecreasesCents: c.otherDec,
    losses: losses(c.losses), electLossesBeforeNondeductible: c.elect,
    loans: c.loans.map((l, i) => ({
      id: `loan-${i}`, kind: l.kind, beginningBalanceCents: l.balance, additionalLoansCents: l.add, repaymentCents: l.repay,
      beginningDebtBasisCents: l.basis, heldOverOneYear: l.heldOverOneYear ?? true,
    })),
  });
  return {
    warnings: r.warnings.length,
    gain: r.distributionGainCents, line11: r.line11AllowedFromStockCents, line12: r.line12DebtRestorationCents,
    line15: r.line15EndingStockBasisCents, nondedCarry: r.nondeductibleCarryoverOutCents,
    fromStock: pick(r.losses, "allowedFromStockCents", n), fromDebt: pick(r.losses, "allowedFromDebtCents", n), carry: pick(r.losses, "carryoverOutCents", n),
    line31: r.loans.map((l) => l.line31EndingDebtBasisCents), gain34: r.loans.map((l) => l.line34RepaymentGainCents),
    nontax: r.loans.map((l) => l.line26NontaxableRepaymentCents), characters: r.loans.map((l) => l.repaymentGainCharacter),
  };
}

function tierTuple(t) {
  return [t.capitalCents, t.section1231Cents, t.ordinaryCents, t.taxPreferenceCents];
}

function form6198(c) {
  const pb = c.priorCarryovers;
  const r = calculateForm6198({
    id: "a", activityName: "A", ordinaryIncomeCents: c.ordinary, dispositionGainLossCents: c.disposition,
    section1231LossCents: c.section1231Loss ?? 0,
    otherIncomeCents: c.otherIncome, otherDeductionsCents: c.otherDed,
    taxPreferenceDeductionsCents: c.taxPref ?? 0,
    priorYearNondeductibleCents: c.priorNonded,
    ...(pb && {
      priorYearCarryovers: {
        capitalCents: pb.capital ?? 0, section1231Cents: pb.section1231 ?? 0,
        ordinaryCents: pb.ordinary ?? 0, taxPreferenceCents: pb.taxPreference ?? 0,
      },
    }),
    beginningAtRiskCents: c.begin, increasesCents: c.inc,
    decreasesCents: c.dec, priorLossesAllowedCents: c.priorAllowed, priorRecaptureCents: c.priorRecapture,
  });
  return {
    line2: r.line2DispositionCents, line4: r.line4OtherDeductionsCents,
    line5: r.line5ProfitLossCents, line10a: r.line10aAtRiskCents, line21: r.line21DeductibleLossCents, recapture: r.recaptureCents,
    totalCarry: r.carryoverOutCents, next: r.nextBeginningAtRiskCents, allowedToDate: r.lossesAllowedToDateCents,
    recaptureToDate: r.recaptureToDateCents, carry: r.items.map((row) => row.carryoverOutCents),
    currentUsedByTier: tierTuple(r.currentUsedByTier), priorUsedByTier: tierTuple(r.priorUsedByTier),
    carryByTier: tierTuple(r.carryoverOutByTier), warnings: r.warnings.length,
  };
}

export function runPassThrough(extraForms) {
  return { form7203: (extraForms.form7203 ?? []).map(form7203), form6198: (extraForms.form6198 ?? []).map(form6198), ...runForm8801(extraForms) };
}

function form8801(c) {
  const form = {
    amtCents: c.amt, priorYearAmtCreditAvailableCents: c.available, priorYearAmtCreditUsedCents: c.used,
    ...(!c.noNetRegular && { form8801NetRegularTaxCents: c.netRegular }), tentativeMinimumTaxCents: c.tmt,
  };
  const r = calculateForm8801(form, c.exclusionTmt, c.regularForAmt);
  const math = makeLineMath(c.mode ?? "cents");
  const p = c.prefs;
  const prefs = p && {
    depreciationAdjustmentCents: p.depreciation ?? 0, passiveActivitiesAdjustmentCents: p.passive ?? 0,
    lossLimitationsAdjustmentCents: p.lossLimitations ?? 0, depletionPreferenceCents: 0, intangibleDrillingCostsCents: p.idc ?? 0,
    otherAdjustmentsCents: p.other ?? 0, taxRefundAdjustmentCents: 0,
  };
  const deferral = deferralPreferencesCents({ amtPreferences: prefs }, math);
  const excl = exclusionItemInputs({ isoBargainElementCents: 5, otherAmtPreferencesCents: c.otherPrefs, priorYearAmtCreditCents: 9 }, deferral);
  const lots = (c.lots ?? []).map((l) => ({ ...l }));
  const facts = (c.facts ?? []).map((f, i) => ({ id: `f${i}`, ...f }));
  return {
    line11: r.netMinimumTaxOnExclusionItemsCents, generated: r.creditGeneratedCents, carry: r.carryforwardCents, limit: r.creditLimitCents,
    next: r.nextYearCreditAvailableCents, allowed: r.creditAllowedCents, present: form8801Fields(form, c.exclusionTmt, c.regularForAmt).form8801 !== undefined,
    deferral, exclusionOther: excl.otherAmtPreferencesCents, exclusionIso: excl.isoBargainElementCents, exclusionCredit: excl.priorYearAmtCreditCents,
    isoWarning: isoDispositionWarnings({ equityCompFacts: facts, capitalLots: lots }).length > 0,
  };
}

export function runForm8801(extraForms) {
  return { form8801: (extraForms.form8801 ?? []).map(form8801) };
}
