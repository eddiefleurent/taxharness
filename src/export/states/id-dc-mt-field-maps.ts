import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditTotalCentsOf,
  stateAdditionsCentsOf,
  stateLineCents,
  treasuryObligationCentsOf,
  wholeDollarDigits,
} from "./state-field-map-kit.js";
import { dcD40Radios } from "./state-radio-maps.js";

export const ID_40_FIELDS = {
  federalAgi: "IncomeL7",
  additions: "IncomeL8",
  totalIncome: "IncomeL9",
  subtractions: "IncomeL10",
  adjustedIncome: "IncomeL11",
  itemized: "TxCompL13",
  saltIncluded: "TxCompL14",
  itemizedNet: "TxCompL15",
  standardDeduction: "TxCompL16",
  afterDeduction: "TxCompL17",
  qbiDeduction: "TxCompL18",
  taxableIncome: "IncomeL19",
  tax: "TxCompL20",
  otherStateCredit: "CreditsL21",
  otherCredits: "CreditsL22",
  businessCredits: "CreditsL23",
  childTaxCredit: "CreditsL24",
  totalCredits: "CreditsL25",
  taxAfterCredits: "CreditsL26",
  fuelsTax: "OtherTaxesL27",
  salesUseTax: "OtherTaxesL28",
  recaptureCredits: "OtherTaxesL29",
  qieRecapture: "OtherTaxesL30",
  totalTax: "OtherTaxesL32",
  totalPlusDonations: "DonationsL41",
  parentalChoiceCredit: "FoodCreditL42 Amount 2",
  foodTaxCredit: "FoodCreditL43-1 Amount 1",
  homeCareCredit: "PymntOtherCreditL44",
  fuelsRefund: "PymntOtherCreditL45-3 Amount 3",
  withholding: "PymntOtherCreditL46",
  estimatedPayments: "PymntOtherCreditL47",
  entityPayments: "PymntOtherCreditL48-4 Amount 3",
  otherPaymentCredits: "PymntOtherCreditL49-3 Amount 3",
  totalPayments: "PymntOtherCreditL50 Total 3",
  taxDue: "TxDueRefundL51",
  totalDue: "TxDueRefundL54",
  overpaid: "TxDueRefundL55",
  refund: "RefundedL56-1",
  appliedToNextYear: "AppliedL56-2",
  householdYou: "6aYourself",
  householdSpouse: "6bSpouse",
  householdDependents: "6cDependents",
  householdTotal: "6dTotalHousehold",
  singleCheckbox: "FilingStatusSingle",
  jointCheckbox: "FilingStatusMarriedJoint",
  separateCheckbox: "FilingStatusMarriedSeparate",
  headCheckbox: "FilingStatusHead",
  qssCheckbox: "SpouseDeceased",
  age65YouCheckbox: "L12aYourself ",
  age65SpouseCheckbox: "L12aSpouse",
  blindYouCheckbox: "L12bYourself",
  blindSpouseCheckbox: "L12bSpouse",
} as const;

export const DC_D40_FIELDS = {
  federalAgi: "HFED_ADJ_GORSS",
  additionsFranchise: "FRANTAXDED",
  additionsOther: "Other ADD from Sch I, Cal A",
  additionsTotal: "ADD-FEDAGI",
  nonresidentIncome: "INCNON_RESI",
  stateRefund: "TAXABLE_RCO",
  socialSecurity: "TAXABLE_SOC",
  franchiseIncome: "TAX_CO_FID",
  survivorBenefits: "SURV_BNEFT",
  unemployment: "UI_BNEFT",
  otherSubtractions: "OTH_FROM_B",
  subtractionsTotal: "SUB_L_8_14",
  dcAgi: "ADJUSTED_GROSS_INCOME",
  deduction: "DED_AMT",
  taxableIncome: "DC TAXABLE INCOME",
  tax: "D40_Line 20",
  childCareInput: "CHILDCARCAL",
  childCareExpenses: "Child Care Exp",
  nonrefChildCare: "NONREFCR",
  totalNonrefCredits: "TOTAL_NR_CREDIT",
  taxAfterCredits: "D40_Line_24",
  healthCare: "DC HSR",
  totalTax: "D40_Line_26",
  qualifyingChildCount: "QLFY_CHILD",
  earnedIncomeAmount: "EARNED_INC_AMT",
  federalEic: "FED_EIC",
  eitcLine27d: "D40_Line_26d",
  eitcLine27e: "D40_Line_26e",
  propertyTaxCredit: "PROP_TX_CR",
  refundableCreditsLine29: "REFUNDABLECR",
  totalRefundableCredits: "TOTALCR",
  withholding: "DC_TAX_WITHHELD",
  estimatedPayments: "EST_PMT",
  extensionPayment: "EXTEN",
  totalPayments: "TOTAL_PAYMENT",
  taxDue: "TAX_DUE",
  overpayment: "OVERPAYMENT",
  totalAmountDue: "TOTAL AMOUNT DUE",
  refund: "NET_REFUND",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(pairsList: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairsList) text[field] = w(cents);
  return text;
}

export function mapId40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = ID_40_FIELDS;
  const fedAgi = r.federal.agiCents;
  const additions = stateAdditionsCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const totalIncome = sumSafeCents([fedAgi, additions]);
  const taxable = s.taxableIncomeCents;
  const qbi = r.federal.qbiDeductionCents;
  const ssCents = r.federal.socialSecurityTaxableCents ?? 0;
  const otherSubtractionsCents = sumSafeCents([treasuryObligationCentsOf(input), lineOf(s, "REFUND-SUB")]);
  const taxBefore = lineOf(s, "4");
  const ctcApplied = lineOf(s, "4a");
  const grocery = lineOf(s, "4b");
  const pbf = lineOf(s, "29");
  const ostc = otherStateCreditCentsOf(s);
  const totalCredits25 = sumSafeCents([ostc, ctcApplied]);
  const taxAfterCredits = Math.max(0, sumSafeCents([taxBefore, -totalCredits25]));
  const totalTax32 = sumSafeCents([taxAfterCredits, pbf]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, grocery, ptetTotal]);
  const taxDue = Math.max(0, sumSafeCents([totalTax32, -totalPayments]));
  const overpaid = Math.max(0, sumSafeCents([totalPayments, -totalTax32]));
  let standardDeduction: number;
  let subtractions10: number;
  if (taxable > 0) {
    standardDeduction = Math.max(0, sumSafeCents([totalIncome, -taxable, -qbi, -ssCents, -otherSubtractionsCents]));
    subtractions10 = Math.max(0, sumSafeCents([totalIncome, -taxable, -qbi, -standardDeduction]));
  } else {
    subtractions10 = sumSafeCents([ssCents, otherSubtractionsCents]);
    standardDeduction = Math.max(0, sumSafeCents([totalIncome, -subtractions10, -qbi]));
  }
  const adjusted11 = Math.max(0, sumSafeCents([totalIncome, -subtractions10]));
  const afterDeduction17 = Math.max(0, sumSafeCents([adjusted11, -standardDeduction]));
  const warnings: string[] = [];
  if (r.federal.deductionUsed === "itemized") {
    warnings.push(
      "ID_DEDUCTION_BUNDLED: Idaho itemized deductions (net of state taxes) are entered on Line 16 of this PDF export instead of Lines 13-16; verify the Idaho standard/itemized deduction worksheet before filing.",
    );
  }
  if (pbf === 0 && taxable === 0 && taxBefore === 0) {
    warnings.push(
      "ID_PBF_PRINTED: Permanent Building Fund tax does not apply, but $10 is printed on Line 31 of this PDF; cross it out and verify Line 32 before filing.",
    );
  }
  const joint = isJoint(input);
  const qss = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const householdYou = 1;
  const householdSpouse = joint ? 1 : 0;
  const text: Record<string, string> = pairs([
    [F.federalAgi, fedAgi],
    [F.additions, additions],
    [F.totalIncome, totalIncome],
    [F.subtractions, subtractions10],
    [F.adjustedIncome, adjusted11],
    [F.itemized, 0],
    [F.saltIncluded, 0],
    [F.itemizedNet, 0],
    [F.standardDeduction, standardDeduction],
    [F.afterDeduction, afterDeduction17],
    [F.qbiDeduction, qbi],
    [F.taxableIncome, taxable],
    [F.tax, taxBefore],
    [F.otherStateCredit, ostc],
    [F.otherCredits, 0],
    [F.businessCredits, 0],
    [F.childTaxCredit, ctcApplied],
    [F.totalCredits, totalCredits25],
    [F.taxAfterCredits, taxAfterCredits],
    [F.fuelsTax, 0],
    [F.salesUseTax, 0],
    [F.recaptureCredits, 0],
    [F.qieRecapture, 0],
    [F.totalTax, totalTax32],
    [F.totalPlusDonations, totalTax32],
    [F.parentalChoiceCredit, 0],
    [F.foodTaxCredit, grocery],
    [F.homeCareCredit, 0],
    [F.fuelsRefund, 0],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.entityPayments, ptetTotal],
    [F.otherPaymentCredits, 0],
    [F.totalPayments, totalPayments],
    [F.taxDue, taxDue],
    [F.totalDue, taxDue],
    [F.overpaid, overpaid],
    [F.refund, overpaid],
    [F.appliedToNextYear, 0],
  ]);
  text[F.householdYou] = String(householdYou);
  text[F.householdSpouse] = String(householdSpouse);
  text[F.householdDependents] = String(depCount(input));
  text[F.householdTotal] = String(householdYou + householdSpouse + depCount(input));
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.jointCheckbox]: joint,
      [F.separateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: qss,
      [F.age65YouCheckbox]: isPrimaryAtLeastAge(input, 65),
      [F.age65SpouseCheckbox]: joint && isSpouseAtLeastAge(input, 65),
      [F.blindYouCheckbox]: input.primaryBlind === true,
      [F.blindSpouseCheckbox]: joint && input.spouseBlind === true,
    },
    warnings,
  };
}

export function dcSubtractionParts(r: TaxCalculationResult, totalCents: number) {
  let rest = Math.max(0, totalCents);
  const take = (cents: number | undefined): number => {
    const taken = Math.min(rest, Math.max(0, cents ?? 0));
    rest = sumSafeCents([rest, -taken]);
    return taken;
  };
  const refund = take(r.federal.taxableStateTaxRefundCents);
  const socialSecurity = take(r.federal.socialSecurityTaxableCents);
  const unemployment = take(r.federal.unemploymentCompensationCents);
  return { refund, socialSecurity, unemployment, rest };
}

export function mapDcD40Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = DC_D40_FIELDS;
  const fedAgi = r.federal.agiCents;
  const dcAgi = lineOf(s, "1");
  const deduction = lineOf(s, "2");
  const cdcc = lineOf(s, "22");
  const eitc = lineOf(s, "27");
  const ptetAddback = ptetAddbackCentsOf(s);
  const additionsOther = Math.max(ptetAddback, dcAgi > 0 ? Math.max(0, sumSafeCents([dcAgi, -fedAgi])) : 0);
  const additionsTotal = sumSafeCents([fedAgi, additionsOther]);
  const subtractions15 = Math.max(0, sumSafeCents([additionsTotal, -dcAgi]));
  const {
    refund: refund9,
    socialSecurity: ss10,
    unemployment: unemployment13,
    rest: otherSubtractions,
  } = dcSubtractionParts(r, subtractions15);
  const ostc = otherStateCreditCentsOf(s);
  const appliedRefundable = Math.max(0, sumSafeCents([eitc, -(s.refundableCreditsCents ?? 0)]));
  const grossTax20 = sumSafeCents([s.totalTaxCents, appliedRefundable, cdcc, ostc]);
  const nonCdccNonrefCredits = ostc;
  const totalNonrefCredits23 = sumSafeCents([cdcc, nonCdccNonrefCredits]);
  const taxAfterCredits24 = Math.max(0, sumSafeCents([grossTax20, -totalNonrefCredits23]));
  const qualifyingChildren = input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0;
  const eitc27d = qualifyingChildren > 0 ? eitc : 0;
  const eitc27e = qualifyingChildren === 0 ? eitc : 0;
  const totalRefundable30 = sumSafeCents([eitc27d, eitc27e]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, eitc]);
  const taxDue = Math.max(0, sumSafeCents([taxAfterCredits24, -totalPayments]));
  const overpayment = Math.max(0, sumSafeCents([totalPayments, -taxAfterCredits24]));
  const text: Record<string, string> = pairs([
    [F.federalAgi, fedAgi],
    [F.additionsFranchise, 0],
    [F.additionsOther, additionsOther],
    [F.additionsTotal, additionsTotal],
    [F.nonresidentIncome, 0],
    [F.stateRefund, refund9],
    [F.socialSecurity, ss10],
    [F.franchiseIncome, 0],
    [F.survivorBenefits, 0],
    [F.unemployment, unemployment13],
    [F.otherSubtractions, otherSubtractions],
    [F.subtractionsTotal, subtractions15],
    [F.dcAgi, dcAgi],
    [F.deduction, deduction],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.tax, grossTax20],
    [F.childCareExpenses, cdcc],
    [F.nonrefChildCare, nonCdccNonrefCredits],
    [F.totalNonrefCredits, totalNonrefCredits23],
    [F.taxAfterCredits, taxAfterCredits24],
    [F.healthCare, 0],
    [F.totalTax, taxAfterCredits24],
    [F.earnedIncomeAmount, r.federal.earnedIncomeCredit?.effectiveEarnedIncomeCents ?? r.federal.wagesCents],
    [F.federalEic, r.federal.earnedIncomeCreditCents ?? 0],
    [F.eitcLine27d, eitc27d],
    [F.eitcLine27e, eitc27e],
    [F.propertyTaxCredit, 0],
    [F.refundableCreditsLine29, 0],
    [F.totalRefundableCredits, totalRefundable30],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.extensionPayment, 0],
    [F.totalPayments, totalPayments],
    [F.taxDue, taxDue],
    [F.overpayment, overpayment],
    [F.totalAmountDue, taxDue],
    [F.refund, overpayment],
  ]);
  text[F.childCareInput] = w(r.federal.childAndDependentCareCreditCents ?? 0);
  text[F.qualifyingChildCount] = String(qualifyingChildren);
  const usingItemized =
    (s.lines.find((row) => row.line === "2" || row.line === "Deductions")?.label ?? "").toLowerCase().includes("itemized") ||
    r.federal.deductionUsed === "itemized";
  const warnings: string[] = [];
  if (ptetAddback > 0) {
    warnings.push(
      `DC_SCHEDULE_I_REQUIRED: DC out-of-state PTET federal deduction add-back of $${w(ptetAddback)} is entered on Form D-40 Line 6 (other additions from Schedule I, Calculation A) of this PDF export; complete and attach Schedule I before filing.`,
    );
  }
  if (ostc > 0) {
    warnings.push(
      `DC_SCHEDULE_U_REQUIRED: DC credit for taxes paid to another state of $${w(ostc)} is entered on Form D-40 Line 22 (nonrefundable credits from Schedule U, Part 1a) of this PDF export; complete and attach Schedule U before filing.`,
    );
  }
  return { text, checkboxes: {}, radios: dcD40Radios(input, usingItemized), warnings };
}

export { MT_FORM2_FIELDS, mapMtForm2Fields } from "./mt-form2-field-map.js";
