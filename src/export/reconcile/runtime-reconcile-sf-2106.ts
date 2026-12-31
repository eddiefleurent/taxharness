import type { TaxCalculationResult } from "../../tax/engine.js";
import { acroFormYearPipeline } from "../acroform-year-registry.js";
import { SCHEDULE_J_FIELDS } from "../federal/f1040sj-fields.js";
import { SCHEDULE_R_FIELDS } from "../federal/f1040sr-fields.js";
import { FORM_2106_FIELDS } from "../federal/f2106-fields.js";
import { FORM_2555_FIELDS } from "../federal/f2555-fields.js";
import { FORM_3903_FIELDS } from "../federal/f3903-fields.js";
import { FORM_8396_FIELDS } from "../federal/f8396-fields.js";
import { FORM_8801_FIELDS } from "../federal/f8801-fields.js";
import { FORM_8829_FIELDS } from "../federal/f8829-fields.js";
import { FORM_8839_FIELDS, type Form8839FieldMap } from "../federal/f8839-fields.js";
import { FORM_8839_2026_FIELDS } from "../federal/f8839-fields-2026.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents, selectFieldsForYear } from "./runtime-reconcile-shared.js";

export function reconcileScheduleFAndForm2106(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const { primary, check, checkNz, copiesOf, sumCheck } = createSupportingReconciler(result, forms, issues);
  const yearSupporting = acroFormYearPipeline(f.taxYear).supportingReconcile;

  const sf = primary("f1040sf");
  if (sf && f.scheduleF) {
    const sfFields = yearSupporting.f1040sf;
    check(sf, sfFields.line33TotalExpenses, f.scheduleF.line33TotalExpensesCents);
    check(sf, sfFields.line34NetFarmProfit, f.scheduleF.line34NetFarmProfitCents);
    if (f.scheduleF.accountingMethod === "accrual" && f.scheduleF.partIII) {
      check(sf, sfFields.line50GrossIncome, f.scheduleF.partIII.line50GrossIncomeCents);
      check(sf, sfFields.line50GrossIncome, f.scheduleF.line9GrossIncomeCents);
      const cashPartIFields: readonly string[] = [
        sfFields.line1aPurchasedLivestockSales,
        sfFields.line1bPurchasedLivestockBasis,
        sfFields.line1cPurchasedLivestockNet,
        sfFields.line2RaisedSales,
        sfFields.line3bCooperativeDistributionsTaxable,
        sfFields.line4bAgriculturalProgramsTaxable,
        sfFields.line8OtherFarmIncome,
        sfFields.line9GrossIncome,
      ];
      for (const cashField of cashPartIFields) {
        if ((sf.text[cashField] ?? "").trim() !== "") {
          issues.push({ scope: "supporting", code: "line_mismatch", field: cashField });
        }
      }
    } else {
      check(sf, sfFields.line9GrossIncome, f.scheduleF.line9GrossIncomeCents);
    }
  }

  const sj = primary("f1040sj");
  if (sj && f.scheduleJ?.applied) {
    const j = f.scheduleJ;
    const [b1, b2, b3] = j.baseYears;
    const J = SCHEDULE_J_FIELDS;
    check(sj, J.line1TaxableIncome, j.line1TaxableIncomeCents);
    check(sj, J.line2aElectedFarmIncome, j.line2aElectedFarmIncomeCents);
    checkNz(sj, J.line2bElectedCapitalGain, j.line2bElectedCapitalGainCents);
    checkNz(sj, J.line2cElectedUnrecapturedSection1250Gain, j.line2cElectedUnrecapturedSection1250GainCents);
    check(sj, J.line3AdjustedTaxableIncome, j.line3AdjustedTaxableIncomeCents);
    check(sj, J.line4CurrentYearTax, j.line4CurrentYearTaxCents);
    check(sj, J.line5BaseYear1TaxableIncome, b1.baseTaxableIncomeCents);
    check(sj, J.line6OneThirdElected, b1.oneThirdElectedCents);
    check(sj, J.line7BaseYear1Combined, Math.max(0, b1.combinedTaxableIncomeCents));
    check(sj, J.line8BaseYear1Tax, b1.recomputedTaxCents);
    check(sj, J.line9BaseYear2TaxableIncome, b2.baseTaxableIncomeCents);
    check(sj, J.line10OneThirdElected, b2.oneThirdElectedCents);
    check(sj, J.line11BaseYear2Combined, b2.combinedTaxableIncomeCents);
    check(sj, J.line12BaseYear2Tax, b2.recomputedTaxCents);
    check(sj, J.line13BaseYear3TaxableIncome, b3.baseTaxableIncomeCents);
    check(sj, J.line14OneThirdElected, b3.oneThirdElectedCents);
    check(sj, J.line15BaseYear3Combined, b3.combinedTaxableIncomeCents);
    check(sj, J.line16BaseYear3Tax, b3.recomputedTaxCents);
    check(sj, J.line17TotalTaxBeforePrior, j.line17TotalTaxCents);
    check(sj, J.line18AmountFromLine17, j.line17TotalTaxCents);
    check(sj, J.line19BaseYear1PriorTax, b1.priorYearTaxCents);
    check(sj, J.line20BaseYear2PriorTax, b2.priorYearTaxCents);
    check(sj, J.line21BaseYear3PriorTax, b3.priorYearTaxCents);
    check(sj, J.line22TotalPriorTax, j.line22PriorBaseTaxesCents);
    check(sj, J.line23ScheduleJTax, j.line23ScheduleJTaxCents);
  }

  const f2106 = primary("f2106");
  if (f2106 && f.form2106) {
    if ((f2106.text[FORM_2106_FIELDS.occupation] ?? "").trim() !== f.form2106.occupation) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: FORM_2106_FIELDS.occupation });
    }
    check(f2106, FORM_2106_FIELDS.line10TotalExpenses, f.form2106.line10TotalCents);
    if (f.form2106.line1VehicleCents > 0 && f.form2106.partII) {
      check(f2106, FORM_2106_FIELDS.line1VehicleColA, f.form2106.line1VehicleCents);
      const line1Cents = readFieldCents(issues, "supporting", f2106.text, FORM_2106_FIELDS.line1VehicleColA);
      const line22Cents = readFieldCents(issues, "supporting", f2106.text, FORM_2106_FIELDS.line22StandardMileage);
      const line29ACents = readFieldCents(issues, "supporting", f2106.text, FORM_2106_FIELDS.line29TotalActualColA);
      const line29BCents = readFieldCents(issues, "supporting", f2106.text, FORM_2106_FIELDS.line29TotalActualColB);
      checkEqual(
        issues,
        "supporting",
        "line_mismatch",
        line22Cents + line29ACents + line29BCents,
        line1Cents,
        FORM_2106_FIELDS.line1VehicleColA,
      );
    }
  }

  const f3903 = primary("f3903");
  if (f3903 && f.form3903?.eligible && f.form3903.line5DeductionCents > 0) {
    const M = FORM_3903_FIELDS;
    checkNz(f3903, M.line1TransportStorage, f.form3903.line1HouseholdGoodsCents);
    checkNz(f3903, M.line2TravelLodging, f.form3903.line2TravelLodgingCents);
    check(f3903, M.line3TotalExpenses, f.form3903.line3TotalExpensesCents);
    checkNz(f3903, M.line4Reimbursements, f.form3903.line4ReimbursementsCents);
    check(f3903, M.line5Deduction, f.form3903.line5DeductionCents);
  }

  const f5695 = primary("f5695");
  if (f5695 && f.individualBreaks?.form5695) {
    const f5695Year = yearSupporting.f5695;
    if (f5695Year.layout === "2026") {
      checkNz(f5695, f5695Year.fields.line3ResidentialCleanEnergyCredit, f.individualBreaks.form5695.partICreditCents);
      checkNz(f5695, f5695Year.fields.line4CarryforwardToNextYear, f.individualBreaks.form5695.partI.carryforwardToNextYearCents);
    } else {
      checkNz(f5695, f5695Year.fields.line15ResidentialCleanEnergyCredit, f.individualBreaks.form5695.partICreditCents);
      checkNz(f5695, f5695Year.fields.line32EnergyEfficientHomeImprovementCredit, f.individualBreaks.form5695.partIICreditCents);
    }
  }
  const f8396 = primary("f8396");
  if (f8396 && f.individualBreaks?.form8396) check(f8396, FORM_8396_FIELDS.line9Credit, f.individualBreaks.form8396.creditCents);
  const f8839 = primary("f8839");
  if (f8839 && f.individualBreaks?.adoptionCredit) {
    const f8839Fields = selectFieldsForYear<Form8839FieldMap>(f.taxYear, FORM_8839_FIELDS, { 2026: FORM_8839_2026_FIELDS });
    check(f8839, f8839Fields.line18NonrefundableCredit, f.individualBreaks.adoptionCredit.nonrefundableCreditCents);
    if (f8839Fields.line18bCarryforwardOut) {
      checkNz(f8839, f8839Fields.line18bCarryforwardOut, f.individualBreaks.adoptionCredit.carryforwardOutCents);
    }
  }
  const f8829 = primary("f8829");
  if (f8829 && f.individualBreaks?.form8829?.method === "regular") {
    const b = f.individualBreaks.form8829;
    check(f8829, FORM_8829_FIELDS.line36AllowableDeduction, b.deductionCents);
    checkNz(f8829, FORM_8829_FIELDS.line43OperatingCarryoverOut, b.operatingCarryoverOutCents ?? 0);
    checkNz(f8829, FORM_8829_FIELDS.line44DepreciationCarryoverOut, b.depreciationCarryoverOutCents ?? 0);
  }
  const f8801 = primary("f8801");
  if (f8801) {
    check(f8801, FORM_8801_FIELDS.line25MinimumTaxCredit, f.priorYearAmtCreditUsedCents);
    check(f8801, FORM_8801_FIELDS.line26CarryforwardOut, f.amtCreditCarryforwardOutCents);
  }
  const f2555Copies = copiesOf("f2555");
  if (f2555Copies && f.form2555) {
    sumCheck(f2555Copies, FORM_2555_FIELDS.line36HousingExclusion, f.form2555.housingExclusionCents);
    sumCheck(f2555Copies, FORM_2555_FIELDS.line42ForeignEarnedIncomeExclusion, f.form2555.foreignEarnedIncomeExclusionCents);
    sumCheck(f2555Copies, FORM_2555_FIELDS.line44AllocableDeductions, f.form2555.deductionsAllocableCents);
    sumCheck(f2555Copies, FORM_2555_FIELDS.line45NetExclusion, f.form2555.netExclusionCents);
    sumCheck(f2555Copies, FORM_2555_FIELDS.line50HousingDeduction, f.form2555.housingDeductionCents);
  }
  const sr = primary("f1040sr");
  if (sr) check(sr, SCHEDULE_R_FIELDS.line22Credit, f.scheduleRCreditCents ?? 0);
}
