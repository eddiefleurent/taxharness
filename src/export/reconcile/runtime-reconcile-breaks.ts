import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FORM_461_FIELDS } from "../federal/f461-fields.js";
import { FORM_982_FIELDS } from "../federal/f982-fields.js";
import { SCHEDULE_C_FIELDS, SCHEDULE_C_PART_V_ROWS } from "../federal/f1040sc-fields.js";
import {
  FORM_4562_FIELDS,
  FORM_4562_PART_VI_ROWS,
  form4562GdsRealRowFields,
  form4562Section179RowFields,
} from "../federal/f4562-fields.js";
import { FORM_4684_FIELDS } from "../federal/f4684-fields.js";
import { FORM_4797_FIELDS, FORM_4797_PART2_LINE10_ROWS } from "../federal/f4797-fields.js";
import { FORM_4952_FIELDS } from "../federal/f4952-fields.js";
import { FORM_6252_FIELDS } from "../federal/f6252-fields.js";
import { FORM_6781_FIELDS } from "../federal/f6781-fields.js";
import { FORM_8283_SECTION_A_ROWS, FORM_8283_SECTION_B_ROWS } from "../federal/f8283-fields.js";
import { FORM_8853_FIELDS } from "../federal/f8853-fields.js";
import { FORM_8915F_FIELDS } from "../federal/f8915f-fields.js";
import { FORM_8997_FIELDS } from "../federal/f8997-fields.js";
import { createSupportingReconciler } from "./runtime-reconcile-helpers.js";
import type { SupportingFormValuesMap } from "./runtime-reconcile-shared.js";
import { checkEqual, type ExportReconciliationIssue, readFieldCents } from "./runtime-reconcile-shared.js";

const SCHEDULE_C_EXPENSE_FIELDS = [
  SCHEDULE_C_FIELDS.line8Advertising,
  SCHEDULE_C_FIELDS.line9CarAndTruck,
  SCHEDULE_C_FIELDS.line10CommissionsFees,
  SCHEDULE_C_FIELDS.line11ContractLabor,
  SCHEDULE_C_FIELDS.line12Depletion,
  SCHEDULE_C_FIELDS.line13Depreciation,
  SCHEDULE_C_FIELDS.line14EmployeeBenefits,
  SCHEDULE_C_FIELDS.line15Insurance,
  SCHEDULE_C_FIELDS.line16aInterestMortgage,
  SCHEDULE_C_FIELDS.line16bInterestOther,
  SCHEDULE_C_FIELDS.line17LegalProfessional,
  SCHEDULE_C_FIELDS.line18OfficeExpense,
  SCHEDULE_C_FIELDS.line19PensionProfitSharing,
  SCHEDULE_C_FIELDS.line20aRentVehicles,
  SCHEDULE_C_FIELDS.line20bRentOtherProperty,
  SCHEDULE_C_FIELDS.line21RepairsMaintenance,
  SCHEDULE_C_FIELDS.line22Supplies,
  SCHEDULE_C_FIELDS.line23TaxesLicenses,
  SCHEDULE_C_FIELDS.line24aTravel,
  SCHEDULE_C_FIELDS.line24bDeductibleMeals,
  SCHEDULE_C_FIELDS.line25Utilities,
  SCHEDULE_C_FIELDS.line26Wages,
  SCHEDULE_C_FIELDS.line27aEnergyEfficient,
  SCHEDULE_C_FIELDS.line27bOtherExpenses,
] as const;

export function reconcileScheduleCForms(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const { copiesOf, sumCheck } = createSupportingReconciler(result, forms, issues);
  const scTriggered = f.scheduleCNetProfitCents !== 0 || f.hasScheduleCActivity === true;
  const scCopies = copiesOf("f1040sc");
  if (scTriggered && (!scCopies || scCopies.length === 0)) {
    issues.push({ scope: "supporting", code: "missing_copy", field: "f1040sc" });
  }
  if (!scCopies || scCopies.length === 0) return;
  for (const copy of scCopies) {
    if (Object.keys(copy.text).length === 0) {
      issues.push({ scope: "supporting", code: "empty_copy", field: "f1040sc" });
      continue;
    }
    let partVSum = 0n;
    for (const row of SCHEDULE_C_PART_V_ROWS) {
      partVSum += readFieldCents(issues, "supporting", copy.text, row.amount);
    }
    const line48 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line48TotalOtherExpenses);
    const line27b = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line27bOtherExpenses);
    checkEqual(issues, "supporting", "part_v_sum_mismatch", partVSum, line48, SCHEDULE_C_FIELDS.line48TotalOtherExpenses);
    checkEqual(issues, "supporting", "line_mismatch", line48, line27b, SCHEDULE_C_FIELDS.line27bOtherExpenses);

    let expenseSum = 0n;
    for (const field of SCHEDULE_C_EXPENSE_FIELDS) {
      expenseSum += readFieldCents(issues, "supporting", copy.text, field);
    }
    const line28 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line28TotalExpenses);
    checkEqual(issues, "supporting", "line_mismatch", expenseSum, line28, SCHEDULE_C_FIELDS.line28TotalExpenses);

    const line7 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line7GrossIncome);
    const line29 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line29TentativeProfit);
    checkEqual(issues, "supporting", "line_mismatch", line7 - line28, line29, SCHEDULE_C_FIELDS.line29TentativeProfit);

    const line30 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line30HomeOffice);
    const line31 = readFieldCents(issues, "supporting", copy.text, SCHEDULE_C_FIELDS.line31NetProfit);
    checkEqual(issues, "supporting", "line_mismatch", line29 - line30, line31, SCHEDULE_C_FIELDS.line31NetProfit);
  }
  sumCheck(scCopies, SCHEDULE_C_FIELDS.line31NetProfit, f.scheduleCNetProfitCents);
}

export function reconcileBusinessInvestorBreaks(
  result: TaxCalculationResult,
  forms: SupportingFormValuesMap,
  issues: ExportReconciliationIssue[],
): void {
  const f = result.federal;
  const { exact, primary, copiesOf, check, checkNz } = createSupportingReconciler(result, forms, issues);

  const f6781 = primary("f6781");
  if (f6781 && f.form6781) {
    check(f6781, FORM_6781_FIELDS.line7NetGainLoss, f.form6781.line7NetGainLossCents);
    check(f6781, FORM_6781_FIELDS.line8ShortTerm, f.form6781.line8ShortTermGainLossCents);
    check(f6781, FORM_6781_FIELDS.line9LongTerm, f.form6781.line9LongTermGainLossCents);
  }

  const f982 = primary("f982");
  if (f982 && f.form982 && f.form982.excludedCanceledDebtCents > 0) {
    const form = f.form982;
    const reductions = form.attributeReductions;
    const basisOnLine4 = !form.electBasisReductionFirst && form.qualifiedRealPropertyBusiness;
    const basisOnLine10a = !form.electBasisReductionFirst && !form.qualifiedRealPropertyBusiness;
    check(f982, FORM_982_FIELDS.line2TotalExcluded, form.excludedCanceledDebtCents);
    check(f982, FORM_982_FIELDS.line4QualifiedRealPropertyBasisReduction, basisOnLine4 ? reductions.basisReductionCents : 0);
    check(f982, FORM_982_FIELDS.line5BasisReductionElection, form.electBasisReductionFirst ? reductions.basisReductionCents : 0);
    check(f982, FORM_982_FIELDS.line6NolReduction, reductions.nolReductionCents);
    check(f982, FORM_982_FIELDS.line7GbcReduction, reductions.generalBusinessCreditReductionCents);
    check(f982, FORM_982_FIELDS.line8MtcReduction, reductions.minimumTaxCreditReductionCents);
    check(f982, FORM_982_FIELDS.line9CapitalLossReduction, reductions.capitalLossCarryoverReductionCents);
    check(f982, FORM_982_FIELDS.line10aBasisReduction, basisOnLine10a ? reductions.basisReductionCents : 0);
    check(f982, FORM_982_FIELDS.line10bPrincipalResidenceBasisReduction, reductions.principalResidenceBasisReductionCents);
    check(f982, FORM_982_FIELDS.line12PassiveActivityReduction, reductions.passiveActivityLossReductionCents);
    check(f982, FORM_982_FIELDS.line13ForeignTaxCreditReduction, reductions.foreignTaxCreditReductionCents);
    for (const farm of [
      FORM_982_FIELDS.line11aQualifiedFarmDepreciableBasis,
      FORM_982_FIELDS.line11bQualifiedFarmLandBasis,
      FORM_982_FIELDS.line11cQualifiedFarmOtherBasis,
    ]) {
      check(f982, farm, 0);
    }
  }

  const f4562 = primary("f4562");
  if (f4562 && f.form4562) {
    checkNz(f4562, FORM_4562_FIELDS.line12Section179Deduction, f.form4562.section179AllowedCents);
    checkNz(f4562, FORM_4562_FIELDS.line14BonusDepreciation, f.form4562.bonusDepreciationCents);
    check(f4562, FORM_4562_FIELDS.line22TotalDepreciation, f.form4562.totalDepreciationCents);
    if (f4562.text[FORM_4562_FIELDS.line8TotalElected] !== undefined || f.form4562.section179TentativeCents > 0) {
      const sec179Row1 = readFieldCents(issues, "supporting", f4562.text, form4562Section179RowFields(0).elected);
      const sec179Row2 = readFieldCents(issues, "supporting", f4562.text, form4562Section179RowFields(1).elected);
      const line8 = readFieldCents(issues, "supporting", f4562.text, FORM_4562_FIELDS.line8TotalElected);
      checkEqual(issues, "supporting", "part_i_sum_mismatch", sec179Row1 + sec179Row2, line8, FORM_4562_FIELDS.line8TotalElected);
    }
    const realPeriods: readonly (27.5 | 39)[] = [27.5, 39];
    for (const period of realPeriods) {
      const matching = f.form4562.assets.filter(
        (asset) => asset.placedInServiceYear === f.taxYear && asset.recoveryPeriodYears === period && asset.macrsDepreciationCents > 0,
      );
      if (matching.length === 0) continue;
      const r0 = form4562GdsRealRowFields(period, 0);
      const r1 = form4562GdsRealRowFields(period, 1);
      const basisSum =
        readFieldCents(issues, "supporting", f4562.text, r0.basis) + readFieldCents(issues, "supporting", f4562.text, r1.basis);
      const dedSum =
        readFieldCents(issues, "supporting", f4562.text, r0.deduction) + readFieldCents(issues, "supporting", f4562.text, r1.deduction);
      checkEqual(
        issues,
        "supporting",
        "part_iii_sum_mismatch",
        basisSum,
        exact(sumSafeCents(matching.map((asset) => asset.macrsBasisCents))),
        r0.basis,
      );
      checkEqual(
        issues,
        "supporting",
        "part_iii_sum_mismatch",
        dedSum,
        exact(sumSafeCents(matching.map((asset) => asset.macrsDepreciationCents))),
        r0.deduction,
      );
    }
  }
  const startupAmortCents = f.scheduleCBreaks?.totalStartupAmortizationCents ?? 0;
  if (f4562 && startupAmortCents > 0) {
    check(f4562, FORM_4562_FIELDS.line44TotalAmortization, startupAmortCents);
    const row1 = readFieldCents(issues, "supporting", f4562.text, FORM_4562_PART_VI_ROWS[0].amortizationForYear);
    const row2 = readFieldCents(issues, "supporting", f4562.text, FORM_4562_PART_VI_ROWS[1].amortizationForYear);
    const line43 = readFieldCents(issues, "supporting", f4562.text, FORM_4562_FIELDS.line43PriorAmortization);
    const line44 = readFieldCents(issues, "supporting", f4562.text, FORM_4562_FIELDS.line44TotalAmortization);
    checkEqual(issues, "supporting", "part_vi_sum_mismatch", row1 + row2 + line43, line44, FORM_4562_FIELDS.line44TotalAmortization);
  }

  const f4684Copies = copiesOf("f4684");
  const f4684 = f4684Copies?.[0];
  if (f4684 && f4684Copies && f.form4684) {
    const currentYearSectionA = f.form4684.sectionAEvents.filter((ev) => !ev.electPriorYear165i);
    if (currentYearSectionA.length > 0) {
      for (let i = 0; i < currentYearSectionA.length; i += 1) {
        const event = currentYearSectionA[i];
        const copy = f4684Copies[i];
        if (!event) continue;
        if (!copy) {
          issues.push({ scope: "supporting", code: "missing_copy", field: FORM_4684_FIELDS.line12NetEventLoss });
          continue;
        }
        check(copy, FORM_4684_FIELDS.line12NetEventLoss, event.line12NetEventLossCents);
      }
    }
    if (f.form4684.sectionAEvents.length > 0) {
      check(f4684, FORM_4684_FIELDS.line14TotalPersonalLosses, f.form4684.line14TotalPersonalLossesCents);
      if (f.form4684.scheduleALine15CasualtyLossCents > 0) {
        check(f4684, FORM_4684_FIELDS.line18ScheduleALine15, f.form4684.scheduleALine15CasualtyLossCents);
      }
      if (f.form4684.line15NetPersonalGainCents > 0) {
        check(f4684, FORM_4684_FIELDS.line15QualifiedDisasterOrNetGain, f.form4684.line15NetPersonalGainCents);
      } else if (f.form4684.netQualifiedDisasterLossCents > 0) {
        check(f4684, FORM_4684_FIELDS.line15QualifiedDisasterOrNetGain, f.form4684.netQualifiedDisasterLossCents);
      }
    }
    if (f.form4684.sectionBShortTermGainsCents > 0) {
      check(f4684, FORM_4684_FIELDS.line30ColC, f.form4684.sectionBShortTermGainsCents);
    }
    if (f.form4684.sectionBLine31NetShortTermCents !== 0) {
      check(f4684, FORM_4684_FIELDS.line31NetShortTermBusiness, f.form4684.sectionBLine31NetShortTermCents);
    }
    if (f.form4684.sectionBShortTermIncomeProducingLossCents > 0) {
      check(f4684, FORM_4684_FIELDS.line32ShortTermScheduleALine16, f.form4684.sectionBShortTermIncomeProducingLossCents);
    }
    if (f.form4684.sectionBLine36LongTermGainsCents > 0) {
      check(f4684, FORM_4684_FIELDS.line36TotalLongTermGains, f.form4684.sectionBLine36LongTermGainsCents);
    }
    if (f.form4684.sectionBLine37LongTermLossesCents > 0) {
      check(f4684, FORM_4684_FIELDS.line37TotalLongTermLosses, f.form4684.sectionBLine37LongTermLossesCents);
    }
    if (f.form4684.sectionBLine38aNetLongTermBusinessCents !== 0) {
      check(f4684, FORM_4684_FIELDS.line38aLongTermBusiness, f.form4684.sectionBLine38aNetLongTermBusinessCents);
    }
    if (f.form4684.sectionBLine38bLongTermScheduleALine16Cents > 0) {
      check(f4684, FORM_4684_FIELDS.line38bLongTermScheduleALine16, f.form4684.sectionBLine38bLongTermScheduleALine16Cents);
    }
    if (f.form4684.sectionBLine39LongTermNetGainCents > 0) {
      check(f4684, FORM_4684_FIELDS.line39LongTermNetGain, f.form4684.sectionBLine39LongTermNetGainCents);
    }
  }
  const f4797 = primary("f4797");
  if (f4797) {
    const f4684Line14Cents = f.form4684
      ? sumSafeCents([f.form4684.sectionBLine31NetShortTermCents, f.form4684.sectionBLine38aNetLongTermBusinessCents])
      : 0;
    const f6252Line15Cents = f.form6252?.ordinaryRecaptureCents ?? 0;
    const f8824Line16Cents = f.form8824?.ordinaryRecaptureCents ?? 0;
    checkNz(f4797, FORM_4797_FIELDS.line14, f4684Line14Cents);
    checkNz(f4797, FORM_4797_FIELDS.line15, f6252Line15Cents);
    checkNz(f4797, FORM_4797_FIELDS.line16, f8824Line16Cents);
    check(f4797, FORM_4797_FIELDS.line17, f.form4797OrdinaryLossCents);
    check(f4797, FORM_4797_FIELDS.line18b, f.form4797OrdinaryLossCents);
    let line10Sum = 0n;
    let nonZeroParts = 0;
    for (const row of FORM_4797_PART2_LINE10_ROWS) {
      const val = readFieldCents(issues, "supporting", f4797.text, row.gainLoss);
      if (val !== 0n) nonZeroParts += 1;
      line10Sum += val;
    }
    const line14Val = readFieldCents(issues, "supporting", f4797.text, FORM_4797_FIELDS.line14);
    const line15Val = readFieldCents(issues, "supporting", f4797.text, FORM_4797_FIELDS.line15);
    const line16Val = readFieldCents(issues, "supporting", f4797.text, FORM_4797_FIELDS.line16);
    if (line14Val !== 0n) nonZeroParts += 1;
    if (line15Val !== 0n) nonZeroParts += 1;
    if (line16Val !== 0n) nonZeroParts += 1;
    const part2Sum = line10Sum + line14Val + line15Val + line16Val;
    const line17Val = readFieldCents(issues, "supporting", f4797.text, FORM_4797_FIELDS.line17);
    const diff = part2Sum >= line17Val ? part2Sum - line17Val : line17Val - part2Sum;
    const tolerance = f.roundingMode === "wholeDollar" ? BigInt(Math.floor(nonZeroParts / 2)) * 100n : 0n;
    if (diff > tolerance) {
      issues.push({ scope: "supporting", code: "part_ii_sum_mismatch", field: FORM_4797_FIELDS.line17 });
    }
  }
  const f8997 = primary("f8997");
  if (f8997 && f.opportunityZones) {
    const oz = f.opportunityZones;
    const F = FORM_8997_FIELDS;
    check(f8997, F.part1TotalShortTerm, oz.totalBeginningShortTermCents);
    check(f8997, F.part1TotalLongTerm, oz.totalBeginningLongTermCents);
    check(f8997, F.part2TotalShortTerm, oz.totalDeferredShortTermCents);
    check(f8997, F.part2TotalLongTerm, oz.totalDeferredLongTermCents);
    check(f8997, F.part3TotalShortTerm, oz.totalInclusionShortTermCents);
    check(f8997, F.part3TotalLongTerm, oz.totalInclusionLongTermCents);
    check(f8997, F.part4TotalShortTerm, oz.totalEndingShortTermCents);
    check(f8997, F.part4TotalLongTerm, oz.totalEndingLongTermCents);
  }
  const form461 = f.form461 ?? f.excessBusinessLoss;
  const f461 = primary("f461");
  if (f461 && form461?.required) {
    check(f461, FORM_461_FIELDS.line2ScheduleC, form461.scheduleCNetProfitCents);
    check(f461, FORM_461_FIELDS.line4Form4797, form461.form4797OrdinaryCents);
    check(f461, FORM_461_FIELDS.line6ScheduleF, form461.scheduleFNetProfitCents);
    check(f461, FORM_461_FIELDS.line14NetBusinessIncomeLoss, form461.netBusinessIncomeCents);
    check(f461, FORM_461_FIELDS.line15Threshold, form461.thresholdCents);
    check(f461, FORM_461_FIELDS.line16ExcessBusinessLoss, form461.worksheet.line16Cents);
    check(f461, FORM_461_FIELDS.line3CapitalGainLoss, form461.worksheet.line3Cents);
    check(f461, FORM_461_FIELDS.line5ScheduleE, form461.worksheet.line5Cents);
    check(f461, FORM_461_FIELDS.line8OtherBusiness, form461.worksheet.line8Cents);
    check(f461, FORM_461_FIELDS.line9TotalIncomeLoss, form461.worksheet.line9Cents);
    check(f461, FORM_461_FIELDS.line10NonBusinessIncome, form461.worksheet.line10Cents);
    check(f461, FORM_461_FIELDS.line11NonBusinessLosses, form461.worksheet.line11Cents);
    check(f461, FORM_461_FIELDS.line12NetNonBusiness, form461.worksheet.line12Cents);
    check(f461, FORM_461_FIELDS.line13Adjustment, form461.worksheet.line13Cents);
    const line9 = readFieldCents(issues, "supporting", f461.text, FORM_461_FIELDS.line9TotalIncomeLoss);
    const line13 = readFieldCents(issues, "supporting", f461.text, FORM_461_FIELDS.line13Adjustment);
    const line14 = readFieldCents(issues, "supporting", f461.text, FORM_461_FIELDS.line14NetBusinessIncomeLoss);
    const line15 = readFieldCents(issues, "supporting", f461.text, FORM_461_FIELDS.line15Threshold);
    const line16 = readFieldCents(issues, "supporting", f461.text, FORM_461_FIELDS.line16ExcessBusinessLoss);
    checkEqual(issues, "supporting", "line_mismatch", line9 + line13, line14, FORM_461_FIELDS.line14NetBusinessIncomeLoss);
    checkEqual(issues, "supporting", "line_mismatch", line14 + line15, line16, FORM_461_FIELDS.line16ExcessBusinessLoss);
  }
  const f4952 = primary("f4952");
  if (f4952 && f.form4952) {
    check(f4952, FORM_4952_FIELDS.line3TotalInvestmentInterest, f.form4952.totalInvestmentInterestCents);
    check(f4952, FORM_4952_FIELDS.line6NetInvestmentIncome, f.form4952.netInvestmentIncomeCents);
    check(f4952, FORM_4952_FIELDS.line7DisallowedCarryforward, f.form4952.carryforwardOutCents);
    check(f4952, FORM_4952_FIELDS.line8InvestmentInterestDeduction, f.form4952.deductibleCents);
  }
  const f6252 = primary("f6252");
  if (f6252 && f.form6252) check(f6252, FORM_6252_FIELDS.line26InstallmentGain, f.form6252.recognizedInstallmentGainCents);
  const raw8283 = forms.f8283;
  const f8283Copies = Array.isArray(raw8283) ? raw8283 : raw8283 ? [raw8283] : [];
  if (f8283Copies.length > 0 && f.scheduleA && f.deductionUsed === "itemized") {
    let aSum = 0n;
    let bSum = 0n;
    for (const copy of f8283Copies) {
      aSum += FORM_8283_SECTION_A_ROWS.reduce((sum, row) => sum + readFieldCents(issues, "supporting", copy.text, row.fmv), 0n);
      bSum += FORM_8283_SECTION_B_ROWS.reduce((sum, row) => sum + readFieldCents(issues, "supporting", copy.text, row.appraisedFmv), 0n);
    }
    if (aSum + bSum <= 50_000n) {
      issues.push({ scope: "supporting", code: "line_mismatch", field: FORM_8283_SECTION_A_ROWS[0].fmv });
    }
  }
  const f8853 = primary("f8853");
  const adb = f.individualBreaks?.acceleratedDeathBenefits;
  if (f8853 && adb && adb.illnessStatus === "chronically_ill" && adb.grossBenefitsReceivedCents > 0) {
    check(f8853, FORM_8853_FIELDS.line17GrossLtcPayments, adb.grossLtcPaymentsCents);
    check(f8853, FORM_8853_FIELDS.line18QualifiedLtcPayments, adb.qualifiedLtcPaymentsCents);
    check(f8853, FORM_8853_FIELDS.line19AcceleratedDeathBenefits, adb.acceleratedDeathBenefitsCents);
    const line18 = readFieldCents(issues, "supporting", f8853.text, FORM_8853_FIELDS.line18QualifiedLtcPayments);
    const line19 = readFieldCents(issues, "supporting", f8853.text, FORM_8853_FIELDS.line19AcceleratedDeathBenefits);
    const line20 = readFieldCents(issues, "supporting", f8853.text, FORM_8853_FIELDS.line20TotalLtcAndAdb);
    checkEqual(issues, "supporting", "line_mismatch", line18 + line19, line20, FORM_8853_FIELDS.line20TotalLtcAndAdb);
    check(f8853, FORM_8853_FIELDS.line20TotalLtcAndAdb, sumSafeCents([adb.qualifiedLtcPaymentsCents, adb.acceleratedDeathBenefitsCents]));
    check(f8853, FORM_8853_FIELDS.line26TaxablePayments, adb.taxableExcessCents);
    const line25 = readFieldCents(issues, "supporting", f8853.text, FORM_8853_FIELDS.line25PerDiemLimitation);
    const line26 = readFieldCents(issues, "supporting", f8853.text, FORM_8853_FIELDS.line26TaxablePayments);
    const expected26 = line20 > line25 ? line20 - line25 : 0n;
    checkEqual(issues, "supporting", "line_mismatch", expected26, line26, FORM_8853_FIELDS.line26TaxablePayments);
  }
  const raw8915f = forms.f8915f;
  const f8915fCopies = Array.isArray(raw8915f) ? raw8915f : raw8915f ? [raw8915f] : [];
  if (f8915fCopies.length > 0 && f.form5329) {
    let totalLine6 = 0n;
    let totalDeferred = 0n;
    for (const copy of f8915fCopies) {
      const line6 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line6TotalQualified);
      const line10 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line10PlanTaxable);
      const line11 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line11PlanCurrentYear);
      const line18 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line18Form8606Line15b);
      const line19 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line19Form8606Line25b);
      const line20 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line20IraNon8606);
      const line21 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line21IraTaxable);
      const line22 = readFieldCents(issues, "supporting", copy.text, FORM_8915F_FIELDS.line22IraCurrentYear);
      checkEqual(issues, "supporting", "line_mismatch", line18 + line19 + line20, line21, FORM_8915F_FIELDS.line21IraTaxable);
      const partTwoActive = Boolean(copy.checkboxes[FORM_8915F_FIELDS.line8Yes]);
      const partThreeActive = Boolean(copy.checkboxes[FORM_8915F_FIELDS.line16Yes]);
      if (
        partTwoActive &&
        partThreeActive &&
        Boolean(copy.checkboxes[FORM_8915F_FIELDS.line11ElectOut]) !== Boolean(copy.checkboxes[FORM_8915F_FIELDS.line22ElectOut])
      ) {
        issues.push({ scope: "supporting", code: "line_mismatch", field: FORM_8915F_FIELDS.line22ElectOut });
      }
      totalLine6 += line6;
      totalDeferred += line10 - line11 + (line21 - line22);
    }
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      totalLine6,
      BigInt(f.form5329.totalDisasterDistributionCents),
      FORM_8915F_FIELDS.line6TotalQualified,
    );
    checkEqual(
      issues,
      "supporting",
      "line_mismatch",
      totalDeferred,
      BigInt(f.form5329.totalDisasterDeferredIncomeCents),
      FORM_8915F_FIELDS.line11PlanCurrentYear,
    );
  }
}
