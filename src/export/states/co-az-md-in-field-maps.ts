import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { positiveNetLongTermGainCents, type StateReturnResult } from "../../tax/states/client.js";
import { azDeductionDetails } from "./az-pynr-field-maps.js";
import {
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
  wholeDollarPairs,
} from "./state-field-map-kit.js";
import { az140Radios, coDr0104Radios } from "./state-radio-maps.js";
import { coSubtractionsCents, stateScheduleAttachments } from "./state-schedule-attachments.js";

export { IN_IT40_FIELDS, mapInIt40Fields } from "./in-field-map.js";

export const CO_DR0104_FIELDS = {
  federalTaxableIncome: "Form Question 1",
  otherAdditions: "Form Question 9",
  subtotalAdditions: "Form Question 10",
  subtractions: "Form Question 11",
  taxableIncome: "Form Question 12",
  tax: "Form Question 13",
  taxSubtotal: "Form Question 16",
  nonrefundableCredits: "Form Question 17",
  netTax: "Form Question 21",
  netTaxAndRepayment: "Form Question 23",
  withholding: "Form Question 24",
  estimatedPayments: "Form Question 26",
  refundableCredits: "Form Question 31",
  paymentsSubtotal: "Form Question 33",
  federalAgi: "Form Question 34",
  nontaxableSocialSecurity: "Form Question 35",
  taxExemptInterest: "Form Question 36",
  modifiedAgi: "Form Question 37",
  taborRefund: "Form Question 38",
  totalPayments: "Form Question 39",
  overpayment: "Form Question 40",
  refund: "Form Question 42",
  netTaxDue: "Form Question 43",
  amountOwed: "Form Question 47",
} as const;

export const AZ_140_FIELDS = {
  federalAgi: "Federal adjusted gross income (from your federal return)",
  modifiedFederalAgi: "Modified federal adjusted gross income",
  otherAdditions: "Other Additions to Income:  Complete Other Additions to Arizona Gross Income schedule on page 5",
  subtotalAdditions: "Subtotal:  Add lines 14 through 18 and enter the total",
  totalNetCapGain: "Total net capital gain or (loss)",
  netShortTermCapGain: "Total net short-term capital gain or (loss)",
  netLongTermCapGain: "Total net long-term capital gain or (loss)",
  ltcgPost2011: "Net long-term capital gain from assets acquired after December 31, 2011",
  ltcgSubtraction: "Multiply line 23 by 25% (.25) and enter the result",
  usObligations: "Interest on U.S. obligations such as U.S. savings bonds and treasury bills",
  socialSecurity: "U.S. Social Security or Railroad Retirement Act benefits included as income on your federal return (taxable amount)",
  afterSubtractions: "Subtract lines 24 through 34c from line 19",
  beforeExemptions: "Subtract line 36 from line 35.  Enter the difference",
  seniorExemption: "Age 65 or over:  Multiply the number in box 8 by $2,100",
  blindExemption: "Blind:  Multiply the number in box 9 by $1,500",
  seniorCount: "Age 65 or over",
  blindCount: "Blind",
  charitableAddOn: "If you checked box 43S and claim charitable contributions, check 44C. Complete page 3",
  charitableCheckbox: "44C checkbox",
  azAgi: "Arizona adjusted gross income:  Subtract lines 38 through 41 from line 37.  If less than zero, enter “0”",
  deduction: "Deductions:  Check box and enter amount",
  taxableIncome: "Arizona taxable income:  Subtract lines 43 and 44 from line 42.  If less than zero, enter “0”",
  tax: "Tax:  Multiply line 45 by 2.5% (.025).  Enter the result",
  taxSubtotal: "Subtotal of tax:  Add lines 46 and 47.  Enter the total",
  dependentCredit: "Dependent Tax Credit.  See instructions",
  nonrefundableCredits301: "Nonrefundable Credits from Arizona Form 301, Part 2, line 60",
  balanceOfTax:
    "Balance of tax:  Subtract lines 49, 50 and 51 from line 48.  If the sum of lines 49, 50 and 51 is greater than line 48, enter “0”",
  withholding: "2025 AZ income tax withheld",
  estimatedPayments: "54a",
  estimatedTotal: "54c Add 54a and 54b",
  exciseCredit: "Increased Excise Tax Credit (from the worksheet - see instructions)",
  totalPayments: "Total payments and refundable credits:  Add lines 53 through 58",
  taxDue: "TAX DUE:  If line 52 is larger than line 59, subtract line 59 from line 52.  Enter amount of tax due. Skip lines 61, 62 and 63",
  overpayment: "OVERPAYMENT:  If line 59 is larger than line 52, subtract line 52 from line 59.  Enter amount of overpayment",
  balanceOverpayment: "Balance of overpayment:  Subtract line 62 from line 61.  Enter the difference",
  refund: "REFUND: Subtract line 78 from line 63",
  amountOwed:
    "AMOUNT OWED:  Add lines 60 and 78. Make check payable to Arizona Department of Revenue; write your SSN on payment; and include with your return",
} as const;

export function mapCoDr0104Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const F = CO_DR0104_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const federalTaxable = stateLineCents(s, "1") ?? r.federal.taxableIncomeCents;
  const subtractions = coSubtractionsCents(s);
  const additions =
    s.taxableIncomeCents === 0 ? ptetAddbackCentsOf(s) : Math.max(0, sumSafeCents([s.taxableIncomeCents, -federalTaxable, subtractions]));
  const tabor = line("32b");
  const refundableFromLines = sumSafeCents([line("31"), line("CN 4"), line("32"), tabor, line("DR 0347")]);
  const excess = s.refundableCreditsCents ?? 0;
  const nonPtetRefundable =
    refundableFromLines > 0 ? refundableFromLines : Math.max(0, sumSafeCents([excess, -ptetCreditRefundableCentsOf(s)]));
  const refundable = sumSafeCents([nonPtetRefundable, ptetCreditTotalCentsOf(s)]);
  const ostcCents = otherStateCreditCentsOf(s);
  const refundable31 = Math.max(0, sumSafeCents([refundable, -tabor]));
  const excludedSs = line("DR 0104 35");
  const exemptInterest = line("DR 0104 36");
  const modifiedAgi = sumSafeCents([
    roundToWholeDollarsCents(r.federal.agiCents),
    roundToWholeDollarsCents(excludedSs),
    roundToWholeDollarsCents(exemptInterest),
  ]);
  const grossTax = Math.max(0, sumSafeCents([s.totalTaxCents, ostcCents, refundable, -excess]));
  const netTax = Math.max(0, sumSafeCents([grossTax, -ostcCents]));
  const payments33 = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, refundable31]);
  const total39 = sumSafeCents([payments33, tabor]);
  return {
    text: wholeDollarPairs([
      [F.federalTaxableIncome, federalTaxable],
      [F.otherAdditions, additions],
      [F.subtotalAdditions, sumSafeCents([federalTaxable, additions])],
      [F.subtractions, subtractions],
      [F.taxableIncome, s.taxableIncomeCents],
      [F.tax, grossTax],
      [F.taxSubtotal, grossTax],
      ...(ostcCents > 0 ? ([[F.nonrefundableCredits, ostcCents]] as const) : []),
      [F.netTax, netTax],
      [F.netTaxAndRepayment, netTax],
      [F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0])],
      [F.estimatedPayments, s.estimatedPaymentsCents],
      [F.refundableCredits, refundable31],
      [F.paymentsSubtotal, payments33],
      [F.federalAgi, r.federal.agiCents],
      [F.nontaxableSocialSecurity, excludedSs],
      [F.taxExemptInterest, exemptInterest],
      [F.modifiedAgi, modifiedAgi],
      [F.taborRefund, tabor],
      [F.totalPayments, total39],
      [F.overpayment, s.refundCents],
      [F.refund, s.refundCents],
      [F.netTaxDue, Math.max(0, sumSafeCents([netTax, -total39]))],
      [F.amountOwed, s.amountOwedCents],
    ]),
    checkboxes: {},
    radios: coDr0104Radios(false),
    warnings: stateScheduleAttachments(s, input).map((item) => `${item.code}: ${item.message}`),
  };
}

export function mapAz140Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const F = AZ_140_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const fedAgi = r.federal.agiCents;
  const scheduleD = r.federal.scheduleD;
  const ltcgBase = scheduleD ? positiveNetLongTermGainCents(scheduleD) : 0;
  const ltcg = Math.round(ltcgBase / 4);
  const { basicStd, azItemized, charitablePotential, usingItemized } = azDeductionDetails(input, r);
  const joint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const seniorCount = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const senior = seniorCount * 210_000;
  const blindCount = (input.primaryBlind === true ? 1 : 0) + (joint && input.spouseBlind === true ? 1 : 0);
  const blind = blindCount * 150_000;
  const deduction = usingItemized ? azItemized : basicStd;
  const charitableAddOn = usingItemized ? 0 : charitablePotential;
  const additions = stateAdditionsCentsOf(s);
  const subtotalAdditions = sumSafeCents([fedAgi, additions]);
  const rawAzAgi = sumSafeCents([s.taxableIncomeCents, deduction, charitableAddOn]);
  const ssCents = r.federal.socialSecurityTaxableCents ?? 0;
  const exemptions = sumSafeCents([senior, blind]);
  const available = Math.max(0, sumSafeCents([subtotalAdditions, -ltcg, -ssCents]));
  const beforeExemptions =
    s.taxableIncomeCents === 0 ? Math.min(available, sumSafeCents([rawAzAgi, exemptions])) : sumSafeCents([rawAzAgi, exemptions]);
  const azAgi = Math.max(0, sumSafeCents([beforeExemptions, -exemptions]));
  const remainingSubtractions = Math.max(0, sumSafeCents([subtotalAdditions, -beforeExemptions, -ltcg, -ssCents]));
  const beyondObligations = Math.max(0, sumSafeCents([remainingSubtractions, -treasuryObligationCentsOf(input)]));
  const otherSubtractions = beyondObligations >= 100 ? beyondObligations : 0;
  const usObligations = sumSafeCents([remainingSubtractions, -otherSubtractions]);
  const grossTax = Math.round(s.taxableIncomeCents * 0.025);
  const depCredit = line("49");
  const form301Credits = sumSafeCents([otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]);
  const balance52 = Math.max(0, sumSafeCents([grossTax, -depCredit, -form301Credits]));
  const excise = line("56");
  const totalPayments = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, excise]);
  const text = wholeDollarPairs([
    [F.federalAgi, fedAgi],
    [F.modifiedFederalAgi, fedAgi],
    ...(additions > 0 ? ([[F.otherAdditions, additions]] as const) : []),
    [F.subtotalAdditions, subtotalAdditions],
    ...(ltcgBase > 0 && scheduleD
      ? ([
          [F.totalNetCapGain, scheduleD.combinedCapitalGainLossCents],
          [F.netShortTermCapGain, scheduleD.netShortTermGainLossCents],
          [F.netLongTermCapGain, scheduleD.netLongTermGainLossCents],
          [F.ltcgPost2011, ltcgBase],
        ] as const)
      : []),
    [F.ltcgSubtraction, ltcg],
    [F.usObligations, usObligations],
    [F.socialSecurity, ssCents],
    [F.afterSubtractions, sumSafeCents([beforeExemptions, otherSubtractions])],
    [F.beforeExemptions, beforeExemptions],
    [F.seniorExemption, senior],
    [F.blindExemption, blind],
    [F.azAgi, azAgi],
    [F.deduction, deduction],
    [F.charitableAddOn, charitableAddOn],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.tax, grossTax],
    [F.taxSubtotal, grossTax],
    [F.dependentCredit, depCredit],
    ...(form301Credits > 0 ? ([[F.nonrefundableCredits301, form301Credits]] as const) : []),
    [F.balanceOfTax, balance52],
    [F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0])],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.estimatedTotal, s.estimatedPaymentsCents],
    [F.exciseCredit, excise],
    [F.totalPayments, totalPayments],
    [F.taxDue, Math.max(0, sumSafeCents([balance52, -totalPayments]))],
    [F.overpayment, Math.max(0, sumSafeCents([totalPayments, -balance52]))],
    [F.balanceOverpayment, Math.max(0, sumSafeCents([totalPayments, -balance52]))],
    [F.refund, s.refundCents],
    [F.amountOwed, s.amountOwedCents],
  ]);
  text[F.seniorCount] = String(seniorCount);
  text[F.blindCount] = String(blindCount);
  const warnings: string[] = [];
  if (charitablePotential > 0 && usingItemized) {
    warnings.push(
      "AZ_CHARITABLE_ITEMIZED_BUNDLED: Arizona charitable standard-deduction add-on is $0 on Line 44 because itemized deductions are claimed instead; verify Line 43 before filing.",
    );
  }
  if (otherSubtractions > 0) {
    warnings.push(
      `AZ_OTHER_SUBTRACTIONS_LINE_36: Arizona other subtractions of $${wholeDollarDigits(otherSubtractions)} (such as long-term care insurance premiums) reduce Line 37 of this PDF export, but Line 36 and the Other Subtractions schedule are not filled; enter this amount in both places before filing.`,
    );
  }
  const azPtetCf = ptetCreditCarryforwardCentsOf(s);
  if (azPtetCf > 0)
    warnings.push(`AZ_PTET_CARRYFORWARD: $${wholeDollarDigits(azPtetCf)} unused Arizona PTET credit (Form 355) carries forward.`);
  return { text, checkboxes: { [F.charitableCheckbox]: charitableAddOn > 0 }, radios: az140Radios(input, usingItemized), warnings };
}
