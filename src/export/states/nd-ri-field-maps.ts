import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { RI_RI1040_FIELDS } from "./ri-field-map.js";
import { riScheduleIiAmounts } from "./ri-schedule-ii.js";
import {
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

export { RI_RI1040_FIELDS } from "./ri-field-map.js";

export const ND_ND1_FIELDS = {
  federalAgi: "SX 1a",
  federalTaxable: "SS 1b",
  plannedGift: "NK 2",
  otherAdditions: "AV 3",
  totalAdditions: "Line 4a",
  preSubtractionTotal: "Line 4b",
  treasuryInterest: "SN 5",
  ltcgExclusion: "NC 6",
  nativeAmericanExempt: "S4 7",
  railroadBenefits: "SS 8",
  peaceOfficerExclusion: "AW 9",
  scraAdjustment: "AX 10",
  militaryPayExclusion: "NJ 11",
  collegeSave: "AA 12",
  qualifiedDividendExclusion: "AO 13",
  militaryRetirementExclusion: "AQ 14",
  socialSecurityExclusion: "AR 15",
  otherSubtractions: "AB 16",
  totalSubtractions: "Line 17",
  ndTaxableIncome: "ND 18",
  taxableIncomeLine19: "Line 19",
  taxLine20: "SB 20",
  otherStateCredit: "SD 21",
  marriagePenaltyCredit: "AC 22",
  otherCredits: "AE 23",
  totalCredits: "Line 24",
  netTax: "SE 25",
  withholding: "SF 26",
  estimatedPayments: "S& 27",
  totalPayments: "AJ 28",
  overpayment: "SG 29",
  appliedToNextYear: "SQ 30",
  veteransContribution: "AS",
  wildlifeContribution: "SP",
  treesContribution: "SW",
  contributionsTotal31: "31",
  refund: "SR 32",
  taxDue: "SZ 33",
  penalty: "penalty",
  interest: "interest",
  penaltyInterestTotal34: "34",
  veteransContribution35: "AT",
  wildlifeContribution35: "SU",
  treesContribution35: "SY",
  contributionsTotal35: "35",
  balanceDue: "Line 36",
  underpaidInterest: "SO 27",
  singleCheckbox: "Single",
  jointCheckbox: "Married, jointly",
  separateCheckbox: "Married, separately",
  headCheckbox: "Head",
  qssCheckbox: "Surviving Spouse",
} as const;

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of list) text[field] = w(cents);
  return text;
}

export function mapNdNd1Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = ND_ND1_FIELDS;
  const fedAgi = r.federal.agiCents;
  const fedTaxable = lineOf(s, "1");
  const treasury = lineOf(s, "2");
  const ltcg = lineOf(s, "6");
  const qualDiv = lineOf(s, "13");
  const ssExclusion = r.federal.socialSecurityTaxableCents ?? 0;
  const ostc = otherStateCreditCentsOf(s);
  const marriage = lineOf(s, "22");
  const relief = lineOf(s, "20");
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess]);
  const otherCredits = relief;
  const totalCredits = sumSafeCents([ostc, marriage, otherCredits]);
  const grossTax = sumSafeCents([s.totalTaxCents, totalCredits]);
  const totalSubtractions = sumSafeCents([treasury, ltcg, qualDiv, ssExclusion]);
  const warnings: string[] = [];
  if (relief > 0) {
    warnings.push(
      "ND_RELIEF_CREDIT_BUNDLED: The North Dakota income tax relief credit is included in Line 23 other credits on this PDF export (the 2025 Form ND-1 has no separate relief-credit line); verify the Line 23 amount before filing.",
    );
  }
  if (refundableExcess > 0) {
    warnings.push(
      "ND_REFUNDABLE_CREDIT_BUNDLED: Excess refundable credits are included in Line 27 estimated tax paid on this PDF export; verify Lines 27-28 before filing.",
    );
  }
  if (ssExclusion > 0) {
    warnings.push(
      "ND_SOCIAL_SECURITY_BUNDLED: Taxable Social Security benefits are entered on Line 15 of this PDF export so Line 18 equals North Dakota taxable income; verify the Line 15 exclusion worksheet before filing.",
    );
  }
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.federalTaxable, fedTaxable],
    [F.plannedGift, 0],
    [F.otherAdditions, 0],
    [F.totalAdditions, 0],
    [F.preSubtractionTotal, fedTaxable],
    [F.treasuryInterest, treasury],
    [F.ltcgExclusion, ltcg],
    [F.nativeAmericanExempt, 0],
    [F.railroadBenefits, 0],
    [F.peaceOfficerExclusion, 0],
    [F.scraAdjustment, 0],
    [F.militaryPayExclusion, 0],
    [F.collegeSave, 0],
    [F.qualifiedDividendExclusion, qualDiv],
    [F.militaryRetirementExclusion, 0],
    [F.socialSecurityExclusion, ssExclusion],
    [F.otherSubtractions, 0],
    [F.totalSubtractions, totalSubtractions],
    [F.ndTaxableIncome, s.taxableIncomeCents],
    [F.taxableIncomeLine19, s.taxableIncomeCents],
    [F.taxLine20, grossTax],
    [F.otherStateCredit, ostc],
    [F.marriagePenaltyCredit, marriage],
    [F.otherCredits, otherCredits],
    [F.totalCredits, totalCredits],
    [F.netTax, s.totalTaxCents],
    [F.withholding, withholding],
    [F.estimatedPayments, sumSafeCents([s.estimatedPaymentsCents, refundableExcess])],
    [F.totalPayments, totalPayments],
    [F.overpayment, s.refundCents],
    [F.appliedToNextYear, 0],
    [F.veteransContribution, 0],
    [F.wildlifeContribution, 0],
    [F.treesContribution, 0],
    [F.contributionsTotal31, 0],
    [F.refund, s.refundCents],
    [F.taxDue, s.amountOwedCents],
    [F.penalty, 0],
    [F.interest, 0],
    [F.penaltyInterestTotal34, 0],
    [F.veteransContribution35, 0],
    [F.wildlifeContribution35, 0],
    [F.treesContribution35, 0],
    [F.contributionsTotal35, 0],
    [F.balanceDue, s.amountOwedCents],
    [F.underpaidInterest, 0],
  ]);
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.jointCheckbox]: isJoint(input),
      [F.separateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: isQss(input),
    },
    warnings,
  };
}

const riCentsField = (dollarsField: string): string => {
  const index = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, index)}-00[0]`;
};

function splitMoney(cents: number): [string, string] {
  const magnitude = Math.abs(cents);
  const dollars = Math.trunc(magnitude / 100);
  const dollarsText = cents < 0 ? `-${dollars}` : String(dollars);
  return [dollarsText, String(magnitude % 100).padStart(2, "0")];
}

function riMoney(text: Record<string, string>, dollarsField: string, cents: number, includeCentsPart = true): void {
  const [dollars, centsPart] = splitMoney(cents);
  text[dollarsField] = dollars;
  if (includeCentsPart) text[riCentsField(dollarsField)] = centsPart;
}

export function mapRiRi1040Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = RI_RI1040_FIELDS;
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const riAgi = lineOf(s, "1");
  const treasury = lineOf(s, "1t");
  const ssSubtraction = lineOf(s, "1s");
  const pensionSubtraction = lineOf(s, "1r");
  const deduction = lineOf(s, "4");
  const exemption = lineOf(s, "6");
  const ostc = otherStateCreditCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const cdccApplied = lineOf(s, "8b");
  const eitcFull = lineOf(s, "14b");
  const refundableExcess = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const eitcApplied = Math.max(0, sumSafeCents([eitcFull, -refundableExcess]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess, ptetTotal]);
  const totalCredits9d = sumSafeCents([cdccApplied, ostc, eitcApplied]);
  const tariffTax = sumSafeCents([prePtetTax, totalCredits9d]);
  const taxAfterCredits = prePtetTax;
  const fedCdcc = r.federal.childAndDependentCareCreditCents ?? 0;
  const math = makeLineMath(r.federal.roundingMode);
  const tentativeFedCredit = math.applyRationalRate(fedCdcc, 25n, 100n);
  const maxFedCredit = Math.min(tariffTax, tentativeFedCredit);
  const taxLessFedCredit = sumSafeCents([tariffTax, -maxFedCredit]);
  const sch2 = riScheduleIiAmounts(s, taxLessFedCredit, riAgi, ostc, math);
  const deps = depCount(input);
  const exemptionCount = (joint ? 2 : 1) + deps;
  const filerBoxes = joint ? 2 : 1;
  const warnings: string[] = [];
  if (eitcApplied > 0) {
    warnings.push(
      "RI_EITC_BUNDLED: The applied portion of the Rhode Island earned income credit is included in Line 9c other credits on this PDF export (Line 14d shows only any refundable excess, while Schedule EIC shows the full credit); verify Lines 9c and 14d before filing.",
    );
  }
  if (withholding > 0) {
    warnings.push(
      "RI_SCHEDULE_W_DETAIL_UNMAPPED: Rhode Island withholding is entered only as the Schedule W total on this PDF export (withholding-by-source detail lines are not filled); verify Schedule W before filing.",
    );
  }
  if (deps > 0) {
    warnings.push(
      "RI_SCHEDULE_E_DETAIL_UNMAPPED: Exemptions for dependents are counted on this PDF export (page 5 summary and page 1 exemption count) but Schedule E dependent detail lines are not filled; verify Schedule E before filing.",
    );
  }
  if (sch2.multiState && ostc > 0) {
    warnings.push(
      "RI_SCHEDULE_II_MULTI_STATE_SUMMARY: Credits for income tax paid to multiple other states are combined into one summary amount on this PDF export (Schedule II line 29 equals the Line 9b total, only the first other-state abbreviation is shown, and lines 24, 26, and 27 are blank); complete Schedule II from each other state's return before filing.",
    );
  } else if (sch2.summaryOnly) {
    warnings.push(
      "RI_SCHEDULE_II_SUMMARY_ONLY: The Rhode Island other-state credit on this PDF export is a summary amount only (Schedule II line 29 equals the Line 9b credit and lines 24, 26, and 27 are blank because the calculated credit does not reconcile to the Schedule II formula from explicit double-taxed income by state); complete Schedule II from the other state's return before filing.",
    );
  }
  if (treasury > 0 || ssSubtraction > 0 || pensionSubtraction > 0) {
    warnings.push(
      "RI_MODIFICATIONS_BUNDLED: U.S. Treasury interest, Social Security, and pension subtractions are combined into the Line 2 net modifications amount on this PDF export (with Schedule M) so Line 3 equals Rhode Island AGI; verify Schedule M before filing.",
    );
  }
  const text: Record<string, string> = {};
  const money: ReadonlyArray<readonly [string, number]> = [
    [F.federalAgi, fedAgi],
    [F.netModifications, sumSafeCents([riAgi, -fedAgi])],
    [F.modifiedAgi, riAgi],
    [F.standardDeduction, deduction],
    [F.afterDeduction, Math.max(0, sumSafeCents([riAgi, -deduction]))],
    [F.exemptionAmount, exemption],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.incomeTax, tariffTax],
    [F.federalCredit9a, cdccApplied],
    [F.otherStateCredit9b, ostc],
    [F.otherCredits9c, eitcApplied],
    [F.totalCredits9d, totalCredits9d],
    [F.taxAfterCredits, taxAfterCredits],
    [F.recapture, 0],
    [F.contributions, 0],
    [F.useTax, 0],
    [F.mandatePenalty, 0],
    [F.totalTax13a, prePtetTax],
    [F.totalTax13b, prePtetTax],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.propertyTaxRelief, 0],
    [F.eitcPayment14d, refundableExcess],
    [F.leadPaintCredit, 0],
    [F.otherPayments, ptetTotal],
    [F.totalPayments, totalPayments],
    [F.previouslyIssued, 0],
    [F.netPayments, totalPayments],
    [F.amountDue15a, s.amountOwedCents],
    [F.underestimatingInterest, 0],
    [F.totalAmountDue, s.amountOwedCents],
    [F.amountOverpaid, s.refundCents],
    [F.refund, s.refundCents],
    [F.appliedToNextYear, 0],
    [F.sch1Tax19, tariffTax],
    [F.sch1FedCdcc20, fedCdcc],
    [F.sch1Tentative21, tentativeFedCredit],
    [F.sch1MaxCredit22, maxFedCredit],
    [F.sch2TaxLess23, taxLessFedCredit],
    [F.sch2ModifiedAgi25, riAgi],
    [F.checkoffTotal38, 0],
    [F.schEicFed39, r.federal.earnedIncomeCreditCents ?? 0],
    [F.schEicRi41, eitcFull],
  ];
  for (const [field, cents] of money) riMoney(text, field, cents, field !== F.totalTax13b);
  text[F.totalTax13bCents] = splitMoney(prePtetTax)[1];
  if (!sch2.summaryOnly) {
    riMoney(text, F.sch2OtherStateIncome24, sch2.otherStateIncomeCents);
    riMoney(text, F.sch2TentativeCredit27, sch2.tentativeCreditCents);
    text[F.sch2Ratio26] = sch2.ratioText;
  }
  riMoney(text, F.sch2TaxPaid28, sch2.taxPaidCents);
  riMoney(text, F.sch2MaxCredit29, sch2.maxCreditCents);
  text[F.sch2StateAbbrev28] = sch2.abbrevText;
  const [swDollars, swCents] = splitMoney(withholding);
  text[F.scheduleWTotal] = swDollars;
  text[F.scheduleWTotalCents] = swCents;
  text[F.exemptionCount] = String(exemptionCount);
  text[F.summaryLine3] = String(filerBoxes);
  text[F.summaryLine4a] = String(deps);
  text[F.summaryLine4b] = "0";
  text[F.summaryLine4c] = "0";
  text[F.summaryLine5] = String(exemptionCount);
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.jointCheckbox]: joint,
      [F.separateCheckbox]: input.filingStatus === "mfs",
      [F.headCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: isQss(input),
      [F.useTaxCertifyCheckbox]: false,
      [F.yourselfCheckbox]: true,
      [F.spouseCheckbox]: joint,
    },
    warnings,
  };
}
