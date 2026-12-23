import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { section904jComparison, section904jDirectWarnings, section904jForm1116Warnings } from "../../src/tax/section-904j.ts";
import { limitPassiveLossWithSection1231, passThroughBasisGains, section1231Netting } from "../../src/tax/pass-through-gains.ts";

function sCorp(s, i) {
  return {
    id: `s${i}`, entityName: "S", beginningStockBasisCents: s.begin, capitalContributionsCents: s.contrib, stockHeldOverOneYear: s.long ?? true,
    increases: { ordinaryBusinessIncomeCents: s.increase }, distributionsCents: s.dist, nondeductibleExpensesCents: s.nonded,
    otherDecreasesCents: s.otherDec, electLossesBeforeNondeductible: s.elect,
    loans: s.loans.map((l, j) => ({
      id: `l${i}-${j}`, kind: l.kind, beginningBalanceCents: l.balance, additionalLoansCents: l.add, repaymentCents: l.repay,
      beginningDebtBasisCents: l.basis, heldOverOneYear: l.heldOverOneYear ?? true,
    })),
  };
}

function partnership(p, i) {
  return {
    id: `p${i}`, entityName: "P", beginningBasisCents: p.begin, contributionsCents: p.contrib, liabilityIncreaseCents: p.liabUp,
    liabilityDecreaseCents: p.liabDown, incomeCents: p.income, distributionsCents: p.dist, nondeductibleExpensesCents: p.nonded,
    interestHeldOverOneYear: p.long ?? true,
  };
}

function passThroughGains(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025, filingStatus: "single", sCorpBases: c.sCorps.map(sCorp), partnershipBases: c.partnerships.map(partnership),
    k1s: [
      ...(c.passiveIncome > 0 ? [{ id: "k0", entityName: "K", passiveIncomeCents: c.passiveIncome }] : []),
      ...c.passiveGains.map((g, i) => ({ id: `g${i}`, entityName: "K", passiveSection1231GainCents: g })),
    ],
  });
  const gains = passThroughBasisGains(input);
  const netting = section1231Netting(c.net1231, c.prior);
  const params = taxParamsFor(2025, "single");
  const math = makeLineMath("cents");
  const wrapped = limitPassiveLossWithSection1231(input, params, 0, 0, math);
  return {
    basis: [gains.shortTermCents, gains.longTermCents, gains.ordinaryCents],
    netting: [netting.scheduleDGainCents, netting.ordinaryCents, netting.recapturedCents],
    passive: [wrapped.scheduleEOrdinaryIncomeCents, wrapped.scheduleEBusinessNetCents, wrapped.eicScheduleEInvestmentIncomeCents],
  };
}

export function runPassThroughGains(extraForms) {
  return { passThroughGains: (extraForms.passThroughGains ?? []).map(passThroughGains) };
}

function section904j(c) {
  const comparison = section904jComparison(c.paid, c.tax, c.credit, c.carry);
  return {
    direct: comparison.directCreditCents,
    forfeited: comparison.directForfeitedCents,
    warnings: [
      section904jDirectWarnings(c.paid, c.tax, c.eligible).length > 0,
      section904jForm1116Warnings(c.paid, c.tax, c.cap, c.prior, c.credit, c.carry).length > 0,
    ],
  };
}

export function runSection904j(extraForms) {
  return { section904j: (extraForms.section904j ?? []).map(section904j) };
}
