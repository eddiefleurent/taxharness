import { form8962ExcessAptcRepaymentLine } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  form1040DeductionLines,
  form1040Line32OtherPaymentsCents,
  form1040LineLabels,
  individualBreakAmounts,
  internationalTransferLines,
  passThroughTransferLines,
} from "../../tax/index.js";
import { describeSchedule1, describeSchedule2, describeSchedule3 } from "../schedule-descriptors.js";
import { supportingBreakdownRows } from "../transfer-sheet-supporting.js";

type TransferPair = [string, string, number, string];

type Federal = TaxCalculationResult["federal"];

export function supportingTransferPairs(f: Federal): TransferPair[] {
  const f1040Lines = form1040LineLabels(f.taxYear);
  const breaks = individualBreakAmounts(f.individualBreaks);
  const pairs: TransferPair[] = [];
  const add = (form: string, line: string, expected: number, code: string) => pairs.push([form, line, expected, code]);
  const nz1040 = (line: string, expected: number, code = "f1040_line_mismatch") => {
    if (expected !== 0) add("Form 1040", line, expected, code);
  };

  nz1040("4b / 5b", f.taxableIraAndPensionCents);
  if ((f.socialSecurityGrossCents ?? 0) > 0) {
    add("Form 1040", "6a", f.socialSecurityGrossCents ?? 0, "f1040_line_mismatch");
    add("Form 1040", "6b", f.socialSecurityTaxableCents ?? 0, "f1040_line_mismatch");
  }
  if (f.socialSecurityMfsLivedApart) add("Form 1040", "6d", 0, "f1040_line_mismatch");
  const sch1 = describeSchedule1(f);
  const sch2 = describeSchedule2(f);
  const sch3 = describeSchedule3(f);
  const form461 = f.form461 ?? f.excessBusinessLoss;
  for (const entry of sch1.partOneLines) nz1040(entry.line, entry.amountCents, "schedule_1_mismatch");
  for (const entry of sch1.partTwoLines) nz1040(entry.line, entry.amountCents, "schedule_1_mismatch");
  nz1040("10", sch1.adjustmentsTotalCents);
  for (const { kind, line, cents } of form1040DeductionLines(f)) {
    if (cents === 0) continue;
    if (kind !== "scheduleOneA") {
      add("Form 1040", line, cents, "f1040_line_mismatch");
      continue;
    }
    add("Form 1040", `${line} (Sch 1-A)`, cents, "schedule_1a_mismatch");
    const o = f.obbbDeductions;
    if (!o) continue;
    const items: readonly [string, number][] = [
      ["Part II", o.tipsDeductionCents],
      ["Part III", o.overtimeDeductionCents],
      ["Part IV", o.autoLoanInterestDeductionCents],
      ["Part V", o.seniorDeductionCents],
      ["Charitable", f1040Lines.nonItemizerCharitable ? 0 : o.nonItemizerCharitableDeductionCents],
    ];
    for (const [part, amt] of items) if (amt !== 0) add("Schedule 1-A", part, amt, "schedule_1a_mismatch");
  }
  if (f.form6251) {
    add("Form 6251", "4", f.form6251.amtiCents, "form6251_mismatch");
    add("Form 6251", "5", f.form6251.exemptionCents, "form6251_mismatch");
    add("Form 6251", "9", f.form6251.tentativeMinimumTaxCents, "form6251_mismatch");
    add("Form 6251", `11 (Sch 2 L${f1040Lines.schedule2Amt})`, f.amtCents, "form6251_mismatch");
  }
  for (const entry of sch3.nonrefundableCreditLines) nz1040(entry.line, entry.amountCents, "schedule_3_mismatch");
  const activeBasket = (basket: typeof f.form1116) =>
    basket && (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0) ? basket : undefined;
  const form1116Baskets = (
    [
      { basket: activeBasket(f.form1116), category: "Passive" },
      { basket: activeBasket(f.form1116General), category: "General" },
      { basket: activeBasket(f.form1116ForeignBranch), category: "Foreign Branch" },
      { basket: activeBasket(f.form1116Section951a), category: "Section 951A" },
    ] as const
  ).filter((entry): entry is typeof entry & { basket: NonNullable<typeof f.form1116> } => entry.basket !== undefined);
  for (const { basket, category } of form1116Baskets) {
    const form = form1116Baskets.length > 1 ? `Form 1116 (${category})` : "Form 1116";
    add(form, "17", basket.netForeignPassiveIncomeCents, "form1116_mismatch");
    add(form, "21", basket.limitationCents, "form1116_mismatch");
    add(form, "35 (Sch 3 L1)", basket.allowedCreditCents, "form1116_mismatch");
    if (basket.carryforwardOutCents > 0) add(form, "Carryfwd", basket.carryforwardOutCents, "form1116_mismatch");
  }
  if (f.childAndDependentCareCreditCents !== 0) {
    add("Form 2441", "11 (Sch 3 L2)", f.childAndDependentCareCreditCents, "form2441_mismatch");
  }
  if (f.form2441 && f.form2441.excludedEmployerBenefitsCents !== 0) {
    add("Form 2441", "25", f.form2441.excludedEmployerBenefitsCents, "form2441_mismatch");
  }
  if (breaks.saversCreditCents !== 0) add("Form 8880", "12 (Sch 3 L4)", breaks.saversCreditCents, "form8880_mismatch");
  for (const [form, line, , cents] of passThroughTransferLines(f)) add(form, line, cents, "pass_through_mismatch");
  for (const [form, line, , cents] of internationalTransferLines(f)) add(form, line, cents, "international_mismatch");
  for (const [form, line, , cents, code] of supportingBreakdownRows(f)) add(form, line, cents, code);
  if (f.earnedIncomeCredit) add("Form 1040", "27a", f.earnedIncomeCreditCents, "f1040_line_mismatch");
  if (f.form8863) {
    add("Form 8863", "19 (Sch 3 L3)", f.educationNonrefundableCreditCents, "form8863_mismatch");
    add("Form 8863", "8 (1040 L29)", f.educationRefundableCreditCents, "form8863_mismatch");
    add("Form 1040", "29", f.educationRefundableCreditCents, "f1040_line_mismatch");
  }
  if (f.form8962) {
    add("Form 8962", "24", f.form8962.totalPtcCents, "form8962_mismatch");
    add("Form 8962", "25", f.form8962.totalAptcCents, "form8962_mismatch");
    add("Form 8962", "26 (Sch 3 L9)", f.netPremiumTaxCreditCents, "form8962_mismatch");
    add("Form 8962", `${form8962ExcessAptcRepaymentLine(f.taxYear)} (Sch 2 L1a)`, f.excessAptcRepaymentCents, "form8962_mismatch");
  }
  if (breaks.adoptionNonrefundableCreditCents !== 0) {
    add("Form 8839", "18a (Sch 3 L6c)", breaks.adoptionNonrefundableCreditCents, "form8839_mismatch");
  }
  if ((f.scheduleRCreditCents ?? 0) !== 0) {
    add("Schedule R", "(Sch 3 L6d)", f.scheduleRCreditCents ?? 0, "schedule_r_mismatch");
  }
  nz1040("Sch 2 L1a", sch2.partOneExcessAptcCents, "schedule_2_mismatch");
  nz1040("30 (Form 8839 L13)", breaks.adoptionRefundableCreditCents);
  for (const entry of sch3.paymentLines) nz1040(entry.line, entry.amountCents, "schedule_3_mismatch");
  nz1040("31", sch3.paymentsTotalCents);
  nz1040(f1040Lines.otherPayments, form1040Line32OtherPaymentsCents(f));
  for (const entry of sch2.partTwoLines) nz1040(entry.line, entry.amountCents, "schedule_2_mismatch");
  nz1040("23", sch2.partTwoTotalCents, "schedule_2_mismatch");

  const addForm8606 = (form: "Form 8606" | "Form 8606 (Spouse)", form8606: NonNullable<typeof f.form8606>) => {
    if (form8606.rothConversionCents > 0) {
      add(form, "18", form8606.taxableConversionCents, "form8606_mismatch");
    }
    add(form, "14", form8606.remainingBasisCarryforwardCents, "form8606_mismatch");
  };
  if (f.form8606) addForm8606("Form 8606", f.form8606);
  if (f.spouseForm8606) addForm8606("Form 8606 (Spouse)", f.spouseForm8606);

  if (f.hsa) {
    const hsaDistTaxable = sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0]);
    if (f.hsa.deductionCents > 0) add("Form 8889", "13 (Sch 1 L13)", f.hsa.deductionCents, "form8889_mismatch");
    if (hsaDistTaxable > 0) add("Form 8889", "16 (Sch 1 L8f)", hsaDistTaxable, "form8889_mismatch");
    if (sch2.hsaDistTaxCents > 0) {
      add("Form 8889", `17b (Sch 2 L${sch2.labels.hsaDistTax})`, sch2.hsaDistTaxCents, "form8889_mismatch");
    }
    if (f.hsa.part3TotalIncomeCents > 0) {
      add("Form 8889", "20 (Sch 1 L8f)", f.hsa.part3TotalIncomeCents, "form8889_mismatch");
    }
    if (sch2.hsaEligTaxCents > 0) {
      add("Form 8889", `21 (Sch 2 L${sch2.labels.hsaEligTax})`, sch2.hsaEligTaxCents, "form8889_mismatch");
    }
  }

  for (const entry of sch2.form5329Lines) {
    add("Form 5329", entry.line, entry.amountCents, "form5329_mismatch");
  }

  if (f.passiveLossDisallowedCents > 0 || f.form8582) {
    if (f.form8582 && f.form8582.specialAllowanceCents > 0) {
      add("Form 8582", "9", f.form8582.specialAllowanceCents, "form8582_mismatch");
    }
    add("Form 8582", "11", f.passiveLossAllowedCents, "form8582_mismatch");
    if (f.passiveLossDisallowedCents > 0) {
      add("Form 8582", "Carryfwd", f.passiveLossDisallowedCents, "form8582_mismatch");
    }
  }
  const gain1250 = f.scheduleD.unrecapturedSection1250GainCents ?? 0;
  if (gain1250 > 0) add("Schedule D", "19", gain1250, "schedule_d_mismatch");
  const rate28GainCents = f.scheduleD.rate28GainCents ?? 0;
  if (rate28GainCents > 0) {
    add("Schedule D", "18", rate28GainCents, "schedule_d_mismatch");
  }
  if (f.qsbs && f.qsbs.totalExcludedGainCents > 0) {
    add("Form 8949", "Code Q", -f.qsbs.totalExcludedGainCents, "qsbs_mismatch");
  }
  if (form461?.required) {
    add("Form 461", "14", form461.netBusinessIncomeCents, "form461_mismatch");
    add("Form 461", "15", form461.thresholdCents, "form461_mismatch");
    add("Form 461", "16", form461.worksheet.line16Cents, "form461_mismatch");
    add("Form 461", "Carryfwd", form461.nolCarryforwardCents, "form461_mismatch");
  }
  if (f.form4952) {
    add("Form 4952", "8", f.form4952.deductibleCents, "form4952_mismatch");
    if (f.form4952.carryforwardOutCents > 0) {
      add("Form 4952", "7", f.form4952.carryforwardOutCents, "form4952_mismatch");
    }
  }
  if (f.form6252) {
    if (f.form6252.grossProfitCents > 0) {
      add("Form 6252", "16", f.form6252.grossProfitCents, "form6252_mismatch");
    }
    add("Form 6252", "24", f.form6252.recognizedInstallmentGainCents, "form6252_mismatch");
    if (f.form6252.ordinaryRecaptureCents > 0) {
      add("Form 6252", "25 (Form 4797)", f.form6252.ordinaryRecaptureCents, "form6252_mismatch");
    }
    if (f.form6252.remainingDeferredGainCents > 0) {
      add("Form 6252", "Deferred", f.form6252.remainingDeferredGainCents, "form6252_mismatch");
    }
  }
  if (f.form8824) {
    add("Form 8824", "19", f.form8824.realizedGainOrLossCents, "form8824_mismatch");
    add("Form 8824", "23", f.form8824.recognizedGainCents, "form8824_mismatch");
    add("Form 8824", "24", f.form8824.deferredGainCents, "form8824_mismatch");
    add("Form 8824", "25", f.form8824.newBasisCents, "form8824_mismatch");
  }
  if (f.form4562) {
    if (f.form4562.section179AllowedCents > 0) {
      add("Form 4562", "12", f.form4562.section179AllowedCents, "form4562_mismatch");
    }
    if (f.form4562.section179CarryforwardOutCents > 0) {
      add("Form 4562", "13", f.form4562.section179CarryforwardOutCents, "form4562_mismatch");
    }
    if (f.form4562.bonusDepreciationCents > 0) {
      add("Form 4562", "14", f.form4562.bonusDepreciationCents, "form4562_mismatch");
    }
    if (f.form4562.macrsDepreciationCents > 0) {
      add("Form 4562", "19", f.form4562.macrsDepreciationCents, "form4562_mismatch");
    }
    add("Form 4562", "22", f.form4562.totalDepreciationCents, "form4562_mismatch");
  }
  if (f.form8815) {
    add("Form 8815", "14 (Sch B L3)", f.form8815.appliedExclusionCents, "form8815_mismatch");
  }
  if (f.form2210) {
    add("Form 2210", "9", f.form2210.requiredAnnualPaymentCents, "form2210_mismatch");
    if (f.form2210.shortfallCents > 0) add("Form 2210", "Shortfall", f.form2210.shortfallCents, "form2210_mismatch");
    const estimatedPenaltyCents = f.form2210.estimatedPenaltyCents ?? 0;
    if (estimatedPenaltyCents > 0) add("Form 2210", "19", estimatedPenaltyCents, "form2210_mismatch");
  }
  if (f.scheduleJ?.applied) {
    add("Schedule J", "2a", f.scheduleJ.line2aElectedFarmIncomeCents, "schedule_j_mismatch");
    add("Schedule J", "23 (1040 L16)", f.scheduleJ.line23ScheduleJTaxCents, "schedule_j_mismatch");
    if (f.scheduleJ.taxSavingsCents > 0) add("Schedule J", "Savings", f.scheduleJ.taxSavingsCents, "schedule_j_mismatch");
  }
  if (f.form2106?.eligible && f.form2106.line10TotalCents > 0) {
    add("Form 2106", "10", f.form2106.line10TotalCents, "form2106_mismatch");
    if (f.form2106.schedule1Line12Cents > 0) add("Form 2106", "Sch 1 L12", f.form2106.schedule1Line12Cents, "form2106_mismatch");
    if (f.form2106.scheduleALine16Cents > 0) add("Form 2106", "Sch A L16", f.form2106.scheduleALine16Cents, "form2106_mismatch");
  }
  if (f.form3903?.eligible && f.form3903.line5DeductionCents > 0) {
    add("Form 3903", "3", f.form3903.line3TotalExpensesCents, "form3903_mismatch");
    add("Form 3903", "5 (Sch 1 L14)", f.form3903.line5DeductionCents, "form3903_mismatch");
  }
  if (f.form4684) {
    if (f.form4684.scheduleALine15CasualtyLossCents > 0) {
      add("Form 4684", "18 (Sch A L15)", f.form4684.scheduleALine15CasualtyLossCents, "form4684_mismatch");
    }
    if (f.form4684.netQualifiedDisasterLossCents > 0) {
      add("Form 4684", "15 (Sch A L16)", f.form4684.netQualifiedDisasterLossCents, "form4684_mismatch");
    }
    if (f.form4684.sectionBScheduleALine16LossCents > 0) {
      add("Form 4684", "Sec B (Sch A L16)", f.form4684.sectionBScheduleALine16LossCents, "form4684_mismatch");
    }
    const form4797Line14Cents = sumSafeCents([
      f.form4684.sectionBLine31NetShortTermCents,
      f.form4684.sectionBLine38aNetLongTermBusinessCents,
    ]);
    if (form4797Line14Cents !== 0) {
      add("Form 4684", "Sec B (Form 4797 L14)", form4797Line14Cents, "form4684_mismatch");
    }
  }
  if (f.opportunityZones) {
    const oz = f.opportunityZones;
    const part1Total = sumSafeCents([oz.totalBeginningShortTermCents, oz.totalBeginningLongTermCents]);
    const part3Total = sumSafeCents([oz.totalInclusionShortTermCents, oz.totalInclusionLongTermCents]);
    const part4Total = sumSafeCents([oz.totalEndingShortTermCents, oz.totalEndingLongTermCents]);
    if (part1Total !== 0) add("Form 8997", "Part I", part1Total, "form8997_mismatch");
    if (oz.totalDeferredGainCents !== 0) add("Form 8997", "Part II", oz.totalDeferredGainCents, "form8997_mismatch");
    if (part3Total !== 0) add("Form 8997", "Part III", part3Total, "form8997_mismatch");
    if (part4Total !== 0) add("Form 8997", "Part IV", part4Total, "form8997_mismatch");
  }
  if (f.irc1341) {
    if (f.irc1341.scheduleALine16DeductionCents > 0) {
      add("IRC 1341", "Sch A L16", f.irc1341.scheduleALine16DeductionCents, "irc1341_mismatch");
    }
    if (f.irc1341.schedule3Line13zCreditCents > 0) {
      add("IRC 1341", "Sch 3 L13b", f.irc1341.schedule3Line13zCreditCents, "irc1341_mismatch");
    }
    if (f.irc1341.taxBenefitCents > 0) add("IRC 1341", "Benefit", f.irc1341.taxBenefitCents, "irc1341_mismatch");
  }
  if (f.oilGasBreaks) {
    if (f.oilGasBreaks.totalIdcDeductionCents > 0) add("Oil & Gas", "IDC", f.oilGasBreaks.totalIdcDeductionCents, "oil_gas_mismatch");
    if (f.oilGasBreaks.totalAllowedDepletionCents > 0) {
      add("Oil & Gas", "Depletion", f.oilGasBreaks.totalAllowedDepletionCents, "oil_gas_mismatch");
    }
    if (f.oilGasBreaks.depletionCarryforwardOutCents > 0) {
      add("Oil & Gas", "Carryfwd", f.oilGasBreaks.depletionCarryforwardOutCents, "oil_gas_mismatch");
    }
    if (f.oilGasBreaks.totalAmtPreferenceCents > 0) {
      add("Oil & Gas", "Form 6251", f.oilGasBreaks.totalAmtPreferenceCents, "oil_gas_mismatch");
    }
  }
  return pairs;
}
