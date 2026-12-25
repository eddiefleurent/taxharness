import { taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { ms80105Checkboxes } from "./state-checkbox-maps.js";
import {
  otherStateCreditCentsOf,
  ptetCreditAppliedCentsOf,
  ptetCreditRefundableCentsOf,
  ptetCreditTotalCentsOf,
  type StateAmendmentFieldInput,
  stateAdditionsCentsOf,
  stateLineCents,
  wholeDollarDigits,
} from "./state-field-map-kit.js";

const w = wholeDollarDigits;
const lineOf = (s: StateReturnResult, n: string): number => stateLineCents(s, n) ?? 0;
const isJoint = (input: TaxReturnInputDraft): boolean => input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
const depCount = (input: TaxReturnInputDraft): number => input.federalDependentCredits?.dependents?.length ?? 0;

function pairs(pairsList: ReadonlyArray<readonly [string, number]>): Record<string, string> {
  const text: Record<string, string> = {};
  for (const [field, cents] of pairsList) text[field] = w(cents);
  return text;
}

export const MS_80105_FIELDS = {
  dependsTotalLine7: "TotalDependents",
  taxpayerOver65Checkbox: "TaxpayerOver65",
  taxpayerBlindCheckbox: "TaxpayerBlind",
  spouseOver65Checkbox: "SpouseOver65",
  spouseBlindCheckbox: "SpouseBlind",
  dependentsPlusBoxesLine9: "Total dependents line 7 plus number of boxes checked line 8",
  dependentBonusLine10: "Line10",
  filingStatusExemptionLine11: "Line11",
  totalExemptionsLine12: "Line12",
  msAgiTaxpayer: "13A",
  msAgiSpouse: "13B",
  deductionTaxpayer: "14A",
  deductionSpouse: "14B",
  exemptionsTaxpayer: "15A",
  exemptionsSpouse: "15B",
  taxableTaxpayer: "16A",
  taxableSpouse: "16B",
  taxBeforeCredits: "17",
  otherStateCredit: "18",
  otherCredits: "19",
  netIncomeTax: "20",
  useTax: "21",
  catastropheTax: "22",
  totalTax: "23",
  withholding: "24",
  estimatedPayments: "25",
  passThroughCredit: "26",
  amendedPayments: "27",
  totalPayments: "28",
  overpayment: "29",
  interestPenaltyOverpayment: "30",
  adjustedOverpayment: "31",
  appliedToNextYear: "32",
  voluntaryContribution: "33",
  refund: "34",
  balanceDue: "35",
  interestPenaltyDue: "36",
  totalDue: "37",
  otherIncomeTaxpayer: "48A",
  totalIncomeTaxpayer: "49A",
  totalIncomeSpouse: "49B",
  totalAdjustmentsTaxpayer: "65A",
  totalAdjustmentsSpouse: "65B",
  msAgiPage2Taxpayer: "66A",
  msAgiPage2Spouse: "66B",
  amendedCheckbox: "Amended",
  amendedExplanation1: "AMENDED RETURN EXPLANATION 1",
} as const;

export function mapMs80105Fields(
  input: TaxReturnInputDraft,
  s: StateReturnResult,
  r: TaxCalculationResult,
  _residency?: unknown,
  amendment?: StateAmendmentFieldInput,
): FormFieldValues {
  const F = MS_80105_FIELDS;
  const joint = isJoint(input);
  const fedAgi = lineOf(s, "1");
  const deduction = lineOf(s, "3");
  const exemptionTotal = lineOf(s, "4");
  const ostc = otherStateCreditCentsOf(s);
  const additions = stateAdditionsCentsOf(s);
  const ptetApplied = ptetCreditAppliedCentsOf(s);
  const ptetTotal = ptetCreditTotalCentsOf(s);
  const prePtetTax = sumSafeCents([s.totalTaxCents, ptetApplied]);
  const refundableExcess = Math.max(0, sumSafeCents([s.refundableCreditsCents ?? 0, -ptetCreditRefundableCentsOf(s)]));
  const withholding = sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]);
  const isAmended = amendment?.isAmended === true;
  const priorPaidCents = isAmended ? amendment.priorPaidCents : 0;
  const priorOverpaymentCents = isAmended ? amendment.priorOverpaymentCents : 0;
  const totalPayments = sumSafeCents([withholding, s.estimatedPaymentsCents, refundableExcess, ptetTotal, priorPaidCents]);
  const netPayments = sumSafeCents([totalPayments, -priorOverpaymentCents]);
  const settlementOverpayment = isAmended ? Math.max(0, sumSafeCents([netPayments, -prePtetTax])) : s.refundCents;
  const settlementBalanceDue = isAmended ? Math.max(0, sumSafeCents([prePtetTax, -netPayments])) : s.amountOwedCents;
  const grossTax = sumSafeCents([prePtetTax, ostc]);
  const derivedMsAgi = sumSafeCents([s.taxableIncomeCents, deduction, exemptionTotal]);
  const msAgiAtFedLessSubtractions = Math.max(
    0,
    sumSafeCents([
      fedAgi,
      additions,
      Math.max(0, r.federal.individualBreaks?.educatorExpenses?.deductionCents ?? 0),
      Math.max(0, r.federal.individualBreaks?.studentLoanInterest?.deductionCents ?? 0),
      -lineOf(s, "2"),
      -lineOf(s, "Ret"),
      -(r.federal.socialSecurityTaxableCents ?? 0),
    ]),
  );
  const msAgi = s.taxableIncomeCents === 0 ? Math.min(derivedMsAgi, msAgiAtFedLessSubtractions) : derivedMsAgi;
  const totalIncome = Math.max(sumSafeCents([fedAgi, additions]), msAgi);
  const adjustmentsPlug = Math.max(0, sumSafeCents([totalIncome, -msAgi]));
  const deps = depCount(input);
  const seniorPrimary = isPrimaryAtLeastAge(input, 65);
  const seniorSpouse = joint && isSpouseAtLeastAge(input, 65);
  const blindPrimary = input.primaryBlind === true;
  const blindSpouse = joint && input.spouseBlind === true;
  const boxesChecked = (seniorPrimary ? 1 : 0) + (seniorSpouse ? 1 : 0) + (blindPrimary ? 1 : 0) + (blindSpouse ? 1 : 0);
  const dependentBonus = 150_000 * (deps + boxesChecked);
  const warnings: string[] = [];
  if (adjustmentsPlug !== 0) {
    warnings.push(
      "MS_PAGE2_BUNDLED: Mississippi income and adjustments (Treasury interest, taxable Social Security, retirement subtraction, and federal add-backs) are bundled into Column A Lines 48A/65A on page 2 of this PDF export so Line 66A equals Mississippi AGI; verify page 2 before filing.",
    );
  }
  if (refundableExcess > 0) {
    warnings.push(
      "MS_REFUNDABLE_BUNDLED: Excess refundable credits are included in Line 28 total payments on this PDF export; verify Lines 24-28 before filing.",
    );
  }
  const nz = (cents: number | undefined): number => cents ?? 0;
  const hasSpouseIncome =
    (input.w2s ?? []).some((w2) => w2.owner === "spouse" && nz(w2.box1WagesCents) > 0) ||
    nz(input.spouseScheduleCNetProfitCents) !== 0 ||
    (input.scheduleCOwner === "spouse" && nz(input.scheduleCNetProfitCents) !== 0) ||
    (input.scheduleCBusinesses ?? []).some(
      (b) => b.owner === "spouse" && sumSafeCents([nz(b.grossReceiptsCents), nz(b.otherIncomeCents)]) > 0,
    ) ||
    (input.form1099Necs ?? []).some((f) => f.owner === "spouse" && nz(f.box1NonemployeeCompensationCents) > 0) ||
    (input.form1099Ks ?? []).some((f) => f.owner === "spouse" && f.isPersonalOrNonBusiness !== true && nz(f.box1aGrossAmountCents) > 0) ||
    (input.form1099Miscs ?? []).some(
      (f) =>
        miscOwner(f, { scheduleCOwner: input.scheduleCOwner ?? "primary" }) === "spouse" &&
        sumSafeCents([
          nz(f.box1RentsCents),
          nz(f.box2RoyaltiesCents),
          nz(f.box3OtherIncomeCents),
          nz(f.box5FishingBoatProceedsCents),
          nz(f.box6MedicalHealthCarePaymentsCents),
          nz(f.box8SubstitutePaymentsCents),
        ]) !== 0,
    ) ||
    (input.form1099Ints ?? []).some(
      (f) => f.owner === "spouse" && sumSafeCents([nz(f.box1InterestCents), nz(f.box3UsTreasuryInterestCents)]) > 0,
    ) ||
    (input.form1099Divs ?? []).some(
      (f) => f.owner === "spouse" && sumSafeCents([nz(f.box1aOrdinaryDividendsCents), nz(f.box2aCapitalGainDistCents)]) > 0,
    ) ||
    (input.form1099Rs ?? []).some((f) => f.owner === "spouse" && taxableAmountFor1099R(f) > 0) ||
    (input.capitalLots ?? []).some(
      (lot) =>
        lot.owner === "spouse" &&
        (sumSafeCents([nz(lot.proceedsCents), -nz(lot.costBasisCents)]) !== 0 ||
          nz(lot.washSaleDisallowedCents) !== 0 ||
          nz(lot.adjustmentCents) !== 0),
    ) ||
    (input.form1099Gs ?? []).some(
      (f) => f.owner === "spouse" && sumSafeCents([nz(f.box1UnemploymentCents), nz(f.box2StateLocalRefundCents)]) > 0,
    ) ||
    (input.formW2Gs ?? []).some((f) => f.owner === "spouse" && nz(f.box1GrossWinningsCents) > 0) ||
    (input.ssa1099s ?? []).some((f) => f.recipient === "spouse" && nz(f.box5NetBenefitsCents) > 0) ||
    (input.form1099Qs ?? []).some(
      (f) =>
        f.owner === "spouse" &&
        nz(f.box2EarningsCents) > 0 &&
        sumSafeCents([nz(f.box1GrossDistributionCents), -nz(f.qualifiedEducationExpensesCents), -nz(f.rothRolloverCents)]) > 0,
    ) ||
    (input.form1099SAs ?? []).some(
      (f) =>
        f.owner === "spouse" &&
        (sumSafeCents([
          nz(f.box1GrossDistributionCents),
          -nz(f.qualifiedMedicalExpensesCents),
          -nz(f.rolloverCents),
          -nz(f.timelyExcessContributionWithdrawalCents),
        ]) > 0 ||
          nz(f.box2EarningsOnExcessCents) > 0),
    ) ||
    (input.form4137?.employers ?? []).some(
      (e) =>
        e.owner === "spouse" &&
        sumSafeCents([nz(e.cashTipsReceivedCents), -nz(e.tipsReportedToEmployerCents), nz(e.allocatedTipsCents)]) > 0,
    ) ||
    (input.form4137?.owner === "spouse" &&
      sumSafeCents([
        nz(input.form4137.cashTipsReceivedCents),
        -nz(input.form4137.tipsReportedToEmployerCents),
        nz(input.form4137.allocatedTipsCents),
      ]) > 0) ||
    [...(input.form8919?.employers ?? []), ...(input.form8919?.entries ?? [])].some(
      (e) => e.owner === "spouse" && nz(e.totalWagesCents) > 0,
    ) ||
    (input.form8919?.owner === "spouse" && nz(input.form8919.totalWagesCents) > 0);
  if (joint && hasSpouseIncome) {
    warnings.push(
      "MS_MFJ_COLUMN_A_BUNDLED: Spouse income is bundled into Column A on Form 80-105 on this PDF export (Column B is blank) so the joint amounts reconcile; verify the spouse columns before filing.",
    );
  }
  const text = pairs([
    [F.dependentBonusLine10, dependentBonus],
    [F.filingStatusExemptionLine11, sumSafeCents([exemptionTotal, -dependentBonus])],
    [F.totalExemptionsLine12, exemptionTotal],
    [F.msAgiTaxpayer, msAgi],
    [F.msAgiSpouse, 0],
    [F.deductionTaxpayer, deduction],
    [F.deductionSpouse, 0],
    [F.exemptionsTaxpayer, exemptionTotal],
    [F.exemptionsSpouse, 0],
    [F.taxableTaxpayer, s.taxableIncomeCents],
    [F.taxableSpouse, 0],
    [F.taxBeforeCredits, grossTax],
    [F.otherStateCredit, ostc],
    [F.otherCredits, 0],
    [F.netIncomeTax, prePtetTax],
    [F.useTax, 0],
    [F.catastropheTax, 0],
    [F.totalTax, prePtetTax],
    [F.withholding, withholding],
    [F.estimatedPayments, s.estimatedPaymentsCents],
    [F.passThroughCredit, sumSafeCents([refundableExcess, ptetTotal])],
    [F.amendedPayments, priorPaidCents],
    [F.totalPayments, totalPayments],
    [F.overpayment, settlementOverpayment],
    [F.interestPenaltyOverpayment, 0],
    [F.adjustedOverpayment, settlementOverpayment],
    [F.appliedToNextYear, 0],
    [F.voluntaryContribution, 0],
    [F.refund, settlementOverpayment],
    [F.balanceDue, settlementBalanceDue],
    [F.interestPenaltyDue, 0],
    [F.totalDue, settlementBalanceDue],
    [F.otherIncomeTaxpayer, totalIncome],
    [F.totalIncomeTaxpayer, totalIncome],
    [F.totalIncomeSpouse, 0],
    [F.totalAdjustmentsTaxpayer, adjustmentsPlug],
    [F.totalAdjustmentsSpouse, 0],
    [F.msAgiPage2Taxpayer, msAgi],
    [F.msAgiPage2Spouse, 0],
  ]);
  text[F.dependsTotalLine7] = String(deps);
  text[F.dependentsPlusBoxesLine9] = String(deps + boxesChecked);
  if (isAmended && amendment.explanation) text[F.amendedExplanation1] = amendment.explanation.slice(0, 120);
  if (isAmended && priorOverpaymentCents > 0) {
    warnings.push(
      `MS_AMENDED_PRIOR_OVERPAYMENT: Mississippi Form 80-105 has no separate line for prior overpayment; Line 29/35 settlement reflects the $${w(priorOverpaymentCents)} prior overpayment—verify against Mississippi amended return instructions before filing.`,
    );
  }
  return {
    text,
    checkboxes: {
      ...ms80105Checkboxes(input),
      [F.taxpayerOver65Checkbox]: seniorPrimary,
      [F.taxpayerBlindCheckbox]: blindPrimary,
      [F.spouseOver65Checkbox]: seniorSpouse,
      [F.spouseBlindCheckbox]: blindSpouse,
      ...(isAmended ? { [F.amendedCheckbox]: true } : {}),
    },
    warnings,
  };
}
