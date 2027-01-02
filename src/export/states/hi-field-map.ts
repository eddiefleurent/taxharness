import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import {
  muniAddbackCentsOf,
  otherStateCreditCentsOf,
  ptetAddbackCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditCarryforwardCentsOf,
  stateLineCents,
  wholeDollarDigits as w,
} from "./state-field-map-kit.js";

export const HI_N11_FIELDS = {
  federalAgi: "7",
  additionsWages: "8",
  additionsBonds: "9",
  additionsOther: "10",
  totalAdditions: "11",
  line12: "12",
  pensionSubtraction: "13",
  socialSecuritySubtraction: "14",
  otherSubtractions: "18",
  totalSubtractions: "19",
  hiAgi: "20",
  totalItemized: "22",
  standardDeduction: "23",
  afterDeduction: "24",
  exemptionAmount: "25",
  taxableIncome: "26",
  tax: "27",
  capitalGainAmount: "27a",
  foodExciseCredit: "28",
  rentersCredit: "29",
  cdccCredit: "30",
  restraintCredit: "31",
  scheduleCrRefundable: "32",
  totalRefundableCredits: "33",
  adjustedTax: "34",
  nonrefundableCredits: "35",
  balance: "36",
  withholding: "37",
  estimatedPayments: "38",
  appliedFromPriorYear: "39",
  extensionPaid: "40",
  totalPayments: "41",
  overpaid: "42",
  contributions: "44",
  refundAfterContributions: "45",
  appliedToNextYear: "46",
  refund: "47a",
  amountOwed: "48",
  paymentAmount: "49",
  penalty: "50",
  seniorCount: "6ab",
  dependentsChildrenCount: "6c",
  dependentsOtherCount: "6d",
  exemptionCount: "6e",
  singleCheckbox: "1",
  mfjCheckbox: "2",
  mfsCheckbox: "3",
  hohCheckbox: "4",
  qssCheckbox: "5",
  yourselfCheckbox: "6a_yourself",
  yourself65Checkbox: "6a_65plus",
  spouseCheckbox: "6b_spouse",
  spouse65Checkbox: "6b_65plus",
  claimedAsDependentCheckbox: "claimed_dep_box",
  blindYourselfCheckbox: "25_yourself",
  blindSpouseCheckbox: "25_spouse",
  taxTableCheckbox: "27_box1",
  taxRateCheckbox: "27_box2",
  capitalGainCheckbox: "27_box3",
} as const;

export const HI_N11_CHECKBOXES: readonly string[] = [
  HI_N11_FIELDS.singleCheckbox,
  HI_N11_FIELDS.mfjCheckbox,
  HI_N11_FIELDS.mfsCheckbox,
  HI_N11_FIELDS.hohCheckbox,
  HI_N11_FIELDS.qssCheckbox,
  HI_N11_FIELDS.yourselfCheckbox,
  HI_N11_FIELDS.yourself65Checkbox,
  HI_N11_FIELDS.spouseCheckbox,
  HI_N11_FIELDS.spouse65Checkbox,
  HI_N11_FIELDS.claimedAsDependentCheckbox,
  HI_N11_FIELDS.blindYourselfCheckbox,
  HI_N11_FIELDS.blindSpouseCheckbox,
  HI_N11_FIELDS.taxTableCheckbox,
  HI_N11_FIELDS.taxRateCheckbox,
  HI_N11_FIELDS.capitalGainCheckbox,
];

const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const isQss = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;

function pairs(list: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  return Object.fromEntries(list.map(([field, cents]) => [field, w(cents)]));
}

export const hiN11AdditionsCents = (s: StateReturnResult): number =>
  sumSafeCents([muniAddbackCentsOf(s), ptetAddbackCentsOf(s), stateLineCents(s, "IRC129-ADD") ?? 0]);

export function mapHiN11Fields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = HI_N11_FIELDS;
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const treasury = lineOf(s, "Sub");
  const pension = lineOf(s, "13");
  const ssSubtraction = Math.max(0, r.federal.socialSecurityTaxableCents ?? 0);
  const deduction = lineOf(s, "SD");
  const exemption = lineOf(s, "PE");
  const hiAgi = lineOf(s, "20");
  const muniAddback = muniAddbackCentsOf(s);
  const ptetAddback = ptetAddbackCentsOf(s);
  const dependentCareAddback = lineOf(s, "IRC129-ADD");
  const otherAdditions = sumSafeCents([ptetAddback, dependentCareAddback]);
  const totalAdditions = hiN11AdditionsCents(s);
  const ptetCredit = ptetCreditAppliedCentsOf(s);
  const line12 = sumSafeCents([fedAgi, totalAdditions]);
  const totalSubtractions = Math.max(sumSafeCents([pension, ssSubtraction, treasury]), sumSafeCents([line12, -hiAgi]));
  const printedHiAgi = sumSafeCents([line12, -totalSubtractions]);
  const otherSubtractions = sumSafeCents([totalSubtractions, -pension, -ssSubtraction]);
  const itemized = (s.lines.find((row) => row.line === "SD")?.label ?? "").toLowerCase().includes("itemized");
  const foodCredit = lineOf(s, "FE");
  const eitc = lineOf(s, "EITC");
  const cdcc = lineOf(s, "CDCC");
  const refundableClaimed = sumSafeCents([foodCredit, eitc, cdcc]);
  const appliedRefundable = Math.max(0, sumSafeCents([refundableClaimed, -(s.refundableCreditsCents ?? 0)]));
  const ostc = otherStateCreditCentsOf(s);
  const grossTax = sumSafeCents([s.totalTaxCents, appliedRefundable, ostc, ptetCredit]);
  const adjustedTax = sumSafeCents([grossTax, -refundableClaimed]);
  const nonrefundableCredits = sumSafeCents([ostc, ptetCredit]);
  const balance = sumSafeCents([adjustedTax, -nonrefundableCredits]);
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents]);
  const overpaid = Math.max(0, sumSafeCents([totalPayments, -balance]));
  const depsList = input.federalDependentCredits?.dependents ?? [];
  const deps = depsList.length;
  const childrenCount = depsList.filter((dep) => dep.qualifyingChildUnder17 === true || (dep.age !== undefined && dep.age < 19)).length;
  const otherDepsCount = Math.max(0, deps - childrenCount);
  const primaryClaimable = input.primaryClaimable === true;
  const spouseClaimable = joint && input.spouseClaimable === true;
  const claimedAsDependent = Boolean(primaryClaimable || spouseClaimable);
  const yourselfChecked = !primaryClaimable;
  const primary65Checked = !primaryClaimable && isPrimaryAtLeastAge(input, 65);
  const spouseChecked = joint && !spouseClaimable;
  const spouse65Checked = joint && !spouseClaimable && isSpouseAtLeastAge(input, 65);
  const count6ab = (yourselfChecked ? 1 : 0) + (primary65Checked ? 1 : 0) + (spouseChecked ? 1 : 0) + (spouse65Checked ? 1 : 0);
  const capGainApplies = lineOf(s, "CG") > 0;
  const rateScheduleApplies = s.taxableIncomeCents > 0 && !capGainApplies;
  const warnings: string[] = [];
  if (treasury > 0) {
    warnings.push(
      "HI_TREASURY_BUNDLED: U.S. Treasury interest subtracted from Hawaii AGI is included in line 18 other subtractions on this PDF export (Form N-11 has no separate Treasury-interest line); verify lines 18 through 20 before filing.",
    );
  }
  if (eitc > 0) {
    warnings.push(
      "HI_EITC_BUNDLED: The Hawaii earned income credit is included in line 32 total refundable credits from Schedule CR on this PDF export; verify Schedule CR before filing.",
    );
  }
  if (itemized) {
    warnings.push(
      "HI_ITEMIZED_DETAIL_UNMAPPED: Hawaii itemized deductions are entered only as the line 22 total on this PDF export (Worksheet A detail lines 21a-21f are not filled); verify Worksheets A-1 through A-6 before filing.",
    );
  }
  if (capGainApplies) {
    warnings.push(
      "HI_CAPITAL_GAIN_WORKSHEET_UNMAPPED: The Hawaii capital-gains tax savings is reflected in line 27 tax on this PDF export but the Capital Gains Tax Worksheet (line 27a) is not filled; verify the worksheet before filing.",
    );
  }
  if (claimedAsDependent) {
    warnings.push(
      "HI_CLAIMED_AS_DEPENDENT: A filer on this return is claimed as a dependent on another return, so the Form N-11 Yourself/Spouse exemption boxes are unchecked and the claimed-as-dependent box is checked on this PDF export; verify line 6 before filing.",
    );
  }
  if (otherDepsCount > 0 || depsList.some((dep) => dep.qualifyingChildUnder17 === undefined && dep.age === undefined)) {
    warnings.push(
      "HI_DEPENDENT_RELATIONSHIP_UNSPECIFIED: Dependent relationship or age is unspecified for at least one dependent, so dependents are split between Form N-11 line 6c (children) and line 6d (other dependents) from qualifyingChildUnder17/age only; verify lines 6c and 6d before filing.",
    );
  }
  if (ostc > 0)
    warnings.push(
      `HI_SCHEDULE_CR_REQUIRED: Hawaii credit for income taxes paid to another state of $${w(ostc)} is entered on Form N-11 Line 35 (nonrefundable credits from Schedule CR) of this PDF export; complete and attach Schedule CR before filing.`,
    );
  if (ptetCreditCarryforwardCentsOf(s) > 0)
    warnings.push(`HI_PTET_CARRYFORWARD: $${w(ptetCreditCarryforwardCentsOf(s))} unused Hawaii PTET credit carries forward.`);
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.additionsWages, 0],
    [F.additionsBonds, muniAddback],
    [F.additionsOther, otherAdditions],
    [F.totalAdditions, totalAdditions],
    [F.line12, line12],
    [F.pensionSubtraction, pension],
    [F.socialSecuritySubtraction, ssSubtraction],
    [F.otherSubtractions, otherSubtractions],
    [F.totalSubtractions, totalSubtractions],
    [F.hiAgi, printedHiAgi],
    [F.totalItemized, itemized ? deduction : 0],
    [F.standardDeduction, itemized ? 0 : deduction],
    [F.afterDeduction, sumSafeCents([printedHiAgi, -deduction])],
    [F.exemptionAmount, exemption],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.tax, grossTax],
    [F.capitalGainAmount, 0],
    [F.foodExciseCredit, foodCredit],
    [F.rentersCredit, 0],
    [F.cdccCredit, cdcc],
    [F.restraintCredit, 0],
    [F.scheduleCrRefundable, eitc],
    [F.totalRefundableCredits, refundableClaimed],
    [F.adjustedTax, adjustedTax],
    [F.nonrefundableCredits, nonrefundableCredits],
    [F.balance, balance],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.appliedFromPriorYear, 0],
    [F.extensionPaid, 0],
    [F.totalPayments, totalPayments],
    [F.overpaid, overpaid],
    [F.contributions, 0],
    [F.refundAfterContributions, s.refundCents],
    [F.appliedToNextYear, 0],
    [F.refund, s.refundCents],
    [F.amountOwed, s.amountOwedCents],
    [F.paymentAmount, s.amountOwedCents],
    [F.penalty, 0],
  ]);
  text[F.seniorCount] = String(count6ab);
  text[F.dependentsChildrenCount] = String(childrenCount);
  text[F.dependentsOtherCount] = String(otherDepsCount);
  text[F.exemptionCount] = String(count6ab + childrenCount + otherDepsCount);
  return {
    text,
    checkboxes: {
      [F.singleCheckbox]: input.filingStatus === "single",
      [F.mfjCheckbox]: joint,
      [F.mfsCheckbox]: input.filingStatus === "mfs",
      [F.hohCheckbox]: input.filingStatus === "hoh",
      [F.qssCheckbox]: isQss(input),
      [F.yourselfCheckbox]: yourselfChecked,
      [F.yourself65Checkbox]: primary65Checked,
      [F.spouseCheckbox]: spouseChecked,
      [F.spouse65Checkbox]: spouse65Checked,
      [F.claimedAsDependentCheckbox]: claimedAsDependent,
      [F.blindYourselfCheckbox]: !primaryClaimable && input.primaryBlind === true,
      [F.blindSpouseCheckbox]: joint && !spouseClaimable && input.spouseBlind === true,
      [F.taxTableCheckbox]: !rateScheduleApplies && !capGainApplies,
      [F.taxRateCheckbox]: rateScheduleApplies,
      [F.capitalGainCheckbox]: capGainApplies,
    },
    warnings,
  };
}
