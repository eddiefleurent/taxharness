import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import {
  FILING_STATUS_LABELS,
  form1040BalanceLines,
  form1040DeductionLines,
  form1040Line32OtherPaymentsCents,
  form1040Line38PenaltyCents,
  form1040LineLabels,
  individualBreakAmounts,
  passThroughTransferLines,
  scheduleThreeCreditsCents,
  scheduleThreePaymentsCents,
} from "../tax/index.js";
import { summarizeMultiStateReturns } from "../tax/states/client.js";
import { appendSpecializedTransferLines } from "./transfer-sheet-supporting.js";

export { FILING_STATUS_LABELS, formatUsd };

export const TAX_DISCLAIMER =
  "Not tax advice. Not an IRS-authorized e-file transmitter. Review all figures against official IRS and state instructions before filing.";

export function formatTransferSheetText(lines: readonly FilingLine[]): string {
  const rows = lines.map((line) => `${line.form} | ${line.line} | ${line.label} | ${formatUsd(line.amountCents)}`);
  return `${TAX_DISCLAIMER}\n\n${rows.join("\n")}\n`;
}

export interface FilingLine {
  form: "Form 1040" | "Schedule B" | "Schedule D" | "Form 8960 / 8959" | (string & {});
  line: string;
  label: string;
  amountCents: number;
}

export function buildFilingTransferSheet(res: TaxCalculationResult): FilingLine[] {
  const { federal: f, state } = res;
  const f1040Lines = form1040LineLabels(f.taxYear);
  const statusLabel = FILING_STATUS_LABELS[res.filingStatus];
  const lines: FilingLine[] = [];
  const add = (form: FilingLine["form"], line: string, label: string, amountCents: number) => {
    lines.push({ form, line, label, amountCents });
  };
  const f1040 = (line: string, label: string, amountCents: number) => add("Form 1040", line, label, amountCents);
  const f1040Nz = (line: string, label: string, amountCents: number) => {
    if (amountCents !== 0) f1040(line, label, amountCents);
  };
  const breaks = individualBreakAmounts(f.individualBreaks);
  const taxableCareBenefitsCents = f.form2441?.taxableEmployerBenefitsCents ?? 0;
  const tipsLine4Cents = f.form4137?.unreportedTipsIncomeCents ?? 0;
  const wages8919Line6Cents = f.form8919?.totalWagesCents ?? 0;
  const excessDeferralsLine1hCents = f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0;
  f1040(
    "1a",
    "Total wages (W-2 Box 1)",
    sumSafeCents([f.wagesCents, -taxableCareBenefitsCents, -tipsLine4Cents, -wages8919Line6Cents, -excessDeferralsLine1hCents]),
  );
  f1040Nz("1c", "Tip income not reported on Form W-2 (Form 4137, line 4)", tipsLine4Cents);
  f1040Nz("1e", "Taxable dependent care benefits (Form 2441, line 26)", taxableCareBenefitsCents);
  f1040Nz("1g", "Wages from Form 8919, line 6", wages8919Line6Cents);
  f1040Nz("1h", "Other earned income (excess 402(g) deferrals)", excessDeferralsLine1hCents);
  if (taxableCareBenefitsCents !== 0 || tipsLine4Cents !== 0 || wages8919Line6Cents !== 0 || excessDeferralsLine1hCents !== 0) {
    f1040("1z", "Total wages", f.wagesCents);
  }
  f1040("2a", "Tax-exempt interest", f.taxExemptInterestCents);
  f1040("2b", "Taxable interest (Schedule B)", f.taxableInterestCents);
  f1040("3a", "Qualified dividends", f.qualifiedDividendsCents);
  f1040("3b", "Ordinary dividends (Schedule B)", f.ordinaryDividendsCents);
  f1040Nz("4b / 5b", "Taxable IRA distributions, pensions, and Roth conversions", f.taxableIraAndPensionCents);
  f1040Nz("6a", "Social security benefits (gross)", f.socialSecurityGrossCents ?? 0);
  f1040Nz("6b", "Taxable social security benefits", f.socialSecurityTaxableCents ?? 0);
  if (f.socialSecurityMfsLivedApart) {
    f1040("6d", "MFS lived apart from spouse all year (checked)", 0);
  }
  f1040(f1040Lines.capitalGain, "Capital gain or (loss) (Schedule D)", f.scheduleD.allowableCapitalGainLossCents);
  f1040Nz("Sch 1 L1", "Taxable refunds, credits, or offsets of state and local income taxes", f.taxableStateTaxRefundCents ?? 0);
  f1040Nz("Sch 1 L3", "Business income or (loss) (Schedule C)", f.scheduleCNetProfitCents);
  f1040Nz("Sch 1 L4", "Other gains or (losses) (Form 4797)", f.form4797OrdinaryLossCents);
  f1040Nz("Sch 1 L5", "Partnership / S-Corp income or (loss) (Schedule E)", f.scheduleEOrdinaryIncomeCents);
  f1040Nz("Sch 1 L6", "Farm income or (loss) (Schedule F)", f.scheduleF?.line34NetFarmProfitCents ?? 0);
  const gambling = f.gamblingWinningsCents ?? 0;
  f1040Nz("Sch 1 L8b", "Gambling winnings", gambling);
  const unemployment = f.unemploymentCompensationCents ?? 0;
  f1040Nz("Sch 1 L7", "Unemployment compensation", unemployment);
  const alaska = f.alaskaPermanentFundDividendsCents ?? 0;
  f1040Nz("Sch 1 L8g", "Alaska Permanent Fund dividends", alaska);
  const hsaOtherIncomeCents = f.hsa
    ? sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0, f.hsa.part3TotalIncomeCents])
    : 0;
  const form461 = f.form461 ?? f.excessBusinessLoss;
  const excessBusinessLossLine8pCents = form461?.schedule1Line8pCents ?? 0;
  f1040Nz("Sch 1 L8p", "Excess business loss (Form 461)", excessBusinessLossLine8pCents);
  f1040Nz("Sch 1 L8d", "Foreign earned income exclusion (Form 2555)", -(f.form2555?.netExclusionCents ?? 0));
  const sch1Line8zCents = sumSafeCents([
    f.otherIncomeCents,
    f.form2555?.netExclusionCents ?? 0,
    -gambling,
    -alaska,
    -hsaOtherIncomeCents,
    -excessBusinessLossLine8pCents,
    -unemployment,
    -(f.taxableStateTaxRefundCents ?? 0),
  ]);
  f1040Nz("Sch 1 L8z", "Other income (Form 1099-MISC)", sch1Line8zCents);
  f1040("9", "Total income", f.totalIncomeCents);
  f1040Nz("Sch 1 L11", "Educator expenses", breaks.educatorExpenseDeductionCents);
  f1040Nz("Sch 1 L12", "Certain business expenses (Form 2106)", f.form2106?.schedule1Line12Cents ?? 0);
  f1040Nz("Sch 1 L14", "Moving expenses for members of the Armed Forces (Form 3903)", f.form3903?.schedule1Line14Cents ?? 0);
  f1040Nz("Sch 1 L15", "Deductible part of self-employment tax (Schedule SE)", f.deductibleHalfSeTaxCents);
  f1040Nz("Sch 1 L18", "Penalty on early withdrawal of savings", f.earlyWithdrawalPenaltyCents);
  f1040Nz("Sch 1 L21", "Student loan interest deduction", breaks.studentLoanInterestDeductionCents);
  f1040Nz("Sch 1 L24f", "Contributions to section 501(c)(18)(D) pension plans", f.section501c18dCents);
  f1040Nz(
    "Sch 1 L24h",
    "Attorney fees and court costs for unlawful discrimination claims",
    f.legalFeeAdjustments?.schedule1Line24hCents ?? 0,
  );
  f1040Nz("Sch 1 L24i", "Attorney fees and court costs for IRS whistleblower awards", f.legalFeeAdjustments?.schedule1Line24iCents ?? 0);
  f1040Nz("Sch 1 L24j", "Housing deduction (Form 2555)", f.form2555?.housingDeductionCents ?? 0);
  f1040Nz("Sch 1 L24z", "Other adjustments to income", f.otherAdjustmentsCents);
  f1040Nz("10", "Adjustments to income (Schedule 1, line 26)", f.adjustmentsCents);
  f1040(f1040Lines.agi, "Adjusted Gross Income (AGI)", f.agiCents);
  f1040(
    f1040Lines.deduction,
    f.deductionUsed === "standard" ? `Standard deduction (${statusLabel})` : "Itemized deductions",
    f.deductionCents,
  );
  const charitableLine = f1040Lines.nonItemizerCharitable;
  for (const { kind, line, cents } of form1040DeductionLines(f)) {
    if (cents === 0) continue;
    if (kind === "qbi") f1040(line, "Qualified business income deduction (Form 8995)", cents);
    if (kind === "nonItemizerCharitable") f1040(line, "Charitable contributions deduction for non-itemizers", cents);
    if (kind !== "scheduleOneA") continue;
    f1040(`${line} (Sch 1-A)`, "Additional deductions (Schedule 1-A)", cents);
    const o = f.obbbDeductions;
    if (!o) continue;
    const items: readonly [string, string, number][] = [
      ["Part II", "Qualified tips deduction", o.tipsDeductionCents],
      ["Part III", "Qualified overtime deduction", o.overtimeDeductionCents],
      ["Part IV", "Qualified auto loan interest deduction", o.autoLoanInterestDeductionCents],
      ["Part V", "Senior deduction (age 65+)", o.seniorDeductionCents],
      ["Charitable", "Non-itemizer charitable deduction", charitableLine ? 0 : o.nonItemizerCharitableDeductionCents],
    ];
    for (const [part, label, amt] of items) if (amt !== 0) add("Schedule 1-A", part, label, amt);
  }
  f1040("15", "Taxable income", f.taxableIncomeCents);
  f1040("16", "Income tax (incl. QDCG worksheet)", f.incomeTaxCents);
  if (f.form6251) {
    add("Form 6251", "4", "Alternative minimum taxable income (AMTI)", f.form6251.amtiCents);
    add("Form 6251", "5", "AMT exemption", f.form6251.exemptionCents);
    add("Form 6251", "9", "Tentative minimum tax", f.form6251.tentativeMinimumTaxCents);
    add("Form 6251", `11 (Sch 2 L${f1040Lines.schedule2Amt})`, "Alternative minimum tax (AMT)", f.amtCents);
  }
  add("Form 8960 / 8959", "NIIT", "Net Investment Income Tax (3.8%)", f.niitCents);
  add("Form 8960 / 8959", "Addl Med", "Additional Medicare Tax (0.9%)", f.additionalMedicareTaxCents);
  if (f.dependentCredits.schedule8812) {
    f1040("19", "Child tax credit and credit for other dependents", f.childTaxCreditAndOdcCents);
  }
  f1040("20", "Schedule 3 nonrefundable credits (line 8)", scheduleThreeCreditsCents(f));
  f1040Nz("Sch 3 L1", "Foreign tax credit", f.foreignTaxCreditCents);
  if (f.childAndDependentCareCreditCents !== 0) {
    add("Form 2441", "11 (Sch 3 L2)", "Child and dependent care credit", f.childAndDependentCareCreditCents);
  }
  if (f.form2441 && f.form2441.excludedEmployerBenefitsCents !== 0) {
    add("Form 2441", "25", "Excluded employer dependent care benefits", f.form2441.excludedEmployerBenefitsCents);
  }
  if (breaks.saversCreditCents !== 0) {
    add("Form 8880", "12 (Sch 3 L4)", "Retirement savings contributions credit", breaks.saversCreditCents);
  }
  for (const [form, line, label, cents] of passThroughTransferLines(f)) add(form, line, label, cents);
  if (f.earnedIncomeCredit) f1040("27a", "Earned income credit", f.earnedIncomeCreditCents);
  if (f.form8863) {
    add("Form 8863", "19 (Sch 3 L3)", "Nonrefundable education credit", f.educationNonrefundableCreditCents);
    add("Form 8863", "8 (1040 L29)", "Refundable American opportunity credit", f.educationRefundableCreditCents);
    f1040("29", "Refundable American opportunity credit", f.educationRefundableCreditCents);
  }
  if (f.form8962) {
    add("Form 8962", "24", "Premium tax credit", f.form8962.totalPtcCents);
    add("Form 8962", "25", "Advance premium tax credit", f.form8962.totalAptcCents);
    add("Form 8962", "26 (Sch 3 L9)", "Net premium tax credit", f.netPremiumTaxCreditCents);
    add("Form 8962", "29 (Sch 2 L1a)", "Excess advance credit repayment", f.excessAptcRepaymentCents);
  }
  if (breaks.adoptionNonrefundableCreditCents !== 0) {
    add("Form 8839", "18a (Sch 3 L6c)", "Nonrefundable adoption credit", breaks.adoptionNonrefundableCreditCents);
  }
  if ((f.scheduleRCreditCents ?? 0) !== 0) {
    add("Schedule R", "(Sch 3 L6d)", "Credit for the elderly or disabled", f.scheduleRCreditCents ?? 0);
  }
  if (f.dependentCredits.schedule8812?.lines[27] !== undefined) {
    f1040("28", "Additional child tax credit", f.additionalChildTaxCreditCents);
  }
  f1040Nz("Sch 2 L1a", "Excess advance premium tax credit repayment", f.excessAptcRepaymentCents);
  f1040Nz("30 (Form 8839 L13)", "Refundable adoption credit", breaks.adoptionRefundableCreditCents);
  f1040Nz("Sch 3 L13b", "IRC 1341 claim of right credit", f.irc1341?.schedule3Line13zCreditCents ?? 0);
  f1040Nz("31", "Schedule 3 payments", scheduleThreePaymentsCents(f));
  f1040Nz("32", "Other payments and refundable credits", form1040Line32OtherPaymentsCents(f));
  f1040("25d", "Total withholding", f.totalWithheldCents);
  f1040("26", "Estimated tax payments", f.estimatedPaymentsCents);
  const hsaExcessExciseCents = sumSafeCents([
    f.hsa?.primary.excessContributionExciseCents ?? 0,
    f.hsa?.spouse?.excessContributionExciseCents ?? 0,
  ]);
  const tradIraExcessExciseCents = f.form5329?.totalPartThreeTaxCents ?? 0;
  const rothIraExcessExciseCents = f.form5329?.totalPartFourTaxCents ?? 0;
  const rmdExciseCents = f.form5329?.totalPartNineTaxCents ?? 0;
  const form5329TotalCents = sumSafeCents([
    f.earlyDistributionPenaltyCents,
    tradIraExcessExciseCents,
    rothIraExcessExciseCents,
    rmdExciseCents,
    hsaExcessExciseCents,
  ]);
  f1040Nz("Sch 2 L4", "Self-employment tax (Schedule SE)", f.seTaxCents);
  f1040Nz("Sch 2 L8", "Additional tax on IRAs and other tax-favored accounts (Form 5329)", form5329TotalCents);
  f1040Nz("Sch 2 L13", "Uncollected social security/Medicare tax on W-2 Box 12", f.uncollectedFicaTaxCents);
  f1040("24", "Total Federal tax", f.totalTaxCents);
  f1040("33", "Total Federal payments & withholding", f.totalPaymentsCents);
  const estimatedPenaltyCents = form1040Line38PenaltyCents(f);
  const owedWithPenaltyCents = form1040BalanceLines(f).owedCents;
  if (f.refundOrOwedCents >= 0) f1040("34", "Federal overpayment", f.refundOrOwedCents);
  if (owedWithPenaltyCents > 0) f1040("37", "Federal amount owed", owedWithPenaltyCents);
  if (estimatedPenaltyCents > 0) {
    f1040("38", "Estimated tax penalty (Form 2210, line 19)", estimatedPenaltyCents);
  }
  add("Schedule D", "7", "Net short-term capital gain/(loss)", f.scheduleD.netShortTermGainLossCents);
  add("Schedule D", "15", "Net long-term capital gain/(loss)", f.scheduleD.netLongTermGainLossCents);
  const gain1250 = f.scheduleD.unrecapturedSection1250GainCents ?? 0;
  if (gain1250 > 0) add("Schedule D", "19", "Unrecaptured section 1250 gain", gain1250);
  const rate28GainCents = f.scheduleD.rate28GainCents ?? 0;
  if (rate28GainCents > 0) {
    add("Schedule D", "18", "28% rate gain (section 1202 / collectibles)", rate28GainCents);
  }
  add("Schedule D", "Carryfwd", "Capital loss carryforward to next year", f.scheduleD.capitalLossCarryforwardCents);
  if (f.qsbs && f.qsbs.totalExcludedGainCents > 0) {
    add("Form 8949", "Code Q", "Section 1202 QSBS gain exclusion", -f.qsbs.totalExcludedGainCents);
  }
  if (form461?.required) {
    add("Form 461", "14", "Net business income or loss", form461.netBusinessIncomeCents);
    add("Form 461", "15", "Excess business loss threshold", form461.thresholdCents);
    add("Form 461", "16", "Loss limitation result", form461.worksheet.line16Cents);
    add("Form 461", "Carryfwd", "Excess business loss NOL carryforward", form461.nolCarryforwardCents);
  }
  if (f.form4952) {
    add("Form 4952", "8", "Investment interest expense deduction", f.form4952.deductibleCents);
    if (f.form4952.carryforwardOutCents > 0) {
      add("Form 4952", "7", "Disallowed investment interest expense carryforward", f.form4952.carryforwardOutCents);
    }
  }
  if (f.form6252) {
    if (f.form6252.grossProfitCents > 0) {
      add("Form 6252", "16", "Gross profit (installment sale)", f.form6252.grossProfitCents);
    }
    add("Form 6252", "24", "Installment sale income (current year)", f.form6252.recognizedInstallmentGainCents);
    if (f.form6252.ordinaryRecaptureCents > 0) {
      add("Form 6252", "25 (Form 4797)", "Ordinary depreciation recapture (section 453(i))", f.form6252.ordinaryRecaptureCents);
    }
    if (f.form6252.remainingDeferredGainCents > 0) {
      add("Form 6252", "Deferred", "Remaining deferred installment gain", f.form6252.remainingDeferredGainCents);
    }
  }
  if (f.form8824) {
    add("Form 8824", "19", "Realized gain or (loss) on like-kind exchange", f.form8824.realizedGainOrLossCents);
    add("Form 8824", "23", "Recognized gain on like-kind exchange", f.form8824.recognizedGainCents);
    add("Form 8824", "24", "Deferred gain on like-kind exchange", f.form8824.deferredGainCents);
    add("Form 8824", "25", "Basis of like-kind property received", f.form8824.newBasisCents);
  }
  if (f.form4562) {
    if (f.form4562.section179AllowedCents > 0) {
      add("Form 4562", "12", "Section 179 expense deduction", f.form4562.section179AllowedCents);
    }
    if (f.form4562.section179CarryforwardOutCents > 0) {
      add("Form 4562", "13", "Carryover of disallowed Section 179 deduction", f.form4562.section179CarryforwardOutCents);
    }
    if (f.form4562.bonusDepreciationCents > 0) {
      add("Form 4562", "14", "Special depreciation allowance (§168(k) bonus)", f.form4562.bonusDepreciationCents);
    }
    if (f.form4562.macrsDepreciationCents > 0) {
      add("Form 4562", "19", "MACRS depreciation deduction", f.form4562.macrsDepreciationCents);
    }
    add("Form 4562", "22", "Total depreciation and Section 179 deduction", f.form4562.totalDepreciationCents);
  }
  if (f.form8815) {
    add("Form 8815", "14 (Sch B L3)", "Excludable savings bond interest (Form 8815)", f.form8815.appliedExclusionCents);
  }
  const addForm8606 = (form: "Form 8606" | "Form 8606 (Spouse)", form8606: NonNullable<typeof f.form8606>) => {
    if (form8606.rothConversionCents > 0) {
      add(form, "18", "Taxable Roth IRA conversion (pro-rata)", form8606.taxableConversionCents);
    }
    add(form, "14", "Nondeductible IRA basis carryforward", form8606.remainingBasisCarryforwardCents);
  };
  if (f.form8606) addForm8606("Form 8606", f.form8606);
  if (f.spouseForm8606) addForm8606("Form 8606 (Spouse)", f.spouseForm8606);
  if (f.hsa) {
    const hsaDistTaxable = sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0]);
    const hsaDistTax = sumSafeCents([f.hsa.primary.distributionAdditionalTaxCents, f.hsa.spouse?.distributionAdditionalTaxCents ?? 0]);
    if (f.hsa.deductionCents > 0) {
      add("Form 8889", "13 (Sch 1 L13)", "Health savings account (HSA) deduction", f.hsa.deductionCents);
    }
    if (hsaDistTaxable > 0) {
      add("Form 8889", "16 (Sch 1 L8f)", "Taxable HSA distributions", hsaDistTaxable);
    }
    if (hsaDistTax > 0) {
      add("Form 8889", "17b (Sch 2 L17c)", "Additional 20% tax on HSA distributions", hsaDistTax);
    }
    if (f.hsa.part3TotalIncomeCents > 0) {
      add("Form 8889", "20 (Sch 1 L8f)", "HSA Part III testing-period recapture income", f.hsa.part3TotalIncomeCents);
    }
    if (f.hsa.part3AdditionalTaxCents > 0) {
      add("Form 8889", "21 (Sch 2 L17d)", "Additional 10% tax on HSA Part III recapture", f.hsa.part3AdditionalTaxCents);
    }
  }
  if (form5329TotalCents > 0) {
    if (f.earlyDistributionPenaltyCents > 0) {
      add("Form 5329", "4 (Sch 2 L8)", "Additional tax on early retirement distributions", f.earlyDistributionPenaltyCents);
    }
    if (tradIraExcessExciseCents > 0) {
      add("Form 5329", "17 (Sch 2 L8)", "Additional 6% tax on excess traditional IRA contributions", tradIraExcessExciseCents);
    }
    if (rothIraExcessExciseCents > 0) {
      add("Form 5329", "25 (Sch 2 L8)", "Additional 6% tax on excess Roth IRA contributions", rothIraExcessExciseCents);
    }
    if (hsaExcessExciseCents > 0) {
      add("Form 5329", "49 (Sch 2 L8)", "Additional 6% tax on excess HSA contributions", hsaExcessExciseCents);
    }
    if (rmdExciseCents > 0) {
      add("Form 5329", "55 (Sch 2 L8)", "Additional tax on excess accumulation in qualified retirement plans", rmdExciseCents);
    }
    add("Form 5329", "Sch 2 L8", "Total Form 5329 additional tax (Schedule 2, line 8)", form5329TotalCents);
  }
  if (f.passiveLossDisallowedCents > 0 || f.form8582) {
    if (f.form8582 && f.form8582.specialAllowanceCents > 0) {
      add("Form 8582", "9", "Special allowance for active rental real estate", f.form8582.specialAllowanceCents);
    }
    add("Form 8582", "11", "Passive activity losses allowed (Form 8582 / Schedule E)", f.passiveLossAllowedCents);
    if (f.passiveLossDisallowedCents > 0) {
      add("Form 8582", "Carryfwd", "Disallowed passive activity loss carryforward", f.passiveLossDisallowedCents);
    }
  }
  if (f.form2210) {
    add(
      "Form 2210",
      "9",
      `Required annual payment (90% current / ${f.form2210.priorYearSafeHarborPercent}% prior year)`,
      f.form2210.requiredAnnualPaymentCents,
    );
    if (f.form2210.shortfallCents > 0) {
      add("Form 2210", "Shortfall", "Estimated tax safe-harbor shortfall", f.form2210.shortfallCents);
    }
    const estimatedPenaltyCents = f.form2210.estimatedPenaltyCents ?? 0;
    if (estimatedPenaltyCents > 0) {
      add("Form 2210", "19", "Estimated tax penalty", estimatedPenaltyCents);
    }
  }
  appendSpecializedTransferLines(f, add);

  const stateEntries = res.stateReturns && res.stateReturns.length > 0 ? res.stateReturns : [state];
  for (const entry of stateEntries) {
    if (entry.status !== "calculated" || entry.formName === null) continue;
    const form = entry.formName;
    lines.push(...entry.lines.map((line) => ({ form, ...line })));
  }
  if (res.stateReturns && res.stateReturns.length > 1) {
    const form = "Multi-State Summary";
    const summary = summarizeMultiStateReturns(res.stateReturns);
    for (const entry of res.stateReturns) {
      const residency = entry.residency === "full_year" ? "Full-Year" : entry.residency === "part_year" ? "Part-Year" : "Nonresident";
      const creditNote = entry.otherStateTaxCreditCents > 0 ? `, credit ${formatUsd(entry.otherStateTaxCreditCents)}` : "";
      lines.push({
        form,
        line: entry.code,
        label: `${entry.code} (${residency} ${entry.apportionmentRatio.toFixed(4)}${creditNote}) net tax`,
        amountCents: entry.totalTaxCents,
      });
    }
    lines.push({
      form,
      line: "Gross Tax",
      label: "Total apportioned state tax before credits",
      amountCents: summary.totalTaxBeforeCreditsCents,
    });
    if (summary.totalOtherStateTaxCreditCents > 0) {
      lines.push({ form, line: "Credits", label: "Total other-state tax credits", amountCents: summary.totalOtherStateTaxCreditCents });
    }
    lines.push(
      { form, line: "Total Tax", label: "Total multi-state income tax", amountCents: summary.totalTaxCents },
      { form, line: "Payments", label: "Total multi-state withholding & payments", amountCents: summary.totalPaymentsCents },
      {
        form,
        line: summary.netBalanceCents >= 0 ? "Net Refund" : "Net Owed",
        label: summary.netBalanceCents >= 0 ? "Combined multi-state net refund" : "Combined multi-state net amount owed",
        amountCents: Math.abs(summary.netBalanceCents),
      },
    );
  }
  return lines;
}
