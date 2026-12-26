import { sumW2Box12CodeByOwner } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  form1040Line16Box3,
  form1040Line32OtherPaymentsCents,
  individualBreakAmounts,
  nonItemizerCharitableDeductionCents,
  scheduleOneADeductionsCents,
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
  scheduleTwoPartTwoTaxCents,
} from "../../tax/index.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { isScheduleDNotRequired } from "../federal/capital-form-amounts.js";
import { form1040Line1h, form1040WithholdingAmounts, retirementLines, standardDeductionCheckboxStates } from "../federal/f1040-fields.js";
import type { FormFieldValues } from "../field-format.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, roundCents } from "./runtime-reconcile-shared.js";

export function reconcileForm1040(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  form1040: FormFieldValues,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const wholeDollar = f.roundingMode === "wholeDollar";
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const yearForm = acroFormYearPipeline(f.taxYear).form1040;
  const F = yearForm.fields;
  const breaks = individualBreakAmounts(f.individualBreaks);
  const careBenefits = exact(f.form2441?.taxableEmployerBenefitsCents ?? 0);
  const line1hAmount = exact(form1040Line1h(f).totalCents);
  const balance = exact(f.totalPaymentsCents) - exact(f.totalTaxCents);
  const expectedLine38 =
    (f.form2210?.estimatedPenaltyCents ?? 0) > 0 && input.form2210?.letIrsCalculatePenalty !== true
      ? exact(f.form2210?.estimatedPenaltyCents ?? 0)
      : 0n;
  const overpayment = balance > 0n ? balance : 0n;
  const owed = expectedLine38 > balance ? expectedLine38 - balance : 0n;
  const retirement = retirementLines(input, f);
  const schedule3Payments = scheduleThreePaymentsCents(f);
  const otherPayments = form1040Line32OtherPaymentsCents(f);
  const withholding = form1040WithholdingAmounts(input, f);
  const socialSecurityGrossCents = f.socialSecurityGrossCents ?? 0;
  const line17Schedule2Cents = sumSafeCents([f.amtCents, f.excessAptcRepaymentCents]);
  const line18TaxPlusSch2Cents = sumSafeCents([f.incomeTaxCents, f.amtCents, f.excessAptcRepaymentCents]);
  const line21TotalCreditsCents = sumSafeCents([scheduleThreeCreditsCents(f), f.childTaxCreditAndOdcCents]);
  const line22TaxAfterCreditsCents = Math.max(0, sumSafeCents([line18TaxPlusSch2Cents, -line21TotalCreditsCents]));
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const combatPayElectionCents =
    input.includeCombatPayInEarnedIncome === true
      ? sumSafeCents([
          sumW2Box12CodeByOwner(input.w2s, "primary", "Q"),
          ...(includesSpouse ? [sumW2Box12CodeByOwner(input.w2s, "spouse", "Q")] : []),
        ])
      : 0;

  const yearSpecificPairs: Array<[string, bigint]> =
    yearForm.layout === "2026"
      ? (() => {
          const line12fCharitableCents = nonItemizerCharitableDeductionCents(f);
          const line13aSchedule1ACents = scheduleOneADeductionsCents(f);
          const line14DeductionsCents = sumSafeCents([
            f.deductionCents,
            line12fCharitableCents,
            line13aSchedule1ACents,
            f.qbiDeductionCents,
          ]);
          return [
            [yearForm.fields.line12fNonItemizerCharitable, exact(line12fCharitableCents)],
            [yearForm.fields.line13aScheduleOneADeductions, exact(line13aSchedule1ACents)],
            [yearForm.fields.line13bQbiDeduction, exact(f.qbiDeductionCents)],
            [yearForm.fields.line14TotalDeductions, exact(line14DeductionsCents)],
            [yearForm.fields.line24aTotalTax, exact(f.totalTaxCents)],
            [yearForm.fields.line24cTotalTaxWith1062, exact(f.totalTaxCents)],
            [yearForm.fields.line32aOtherPaymentsSubtotal, exact(otherPayments)],
            [yearForm.fields.line32cOtherPayments, exact(otherPayments)],
          ];
        })()
      : [
          [yearForm.fields.line13aQbiDeduction, exact(f.qbiDeductionCents)],
          [yearForm.fields.line13bScheduleOneADeductions, exact(f.obbbDeductionsCents)],
          [yearForm.fields.line14TotalDeductions, exact(sumSafeCents([f.deductionCents, f.qbiDeductionCents, f.obbbDeductionsCents]))],
          [yearForm.fields.line24TotalTax, exact(f.totalTaxCents)],
          [yearForm.fields.line32OtherPayments, exact(otherPayments)],
        ];

  const pairs: Array<[string, bigint]> = [
    [
      F.line1aWages,
      exact(f.wagesCents) -
        careBenefits -
        exact(f.form4137?.unreportedTipsIncomeCents ?? 0) -
        exact(f.form8919?.totalWagesCents ?? 0) -
        line1hAmount,
    ],
    [F.line1eDependentCareBenefits, careBenefits],
    [F.line1zTotalWages, exact(f.wagesCents)],
    [F.line2aTaxExemptInterest, exact(f.taxExemptInterestCents)],
    [F.line2bTaxableInterest, exact(f.taxableInterestCents)],
    [F.line3aQualifiedDividends, exact(f.qualifiedDividendsCents)],
    [F.line3bOrdinaryDividends, exact(f.ordinaryDividendsCents)],
    [F.line4aIraDistributions, retirement.iraGrossCents > retirement.iraTaxableCents ? exact(retirement.iraGrossCents) : 0n],
    [F.line4bIraTaxable, exact(retirement.iraTaxableCents)],
    [F.line5aPensionsAnnuities, retirement.pensionGrossCents > retirement.pensionTaxableCents ? exact(retirement.pensionGrossCents) : 0n],
    [F.line5bPensionsTaxable, exact(retirement.pensionTaxableCents)],
    [F.line6aSocialSecurityBenefits, socialSecurityGrossCents > 0 ? exact(socialSecurityGrossCents) : 0n],
    [F.line6bSocialSecurityTaxable, socialSecurityGrossCents > 0 ? exact(f.socialSecurityTaxableCents ?? 0) : 0n],
    [F.line7aCapitalGainLoss, exact(f.scheduleD.allowableCapitalGainLossCents)],
    [F.line8OtherIncome, exact(scheduleOneAdditionalIncomeCents(f))],
    [F.line9TotalIncome, exact(f.totalIncomeCents)],
    [F.line10Adjustments, exact(f.adjustmentsCents)],
    [F.line11aAgi, exact(f.agiCents)],
    [F.line11bAgiPage2, exact(f.agiCents)],
    [F.line12eDeduction, exact(f.deductionCents)],
    ...yearSpecificPairs,
    [F.line15TaxableIncome, exact(f.taxableIncomeCents)],
    [F.line16Tax, exact(f.incomeTaxCents)],
    [F.line17Schedule2Part1, exact(line17Schedule2Cents)],
    [F.line18TaxPlusSch2, exact(line18TaxPlusSch2Cents)],
    [F.line19ChildTaxCredit, exact(f.childTaxCreditAndOdcCents)],
    [F.line20Schedule3Credits, exact(scheduleThreeCreditsCents(f))],
    [F.line21TotalCredits, exact(line21TotalCreditsCents)],
    [F.line22TaxAfterCredits, exact(line22TaxAfterCreditsCents)],
    [F.line23OtherTaxes, exact(scheduleTwoPartTwoTaxCents(f))],
    [F.line25aW2Withholding, exact(withholding.w2WithheldCents)],
    [F.line25bForm1099Withholding, exact(withholding.form1099WithheldCents)],
    [F.line25cOtherWithholding, exact(f.additionalMedicareWithheldCents)],
    [F.line25dTotalWithholding, exact(f.totalWithheldCents)],
    [F.line26EstimatedPayments, exact(f.estimatedPaymentsCents)],
    [F.line27aEarnedIncomeCredit, exact(f.earnedIncomeCreditCents)],
    [F.line28AdditionalChildTaxCredit, exact(f.additionalChildTaxCreditCents)],
    [F.line29EducationCredit, exact(f.educationRefundableCreditCents)],
    [F.line30RefundableAdoptionCredit, exact(breaks.adoptionRefundableCreditCents)],
    [F.line31Schedule3Payments, exact(schedule3Payments)],
    [F.line33TotalPayments, exact(f.totalPaymentsCents)],
    [F.line34Overpayment, overpayment],
    [F.line35aRefunded, overpayment > expectedLine38 ? overpayment - expectedLine38 : 0n],
    [F.line37AmountOwed, owed],
  ];
  for (const [field, expected] of pairs) {
    checkEqual(issues, "f1040", "line_mismatch", readFieldCents(issues, "f1040", form1040.text, field), expected, field);
  }
  const optionalPairs: Array<[string, bigint]> = [
    [F.line1cTipIncome, exact(f.form4137?.unreportedTipsIncomeCents ?? 0)],
    [F.line1gForm8919Wages, exact(f.form8919?.totalWagesCents ?? 0)],
    [F.line1hOtherEarnedIncome, line1hAmount],
    [F.line1iCombatPayElection, exact(combatPayElectionCents)],
    [F.line38EstimatedTaxPenalty, expectedLine38],
  ];
  for (const [field, expected] of optionalPairs) {
    if (expected !== 0n || form1040.text[field] !== undefined) {
      checkEqual(issues, "f1040", "line_mismatch", readFieldCents(issues, "f1040", form1040.text, field), expected, field);
    }
  }
  for (const [field, expected] of Object.entries(standardDeductionCheckboxStates(input, includesSpouse))) {
    if ((form1040.checkboxes[field] === true) !== expected) {
      issues.push({ scope: "f1040", code: "checkbox_mismatch", field });
    }
  }
  const qualifyingSurvivingSpouse = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const filingStatusExpectations: Array<[string, boolean]> = [
    [F.filingStatusSingle, input.filingStatus === "single"],
    [F.filingStatusMfj, input.filingStatus === "mfj" && !qualifyingSurvivingSpouse],
    [F.filingStatusMfs, input.filingStatus === "mfs"],
    [F.filingStatusHoh, input.filingStatus === "hoh"],
    [F.filingStatusQss, qualifyingSurvivingSpouse],
  ];
  for (const [field, expected] of filingStatusExpectations) {
    if ((form1040.checkboxes[field] === true) !== expected) {
      issues.push({ scope: "f1040", code: "checkbox_mismatch", field });
    }
  }
  const line16Box3 = form1040Line16Box3(f);
  if ((form1040.checkboxes[F.line16Form8615] === true) !== line16Box3.checked) {
    issues.push({ scope: "f1040", code: "checkbox_mismatch", field: F.line16Form8615 });
  }
  const line16Label = form1040.text[F.line16OtherFormNumber]?.trim() || undefined;
  if (line16Label !== line16Box3.formLabel) {
    issues.push({ scope: "f1040", code: "line_mismatch", field: F.line16OtherFormNumber });
  }
  const hasCrypto = input.capitalLots.some((lot) => lot.source === "crypto" && (includesSpouse || lot.owner !== "spouse"));
  const checkboxExpectations: Array<[string, boolean]> = [
    [F.line5cPublicSafetyOfficer, (f.publicSafety402l?.totalExcludedCents ?? 0) > 0],
    [F.line6dMfsLivedApart, result.filingStatus === "mfs" && input.mfsLivedApartAllYear === true && socialSecurityGrossCents > 0],
    [F.digitalAssetsYes, hasCrypto],
    [F.digitalAssetsNo, !hasCrypto],
    [F.line7bScheduleDNotRequired, isScheduleDNotRequired(input, result)],
  ];
  for (const [field, expected] of checkboxExpectations) {
    if ((form1040.checkboxes[field] === true) !== expected) {
      issues.push({ scope: "f1040", code: "checkbox_mismatch", field });
    }
  }
}
