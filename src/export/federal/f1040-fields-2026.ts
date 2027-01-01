import { includedSsa1099s, isCombatPayElectionEnabled, miscOwner, sumW2Box12CodeByOwner } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  ATTACHED_IRS_FORMS,
  type AttachedIrsForms,
  form1040BalanceLines,
  form1040Line1aCents,
  form1040Line16Box3,
  form1040Line32OtherPaymentsCents,
  form1040ManualSteps,
  individualBreakAmounts,
  nonItemizerCharitableDeductionCents,
  scheduleOneADeductionsCents,
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
  scheduleTwoPartTwoTaxCents,
  taxParamsFor,
} from "../../tax/index.js";
import { type FormFieldValues, formatIrsDollarString, lineRound } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { isScheduleDNotRequired } from "./capital-form-amounts.js";
import { prefillForm1040Dependents } from "./f1040-dependents.js";
import { FORM_1040_FIELDS, form1040Line1h, retirementLines, standardDeductionCheckboxStates } from "./f1040-fields.js";

const {
  line13aQbiDeduction: _drop13a,
  line13bScheduleOneADeductions: _drop13b,
  line24TotalTax: _drop24,
  line32OtherPayments: _drop32,
  ...FORM_1040_2026_BASE
} = FORM_1040_FIELDS;

export const FORM_1040_2026_FIELDS = {
  ...FORM_1040_2026_BASE,
  filingStatusSingle: "topmostSubform[0].Page1[0].c1_8[0]",
  filingStatusMfj: "topmostSubform[0].Page1[0].c1_8[1]",
  filingStatusMfs: "topmostSubform[0].Page1[0].c1_8[2]",
  filingStatusHoh: "topmostSubform[0].Page1[0].HOH-QSS_ReadOrder[0].c1_8[0]",
  filingStatusQss: "topmostSubform[0].Page1[0].HOH-QSS_ReadOrder[0].c1_8[1]",
  moreThanFourDependents: "topmostSubform[0].Page1[0].Dependents_ReadOrder[0].c1_13[0]",
  line5cPublicSafetyOfficer: "topmostSubform[0].Page1[0].c1_41[0]",
  line6dMfsLivedApart: "topmostSubform[0].Page1[0].c1_44[0]",
  line7bScheduleDNotRequired: "topmostSubform[0].Page1[0].c1_45[0]",
  line12fNonItemizerCharitable: "topmostSubform[0].Page2[0].f2_03[0]",
  line13aScheduleOneADeductions: "topmostSubform[0].Page2[0].f2_04[0]",
  line13bQbiDeduction: "topmostSubform[0].Page2[0].f2_05[0]",
  line14TotalDeductions: "topmostSubform[0].Page2[0].f2_06[0]",
  line15TaxableIncome: "topmostSubform[0].Page2[0].f2_07[0]",
  line16OtherFormNumber: "topmostSubform[0].Page2[0].f2_08[0]",
  line16Tax: "topmostSubform[0].Page2[0].f2_09[0]",
  line17Schedule2Part1: "topmostSubform[0].Page2[0].f2_10[0]",
  line18TaxPlusSch2: "topmostSubform[0].Page2[0].f2_11[0]",
  line19ChildTaxCredit: "topmostSubform[0].Page2[0].f2_12[0]",
  line20Schedule3Credits: "topmostSubform[0].Page2[0].f2_13[0]",
  line21TotalCredits: "topmostSubform[0].Page2[0].f2_14[0]",
  line22TaxAfterCredits: "topmostSubform[0].Page2[0].f2_15[0]",
  line23OtherTaxes: "topmostSubform[0].Page2[0].f2_16[0]",
  line24aTotalTax: "topmostSubform[0].Page2[0].f2_17[0]",
  line24bForm1062Tax: "topmostSubform[0].Page2[0].f2_18[0]",
  line24cTotalTaxWith1062: "topmostSubform[0].Page2[0].f2_19[0]",
  line25aW2Withholding: "topmostSubform[0].Page2[0].Line25_ReadOrder[0].f2_20[0]",
  line25bForm1099Withholding: "topmostSubform[0].Page2[0].f2_21[0]",
  line25cOtherWithholding: "topmostSubform[0].Page2[0].f2_22[0]",
  line25dTotalWithholding: "topmostSubform[0].Page2[0].f2_23[0]",
  line26EstimatedPayments: "topmostSubform[0].Page2[0].f2_24[0]",
  line27aEarnedIncomeCredit: "topmostSubform[0].Page2[0].f2_26[0]",
  line28AdditionalChildTaxCredit: "topmostSubform[0].Page2[0].f2_27[0]",
  line29EducationCredit: "topmostSubform[0].Page2[0].f2_28[0]",
  line30RefundableAdoptionCredit: "topmostSubform[0].Page2[0].f2_29[0]",
  line31Schedule3Payments: "topmostSubform[0].Page2[0].Line31-32_ReadOrder[0].f2_30[0]",
  line32aOtherPaymentsSubtotal: "topmostSubform[0].Page2[0].Line31-32_ReadOrder[0].f2_31[0]",
  line32bSchedule3A: "topmostSubform[0].Page2[0].f2_32[0]",
  line32cOtherPayments: "topmostSubform[0].Page2[0].f2_33[0]",
  line33TotalPayments: "topmostSubform[0].Page2[0].f2_34[0]",
  line34Overpayment: "topmostSubform[0].Page2[0].f2_35[0]",
  line35aRefunded: "topmostSubform[0].Page2[0].f2_36[0]",
  line37AmountOwed: "topmostSubform[0].Page2[0].f2_40[0]",
  line38EstimatedTaxPenalty: "topmostSubform[0].Page2[0].f2_41[0]",
} as const;

export function mapForm10402026Fields(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  attached?: ReadonlySet<string>,
): FormFieldValues {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const { federal } = result;
  const mode = federal.roundingMode;
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);
  const F = FORM_1040_2026_FIELDS;

  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const owned = <T extends { owner?: string }>(items: readonly T[]): readonly T[] =>
    includesSpouse ? items : items.filter((item) => item.owner !== "spouse");
  const form1099WithheldCents = lineRound(
    sumSafeCents([
      ...owned(input.form1099Ints).map((f) => f.box4FedWithheldCents),
      ...owned(input.form1099Divs).map((f) => f.box4FedWithheldCents),
      ...owned(input.form1099Rs).map((f) => f.box4FedWithheldCents),
      ...owned(input.form1099Necs).map((f) => f.box4FedWithheldCents),
      ...(includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse")).map(
        (f) => f.box4FedWithheldCents,
      ),
      ...owned(input.form1099Gs).map((f) => f.box4FederalWithholdingCents),
      ...owned(input.form1099Ks).map((f) => f.box4FederalWithholdingCents),
      ...owned(input.formW2Gs).map((f) => f.box4FederalWithholdingCents),
      ...owned(input.capitalLots).map((lot) => lot.box4FedWithheldCents ?? 0),
      ...includedSsa1099s(input.ssa1099s, includesSpouse).map((s) => s.box6FederalTaxWithheldCents),
    ]),
    mode,
  );
  const w2WithheldCents = sumSafeCents([federal.totalWithheldCents, -form1099WithheldCents, -federal.additionalMedicareWithheldCents]);
  const retirement = retirementLines(input, federal);
  const line12fCharitableCents = nonItemizerCharitableDeductionCents(federal);
  const line13aSchedule1ACents = scheduleOneADeductionsCents(federal);
  const line14Cents = sumSafeCents([federal.deductionCents, line12fCharitableCents, line13aSchedule1ACents, federal.qbiDeductionCents]);
  const line18Cents = sumSafeCents([federal.incomeTaxCents, federal.amtCents, federal.excessAptcRepaymentCents]);
  const line20Cents = scheduleThreeCreditsCents(federal);
  const line21Cents = sumSafeCents([line20Cents, federal.childTaxCreditAndOdcCents]);
  const line22Cents = Math.max(0, sumSafeCents([line18Cents, -line21Cents]));

  const careBenefitsCents = federal.form2441?.taxableEmployerBenefitsCents ?? 0;
  const tipsLine4Cents = federal.form4137?.unreportedTipsIncomeCents ?? 0;
  const wages8919Cents = federal.form8919?.totalWagesCents ?? 0;
  const line1h = form1040Line1h(federal);
  const combatPayCents = isCombatPayElectionEnabled(input)
    ? sumSafeCents([
        sumW2Box12CodeByOwner(input.w2s, "primary", "Q"),
        ...(includesSpouse ? [sumW2Box12CodeByOwner(input.w2s, "spouse", "Q")] : []),
      ])
    : 0;

  const text: Record<string, string> = {
    [F.line1aWages]: fmt(form1040Line1aCents(federal)),
    ...(tipsLine4Cents > 0 && { [F.line1cTipIncome]: fmt(tipsLine4Cents) }),
    ...(careBenefitsCents > 0 && { [F.line1eDependentCareBenefits]: fmt(careBenefitsCents) }),
    ...(wages8919Cents > 0 && { [F.line1gForm8919Wages]: fmt(wages8919Cents) }),
    ...(line1h.totalCents > 0 && {
      ...(line1h.label ? { [F.line1hOtherEarnedIncomeType]: line1h.label } : {}),
      [F.line1hOtherEarnedIncome]: fmt(line1h.totalCents),
    }),
    ...(combatPayCents > 0 && { [F.line1iCombatPayElection]: fmt(combatPayCents) }),
    [F.line1zTotalWages]: fmt(federal.wagesCents),
    ...(federal.taxExemptInterestCents > 0 && { [F.line2aTaxExemptInterest]: fmt(federal.taxExemptInterestCents) }),
    [F.line2bTaxableInterest]: fmt(federal.taxableInterestCents),
    [F.line3aQualifiedDividends]: fmt(federal.qualifiedDividendsCents),
    [F.line3bOrdinaryDividends]: fmt(federal.ordinaryDividendsCents),
    ...(retirement.iraGrossCents > retirement.iraTaxableCents && { [F.line4aIraDistributions]: fmt(retirement.iraGrossCents) }),
    [F.line4bIraTaxable]: fmt(retirement.iraTaxableCents),
    ...(retirement.pensionGrossCents > retirement.pensionTaxableCents && {
      [F.line5aPensionsAnnuities]: fmt(retirement.pensionGrossCents),
    }),
    [F.line5bPensionsTaxable]: fmt(retirement.pensionTaxableCents),
    ...((federal.socialSecurityGrossCents ?? 0) > 0 && {
      [F.line6aSocialSecurityBenefits]: fmt(federal.socialSecurityGrossCents ?? 0),
      [F.line6bSocialSecurityTaxable]: fmt(federal.socialSecurityTaxableCents ?? 0),
    }),
    [F.line7aCapitalGainLoss]: fmt(federal.scheduleD.allowableCapitalGainLossCents),
    [F.line8OtherIncome]: fmt(scheduleOneAdditionalIncomeCents(federal)),
    [F.line9TotalIncome]: fmt(federal.totalIncomeCents),
    [F.line10Adjustments]: fmt(federal.adjustmentsCents),
    [F.line11aAgi]: fmt(federal.agiCents),
    [F.line11bAgiPage2]: fmt(federal.agiCents),
    [F.line12eDeduction]: fmt(federal.deductionCents),
    ...(line12fCharitableCents > 0 && { [F.line12fNonItemizerCharitable]: fmt(line12fCharitableCents) }),
    [F.line13aScheduleOneADeductions]: fmt(line13aSchedule1ACents),
    [F.line13bQbiDeduction]: fmt(federal.qbiDeductionCents),
    [F.line14TotalDeductions]: fmt(line14Cents),
    [F.line15TaxableIncome]: fmt(federal.taxableIncomeCents),
    [F.line16Tax]: fmt(federal.incomeTaxCents),
    [F.line17Schedule2Part1]: fmt(sumSafeCents([federal.amtCents, federal.excessAptcRepaymentCents])),
    [F.line18TaxPlusSch2]: fmt(line18Cents),
    [F.line19ChildTaxCredit]: fmt(federal.childTaxCreditAndOdcCents),
    [F.line20Schedule3Credits]: fmt(line20Cents),
    [F.line21TotalCredits]: fmt(line21Cents),
    [F.line22TaxAfterCredits]: fmt(line22Cents),
    [F.line23OtherTaxes]: fmt(scheduleTwoPartTwoTaxCents(federal)),
    [F.line24aTotalTax]: fmt(federal.totalTaxCents),
    [F.line24cTotalTaxWith1062]: fmt(federal.totalTaxCents),
    [F.line25aW2Withholding]: fmt(w2WithheldCents),
    [F.line25bForm1099Withholding]: fmt(form1099WithheldCents),
    [F.line25cOtherWithholding]: fmt(federal.additionalMedicareWithheldCents),
    [F.line25dTotalWithholding]: fmt(federal.totalWithheldCents),
    [F.line26EstimatedPayments]: fmt(federal.estimatedPaymentsCents),
    [F.line33TotalPayments]: fmt(federal.totalPaymentsCents),
  };

  const schedule3Payments = scheduleThreePaymentsCents(federal);
  if (schedule3Payments > 0) text[F.line31Schedule3Payments] = fmt(schedule3Payments);
  if (federal.earnedIncomeCredit) text[F.line27aEarnedIncomeCredit] = fmt(federal.earnedIncomeCreditCents);
  if (federal.dependentCredits.schedule8812?.lines[27] !== undefined) {
    text[F.line28AdditionalChildTaxCredit] = fmt(federal.additionalChildTaxCreditCents);
  }
  if (federal.form8863) text[F.line29EducationCredit] = fmt(federal.educationRefundableCreditCents);
  const refundableAdoptionCents = individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents;
  if (refundableAdoptionCents > 0) text[F.line30RefundableAdoptionCredit] = fmt(refundableAdoptionCents);
  const otherPaymentsCents = form1040Line32OtherPaymentsCents(federal);
  if (otherPaymentsCents > 0) {
    text[F.line32aOtherPaymentsSubtotal] = fmt(otherPaymentsCents);
    text[F.line32cOtherPayments] = fmt(otherPaymentsCents);
  }

  const balance = form1040BalanceLines(federal, input.form2210?.letIrsCalculatePenalty === true);
  if (balance.balanceCents >= 0) text[F.line34Overpayment] = fmt(balance.overpaymentCents);
  if (balance.owedCents > 0) text[F.line37AmountOwed] = fmt(balance.owedCents);
  else text[F.line35aRefunded] = fmt(balance.refundCents);
  if (balance.penaltyCents > 0) text[F.line38EstimatedTaxPenalty] = fmt(balance.penaltyCents);

  const hasCrypto = input.capitalLots.some((lot) => lot.source === "crypto" && (includesSpouse || lot.owner !== "spouse"));
  const qss = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const checkboxes: Record<string, boolean> = {
    [F.filingStatusSingle]: result.filingStatus === "single",
    [F.filingStatusMfj]: result.filingStatus === "mfj" && !qss,
    [F.filingStatusMfs]: result.filingStatus === "mfs",
    [F.filingStatusHoh]: result.filingStatus === "hoh",
    [F.filingStatusQss]: qss,
    [F.line5cPublicSafetyOfficer]: (federal.publicSafety402l?.totalExcludedCents ?? 0) > 0,
    [F.line6dMfsLivedApart]:
      result.filingStatus === "mfs" && input.mfsLivedApartAllYear === true && (federal.socialSecurityGrossCents ?? 0) > 0,
    [F.digitalAssetsYes]: hasCrypto,
    [F.digitalAssetsNo]: !hasCrypto,
    [F.line7bScheduleDNotRequired]: isScheduleDNotRequired(input, result),
    ...standardDeductionCheckboxStates(input, includesSpouse),
  };

  const dependents = input.federalDependentCredits?.dependents ?? [];
  const attachedForms: AttachedIrsForms | undefined = attached ? new Set(ATTACHED_IRS_FORMS.filter((id) => attached.has(id))) : undefined;
  let dependentsPrefilled = false;
  if (dependents.length > 0) {
    checkboxes[F.moreThanFourDependents] = dependents.length > 4;
    dependentsPrefilled = prefillForm1040Dependents(dependents, 14, 22, text, checkboxes);
  }
  const vehicleVin = input.obbbDeductions?.qualifyingVehicleVin;
  const warnings = form1040ManualSteps(dependents.length, federal, attachedForms, dependentsPrefilled, vehicleVin).map((s) => s.message);
  const line16Box3 = form1040Line16Box3(federal);
  if (line16Box3.checked && line16Box3.formLabel) {
    checkboxes[F.line16Form8615] = true;
    text[F.line16OtherFormNumber] = line16Box3.formLabel;
  }
  federal.dependentCredits.dependentClasses.slice(0, 4).forEach((creditClass, index) => {
    const row = `topmostSubform[0].Page1[0].Table_Dependents[0].Row7[0].Dependent${index + 1}[0].c1_${index + 30}`;
    checkboxes[`${row}[0]`] = creditClass === "ctc";
    checkboxes[`${row}[1]`] = creditClass === "odc";
  });
  return { text, checkboxes, warnings };
}
