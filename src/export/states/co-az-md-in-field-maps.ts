import { isPrimaryAtLeastAge, isSpouseAtLeastAge, makeLineMath } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { federalBasicStandardDeductionCents, type StateReturnResult, stateItemizedDeductionCents } from "../../tax/states/client.js";
import { parseExportInput } from "../parse-export-input.js";
import { md502Checkboxes, mdUsesItemized } from "./state-checkbox-maps.js";
import {
  isoDateToMmDdYyyy,
  md502TaxSummary,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { az140Radios, coDr0104Radios } from "./state-radio-maps.js";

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

export const MD_502_FIELDS = {
  partYearIndicator: "If you began or ended legal residence in Maryland in 2023 place a P in the box",
  residenceFrom: "Enter dates of Maryland Residence from MM/DD/YYYY",
  residenceTo: "Enter dates of Maryland Residence  beginning MM/DD/YYYY",
  federalAgi: "Enter 1",
  muniInterestAddition: "Enter 2",
  otherAdditions: "Enter 5",
  additionsTotal: "Enter 6",
  additionsAndAgi: "Enter 7",
  taxableRefunds: "Enter 8",
  pensionExclusion: "Enter 10a",
  nonresidenceIncome: "Enter 12",
  otherSubtractions: "Enter 13",
  twoIncomeSubtraction: "Enter 14",
  subtractionsTotal: "Enter 15",
  mdAgi: "Enter 16",
  deduction: "Enter 17",
  netIncome: "Enter 18",
  exemptions: "Enter 19 ",
  taxableIncome: "Enter 20",
  capitalGainSurtaxBase: "Enter 19",
  bracketTax: "Text Box 30",
  recapture: "Text Box 32",
  capitalGainSurtax: "Enter 17a  6",
  eitcNonrefundable: "Text Box 34",
  povertyCredit: "Text Box 36",
  otherCredits: "Text Box 38",
  totalCredits: "Text Box 40",
  stateTaxAfterCredits: "Text Box 42",
  localTax: "Text Box 44",
  localEitc: "Text Box 46",
  localPovertyCredit: "Text Box 48",
  localOtherCredits: "Text Box 50",
  totalLocalCredits: "Text Box 52",
  localAfterCredits: "Text Box 54",
  totalTax: "Text Box 56",
  totalWithContributions: "Text Box 66",
  withholding: "Text Box 68",
  otherWithholding: "Text Box 114",
  estimatedPayments: "Text Box 70",
  eitcRefundable: "Text Box 72",
  refundableCredits: "Text Box 74",
  totalPayments: "Text Box 76",
  balanceDue: "Text Box 78",
  overpayment: "Text Box 80",
  refund: "Text Box 84",
  totalAmountDue: "Text Box 91",
} as const;

function pairsToText(pairs: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairs) text[field] = wholeDollarDigits(cents);
  return text;
}

export function mapCoDr0104Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  void input;
  const F = CO_DR0104_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const federalTaxable = stateLineCents(s, "1") ?? r.federal.taxableIncomeCents;
  const subtractions = sumSafeCents([line("2"), line("2a"), line("DR 0104AD 4/6")]);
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
  const grossTax = Math.max(0, sumSafeCents([s.totalTaxCents, ostcCents, refundable, -excess]));
  const netTax = Math.max(0, sumSafeCents([grossTax, -ostcCents]));
  const payments33 = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, refundable31]);
  const total39 = sumSafeCents([payments33, tabor]);
  return {
    text: pairsToText([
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
      [F.modifiedAgi, r.federal.agiCents],
      [F.taborRefund, tabor],
      [F.totalPayments, total39],
      [F.overpayment, s.refundCents],
      [F.refund, s.refundCents],
      [F.netTaxDue, Math.max(0, sumSafeCents([netTax, -total39]))],
      [F.amountOwed, s.amountOwedCents],
    ]),
    checkboxes: {},
    radios: coDr0104Radios(false),
    warnings: [],
  };
}

export function azDeductionDetails(input: TaxReturnInputDraft, r: TaxCalculationResult) {
  const azStatus = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? "hoh" : input.filingStatus;
  const basicStd = federalBasicStandardDeductionCents({ taxYear: input.taxYear, filingStatus: azStatus });
  const parsed = parseExportInput(input);
  const azItemized = stateItemizedDeductionCents(parsed, r.federal.agiCents, {
    scheduleA: r.federal.stateScheduleA,
    math: makeLineMath(parsed.roundingMode),
    medicalFloorPercent: 0,
    mortgageUseBeforeMcc: true,
    includeCasualtyAndTheftLosses: true,
  });
  const charitableContributions = sumSafeCents([
    Math.max(
      Math.max(0, input.scheduleA?.charitableCashCents ?? 0),
      Math.max(0, input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0),
    ),
    Math.max(0, input.scheduleA?.charitableNonCashCents ?? 0),
  ]);
  const taxYear = input.taxYear ?? 2025;
  const charitablePotential =
    charitableContributions <= 0
      ? 0
      : taxYear === 2025
        ? makeLineMath(input.roundingMode ?? r.federal.roundingMode).applyRationalRate(charitableContributions, 34n, 100n)
        : taxYear >= 2026
          ? Math.min(charitableContributions, azStatus === "mfj" ? 200_000 : 100_000)
          : 0;
  const usingItemized = azItemized > sumSafeCents([basicStd, charitablePotential]);
  return { basicStd, azItemized, charitablePotential, usingItemized };
}

export function mapAz140Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult) {
  const F = AZ_140_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const fedAgi = r.federal.agiCents;
  const ltcg = Math.round(Math.max(0, r.federal.scheduleD?.netLongTermGainLossCents ?? 0) / 4);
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
  const usObligations = Math.max(0, sumSafeCents([subtotalAdditions, -beforeExemptions, -ltcg, -ssCents]));
  const grossTax = Math.round(s.taxableIncomeCents * 0.025);
  const depCredit = line("49");
  const form301Credits = sumSafeCents([otherStateCreditCentsOf(s), ptetCreditAppliedCentsOf(s)]);
  const balance52 = Math.max(0, sumSafeCents([grossTax, -depCredit, -form301Credits]));
  const excise = line("56");
  const totalPayments = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, excise]);
  const text = pairsToText([
    [F.federalAgi, fedAgi],
    [F.modifiedFederalAgi, fedAgi],
    ...(additions > 0 ? ([[F.otherAdditions, additions]] as const) : []),
    [F.subtotalAdditions, subtotalAdditions],
    [F.ltcgSubtraction, ltcg],
    [F.usObligations, usObligations],
    [F.socialSecurity, ssCents],
    [F.afterSubtractions, beforeExemptions],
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
  const azPtetCf = ptetCreditCarryforwardCentsOf(s);
  if (azPtetCf > 0)
    warnings.push(`AZ_PTET_CARRYFORWARD: $${wholeDollarDigits(azPtetCf)} unused Arizona PTET credit (Form 355) carries forward.`);
  return { text, checkboxes: { [F.charitableCheckbox]: charitableAddOn > 0 }, radios: az140Radios(input, usingItemized), warnings };
}

export function md502SubtractionLines(s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency) {
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const muniAdd = line("3");
  const otherAdd = ptetAddbackCentsOf(s);
  const additionsTotal = sumSafeCents([muniAdd, otherAdd]);
  const additionsAndAgi = sumSafeCents([r.federal.agiCents, additionsTotal]);
  const taxableRefunds = line("8");
  const pension = line("10a");
  const twoIncome = line("14");
  const mdAgi = stateLineCents(s, "16") ?? Math.max(0, r.federal.agiCents);
  const subtractions15 = Math.max(0, sumSafeCents([additionsAndAgi, -mdAgi]));
  const remainingSubtractions = Math.max(0, sumSafeCents([subtractions15, -taxableRefunds, -pension, -twoIncome]));
  const form502Su = Math.max(0, sumSafeCents([line("502SU ab"), line("502SU hh")]));
  const otherSubtractions13 = residency?.residency === "part_year" ? Math.min(remainingSubtractions, form502Su) : remainingSubtractions;
  const nonresidenceIncome12 =
    residency?.residency === "part_year" ? Math.max(0, sumSafeCents([remainingSubtractions, -otherSubtractions13])) : 0;
  return {
    muniAdd,
    otherAdd,
    additionsTotal,
    additionsAndAgi,
    taxableRefunds,
    pension,
    nonresidenceIncome12,
    otherSubtractions13,
    twoIncome,
    subtractions15,
    mdAgi,
  };
}

export function mapMd502Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult, residency?: StateResidency) {
  const F = MD_502_FIELDS;
  const line = (n: string): number => stateLineCents(s, n) ?? 0;
  const m = md502SubtractionLines(s, r, residency);
  const t = md502TaxSummary(s);
  const eitcRefundable = line("44");
  const totalRefundable = Math.max(0, sumSafeCents([t.totalTax34, -s.totalTaxCents, s.refundableCreditsCents ?? 0]));
  const otherRefundable45 = Math.max(0, sumSafeCents([totalRefundable, -eitcRefundable]));
  const totalPayments46 = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0, s.estimatedPaymentsCents, totalRefundable]);
  const isPartYear = residency?.residency === "part_year";
  const text = pairsToText([
    [F.federalAgi, r.federal.agiCents],
    ...(m.muniAdd > 0 ? ([[F.muniInterestAddition, m.muniAdd]] as const) : []),
    ...(m.otherAdd > 0 ? ([[F.otherAdditions, m.otherAdd]] as const) : []),
    [F.additionsTotal, m.additionsTotal],
    [F.additionsAndAgi, m.additionsAndAgi],
    ...(m.taxableRefunds > 0 ? ([[F.taxableRefunds, m.taxableRefunds]] as const) : []),
    [F.pensionExclusion, m.pension],
    ...(isPartYear ? ([[F.nonresidenceIncome, m.nonresidenceIncome12]] as const) : []),
    [F.otherSubtractions, m.otherSubtractions13],
    ...(m.twoIncome > 0 ? ([[F.twoIncomeSubtraction, m.twoIncome]] as const) : []),
    [F.subtractionsTotal, m.subtractions15],
    [F.mdAgi, m.mdAgi],
    [F.deduction, line("17")],
    [F.netIncome, Math.max(0, sumSafeCents([m.mdAgi, -line("17")]))],
    [F.exemptions, line("19")],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.bracketTax, t.bracket],
    [F.capitalGainSurtax, t.surtax],
    [F.eitcNonrefundable, t.eitcNonref],
    ...(t.statePoverty > 0 ? ([[F.povertyCredit, t.statePoverty]] as const) : []),
    ...(t.otherCredits24 > 0 ? ([[F.otherCredits, t.otherCredits24]] as const) : []),
    [F.totalCredits, t.totalCredits26],
    [F.stateTaxAfterCredits, t.stateAfter],
    [F.localTax, t.grossLocal],
    ...(t.localEitc > 0 ? ([[F.localEitc, t.localEitc]] as const) : []),
    ...(t.localPoverty > 0 ? ([[F.localPovertyCredit, t.localPoverty]] as const) : []),
    ...(t.localOstc > 0 ? ([[F.localOtherCredits, t.localOstc]] as const) : []),
    ...(t.totalLocalCredits > 0 ? ([[F.totalLocalCredits, t.totalLocalCredits]] as const) : []),
    [F.localAfterCredits, t.localAfter],
    [F.totalTax, t.totalTax34],
    [F.totalWithContributions, t.totalTax34],
    [F.withholding, sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0])],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.eitcRefundable, eitcRefundable],
    [F.refundableCredits, otherRefundable45],
    [F.totalPayments, totalPayments46],
    [F.balanceDue, s.amountOwedCents],
    [F.overpayment, Math.max(0, sumSafeCents([totalPayments46, -t.totalTax34]))],
    [F.refund, s.refundCents],
    [F.totalAmountDue, s.amountOwedCents],
  ]);
  const warnings: string[] = [];
  if (isPartYear) {
    text[F.partYearIndicator] = "P";
    const fromDate = isoDateToMmDdYyyy(residency.startDate);
    const toDate = isoDateToMmDdYyyy(residency.endDate);
    if (fromDate) text[F.residenceFrom] = fromDate;
    if (toDate) text[F.residenceTo] = toDate;
    if (!fromDate || !toDate) {
      warnings.push(
        "MD_PART_YEAR_DATES_MISSING: Maryland part-year residency dates (startDate/endDate) are incomplete; enter the FROM and TO dates of Maryland residence on Form 502 before filing.",
      );
    }
  }
  return { text, checkboxes: md502Checkboxes(input, mdUsesItemized(s, "17")), warnings };
}
