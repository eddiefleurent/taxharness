import { calculateReturnWithState } from "../../src/tax/core-engine.ts";
import { MO_STATE_MODULE } from "../../src/tax/states/jurisdictions/mo.ts";

export function run({ input, attachment, kind }) {
  const result = calculateReturnWithState(input, kind === "moForeignTax" ? () => MO_STATE_MODULE : undefined);
  const f = result.federal;
  if (kind) {
    const values = {
      floor: f.form6251?.amtiCents, section68: f.form6251?.amtiCents, lump: f.form6251?.amtiCents,
      foreign: result.warnings.some(w => w.code === "FTC_FORM_1116_LINE_4_INTEREST_REVIEW"),
      foreignAmt: f.form6251?.amtForeignTaxCreditCents,
      averaging: f.amtCents, elderly: f.priorYearAmtCreditUsedCents, pass: f.scheduleK1Waterfall?.excessBusinessLossCents,
      child: f.form6251?.exemptionCents, drilling: f.oilGasBreaks?.totalIdcAmtPreferenceCents,
      emptyWell: f.oilGasBreaks?.totalIdcAmtPreferenceCents, standard: f.niitCents, itemized: f.niitCents,
      moForeignTax: result.state.lines.find(l => l.line === "13")?.amountCents,
    };
    return { value: values[kind], stacking: f.form6251?.form2555StackingCents ?? null };
  }
  if (attachment !== undefined) {
    const keys = ["form4562","form4684","involuntaryConversion","form8815","form6252","form8824","form8606","spouseForm8606","hsa",
      "form8863","form8962","scheduleA","stateScheduleA","form4952","hasScheduleCActivity","oilGasBreaks","form8615","form8582",
      "form2441","electiveDeferrals","qbiAboveThreshold","qbiTrades","qsbs","earnedIncomeCredit","taxableStateTaxRefundCents",
      "socialSecurityMfsLivedApart","form5329","form6251","scheduleR","obbbDeductions"];
    return {
      forms: keys.filter(k => Object.hasOwn(f,k)).sort(), penalty: f.form5329 ? f.totalTaxCents : 0,
      amtIncome: f.form6251?.amtiCents ?? null, carry: f.amtCreditCarryforwardOutCents,
      ss: f.scheduleR?.nontaxableSocialSecurityCents ?? null, recapture: f.scheduleD.unrecapturedSection1250GainCents ?? null,
      preferential: f.taxEvaluatedPreferentialWorksheet, spouseWages: input.qualifyingSurvivingSpouse ? f.wagesCents : null,
      above: f.qbiAboveThreshold ?? null, activity: f.hasScheduleCActivity ?? null, apart: f.socialSecurityMfsLivedApart ?? null,
    };
  }
  return {
    taxable: f.taxableIncomeCents,
    income: f.totalIncomeCents,
    tax: f.totalTaxCents,
    paid: f.totalPaymentsCents,
    balance: f.refundOrOwedCents,
    regular: f.incomeTaxCents,
    ordinary: f.ordinaryTaxCents,
    multi: result.warningSources.multiState,
    preferred: f.taxEvaluatedPreferentialWorksheet,
    optional: Object.keys(f).filter(k => ["socialSecurityGrossCents", "gamblingWinningsCents", "unemploymentCompensationCents",
      "alaskaPermanentFundDividendsCents", "taxableStateTaxRefundCents", "eicScheduleEInvestmentIncomeCents", "hasScheduleCActivity",
      "qbiAboveThreshold", "socialSecurityMfsLivedApart"].includes(k)).sort(),
  };
}
