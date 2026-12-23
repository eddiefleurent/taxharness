import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { type ResolvedFilingStatus, resolveCheckboxStatus } from "../states/state-checkbox-maps.js";
import { otherStateCreditCentsOf, stateLineCents } from "../states/state-field-map-kit.js";

export const NJ_1040X_FIELDS = {
  filingStatusOrig: "Group2FS1",
  filingStatusAmended: "Group2FS1s",
  wagesOrigDollars: "16b",
  wagesOrigCents: "16c",
  wagesAmendedDollars: "16ba",
  wagesAmendedCents: "16d",
  interestOrigDollars: "17",
  interestOrigCents: "17s",
  interestAmendedDollars: "17a",
  interestAmendedCents: "17sa",
  gainsOrigDollars: "16a",
  gainsOrigCents: "16s",
  gainsAmendedDollars: "16aa",
  gainsAmendedCents: "16sa",
  pensionOrigDollars: "18",
  pensionOrigCents: "18s",
  pensionAmendedDollars: "18a",
  pensionAmendedCents: "18sa",
  otherIncomeOrigDollars: "24",
  otherIncomeOrigCents: "24s",
  otherIncomeAmendedDollars: "24a",
  otherIncomeAmendedCents: "24sa",
  totalIncomeOrigDollars: "25",
  totalIncomeOrigCents: "25s",
  totalIncomeAmendedDollars: "25a",
  totalIncomeAmendedCents: "25sa",
  pensionExclOrigDollars: "26",
  pensionExclOrigCents: "26s",
  pensionExclAmendedDollars: "26a",
  pensionExclAmendedCents: "26sa",
  otherExclOrigDollars: "27",
  otherExclOrigCents: "27s",
  otherExclAmendedDollars: "27a",
  otherExclAmendedCents: "27sa",
  totalExclOrigDollars: "28a",
  totalExclOrigCents: "28as",
  totalExclAmendedDollars: "28aa",
  totalExclAmendedCents: "28asa",
  grossIncomeOrigDollars: "28b",
  grossIncomeOrigCents: "28bs",
  grossIncomeAmendedDollars: "28ba",
  grossIncomeAmendedCents: "28bsa",
  exemptionsOrigDollars: "28c",
  exemptionsOrigCents: "28cs",
  exemptionsAmendedDollars: "28ca",
  exemptionsAmendedCents: "28csa",
  totalDeductionsOrigDollars: "371312",
  totalDeductionsOrigCents: "37s371312",
  totalDeductionsAmendedDollars: "38aa5533",
  totalDeductionsAmendedCents: "38asa38aa5533",
  taxableBeforePropOrigDollars: "38a371312371312",
  taxableBeforePropOrigCents: "38as371312371312",
  taxableBeforePropAmendedDollars: "46a38aa5533",
  taxableBeforePropAmendedCents: "46sa38aa553338aa5533",
  propTaxDedOrigDollars: "39",
  propTaxDedOrigCents: "39s",
  propTaxDedAmendedDollars: "39a",
  propTaxDedAmendedCents: "39sa",
  taxableOrigDollars: "40",
  taxableOrigCents: "40s",
  taxableAmendedDollars: "40a",
  taxableAmendedCents: "40sa",
  taxOrigDollars: "41",
  taxOrigCents: "41s",
  taxAmendedDollars: "41a",
  taxAmendedCents: "41sa",
  otherStateCreditOrigDollars: "42",
  otherStateCreditOrigCents: "42s",
  otherStateCreditAmendedDollars: "42a",
  otherStateCreditAmendedCents: "42sa",
  balanceOrigDollars: "43",
  balanceOrigCents: "43s",
  balanceAmendedDollars: "43a",
  balanceAmendedCents: "43sa",
  balanceAfterCreditsOrigDollars: "49",
  balanceAfterCreditsOrigCents: "49s",
  balanceAfterCreditsAmendedDollars: "49a",
  balanceAfterCreditsAmendedCents: "49sa",
  totalTaxOrigDollars: "53",
  totalTaxOrigCents: "53s",
  totalTaxAmendedDollars: "53a",
  totalTaxAmendedCents: "53sa",
  withholdingOrigDollars: "54",
  withholdingOrigCents: "54s",
  withholdingAmendedDollars: "54a",
  withholdingAmendedCents: "54sa",
  propTaxCreditOrigDollars: "55",
  propTaxCreditOrigCents: "55s",
  propTaxCreditAmendedDollars: "55a",
  propTaxCreditAmendedCents: "55sa",
  estimatedOrigDollars: "56111q",
  estimatedOrigCents: "56s56111q",
  estimatedAmendedDollars: "56a56111q56111q",
  estimatedAmendedCents: "56sa56111q56111q56111q56111q",
  eitcOrigDollars: "5756111q",
  eitcOrigCents: "57s56111q",
  eitcAmendedDollars: "56111q56111q56111q",
  eitcAmendedCents: "57sa56111q56111q",
  ctcOrigDollars: "62",
  ctcOrigCents: "62s",
  ctcAmendedDollars: "62a",
  ctcAmendedCents: "62sa",
  priorPaidOrigDollars: "63",
  priorPaidOrigCents: "63s",
  priorPaidDollars: "63a",
  priorPaidCents: "63sa",
  totalPaymentsOrigDollars: "64",
  totalPaymentsOrigCents: "64s",
  totalPaymentsDollars: "64a",
  totalPaymentsCents: "64sa",
  priorOverpaymentOrigDollars: "65",
  priorOverpaymentOrigCents: "65s",
  priorOverpaymentDollars: "65a",
  priorOverpaymentCents: "65sa",
  netPaymentsOrigDollars: "65133",
  netPaymentsOrigCents: "65s65133",
  netPaymentsDollars: "66",
  netPaymentsCents: "66s",
  amountOwedDollars: "67",
  amountOwedCents: "67s",
  overpaymentDollars: "68a",
  overpaymentCents: "68s",
  refundDollars: "68b",
  refundCents: "69s",
  creditedDollars: "68b23t556y",
  creditedCents: "69s68b23t556y",
  explanation:
    "Explanation of Changes to Income Deductions and Credits Enter the line reference for which you are reporting a change and give the reason for each change You must enclose copies of your W2s 1099s and supporting schedules",
} as const;

const NJ_1040X_ORIG_STATUS: Record<ResolvedFilingStatus, string> = {
  single: "Choice1",
  mfj: "Choice2",
  mfs: "Choice3",
  hoh: "Choice4",
  qss: "Choice5",
};

const NJ_1040X_AMENDED_STATUS: Record<ResolvedFilingStatus, string> = { single: "1a", mfj: "2a", mfs: "3a", hoh: "4a", qss: "5a" };

function splitDollarsCents(cents: number, allowNegative = false): [string, string] {
  const rounded = Math.round(cents);
  const effective = allowNegative ? rounded : Math.max(0, rounded);
  const negative = effective < 0;
  const abs = Math.abs(effective);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  return [negative ? `-${dollars}` : String(dollars), String(rem).padStart(2, "0")];
}

function njIncomeBreakdown(state: StateReturnResult) {
  const gross = stateLineCents(state, "29") ?? state.taxableIncomeCents;
  const interest = stateLineCents(state, "16a") ?? 0;
  const gains = stateLineCents(state, "19") ?? 0;
  const pension = stateLineCents(state, "20a") ?? 0;
  const other = stateLineCents(state, "25") ?? 0;
  const pensionExcl = stateLineCents(state, "28a") ?? 0;
  const otherExcl = stateLineCents(state, "28b") ?? 0;
  const totalExcl = sumSafeCents([pensionExcl, otherExcl]);
  const totalIncome = sumSafeCents([gross, totalExcl]);
  const wages = Math.max(0, sumSafeCents([totalIncome, -interest, -gains, -pension, -other]));
  const exemptions = stateLineCents(state, "30") ?? 0;
  const propTaxDed = stateLineCents(state, "41") ?? 0;
  const taxableBeforeProp = Math.max(0, sumSafeCents([gross, -exemptions]));
  const ostc = otherStateCreditCentsOf(state);
  const taxBeforeCredits = stateLineCents(state, "43") ?? sumSafeCents([state.totalTaxCents, ostc]);
  const balance = Math.max(0, sumSafeCents([taxBeforeCredits, -ostc]));
  const propTaxCredit = stateLineCents(state, "56") ?? 0;
  const eitc = stateLineCents(state, "58") ?? 0;
  const ctc = stateLineCents(state, "65") ?? 0;
  return {
    wages,
    interest,
    gains,
    pension,
    other,
    totalIncome,
    pensionExcl,
    otherExcl,
    totalExcl,
    gross,
    exemptions,
    taxableBeforeProp,
    propTaxDed,
    ostc,
    taxBeforeCredits,
    balance,
    propTaxCredit,
    eitc,
    ctc,
  };
}

export function mapNj1040XFields(
  input: TaxReturnInputDraft,
  beforeState: StateReturnResult,
  afterState: StateReturnResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): FormFieldValues {
  const F = NJ_1040X_FIELDS;
  const settlement = stateReport.settlement;
  const priorPaid = settlement?.priorPaidCents ?? 0;
  const priorOverpayment = settlement?.priorOverpaymentCents ?? 0;
  const beforePayments = sumSafeCents([
    beforeState.withholdingCents,
    beforeState.estimatedPaymentsCents,
    beforeState.refundableCreditsCents ?? 0,
  ]);
  const totalPayments = sumSafeCents([
    settlement?.correctedPaymentsCents ??
      sumSafeCents([afterState.withholdingCents, afterState.estimatedPaymentsCents, afterState.refundableCreditsCents ?? 0]),
    priorPaid,
  ]);
  const netPayments = sumSafeCents([totalPayments, -priorOverpayment]);
  const amountOwed = settlement?.additionalOwedCents ?? Math.max(0, sumSafeCents([afterState.totalTaxCents, -netPayments]));
  const overpayment = settlement?.additionalRefundCents ?? Math.max(0, sumSafeCents([netPayments, -afterState.totalTaxCents]));

  const orig = njIncomeBreakdown(beforeState);
  const amnd = njIncomeBreakdown(afterState);
  const text: Record<string, string> = {};
  const setPair = (dollarsField: string, centsField: string, cents: number, allowNegative = false) => {
    const [d, c] = splitDollarsCents(cents, allowNegative);
    text[dollarsField] = d;
    text[centsField] = c;
  };

  setPair(F.wagesOrigDollars, F.wagesOrigCents, orig.wages);
  setPair(F.wagesAmendedDollars, F.wagesAmendedCents, amnd.wages);
  setPair(F.interestOrigDollars, F.interestOrigCents, orig.interest);
  setPair(F.interestAmendedDollars, F.interestAmendedCents, amnd.interest);
  setPair(F.gainsOrigDollars, F.gainsOrigCents, orig.gains);
  setPair(F.gainsAmendedDollars, F.gainsAmendedCents, amnd.gains);
  setPair(F.pensionOrigDollars, F.pensionOrigCents, orig.pension);
  setPair(F.pensionAmendedDollars, F.pensionAmendedCents, amnd.pension);
  setPair(F.otherIncomeOrigDollars, F.otherIncomeOrigCents, orig.other);
  setPair(F.otherIncomeAmendedDollars, F.otherIncomeAmendedCents, amnd.other);
  setPair(F.totalIncomeOrigDollars, F.totalIncomeOrigCents, orig.totalIncome);
  setPair(F.totalIncomeAmendedDollars, F.totalIncomeAmendedCents, amnd.totalIncome);
  if (orig.pensionExcl > 0 || amnd.pensionExcl > 0) {
    setPair(F.pensionExclOrigDollars, F.pensionExclOrigCents, orig.pensionExcl);
    setPair(F.pensionExclAmendedDollars, F.pensionExclAmendedCents, amnd.pensionExcl);
  }
  if (orig.otherExcl > 0 || amnd.otherExcl > 0) {
    setPair(F.otherExclOrigDollars, F.otherExclOrigCents, orig.otherExcl);
    setPair(F.otherExclAmendedDollars, F.otherExclAmendedCents, amnd.otherExcl);
  }
  if (orig.totalExcl > 0 || amnd.totalExcl > 0) {
    setPair(F.totalExclOrigDollars, F.totalExclOrigCents, orig.totalExcl);
    setPair(F.totalExclAmendedDollars, F.totalExclAmendedCents, amnd.totalExcl);
  }
  setPair(F.grossIncomeOrigDollars, F.grossIncomeOrigCents, orig.gross);
  setPair(F.grossIncomeAmendedDollars, F.grossIncomeAmendedCents, amnd.gross);
  setPair(F.exemptionsOrigDollars, F.exemptionsOrigCents, orig.exemptions);
  setPair(F.exemptionsAmendedDollars, F.exemptionsAmendedCents, amnd.exemptions);
  setPair(F.totalDeductionsOrigDollars, F.totalDeductionsOrigCents, orig.exemptions);
  setPair(F.totalDeductionsAmendedDollars, F.totalDeductionsAmendedCents, amnd.exemptions);
  setPair(F.taxableBeforePropOrigDollars, F.taxableBeforePropOrigCents, orig.taxableBeforeProp);
  setPair(F.taxableBeforePropAmendedDollars, F.taxableBeforePropAmendedCents, amnd.taxableBeforeProp);
  setPair(F.propTaxDedOrigDollars, F.propTaxDedOrigCents, orig.propTaxDed);
  setPair(F.propTaxDedAmendedDollars, F.propTaxDedAmendedCents, amnd.propTaxDed);

  setPair(F.taxableOrigDollars, F.taxableOrigCents, beforeState.taxableIncomeCents);
  setPair(F.taxableAmendedDollars, F.taxableAmendedCents, afterState.taxableIncomeCents);
  setPair(F.taxOrigDollars, F.taxOrigCents, orig.taxBeforeCredits);
  setPair(F.taxAmendedDollars, F.taxAmendedCents, amnd.taxBeforeCredits);
  if (orig.ostc > 0 || amnd.ostc > 0) {
    setPair(F.otherStateCreditOrigDollars, F.otherStateCreditOrigCents, orig.ostc);
    setPair(F.otherStateCreditAmendedDollars, F.otherStateCreditAmendedCents, amnd.ostc);
  }
  setPair(F.balanceOrigDollars, F.balanceOrigCents, orig.balance);
  setPair(F.balanceAmendedDollars, F.balanceAmendedCents, amnd.balance);
  setPair(F.balanceAfterCreditsOrigDollars, F.balanceAfterCreditsOrigCents, orig.balance);
  setPair(F.balanceAfterCreditsAmendedDollars, F.balanceAfterCreditsAmendedCents, amnd.balance);
  setPair(F.totalTaxOrigDollars, F.totalTaxOrigCents, beforeState.totalTaxCents);
  setPair(F.totalTaxAmendedDollars, F.totalTaxAmendedCents, afterState.totalTaxCents);
  setPair(F.withholdingOrigDollars, F.withholdingOrigCents, beforeState.withholdingCents);
  setPair(F.withholdingAmendedDollars, F.withholdingAmendedCents, afterState.withholdingCents);
  if (orig.propTaxCredit > 0 || amnd.propTaxCredit > 0) {
    setPair(F.propTaxCreditOrigDollars, F.propTaxCreditOrigCents, orig.propTaxCredit);
    setPair(F.propTaxCreditAmendedDollars, F.propTaxCreditAmendedCents, amnd.propTaxCredit);
  }
  setPair(F.estimatedOrigDollars, F.estimatedOrigCents, beforeState.estimatedPaymentsCents);
  setPair(F.estimatedAmendedDollars, F.estimatedAmendedCents, afterState.estimatedPaymentsCents);
  if (orig.eitc > 0 || amnd.eitc > 0) {
    setPair(F.eitcOrigDollars, F.eitcOrigCents, orig.eitc);
    setPair(F.eitcAmendedDollars, F.eitcAmendedCents, amnd.eitc);
  }
  if (orig.ctc > 0 || amnd.ctc > 0) {
    setPair(F.ctcOrigDollars, F.ctcOrigCents, orig.ctc);
    setPair(F.ctcAmendedDollars, F.ctcAmendedCents, amnd.ctc);
  }
  setPair(F.priorPaidOrigDollars, F.priorPaidOrigCents, 0);
  setPair(F.priorPaidDollars, F.priorPaidCents, priorPaid);
  setPair(F.totalPaymentsOrigDollars, F.totalPaymentsOrigCents, beforePayments);
  setPair(F.totalPaymentsDollars, F.totalPaymentsCents, totalPayments);
  setPair(F.priorOverpaymentOrigDollars, F.priorOverpaymentOrigCents, 0);
  setPair(F.priorOverpaymentDollars, F.priorOverpaymentCents, priorOverpayment);
  setPair(F.netPaymentsOrigDollars, F.netPaymentsOrigCents, beforePayments);
  setPair(F.netPaymentsDollars, F.netPaymentsCents, netPayments, true);
  setPair(F.amountOwedDollars, F.amountOwedCents, amountOwed);
  setPair(F.overpaymentDollars, F.overpaymentCents, overpayment);
  setPair(F.refundDollars, F.refundCents, overpayment);
  setPair(F.creditedDollars, F.creditedCents, 0);
  text[F.explanation] = report.explanation.slice(0, 320);

  const status = resolveCheckboxStatus(input);
  const radios: Record<string, RadioFieldValue> = {
    [F.filingStatusOrig]: NJ_1040X_ORIG_STATUS[status],
    [F.filingStatusAmended]: NJ_1040X_AMENDED_STATUS[status],
  };

  return { text, checkboxes: {}, radios, warnings: [] };
}
