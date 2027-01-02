import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { StateResidency, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { deFieldsForYear, dePitResFieldForYear } from "./de-acroform-fields.js";
import { otherStateCreditCentsOf, stateLineCents, wholeDollarDigits } from "./state-field-map-kit.js";
import { dePitResRadios, vtIn111Radios } from "./state-radio-maps.js";

export const DE_PIT_RES_FIELDS = {
  taxpayerId: "taxPayerID",
  spouseTaxpayerId: "spouseTaxpayerID",
  federalAgi: "ln01ColB",
  stateLocalInterest: "ln02ColB",
  fiduciaryAdjustment: "ln03ColB",
  totalAdditions: "ln04ColB",
  treasuryInterest: "ln05ColB",
  pensionExclusions: "ln06ColB",
  otherSubtractions: "ln07ColB",
  socialSecurityExclusion: "ln08ColB",
  section529: "ln08bColB",
  totalSubtractions: "ln09ColB",
  afterSubtractions: "ln10ColB",
  age60Exclusion: "ln11ColB",
  delawareAgi: "ln12ColB",
  itemizedScheduleA: "ln13ColB",
  foreignTaxes: "ln14ColB",
  charitableMileage: "ln15ColB",
  laborDues: "ln16ColB",
  itemizedSubtotal: "ln17ColB",
  pitCrsAdjustment: "ln18ColB",
  netItemized: "ln19ColB",
  standardOrItemized: "ln20ColB",
  additionalStandard: "ln21ColB",
  totalDeductions: "ln22ColB",
  taxableIncome: "ln23ColB",
  taxLiability: "ln24ColB",
  lumpSumTax: "ln25ColB",
  totalTax: "ln26ColB",
  personalCreditsExemptions: "ln27aColB",
  personalCreditsAge60: "ln27bColB",
  otherStateCredit: "ln28ColB",
  firefighterCredit: "ln29ColB",
  otherNonrefundableCredits: "ln30ColB",
  childCareCredit: "ln31ColB",
  totalNonrefundableCredits: "ln32ColB",
  balanceAfterCredits: "ln33ColB",
  earnedIncomeCredit: "ln34ColB",
  withholding: "ln35ColB",
  estimatedPayments: "ln36ColB",
  sCorpPayments: "ln37ColB",
  refundableBusinessCredits: "ln38ColB",
  capitalGainPayments: "ln39ColB",
  totalRefundableCredits: "ln40ColB",
  balanceDue: "ln41ColB",
  overpayment: "ln42ColB",
  contributions: "ln43ColB",
  appliedToNextYear: "ln44ColB",
  penaltiesInterest: "ln45ColB",
  netBalanceDue: "ln46ColB",
  netRefund: "ln47ColB",
  exemptionCount: "ln27aNoOfExemptionsColB",
  age60BoxCount: "ln27bnumberBoxesChecked",
  age60SelfCheckbox: "ln27bChkBoxSelfOver65",
  age60SpouseCheckbox: "ln27bChkBoxSpouseOver65",
} as const;

const pitRes2026 = deFieldsForYear(DE_PIT_RES_FIELDS, (field) => dePitResFieldForYear(field, 2026));

export function dePitResFieldsForYear(taxYear?: number) {
  return (taxYear ?? 2025) >= 2026 ? pitRes2026 : DE_PIT_RES_FIELDS;
}

export const VT_IN111_FIELDS = {
  federalAgi: "Line1",
  netModifications: "Line2",
  vtAgiWithModifications: "Line3",
  standardDeduction: "Line4",
  exemptionsSelf: "Line5a",
  exemptionsSpouse: "Line5b",
  exemptionsDependents: "Line5c",
  exemptionsTotal: "Line5d",
  personalExemptionAmount: "Line5e",
  totalExemptionsDeduction: "Line6",
  taxableIncome: "Line7",
  taxBeforeAdjustment: "Line8",
  netTaxAdjustment: "Line9",
  taxWithAdjustment: "Line10",
  charitableContributionInput: "Line11",
  charitableFivePercent: "Line12",
  charitableDeduction: "Line13",
  taxAfterCharity: "Line14",
  incomeAdjustmentWhole: "Line15-a",
  incomeAdjustmentFraction: "Line15-b",
  adjustedTax: "Line16",
  otherStateCredit: "Line17",
  vermontCredits: "Line18",
  totalCredits: "Line19",
  taxAfterCredits: "Line20",
  childCareContributions: "Line21",
  useTax: "Line22",
  noUseTaxCheckbox: "Line22-NoUseTax",
  totalTaxes: "Line23",
  contributionsVeterans: "Lind24a",
  contributionsGreenUp: "Line24b",
  contributionsWildlife: "Line24c",
  contributionsChildrensTrust: "Line24d",
  contributionsTotal: "Line24e",
  totalWithContributions: "Line25",
  withholding: "Line26a",
  estimatedPayments: "Line26b",
  refundableCredits: "Line26c",
  realEstateWithholding: "Line26d",
  nonresidentEstimated: "Line26e",
  totalPayments: "Line26f",
  overpayment: "Line27",
  refundToNextYear: "Line28a",
  refundToPropertyTax: "Line28b",
  refund: "Line29",
  taxDueBeforePenalty: "Line30",
  penaltyInterest: "Line31",
  amountDue: "Line32",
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

export function mapDePitResFields(input: TaxReturnInputDraft, s: StateReturnResult, r: TaxCalculationResult): FormFieldValues {
  const F = dePitResFieldsForYear(input.taxYear);
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const deAgi = lineOf(s, "1");
  const treasury = lineOf(s, "1t");
  const ssCents = r.federal.socialSecurityTaxableCents ?? 0;
  const refund = lineOf(s, "REFUND-SUB");
  const deduction = lineOf(s, "20");
  const itemizing = (s.lines.find((row) => row.line === "20")?.label ?? "").includes("itemized");
  const appliedPersonalCredit = lineOf(s, "27");
  const cdccApplied = lineOf(s, "29");
  const eitcTotal = lineOf(s, "30");
  const ostc = otherStateCreditCentsOf(s);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const eitcApplied = Math.max(0, sumSafeCents([eitcTotal, -refundableExcess]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments40 = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess]);
  const grossTax = sumSafeCents([s.totalTaxCents, appliedPersonalCredit, cdccApplied, eitcApplied, ostc]);
  const totalNonrefundable = sumSafeCents([appliedPersonalCredit, ostc, cdccApplied]);
  const balance33 = sumSafeCents([grossTax, -totalNonrefundable]);
  const pensionPlug = Math.max(0, sumSafeCents([fedAgi, -treasury, -ssCents, -refund, -deAgi]));
  const seniors65 = (isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (joint && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const standardBase = joint ? 650_000 : 325_000;
  const additionalStandard = itemizing ? 0 : sumSafeCents([deduction, -standardBase]);
  const age60Primary = isPrimaryAtLeastAge(input, 60);
  const age60Spouse = joint && isSpouseAtLeastAge(input, 60);
  const age60Count = (age60Primary ? 1 : 0) + (age60Spouse ? 1 : 0);
  const exemptionCount = (joint ? 2 : 1) + depCount(input);
  const exemptionCredit = Math.min(appliedPersonalCredit, exemptionCount * 11_000);
  const age60Credit = sumSafeCents([appliedPersonalCredit, -exemptionCredit]);
  const warnings: string[] = [];
  if (pensionPlug > 0) {
    warnings.push(
      "DE_PENSION_BUNDLED: Delaware pension/retirement exclusions are entered as a single reconciling amount on Line 6 of this PDF export (with taxable Social Security on Line 8a); verify the Line 6 exclusion worksheet before filing.",
    );
  }
  if (itemizing) {
    warnings.push(
      "DE_ITEMIZED_BUNDLED: Delaware net itemized deductions are entered on Lines 13, 17, and 19 of this PDF export as a single Schedule A total; attach Form PIT-RSA before filing.",
    );
  }
  if (refundableExcess > 0) {
    warnings.push(
      "DE_EITC_REFUNDABLE_BUNDLED: The refundable excess of the Delaware earned income credit is included in Line 40 Total Refundable Credits on this PDF export instead of a separate refundable-credit line; verify Line 34 before filing.",
    );
  }
  if (seniors65 > 0 && !itemizing) {
    warnings.push(
      "DE_SENIOR_STANDARD_BUNDLED: The $2,500-per-senior additional standard deduction is included in the Line 21 amount on this PDF export; verify the Line 21 boxes before filing.",
    );
  }
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.stateLocalInterest, 0],
    [F.fiduciaryAdjustment, 0],
    [F.totalAdditions, fedAgi],
    [F.treasuryInterest, treasury],
    [F.pensionExclusions, pensionPlug],
    [F.otherSubtractions, refund],
    [F.socialSecurityExclusion, ssCents],
    [F.section529, 0],
    [F.totalSubtractions, sumSafeCents([treasury, pensionPlug, refund, ssCents])],
    [F.afterSubtractions, deAgi],
    [F.age60Exclusion, 0],
    [F.delawareAgi, deAgi],
    [F.itemizedScheduleA, itemizing ? deduction : 0],
    [F.foreignTaxes, 0],
    [F.charitableMileage, 0],
    [F.laborDues, 0],
    [F.itemizedSubtotal, itemizing ? deduction : 0],
    [F.pitCrsAdjustment, 0],
    [F.netItemized, itemizing ? deduction : 0],
    [F.standardOrItemized, itemizing ? deduction : standardBase],
    [F.additionalStandard, additionalStandard],
    [F.totalDeductions, deduction],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.taxLiability, grossTax],
    [F.lumpSumTax, 0],
    [F.totalTax, grossTax],
    [F.personalCreditsExemptions, exemptionCredit],
    [F.personalCreditsAge60, age60Credit],
    [F.otherStateCredit, ostc],
    [F.firefighterCredit, 0],
    [F.otherNonrefundableCredits, 0],
    [F.childCareCredit, cdccApplied],
    [F.totalNonrefundableCredits, totalNonrefundable],
    [F.balanceAfterCredits, balance33],
    [F.earnedIncomeCredit, eitcApplied],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.sCorpPayments, 0],
    [F.refundableBusinessCredits, 0],
    [F.capitalGainPayments, 0],
    [F.totalRefundableCredits, totalPayments40],
    [F.balanceDue, s.amountOwedCents],
    [F.overpayment, s.refundCents],
    [F.contributions, 0],
    [F.appliedToNextYear, 0],
    [F.penaltiesInterest, 0],
    [F.netBalanceDue, s.amountOwedCents],
    [F.netRefund, s.refundCents],
  ]);
  text[F.exemptionCount] = String(exemptionCount);
  text[F.age60BoxCount] = String(age60Count);
  return {
    text,
    checkboxes: { [F.age60SelfCheckbox]: age60Primary, [F.age60SpouseCheckbox]: age60Spouse },
    radios: dePitResRadios(input, itemizing, eitcTotal, refundableExcess),
    warnings,
  };
}

export function mapVtIn111Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  residency?: StateResidency,
): FormFieldValues {
  const F = VT_IN111_FIELDS;
  const joint = isJoint(input);
  const fedAgi = r.federal.agiCents;
  const vtAgi = lineOf(s, "1");
  const deduction = lineOf(s, "4");
  const exemptionAmount = lineOf(s, "5");
  const ltcgExclusion = lineOf(s, "6");
  const ostc = otherStateCreditCentsOf(s);
  const refundableExcess = s.refundableCreditsCents ?? 0;
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess]);
  const childCareContribution = Math.min(lineOf(s, "21"), s.totalTaxCents);
  const grossTax = Math.max(0, sumSafeCents([s.totalTaxCents, ostc, -childCareContribution]));
  const withModifications = sumSafeCents([vtAgi, -ltcgExclusion]);
  const netModifications = sumSafeCents([withModifications, -fedAgi]);
  const deps = depCount(input);
  const exemptionsSelf = 1;
  const exemptionsSpouse = joint ? 1 : 0;
  const warnings: string[] = [];
  const vtCtcChildren = (input.federalDependentCredits?.dependents ?? []).filter(
    (dep) => dep.age !== undefined && dep.age <= (input.taxYear >= 2025 ? 6 : 5),
  ).length;
  const vtCtcBaseCents = 100_000 * vtCtcChildren;
  const vtCtcReductionCents =
    vtCtcBaseCents > 0 && vtAgi > 12_500_000 ? Math.min(vtCtcBaseCents, Math.ceil((vtAgi - 12_500_000) / 100_000) * 2_000) : 0;
  const vtCtcPresent = vtCtcBaseCents > vtCtcReductionCents;
  const tentativeCdccCents = input.taxYear >= 2026 ? (r.federal.form2441?.tentativeCreditCents ?? 0) : 0;
  const includeResidentCredits = residency?.residency !== "nonresident";
  const creditsPresent =
    (includeResidentCredits &&
      ((r.federal.earnedIncomeCreditCents ?? 0) > 0 ||
        (r.federal.childAndDependentCareCreditCents ?? 0) > 0 ||
        tentativeCdccCents > 0 ||
        vtCtcPresent)) ||
    refundableExcess > 0 ||
    (input.scheduleA?.charitableCashCents ?? 0) + (input.scheduleA?.charitableNonCashCents ?? 0) > 0 ||
    (input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) > 0;
  if (creditsPresent) {
    warnings.push(
      "VT_CREDITS_BUNDLED: Vermont refundable/nonrefundable credits and the charitable contribution credit are bundled into the Line 8 tax amount on this PDF export (with excess refundable credits on Line 26c); verify Schedules IN-112/IN-119 before filing.",
    );
  }
  if (ltcgExclusion > 0) {
    warnings.push(
      "VT_LTCG_BUNDLED: The Vermont capital-gain exclusion is included in the Line 2 net modifications amount on this PDF export so Line 7 equals Vermont taxable income; verify Schedule IN-112 before filing.",
    );
  }
  if (lineOf(s, "21") > childCareContribution) {
    warnings.push(
      "VT_CHILDCARE_CONTRIBUTION_CAPPED: The self-employed child care contribution exceeds the Vermont tax after credits, so only part of it is shown on Line 21 of this PDF export; the remainder is bundled into Line 8.",
    );
  }
  const text = pairs([
    [F.federalAgi, fedAgi],
    [F.vtAgiWithModifications, withModifications],
    [F.standardDeduction, deduction],
    [F.personalExemptionAmount, exemptionAmount],
    [F.totalExemptionsDeduction, sumSafeCents([deduction, exemptionAmount])],
    [F.taxableIncome, s.taxableIncomeCents],
    [F.taxBeforeAdjustment, grossTax],
    [F.netTaxAdjustment, 0],
    [F.taxWithAdjustment, grossTax],
    [F.charitableContributionInput, 0],
    [F.charitableFivePercent, 0],
    [F.charitableDeduction, 0],
    [F.taxAfterCharity, grossTax],
    [F.adjustedTax, grossTax],
    [F.otherStateCredit, ostc],
    [F.vermontCredits, 0],
    [F.totalCredits, ostc],
    [F.taxAfterCredits, sumSafeCents([s.totalTaxCents, -childCareContribution])],
    [F.childCareContributions, childCareContribution],
    [F.useTax, 0],
    [F.totalTaxes, s.totalTaxCents],
    [F.contributionsVeterans, 0],
    [F.contributionsGreenUp, 0],
    [F.contributionsWildlife, 0],
    [F.contributionsChildrensTrust, 0],
    [F.contributionsTotal, 0],
    [F.totalWithContributions, s.totalTaxCents],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.refundableCredits, refundableExcess],
    [F.realEstateWithholding, 0],
    [F.nonresidentEstimated, 0],
    [F.totalPayments, totalPayments],
    [F.overpayment, s.refundCents],
    [F.refundToNextYear, 0],
    [F.refundToPropertyTax, 0],
    [F.refund, s.refundCents],
    [F.taxDueBeforePenalty, s.amountOwedCents],
    [F.penaltyInterest, 0],
    [F.amountDue, s.amountOwedCents],
  ]);
  text[F.netModifications] = w(netModifications);
  text[F.exemptionsSelf] = String(exemptionsSelf);
  text[F.exemptionsSpouse] = String(exemptionsSpouse);
  text[F.exemptionsDependents] = String(deps);
  text[F.exemptionsTotal] = String(exemptionsSelf + exemptionsSpouse + deps);
  text[F.incomeAdjustmentWhole] = "100";
  text[F.incomeAdjustmentFraction] = "0000";
  return { text, checkboxes: { [F.noUseTaxCheckbox]: true }, radios: vtIn111Radios(input, residency), warnings };
}
