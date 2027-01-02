import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  form7206DeductionCents,
  individualBreakAmounts,
  scheduleOneAdditionalIncomeCents,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
} from "../../tax/index.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { SCHEDULE_1_FIELDS, type Schedule1FieldMap } from "../federal/f1040s1-fields.js";
import { SCHEDULE_1_2026_FIELDS } from "../federal/f1040s1-fields-2026.js";
import { hsaScheduleTwoAmounts } from "../federal/f1040s2-fields.js";
import { SCHEDULE_A_FIELDS } from "../federal/f1040sa-fields.js";
import { FORM_2210_FIELDS } from "../federal/f2210-fields.js";
import { FORM_2441_FIELDS, type Form2441FieldMap } from "../federal/f2441-fields.js";
import { FORM_2441_2026_FIELDS } from "../federal/f2441-fields-2026.js";
import { FORM_6251_FIELDS } from "../federal/f6251-fields.js";
import { FORM_7206_FIELDS } from "../federal/f7206-fields.js";
import { FORM_8880_FIELDS } from "../federal/f8880-fields.js";
import { FORM_8889_FIELDS } from "../federal/f8889-fields.js";
import { FORM_8960_FIELDS } from "../federal/f8960-fields.js";
import { FORM_8995_FIELDS } from "../federal/f8995-fields.js";
import { FORM_8995_2026_FIELDS } from "../federal/f8995-fields-2026.js";
import { FORM_8995A_FIELDS } from "../federal/f8995a-fields.js";
import { FORM_8995A_2026_FIELDS } from "../federal/f8995a-fields-2026.js";
import type { SupportingIrsFormKey } from "../federal/supporting-forms.js";
import { formatIrsDollarString } from "../field-format.js";
import { form8853Schedule1Line8eCents } from "../schedule-descriptors.js";
import { reconcileForm8915F } from "./runtime-reconcile-8915f.js";
import { reconcileBusinessInvestorBreaks, reconcileScheduleCForms } from "./runtime-reconcile-breaks.js";
import { reconcileSupportingContinuations } from "./runtime-reconcile-continuations.js";
import { reconcileScheduleEicAndForm8958 } from "./runtime-reconcile-eic-8958.js";
import { reconcileForm1116Forms } from "./runtime-reconcile-f1116.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import { reconcileOverflowAndMultiCopyForms } from "./runtime-reconcile-overflow.js";
import { reconcileSchedule1AAndForm8863 } from "./runtime-reconcile-s1a-8863.js";
import { reconcileSchedule2AndForm8959 } from "./runtime-reconcile-s2-8959.js";
import { reconcileScheduleHAndForm8615 } from "./runtime-reconcile-sch-h-8615.js";
import { reconcileScheduleFAndForm2106 } from "./runtime-reconcile-sf-2106.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, selectFieldsForYear } from "./runtime-reconcile-shared.js";

function checkGreaterOf(issues: ExportReconciliationIssue[], a: bigint, b: bigint, actual: bigint, field: string): void {
  let expected = a;
  if (b > expected) expected = b;
  checkEqual(issues, "supporting", "line_mismatch", expected, actual, field);
}

export function reconcileSupportingForms(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
  input?: TaxReturnInput,
): void {
  const f = result.federal;
  const { check, checkNz, checkIfPresent, sumCheck, copiesOf, primary } = createSupportingReconciler(result, forms, issues);
  const breaks = individualBreakAmounts(f.individualBreaks);
  const s1 = primary("f1040s1");
  if (s1) {
    const s1Fields = selectFieldsForYear<Schedule1FieldMap>(f.taxYear, SCHEDULE_1_FIELDS, { 2026: SCHEDULE_1_2026_FIELDS });
    checkNz(s1, s1Fields.line6FarmIncome, f.scheduleF?.line34NetFarmProfitCents ?? 0);
    check(s1, s1Fields.line10AdditionalIncome, scheduleOneAdditionalIncomeCents(f));
    check(s1, s1Fields.line12Form2106, f.form2106?.schedule1Line12Cents ?? 0);
    check(s1, s1Fields.line14MovingExpenses, f.form3903?.schedule1Line14Cents ?? 0);
    check(s1, s1Fields.line24fSection501c18d, f.section501c18dCents);
    check(s1, s1Fields.line24hDiscriminationLegalFees, f.legalFeeAdjustments?.schedule1Line24hCents ?? 0);
    check(s1, s1Fields.line24iWhistleblowerLegalFees, f.legalFeeAdjustments?.schedule1Line24iCents ?? 0);
    check(s1, s1Fields.line26Adjustments, f.adjustmentsCents);
    check(s1, s1Fields.line8gAlaskaDividends, f.alaskaPermanentFundDividendsCents ?? 0);
    check(s1, s1Fields.line8bGambling, f.gamblingWinningsCents ?? 0);
    const unempCents = f.unemploymentCompensationCents ?? 0;
    const refundCents = f.taxableStateTaxRefundCents ?? 0;
    check(s1, s1Fields.line7Unemployment, unempCents);
    check(s1, s1Fields.line1TaxableStateTaxRefunds, refundCents);
    check(s1, s1Fields.line9TotalOtherIncome, sumSafeCents([f.otherIncomeCents, -unempCents, -refundCents]));
    const hsaOtherIncomeCents = f.hsa
      ? sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0, f.hsa.part3TotalIncomeCents])
      : 0;
    check(s1, s1Fields.line8fForm8889, hsaOtherIncomeCents);
    const nolCents = f.nolCarryforward?.schedule1Line8aCents ?? 0;
    check(s1, s1Fields.line8aNetOperatingLoss, Math.abs(nolCents));
    const excessBusinessLossLine8pCents = f.form461?.schedule1Line8pCents ?? f.excessBusinessLoss?.schedule1Line8pCents ?? 0;
    check(s1, s1Fields.line8pExcessBusinessLoss, excessBusinessLossLine8pCents);
    const foreignExclusionCents = f.form2555?.netExclusionCents ?? 0;
    check(s1, s1Fields.line8dForeignEarnedIncomeExclusion, -foreignExclusionCents);
    const form8853Line8eCents = form8853Schedule1Line8eCents(f);
    check(s1, s1Fields.line8eForm8853, form8853Line8eCents);
    check(s1, s1Fields.line24jForeignHousingDeduction, f.form2555?.housingDeductionCents ?? 0);
    const line8zCents = sumSafeCents([
      f.otherIncomeCents,
      foreignExclusionCents,
      -form8853Line8eCents,
      -hsaOtherIncomeCents,
      -(f.alaskaPermanentFundDividendsCents ?? 0),
      -(f.gamblingWinningsCents ?? 0),
      -nolCents,
      -excessBusinessLossLine8pCents,
      -unempCents,
      -refundCents,
    ]);
    check(s1, s1Fields.line8zOtherIncome, line8zCents);
  }
  reconcileSchedule1AAndForm8863(result, forms, issues);
  reconcileSchedule2AndForm8959(result, forms, issues, input);
  const yearSupporting = acroFormYearPipeline(f.taxYear).supportingReconcile;
  const s3 = primary("f1040s3");
  if (s3) {
    const s3Fields = yearSupporting.f1040s3;
    if (breaks.saversCreditCents !== 0 || f.foreignTaxCreditCents !== 0) {
      checkNz(s3, s3Fields.line1ForeignTaxCredit, f.foreignTaxCreditCents);
      checkNz(s3, s3Fields.line4RetirementSavingsCredit, breaks.saversCreditCents);
    }
    checkNz(s3, s3Fields.line2DependentCareCredit, f.childAndDependentCareCreditCents);
    checkNz(s3, s3Fields.line3EducationCredit, f.educationNonrefundableCreditCents);
    checkNz(s3, s3Fields.line5aResidentialCleanEnergyCredit, breaks.form5695PartICreditCents);
    checkNz(s3, s3Fields.line5bEnergyEfficientHomeImprovementCredit, breaks.form5695PartIICreditCents);
    checkNz(s3, s3Fields.line6dScheduleRCredit, f.scheduleRCreditCents ?? 0);
    const credits = scheduleThreeCreditsCents(f);
    if (credits > 0) check(s3, s3Fields.line8NonrefundableCredits, credits);
    const irc1341CreditCents = f.irc1341?.schedule3Line13zCreditCents ?? 0;
    const payments = scheduleThreePaymentsCents(f);
    if (payments > 0) {
      check(s3, s3Fields.line15OtherPayments, payments);
      checkNz(s3, s3Fields.line9NetPremiumTaxCredit, f.netPremiumTaxCreditCents);
      checkNz(s3, s3Fields.line11ExcessSocialSecurity, f.excessSocialSecurityCreditCents);
      if (irc1341CreditCents > 0) {
        check(s3, s3Fields.line13bSection1341Credit, irc1341CreditCents);
        check(s3, s3Fields.line14TotalOtherPayments, irc1341CreditCents);
      }
    }
  }
  const sa = primary("f1040sa");
  if (sa) {
    if (f.deductionUsed === "standard") {
      check(sa, SCHEDULE_A_FIELDS.line16Other, f.deductionCents);
      checkEqual(
        issues,
        "supporting",
        "line_mismatch",
        readFieldCents(issues, "supporting", sa.text, SCHEDULE_A_FIELDS.line17Total),
        0n,
        SCHEDULE_A_FIELDS.line17Total,
      );
    } else {
      check(sa, SCHEDULE_A_FIELDS.line17Total, f.deductionCents);
      const scheduleA = f.scheduleA;
      if (scheduleA) {
        const gamblingCents = scheduleA.gamblingLossesCents ?? 0;
        const line15Cents = f.form4684?.scheduleALine15CasualtyLossCents ?? 0;
        const sectionBTheftCents = f.form4684?.sectionBScheduleALine16LossCents ?? 0;
        const irweCents = scheduleA.impairmentRelatedWorkExpensesCents ?? 0;
        const irc1341Cents = scheduleA.irc1341DeductionCents ?? 0;
        const excessEducatorCents = scheduleA.excessEducatorExpensesCents ?? 0;
        const pmiCents = scheduleA.mortgageInsurancePremiumsCents ?? 0;
        const otherTaxesCents = scheduleA.otherTaxesCents;
        const nonDisasterCents = sumSafeCents([
          line15Cents,
          sectionBTheftCents,
          irweCents,
          irc1341Cents,
          excessEducatorCents,
          scheduleA.saltCappedCents,
          otherTaxesCents,
          scheduleA.medicalDeductibleCents,
          scheduleA.charitableCashDeductibleCents,
          scheduleA.charitableNonCashDeductibleCents,
          scheduleA.charitableConservationDeductibleCents,
          scheduleA.mortgageInterestCents,
          pmiCents,
          scheduleA.investmentInterestCents,
          gamblingCents,
          scheduleA.otherItemizedCents,
        ]);
        const disasterCents = Math.max(0, sumSafeCents([scheduleA.itemizedBeforeSection68Cents, -nonDisasterCents]));
        check(sa, SCHEDULE_A_FIELDS.line6OtherTaxes, otherTaxesCents);
        check(sa, SCHEDULE_A_FIELDS.line7Taxes, sumSafeCents([scheduleA.saltCappedCents, otherTaxesCents]));
        checkNz(sa, SCHEDULE_A_FIELDS.line8dMortgageInsurance, pmiCents);
        check(sa, SCHEDULE_A_FIELDS.line9Interest, scheduleA.investmentInterestCents);
        check(
          sa,
          SCHEDULE_A_FIELDS.line10Interest,
          sumSafeCents([scheduleA.mortgageInterestCents, pmiCents, scheduleA.investmentInterestCents]),
        );
        checkNz(sa, SCHEDULE_A_FIELDS.line15CasualtyAndTheft, line15Cents);
        check(
          sa,
          SCHEDULE_A_FIELDS.line16Other,
          sumSafeCents([
            gamblingCents,
            disasterCents,
            sectionBTheftCents,
            irweCents,
            irc1341Cents,
            excessEducatorCents,
            scheduleA.otherItemizedCents,
          ]),
        );
        if (gamblingCents > 0 && disasterCents > 0) {
          const description = sa.text[SCHEDULE_A_FIELDS.line16OtherDescription] ?? "";
          const hasAmount = (cents: number) =>
            description.includes(formatUsd(cents)) || description.includes(`$${formatIrsDollarString(cents, f.roundingMode)}`);
          if (!hasAmount(gamblingCents) || !hasAmount(disasterCents))
            issues.push({ scope: "supporting", code: "line_mismatch", field: SCHEDULE_A_FIELDS.line16OtherDescription });
        }
      }
    }
  }
  reconcileForm1116Forms(result, forms, issues);
  const f2210 = primary("f2210");
  if (f2210 && f.form2210) {
    check(f2210, FORM_2210_FIELDS.line9RequiredAnnualPayment, f.form2210.requiredAnnualPaymentCents);
    checkNz(f2210, FORM_2210_FIELDS.line19Penalty, f.form2210.estimatedPenaltyCents ?? 0);
  }
  const f2441 = primary("f2441");
  if (f2441 && f.form2441) {
    const f2441Fields = selectFieldsForYear<Form2441FieldMap>(f.taxYear, FORM_2441_FIELDS, { 2026: FORM_2441_2026_FIELDS });
    checkIfPresent(f2441, f2441Fields.line11Credit, f.form2441.creditCents);
    checkNz(f2441, f2441Fields.line25Excluded, f.form2441.excludedEmployerBenefitsCents);
    checkNz(f2441, f2441Fields.line26Taxable, f.form2441.taxableEmployerBenefitsCents);
  }
  const f5329Copies = copiesOf("f5329");
  if (f5329Copies && f5329Copies.length > 0) {
    const f5329Fields = yearSupporting.f5329;
    sumCheck(f5329Copies, f5329Fields.line4AdditionalTax, f.earlyDistributionPenaltyCents);
    sumCheck(f5329Copies, f5329Fields.line8EducationAdditionalTax, f.form1099Q?.totalAdditionalTaxCents ?? 0);
    sumCheck(f5329Copies, f5329Fields.line17AdditionalTax, f.form5329?.totalPartThreeTaxCents ?? 0);
    sumCheck(f5329Copies, f5329Fields.line25AdditionalTax, f.form5329?.totalPartFourTaxCents ?? 0);
    sumCheck(f5329Copies, f5329Fields.line49AdditionalTax, hsaScheduleTwoAmounts(f).excessContributionExciseCents);
    sumCheck(f5329Copies, f5329Fields.line55TotalRmdTax, f.form5329?.totalPartNineTaxCents ?? 0);
  }

  const f6251 = primary("f6251");
  if (f6251 && f.form6251) {
    check(f6251, FORM_6251_FIELDS.line4Amti, f.form6251.amtiCents);
    check(f6251, FORM_6251_FIELDS.line5Exemption, f.form6251.exemptionCents);
    check(f6251, FORM_6251_FIELDS.line9TentativeMinimumTax, f.form6251.tentativeMinimumTaxCents);
    check(f6251, FORM_6251_FIELDS.line11Amt, f.amtCents);
  }

  const f8582 = primary("f8582");
  if (f8582) {
    checkNz(f8582, yearSupporting.f8582.fields.line9SpecialAllowance, f.form8582?.specialAllowanceCents ?? 0);
  }

  const f8606Fields = yearSupporting.f8606;
  const check8606 = (key: SupportingIrsFormKey, form: typeof f.form8606) => {
    const values = primary(key);
    if (!values || !form) return;
    const hasOutflows = form.traditionalIraDistributionsCents > 0 || form.rothConversionCents > 0;
    check(values, f8606Fields.line14RemainingBasis, hasOutflows ? form.remainingBasisCarryforwardCents : form.totalBasisCents);
    check(values, f8606Fields.line3TotalBasis, form.totalBasisCents);
    if (form.rothConversionCents > 0) check(values, f8606Fields.line18TaxableConversion, form.taxableConversionCents);
    if (form.traditionalIraDistributionsCents > 0)
      check(values, f8606Fields.line15cTaxableDistribution, form.taxableTraditionalIraDistributionsCents);
  };
  check8606("f8606", f.form8606);
  check8606("f8606_spouse", f.spouseForm8606);

  const f8889Copies = copiesOf("f8889");
  if (f8889Copies && f8889Copies.length > 0 && f.hsa) {
    const accounts = [f.hsa.primary, ...(f.hsa.spouse ? [f.hsa.spouse] : [])];
    const h = FORM_8889_FIELDS;
    const fields: ReadonlyArray<readonly [string, (a: (typeof accounts)[number]) => number]> = [
      [h.line13Deduction, (a) => a.deductionCents],
      [h.line16TaxableDistributions, (a) => a.taxableDistributionCents],
      [h.line17bAdditionalTax, (a) => a.distributionAdditionalTaxCents],
      [h.line20TotalIncome, (a) => a.part3TotalIncomeCents],
      [h.line21AdditionalTax, (a) => a.part3AdditionalTaxCents],
    ];
    for (const [field, pick] of fields) {
      sumCheck(f8889Copies, field, sumSafeCents(accounts.map(pick)));
    }
  }

  const f8960 = primary("f8960");
  if (f8960) {
    const invInterest =
      f.deductionUsed === "itemized" ? (f.scheduleA?.niitAllowedInvestmentInterestCents ?? f.scheduleA?.investmentInterestCents ?? 0) : 0;
    const allocableStateTax =
      f.deductionUsed === "itemized"
        ? (f.scheduleA?.niitAllowedStateLocalForeignTaxCents ?? f.scheduleA?.niitAllocableStateTaxCents ?? 0)
        : 0;
    const line9d = sumSafeCents([invInterest, allocableStateTax, 0]);
    checkNz(f8960, FORM_8960_FIELDS.line9aInvestmentInterest, invInterest);
    checkNz(f8960, FORM_8960_FIELDS.line9bStateLocalForeignTax, allocableStateTax);
    check(f8960, FORM_8960_FIELDS.line9dDeductionsSubtotal, line9d);
    check(f8960, FORM_8960_FIELDS.line11Deductions, line9d);
    check(f8960, FORM_8960_FIELDS.line13Magi, f.niitMagiCents);
    check(f8960, FORM_8960_FIELDS.line17Tax, f.niitCents);
  }

  const f8962 = primary("f8962");
  if (f8962 && f.form8962) {
    const f8962Year = yearSupporting.f8962;
    const f8962Fields = f8962Year.fields;
    check(f8962, f8962Fields.line24, f.form8962.totalPtcCents);
    check(f8962, f8962Fields.line25, f.form8962.totalAptcCents);
    if (f.form8962.excessAptcCents > 0) {
      if (f8962Year.layout === "2026") {
        check(f8962, f8962Fields.line27, f.form8962.excessAptcCents);
      } else {
        check(f8962, f8962Fields.line29, f.excessAptcRepaymentCents);
      }
    } else {
      check(f8962, f8962Fields.line26, f.netPremiumTaxCreditCents);
    }
  }

  reconcileScheduleCForms(result, forms, issues);

  const sseCopies = copiesOf("f1040sse");
  if (sseCopies && sseCopies.length > 0) {
    const sseFields = yearSupporting.f1040sse;
    sumCheck(sseCopies, sseFields.line12SelfEmploymentTax, f.seTaxCents);
    sumCheck(sseCopies, sseFields.line13HalfSeTax, f.deductibleHalfSeTaxCents);
  }

  const seForm = primary("f1040se");
  if (seForm) check(seForm, yearSupporting.f1040se.line41TotalIncomeOrLoss, f.scheduleEOrdinaryIncomeCents);
  const f8995 = primary("f8995");
  if (f8995) {
    if (f.taxYear >= 2026) {
      const line15 = readFieldCents(issues, "supporting", f8995.text, FORM_8995_2026_FIELDS.line15QbiBeforeMinimum);
      const line16 = readFieldCents(issues, "supporting", f8995.text, FORM_8995_2026_FIELDS.line16MinimumQbiDeduction);
      const line17 = readFieldCents(issues, "supporting", f8995.text, FORM_8995_2026_FIELDS.line17QbiDeduction);
      checkGreaterOf(issues, line15, line16, line17, FORM_8995_2026_FIELDS.line17QbiDeduction);
      check(f8995, FORM_8995_2026_FIELDS.line17QbiDeduction, f.qbiDeductionCents);
    } else {
      check(f8995, FORM_8995_FIELDS.line15QbiDeduction, f.qbiDeductionCents);
    }
  }
  const f8995a = primary("f8995a");
  if (f8995a) {
    if (f.taxYear >= 2026) {
      const line39 = readFieldCents(issues, "supporting", f8995a.text, FORM_8995A_2026_FIELDS.line39QbiBeforeMinimum);
      const line40 = readFieldCents(issues, "supporting", f8995a.text, FORM_8995A_2026_FIELDS.line40MinimumQbiDeduction);
      const line41 = readFieldCents(issues, "supporting", f8995a.text, FORM_8995A_2026_FIELDS.line41TotalQbiDeduction);
      checkGreaterOf(issues, line39, line40, line41, FORM_8995A_2026_FIELDS.line41TotalQbiDeduction);
      check(f8995a, FORM_8995A_2026_FIELDS.line41TotalQbiDeduction, f.qbiDeductionCents);
    } else {
      check(f8995a, FORM_8995A_FIELDS.line39TotalQbiDeduction, f.qbiDeductionCents);
    }
  }
  const f8880 = primary("f8880");
  if (f8880) check(f8880, FORM_8880_FIELDS.line12Credit, breaks.saversCreditCents);
  const f7206 = primary("f7206");
  if (f7206) check(f7206, FORM_7206_FIELDS.line14Deduction, form7206DeductionCents(f.individualBreaks?.seHealthInsurance));
  const f8815 = primary("f8815");
  if (f8815 && f.form8815) check(f8815, yearSupporting.f8815.line14ExcludableInterest, f.form8815.appliedExclusionCents);
  const f8824 = primary("f8824");
  if (f8824 && f.form8824) check(f8824, yearSupporting.f8824.line23RecognizedGain, f.form8824.recognizedGainCents);
  reconcileBusinessInvestorBreaks(result, forms, issues);
  reconcileForm8915F(result, forms, issues, input);
  reconcileOverflowAndMultiCopyForms(result, forms, issues);
  reconcileSupportingContinuations(forms, issues);
  reconcileScheduleHAndForm8615(result, forms, issues);
  reconcileScheduleEicAndForm8958(result, forms, issues, input);
  reconcileScheduleFAndForm2106(result, forms, issues);
}
