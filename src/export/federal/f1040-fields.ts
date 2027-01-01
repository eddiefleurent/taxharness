import {
  includedSsa1099s,
  isCombatPayElectionEnabled,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  miscOwner,
  sumW2Box12CodeByOwner,
} from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  ATTACHED_IRS_FORMS,
  type AttachedIrsForms,
  form1040BalanceLines,
  form1040Line16Box3,
  form1040Line32OtherPaymentsCents,
  form1040ManualSteps,
  individualBreakAmounts,
  isCoveredTraditionalDistribution,
  isIraDistribution,
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
  scheduleTwoPartTwoTaxCents,
  taxableAmountFor1099R,
  taxParamsFor,
} from "../../tax/index.js";
import { type FormFieldValues, formatIrsDollarString, lineRound } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";
import { isScheduleDNotRequired } from "./capital-form-amounts.js";
import { prefillForm1040Dependents } from "./f1040-dependents.js";

export const FORM_1040_FIELDS = {
  filingStatusSingle: "topmostSubform[0].Page1[0].Checkbox_ReadOrder[0].c1_8[0]",
  filingStatusMfs: "topmostSubform[0].Page1[0].Checkbox_ReadOrder[0].c1_8[2]",
  filingStatusHoh: "topmostSubform[0].Page1[0].c1_8[0]",
  filingStatusQss: "topmostSubform[0].Page1[0].c1_8[1]",
  filingStatusMfj: "topmostSubform[0].Page1[0].Checkbox_ReadOrder[0].c1_8[1]",
  digitalAssetsYes: "topmostSubform[0].Page1[0].c1_10[0]",
  digitalAssetsNo: "topmostSubform[0].Page1[0].c1_10[1]",
  line1aWages: "topmostSubform[0].Page1[0].f1_47[0]",
  line1cTipIncome: "topmostSubform[0].Page1[0].f1_49[0]",
  line1eDependentCareBenefits: "topmostSubform[0].Page1[0].f1_51[0]",
  line1gForm8919Wages: "topmostSubform[0].Page1[0].f1_53[0]",
  line1hOtherEarnedIncomeType: "topmostSubform[0].Page1[0].f1_54[0]",
  line1hOtherEarnedIncome: "topmostSubform[0].Page1[0].f1_55[0]",
  line1iCombatPayElection: "topmostSubform[0].Page1[0].f1_56[0]",
  line1zTotalWages: "topmostSubform[0].Page1[0].f1_57[0]",
  line2aTaxExemptInterest: "topmostSubform[0].Page1[0].f1_58[0]",
  line2bTaxableInterest: "topmostSubform[0].Page1[0].f1_59[0]",
  line3aQualifiedDividends: "topmostSubform[0].Page1[0].f1_60[0]",
  line3bOrdinaryDividends: "topmostSubform[0].Page1[0].f1_61[0]",
  line4aIraDistributions: "topmostSubform[0].Page1[0].f1_62[0]",
  line4bIraTaxable: "topmostSubform[0].Page1[0].f1_63[0]",
  line5aPensionsAnnuities: "topmostSubform[0].Page1[0].f1_65[0]",
  line5bPensionsTaxable: "topmostSubform[0].Page1[0].f1_66[0]",
  line5cPublicSafetyOfficer: "topmostSubform[0].Page1[0].c1_39[0]",
  line6aSocialSecurityBenefits: "topmostSubform[0].Page1[0].f1_68[0]",
  line6bSocialSecurityTaxable: "topmostSubform[0].Page1[0].f1_69[0]",
  line6dMfsLivedApart: "topmostSubform[0].Page1[0].c1_42[0]",
  line7aCapitalGainLoss: "topmostSubform[0].Page1[0].f1_70[0]",
  line7bScheduleDNotRequired: "topmostSubform[0].Page1[0].c1_43[0]",
  line8OtherIncome: "topmostSubform[0].Page1[0].f1_72[0]",
  line9TotalIncome: "topmostSubform[0].Page1[0].f1_73[0]",
  line10Adjustments: "topmostSubform[0].Page1[0].f1_74[0]",
  line11aAgi: "topmostSubform[0].Page1[0].f1_75[0]",
  line11bAgiPage2: "topmostSubform[0].Page2[0].f2_01[0]",
  line12aPrimaryClaimable: "topmostSubform[0].Page2[0].c2_1[0]",
  line12aSpouseClaimable: "topmostSubform[0].Page2[0].c2_2[0]",
  line12bSpouseItemizes: "topmostSubform[0].Page2[0].c2_3[0]",
  line12dPrimaryBorn65: "topmostSubform[0].Page2[0].c2_5[0]",
  line12dPrimaryBlind: "topmostSubform[0].Page2[0].c2_6[0]",
  line12dSpouseBorn65: "topmostSubform[0].Page2[0].c2_7[0]",
  line12dSpouseBlind: "topmostSubform[0].Page2[0].c2_8[0]",
  line12eDeduction: "topmostSubform[0].Page2[0].f2_02[0]",
  line13aQbiDeduction: "topmostSubform[0].Page2[0].f2_03[0]",
  line13bScheduleOneADeductions: "topmostSubform[0].Page2[0].f2_04[0]",
  line14TotalDeductions: "topmostSubform[0].Page2[0].f2_05[0]",
  line15TaxableIncome: "topmostSubform[0].Page2[0].f2_06[0]",
  line16Form8615: "topmostSubform[0].Page2[0].c2_11[0]",
  line16OtherFormNumber: "topmostSubform[0].Page2[0].f2_07[0]",
  line16Tax: "topmostSubform[0].Page2[0].f2_08[0]",
  line17Schedule2Part1: "topmostSubform[0].Page2[0].f2_09[0]",
  line18TaxPlusSch2: "topmostSubform[0].Page2[0].f2_10[0]",
  line19ChildTaxCredit: "topmostSubform[0].Page2[0].f2_11[0]",
  line20Schedule3Credits: "topmostSubform[0].Page2[0].f2_12[0]",
  line21TotalCredits: "topmostSubform[0].Page2[0].f2_13[0]",
  line22TaxAfterCredits: "topmostSubform[0].Page2[0].f2_14[0]",
  line23OtherTaxes: "topmostSubform[0].Page2[0].f2_15[0]",
  line24TotalTax: "topmostSubform[0].Page2[0].f2_16[0]",
  line25aW2Withholding: "topmostSubform[0].Page2[0].f2_17[0]",
  line25bForm1099Withholding: "topmostSubform[0].Page2[0].f2_18[0]",
  line25cOtherWithholding: "topmostSubform[0].Page2[0].f2_19[0]",
  line25dTotalWithholding: "topmostSubform[0].Page2[0].f2_20[0]",
  line26EstimatedPayments: "topmostSubform[0].Page2[0].f2_21[0]",
  line27aEarnedIncomeCredit: "topmostSubform[0].Page2[0].f2_23[0]",
  line29EducationCredit: "topmostSubform[0].Page2[0].f2_25[0]",
  line28AdditionalChildTaxCredit: "topmostSubform[0].Page2[0].f2_24[0]",
  line30RefundableAdoptionCredit: "topmostSubform[0].Page2[0].f2_26[0]",
  line31Schedule3Payments: "topmostSubform[0].Page2[0].f2_27[0]",
  line32OtherPayments: "topmostSubform[0].Page2[0].f2_28[0]",
  line33TotalPayments: "topmostSubform[0].Page2[0].f2_29[0]",
  line34Overpayment: "topmostSubform[0].Page2[0].f2_30[0]",
  line35aRefunded: "topmostSubform[0].Page2[0].f2_31[0]",
  line37AmountOwed: "topmostSubform[0].Page2[0].f2_35[0]",
  line38EstimatedTaxPenalty: "topmostSubform[0].Page2[0].f2_36[0]",
} as const;

export function standardDeductionCheckboxStates(input: TaxReturnInput, includesSpouse: boolean): Record<string, boolean> {
  return {
    [FORM_1040_FIELDS.line12aPrimaryClaimable]: input.primaryClaimable === true,
    [FORM_1040_FIELDS.line12aSpouseClaimable]: includesSpouse && input.spouseClaimable === true,
    [FORM_1040_FIELDS.line12bSpouseItemizes]: input.filingStatus === "mfs" && input.spouseItemizes === true,
    [FORM_1040_FIELDS.line12dPrimaryBorn65]: isPrimaryAtLeastAge(input, 65),
    [FORM_1040_FIELDS.line12dPrimaryBlind]: input.primaryBlind === true,
    [FORM_1040_FIELDS.line12dSpouseBorn65]: includesSpouse && isSpouseAtLeastAge(input, 65),
    [FORM_1040_FIELDS.line12dSpouseBlind]: includesSpouse && input.spouseBlind === true,
  };
}

interface Form1040WithholdingAmounts {
  form1099WithheldCents: number;
  w2WithheldCents: number;
}

export function form1040WithholdingAmounts(input: TaxReturnInput, federal: TaxCalculationResult["federal"]): Form1040WithholdingAmounts {
  const mode = federal.roundingMode;
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included1099Rs = includesSpouse ? input.form1099Rs : input.form1099Rs.filter((f) => f.owner !== "spouse");
  const includedNecs = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse");
  const includedInts = includesSpouse ? input.form1099Ints : input.form1099Ints.filter((f) => f.owner !== "spouse");
  const includedDivs = includesSpouse ? input.form1099Divs : input.form1099Divs.filter((f) => f.owner !== "spouse");
  const includedGs = includesSpouse ? input.form1099Gs : input.form1099Gs.filter((f) => f.owner !== "spouse");
  const includedKs = includesSpouse ? input.form1099Ks : input.form1099Ks.filter((f) => f.owner !== "spouse");
  const includedW2Gs = includesSpouse ? input.formW2Gs : input.formW2Gs.filter((f) => f.owner !== "spouse");
  const includedLots = includesSpouse ? input.capitalLots : input.capitalLots.filter((lot) => lot.owner !== "spouse");
  const form1099WithheldCents = lineRound(
    sumSafeCents([
      ...includedInts.map((f) => f.box4FedWithheldCents),
      ...includedDivs.map((f) => f.box4FedWithheldCents),
      ...included1099Rs.map((f) => f.box4FedWithheldCents),
      ...includedNecs.map((f) => f.box4FedWithheldCents),
      ...includedMiscs.map((f) => f.box4FedWithheldCents),
      ...includedGs.map((f) => f.box4FederalWithholdingCents),
      ...includedKs.map((f) => f.box4FederalWithholdingCents),
      ...includedW2Gs.map((f) => f.box4FederalWithholdingCents),
      ...includedLots.map((lot) => lot.box4FedWithheldCents ?? 0),
      ...includedSsa1099s(input.ssa1099s, includesSpouse).map((s) => s.box6FederalTaxWithheldCents),
    ]),
    mode,
  );
  return {
    form1099WithheldCents,
    w2WithheldCents: sumSafeCents([federal.totalWithheldCents, -form1099WithheldCents, -federal.additionalMedicareWithheldCents]),
  };
}

export function form1040Line1h(federal: TaxCalculationResult["federal"]): { totalCents: number; label?: string } {
  const excessDeferralsCents = federal.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0;
  const excessAllowanceCents = federal.clergyTax?.taxableExcessHousingAllowanceCents ?? 0;
  const totalCents = sumSafeCents([excessDeferralsCents, excessAllowanceCents]);
  if (totalCents === 0) return { totalCents: 0 };
  const label =
    excessDeferralsCents > 0 && excessAllowanceCents > 0
      ? "Excess 402(g), allowance"
      : excessAllowanceCents > 0
        ? "Excess allowance"
        : "Excess 402(g) deferrals";
  return { totalCents, label };
}

export function mapForm1040Fields(
  rawInput: TaxReturnInputDraft,
  result: TaxCalculationResult,
  attached?: ReadonlySet<string>,
): FormFieldValues {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const { federal } = result;
  const mode = federal.roundingMode;
  const fmt = (cents: number) => formatIrsDollarString(cents, mode);

  const scheduleDNotRequired = isScheduleDNotRequired(input, result);

  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const hasCrypto = input.capitalLots.some((lot) => lot.source === "crypto" && (includesSpouse || lot.owner !== "spouse"));
  const { form1099WithheldCents, w2WithheldCents } = form1040WithholdingAmounts(input, federal);

  const retirement = retirementLines(input, federal);
  const otherIncomeCents = scheduleOneAdditionalIncomeCents(federal);
  const line14TotalDeductionsCents = sumSafeCents([federal.deductionCents, federal.qbiDeductionCents, federal.obbbDeductionsCents]);
  const line18TaxPlusSch2Cents = sumSafeCents([federal.incomeTaxCents, federal.amtCents, federal.excessAptcRepaymentCents]);
  const line20Schedule3CreditsCents = scheduleThreeCreditsCents(federal);
  const line21TotalCreditsCents = sumSafeCents([line20Schedule3CreditsCents, federal.childTaxCreditAndOdcCents]);
  const line22TaxAfterCreditsCents = Math.max(0, sumSafeCents([line18TaxPlusSch2Cents, -line21TotalCreditsCents]));
  const line23OtherTaxesCents = scheduleTwoPartTwoTaxCents(federal);

  const taxableCareBenefitsCents = federal.form2441?.taxableEmployerBenefitsCents ?? 0;
  const form4137Line4Cents = federal.form4137?.unreportedTipsIncomeCents ?? 0;
  const form8919Line6Cents = federal.form8919?.totalWagesCents ?? 0;
  const line1h = form1040Line1h(federal);
  const combatPayElectionCents = isCombatPayElectionEnabled(input)
    ? sumSafeCents([
        sumW2Box12CodeByOwner(input.w2s, "primary", "Q"),
        ...(includesSpouse ? [sumW2Box12CodeByOwner(input.w2s, "spouse", "Q")] : []),
      ])
    : 0;
  const text: Record<string, string> = {
    [FORM_1040_FIELDS.line1aWages]: fmt(
      sumSafeCents([federal.wagesCents, -taxableCareBenefitsCents, -form4137Line4Cents, -form8919Line6Cents, -line1h.totalCents]),
    ),
    ...(form4137Line4Cents > 0 && { [FORM_1040_FIELDS.line1cTipIncome]: fmt(form4137Line4Cents) }),
    ...(taxableCareBenefitsCents > 0 && { [FORM_1040_FIELDS.line1eDependentCareBenefits]: fmt(taxableCareBenefitsCents) }),
    ...(form8919Line6Cents > 0 && { [FORM_1040_FIELDS.line1gForm8919Wages]: fmt(form8919Line6Cents) }),
    ...(line1h.totalCents > 0 && {
      ...(line1h.label ? { [FORM_1040_FIELDS.line1hOtherEarnedIncomeType]: line1h.label } : {}),
      [FORM_1040_FIELDS.line1hOtherEarnedIncome]: fmt(line1h.totalCents),
    }),
    ...(combatPayElectionCents > 0 && { [FORM_1040_FIELDS.line1iCombatPayElection]: fmt(combatPayElectionCents) }),
    [FORM_1040_FIELDS.line1zTotalWages]: fmt(federal.wagesCents),
    [FORM_1040_FIELDS.line2bTaxableInterest]: fmt(federal.taxableInterestCents),
    [FORM_1040_FIELDS.line3aQualifiedDividends]: fmt(federal.qualifiedDividendsCents),
    [FORM_1040_FIELDS.line3bOrdinaryDividends]: fmt(federal.ordinaryDividendsCents),
    [FORM_1040_FIELDS.line4bIraTaxable]: fmt(retirement.iraTaxableCents),
    [FORM_1040_FIELDS.line5bPensionsTaxable]: fmt(retirement.pensionTaxableCents),
    [FORM_1040_FIELDS.line7aCapitalGainLoss]: fmt(federal.scheduleD.allowableCapitalGainLossCents),
    [FORM_1040_FIELDS.line8OtherIncome]: fmt(otherIncomeCents),
    [FORM_1040_FIELDS.line9TotalIncome]: fmt(federal.totalIncomeCents),
    [FORM_1040_FIELDS.line10Adjustments]: fmt(federal.adjustmentsCents),
    [FORM_1040_FIELDS.line11aAgi]: fmt(federal.agiCents),
    [FORM_1040_FIELDS.line11bAgiPage2]: fmt(federal.agiCents),
    [FORM_1040_FIELDS.line12eDeduction]: fmt(federal.deductionCents),
    [FORM_1040_FIELDS.line13aQbiDeduction]: fmt(federal.qbiDeductionCents),
    [FORM_1040_FIELDS.line13bScheduleOneADeductions]: fmt(federal.obbbDeductionsCents),
    [FORM_1040_FIELDS.line14TotalDeductions]: fmt(line14TotalDeductionsCents),
    [FORM_1040_FIELDS.line15TaxableIncome]: fmt(federal.taxableIncomeCents),
    [FORM_1040_FIELDS.line16Tax]: fmt(federal.incomeTaxCents),
    [FORM_1040_FIELDS.line17Schedule2Part1]: fmt(sumSafeCents([federal.amtCents, federal.excessAptcRepaymentCents])),
    [FORM_1040_FIELDS.line18TaxPlusSch2]: fmt(line18TaxPlusSch2Cents),
    [FORM_1040_FIELDS.line19ChildTaxCredit]: fmt(federal.childTaxCreditAndOdcCents),
    [FORM_1040_FIELDS.line20Schedule3Credits]: fmt(line20Schedule3CreditsCents),
    [FORM_1040_FIELDS.line21TotalCredits]: fmt(line21TotalCreditsCents),
    [FORM_1040_FIELDS.line22TaxAfterCredits]: fmt(line22TaxAfterCreditsCents),
    [FORM_1040_FIELDS.line23OtherTaxes]: fmt(line23OtherTaxesCents),
    [FORM_1040_FIELDS.line24TotalTax]: fmt(federal.totalTaxCents),
    [FORM_1040_FIELDS.line25aW2Withholding]: fmt(w2WithheldCents),
    [FORM_1040_FIELDS.line25bForm1099Withholding]: fmt(form1099WithheldCents),
    [FORM_1040_FIELDS.line25cOtherWithholding]: fmt(federal.additionalMedicareWithheldCents),
    [FORM_1040_FIELDS.line25dTotalWithholding]: fmt(federal.totalWithheldCents),
    [FORM_1040_FIELDS.line26EstimatedPayments]: fmt(federal.estimatedPaymentsCents),
    [FORM_1040_FIELDS.line33TotalPayments]: fmt(federal.totalPaymentsCents),
  };

  if (retirement.iraGrossCents > retirement.iraTaxableCents) {
    text[FORM_1040_FIELDS.line4aIraDistributions] = fmt(retirement.iraGrossCents);
  }
  if (retirement.pensionGrossCents > retirement.pensionTaxableCents) {
    text[FORM_1040_FIELDS.line5aPensionsAnnuities] = fmt(retirement.pensionGrossCents);
  }
  if ((federal.socialSecurityGrossCents ?? 0) > 0) {
    text[FORM_1040_FIELDS.line6aSocialSecurityBenefits] = fmt(federal.socialSecurityGrossCents ?? 0);
    text[FORM_1040_FIELDS.line6bSocialSecurityTaxable] = fmt(federal.socialSecurityTaxableCents ?? 0);
  }

  const schedule3Payments = scheduleThreePaymentsCents(federal);
  if (schedule3Payments > 0) text[FORM_1040_FIELDS.line31Schedule3Payments] = fmt(schedule3Payments);
  if (federal.earnedIncomeCredit) text[FORM_1040_FIELDS.line27aEarnedIncomeCredit] = fmt(federal.earnedIncomeCreditCents);
  if (federal.form8863) text[FORM_1040_FIELDS.line29EducationCredit] = fmt(federal.educationRefundableCreditCents);
  if (federal.dependentCredits.schedule8812?.lines[27] !== undefined) {
    text[FORM_1040_FIELDS.line28AdditionalChildTaxCredit] = fmt(federal.additionalChildTaxCreditCents);
  }
  const refundableAdoptionCents = individualBreakAmounts(federal.individualBreaks).adoptionRefundableCreditCents;
  if (refundableAdoptionCents > 0) text[FORM_1040_FIELDS.line30RefundableAdoptionCredit] = fmt(refundableAdoptionCents);
  const otherPaymentsCents = form1040Line32OtherPaymentsCents(federal);
  if (otherPaymentsCents > 0) text[FORM_1040_FIELDS.line32OtherPayments] = fmt(otherPaymentsCents);

  if (federal.taxExemptInterestCents > 0) {
    text[FORM_1040_FIELDS.line2aTaxExemptInterest] = fmt(federal.taxExemptInterestCents);
  }

  const balance = form1040BalanceLines(federal, input.form2210?.letIrsCalculatePenalty === true);
  if (balance.balanceCents >= 0) {
    text[FORM_1040_FIELDS.line34Overpayment] = fmt(balance.overpaymentCents);
  }
  if (balance.owedCents > 0) {
    text[FORM_1040_FIELDS.line37AmountOwed] = fmt(balance.owedCents);
  } else {
    text[FORM_1040_FIELDS.line35aRefunded] = fmt(balance.refundCents);
  }
  if (balance.penaltyCents > 0) {
    text[FORM_1040_FIELDS.line38EstimatedTaxPenalty] = fmt(balance.penaltyCents);
  }

  const qualifyingSurvivingSpouse = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true;
  const checkboxes: Record<string, boolean> = {
    [FORM_1040_FIELDS.filingStatusSingle]: result.filingStatus === "single",
    [FORM_1040_FIELDS.filingStatusMfj]: result.filingStatus === "mfj" && !qualifyingSurvivingSpouse,
    [FORM_1040_FIELDS.filingStatusMfs]: result.filingStatus === "mfs",
    [FORM_1040_FIELDS.filingStatusHoh]: result.filingStatus === "hoh",
    [FORM_1040_FIELDS.filingStatusQss]: qualifyingSurvivingSpouse,
    [FORM_1040_FIELDS.line5cPublicSafetyOfficer]: (federal.publicSafety402l?.totalExcludedCents ?? 0) > 0,
    [FORM_1040_FIELDS.line6dMfsLivedApart]:
      result.filingStatus === "mfs" && input.mfsLivedApartAllYear === true && (federal.socialSecurityGrossCents ?? 0) > 0,
    [FORM_1040_FIELDS.digitalAssetsYes]: hasCrypto,
    [FORM_1040_FIELDS.digitalAssetsNo]: !hasCrypto,
    [FORM_1040_FIELDS.line7bScheduleDNotRequired]: scheduleDNotRequired,
    ...standardDeductionCheckboxStates(input, includesSpouse),
  };

  const dependents = input.federalDependentCredits?.dependents ?? [];
  const attachedForms: AttachedIrsForms | undefined = attached ? new Set(ATTACHED_IRS_FORMS.filter((id) => attached.has(id))) : undefined;
  let dependentsPrefilled = false;
  if (dependents.length > 0) {
    checkboxes["topmostSubform[0].Page1[0].Dependents_ReadOrder[0].c1_11[0]"] = dependents.length > 4;
    dependentsPrefilled = prefillForm1040Dependents(dependents, 12, 20, text, checkboxes);
  }
  const warnings = form1040ManualSteps(dependents.length, federal, attachedForms, dependentsPrefilled).map((step) => step.message);
  const line16Box3 = form1040Line16Box3(federal);
  if (line16Box3.checked && line16Box3.formLabel) {
    checkboxes[FORM_1040_FIELDS.line16Form8615] = true;
    text[FORM_1040_FIELDS.line16OtherFormNumber] = line16Box3.formLabel;
  }
  federal.dependentCredits.dependentClasses.slice(0, 4).forEach((creditClass, index) => {
    const row = `topmostSubform[0].Page1[0].Table_Dependents[0].Row7[0].Dependent${index + 1}[0].c1_${index + 28}`;
    checkboxes[`${row}[0]`] = creditClass === "ctc";
    checkboxes[`${row}[1]`] = creditClass === "odc";
  });
  return { text, checkboxes, warnings };
}

interface RetirementLines {
  iraGrossCents: number;
  iraTaxableCents: number;
  pensionGrossCents: number;
  pensionTaxableCents: number;
}

export function retirementLines(input: TaxReturnInput, federal: TaxCalculationResult["federal"]): RetirementLines {
  const mode = federal.roundingMode;
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const retirementForms = includesSpouse ? input.form1099Rs : input.form1099Rs.filter((form) => form.owner !== "spouse");
  const pensions = retirementForms.filter((form) => !isIraDistribution(form));
  const deferredIra = sumSafeCents([
    federal.form5329?.primaryDisasterDeferredIraCents ?? 0,
    federal.form5329?.spouseDisasterDeferredIraCents ?? 0,
  ]);
  const deferredPension = Math.max(0, sumSafeCents([federal.form5329?.totalDisasterDeferredIncomeCents ?? 0, -deferredIra]));
  const rawPensionTaxable = lineRound(sumSafeCents(pensions.map(taxableAmountFor1099R)), mode);
  const pensionTaxableCents = Math.max(
    0,
    sumSafeCents([rawPensionTaxable, -deferredPension, -(federal.publicSafety402l?.totalExcludedCents ?? 0)]),
  );
  const pensionGrossCents = lineRound(sumSafeCents(pensions.map((form) => form.box1GrossDistributionCents)), mode);
  const iraTaxableCents = sumSafeCents([federal.taxableIraAndPensionCents, -pensionTaxableCents]);
  const separateIraGrossCents = lineRound(
    sumSafeCents(
      retirementForms
        .filter((form) => {
          const ownerForm = form.owner === "spouse" ? federal.spouseForm8606 : federal.form8606;
          return isIraDistribution(form) && (!ownerForm || (!isCoveredTraditionalDistribution(form) && !form.isRothConversion));
        })
        .map((form) => form.box1GrossDistributionCents),
    ),
    mode,
  );
  const qcd = federal.individualBreaks?.qcd;
  const form8606GrossCents = sumSafeCents([
    federal.form8606?.traditionalIraDistributionsCents ?? 0,
    federal.form8606 ? (qcd?.primary.excludedQcdCents ?? 0) : 0,
    federal.form8606?.rothConversionCents ?? 0,
    federal.spouseForm8606?.traditionalIraDistributionsCents ?? 0,
    federal.spouseForm8606 ? (qcd?.spouse?.excludedQcdCents ?? 0) : 0,
    federal.spouseForm8606?.rothConversionCents ?? 0,
  ]);
  const coveredRolloverCents = lineRound(
    sumSafeCents(
      retirementForms
        .filter((form) => {
          const ownerForm = form.owner === "spouse" ? federal.spouseForm8606 : federal.form8606;
          return Boolean(ownerForm) && isCoveredTraditionalDistribution(form);
        })
        .map((form) => Math.min(form.box1GrossDistributionCents, form.rolloverCents ?? 0)),
    ),
    mode,
  );
  const iraGrossCents = Math.max(sumSafeCents([separateIraGrossCents, form8606GrossCents, coveredRolloverCents]), iraTaxableCents);
  return { iraGrossCents, iraTaxableCents, pensionGrossCents, pensionTaxableCents };
}
