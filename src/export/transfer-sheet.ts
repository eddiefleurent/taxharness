import { form8962ExcessAptcRepaymentLine } from "../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import {
  FILING_STATUS_LABELS,
  form1040BalanceLines,
  form1040DeductionLines,
  form1040Line32OtherPaymentsCents,
  form1040LineLabels,
  individualBreakAmounts,
  passThroughTransferLines,
} from "../tax/index.js";
import { summarizeMultiStateReturns } from "../tax/states/client.js";
import { form1040Line1h } from "./federal/f1040-fields.js";
import { projectForm8606Entries } from "./federal/form-8606-projection.js";
import { describeSchedule1, describeSchedule2, describeSchedule3 } from "./schedule-descriptors.js";
import { appendSpecializedTransferLines } from "./transfer-sheet-supporting.js";

export { describeSchedule2, FILING_STATUS_LABELS, formatUsd };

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

export function buildFilingTransferSheet(
  res: TaxCalculationResult,
  options?: { includeStates?: boolean; federalLineOrder?: "form" | "legacy" },
): FilingLine[] {
  const { federal: f, state } = res;
  const printedFormOrder = options?.federalLineOrder !== "legacy";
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
  const line1h = form1040Line1h(f);
  const hasExcessDeferrals = (f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0) > 0;
  const hasExcessAllowance = (f.clergyTax?.taxableExcessHousingAllowanceCents ?? 0) > 0;
  const line1hLabel =
    hasExcessDeferrals && hasExcessAllowance
      ? "Other earned income (excess 402(g) deferrals; excess allowance)"
      : hasExcessAllowance
        ? "Other earned income (excess clergy housing allowance)"
        : "Other earned income (excess 402(g) deferrals)";
  f1040(
    "1a",
    "Total wages (W-2 Box 1)",
    sumSafeCents([f.wagesCents, -taxableCareBenefitsCents, -tipsLine4Cents, -wages8919Line6Cents, -line1h.totalCents]),
  );
  f1040Nz("1c", "Tip income not reported on Form W-2 (Form 4137, line 4)", tipsLine4Cents);
  f1040Nz("1e", "Taxable dependent care benefits (Form 2441, line 26)", taxableCareBenefitsCents);
  f1040Nz("1g", "Wages from Form 8919, line 6", wages8919Line6Cents);
  f1040Nz("1h", line1hLabel, line1h.totalCents);
  if (taxableCareBenefitsCents !== 0 || tipsLine4Cents !== 0 || wages8919Line6Cents !== 0 || line1h.totalCents !== 0) {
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
  const sch1 = describeSchedule1(f);
  const sch2 = describeSchedule2(f);
  const sch3 = describeSchedule3(f);
  const form461 = f.form461 ?? f.excessBusinessLoss;
  for (const entry of sch1.partOneLines) f1040Nz(entry.line, entry.label, entry.amountCents);
  f1040("9", "Total income", f.totalIncomeCents);
  for (const entry of sch1.partTwoLines) f1040Nz(entry.line, entry.label, entry.amountCents);
  f1040Nz("10", "Adjustments to income (Schedule 1, line 26)", sch1.adjustmentsTotalCents);
  f1040(f1040Lines.agi, "Adjusted Gross Income (AGI)", f.agiCents);
  f1040(
    f1040Lines.deduction,
    f.deductionUsed === "standard" ? `Standard deduction (${statusLabel})` : "Itemized deductions",
    f.deductionCents,
  );
  const charitableLine = f1040Lines.nonItemizerCharitable;
  for (const { kind, line, cents } of form1040DeductionLines(f)) {
    if (cents === 0) continue;
    if (kind === "qbi") {
      f1040(line, `Qualified business income deduction (${f.qbiAboveThreshold ? "Form 8995-A" : "Form 8995"})`, cents);
    }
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
  const addSch2PartOne = () => f1040Nz("Sch 2 L1a", "Excess advance premium tax credit repayment", sch2.partOneExcessAptcCents);
  if (printedFormOrder) addSch2PartOne();
  if (f.dependentCredits.schedule8812) {
    f1040("19", "Child tax credit and credit for other dependents", f.childTaxCreditAndOdcCents);
  }
  f1040("20", "Schedule 3 nonrefundable credits (line 8)", sch3.nonrefundableTotalCents);
  for (const entry of sch3.nonrefundableCreditLines) f1040Nz(entry.line, entry.label, entry.amountCents);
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
  const addEarnedIncomeCredit = () => {
    if (f.earnedIncomeCredit) f1040("27a", "Earned income credit", f.earnedIncomeCreditCents);
  };
  const addEducationCredits = () => {
    if (f.form8863) {
      add("Form 8863", "19 (Sch 3 L3)", "Nonrefundable education credit", f.educationNonrefundableCreditCents);
      add("Form 8863", "8 (1040 L29)", "Refundable American opportunity credit", f.educationRefundableCreditCents);
      f1040("29", "Refundable American opportunity credit", f.educationRefundableCreditCents);
    }
  };
  if (!printedFormOrder) {
    addEarnedIncomeCredit();
    addEducationCredits();
  }
  if (f.form8962) {
    add("Form 8962", "24", "Premium tax credit", f.form8962.totalPtcCents);
    add("Form 8962", "25", "Advance premium tax credit", f.form8962.totalAptcCents);
    add("Form 8962", "26 (Sch 3 L9)", "Net premium tax credit", f.netPremiumTaxCreditCents);
    add(
      "Form 8962",
      `${form8962ExcessAptcRepaymentLine(f.taxYear)} (Sch 2 L1a)`,
      "Excess advance credit repayment",
      f.excessAptcRepaymentCents,
    );
  }
  if (breaks.adoptionNonrefundableCreditCents !== 0) {
    add("Form 8839", "18a (Sch 3 L6c)", "Nonrefundable adoption credit", breaks.adoptionNonrefundableCreditCents);
  }
  if ((f.scheduleRCreditCents ?? 0) !== 0) {
    add("Schedule R", "(Sch 3 L6d)", "Credit for the elderly or disabled", f.scheduleRCreditCents ?? 0);
  }
  const addAdditionalChildTaxCredit = () => {
    if (f.dependentCredits.schedule8812?.lines[27] !== undefined) {
      f1040("28", "Additional child tax credit", f.additionalChildTaxCreditCents);
    }
  };
  const addOtherTaxes = () => {
    for (const entry of sch2.partTwoLines) f1040Nz(entry.line, entry.label, entry.amountCents);
    f1040Nz("23", "Other taxes (Schedule 2, line 21)", sch2.partTwoTotalCents);
  };
  const addTotalTax = () => f1040(f1040Lines.totalTax, "Total Federal tax", f.totalTaxCents);
  const addWithholding = () => f1040("25d", "Total withholding", f.totalWithheldCents);
  const addEstimatedPayments = () => f1040("26", "Estimated tax payments", f.estimatedPaymentsCents);
  if (printedFormOrder) {
    addOtherTaxes();
    addTotalTax();
    addWithholding();
    addEstimatedPayments();
    addEarnedIncomeCredit();
    addAdditionalChildTaxCredit();
    addEducationCredits();
  } else {
    addAdditionalChildTaxCredit();
    addSch2PartOne();
  }
  f1040Nz("30 (Form 8839 L13)", "Refundable adoption credit", breaks.adoptionRefundableCreditCents);
  for (const entry of sch3.paymentLines) f1040Nz(entry.line, entry.label, entry.amountCents);
  f1040Nz("31", "Schedule 3 payments", sch3.paymentsTotalCents);
  f1040Nz(f1040Lines.otherPayments, "Other payments and refundable credits", form1040Line32OtherPaymentsCents(f));
  if (!printedFormOrder) {
    addWithholding();
    addEstimatedPayments();
    addOtherTaxes();
    addTotalTax();
  }
  f1040("33", "Total Federal payments & withholding", f.totalPaymentsCents);
  const balance = form1040BalanceLines(f);
  if (balance.balanceCents >= 0) f1040("34", "Federal overpayment", balance.overpaymentCents);
  if (balance.owedCents > 0) f1040("37", "Federal amount owed", balance.owedCents);
  else f1040("35a", "Federal refund", balance.refundCents);
  if (balance.penaltyCents > 0) f1040("38", "Estimated tax penalty (Form 2210, line 19)", balance.penaltyCents);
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
  for (const entry of projectForm8606Entries(f)) {
    add(entry.form, entry.line, entry.transferLabel, entry.amountCents);
  }
  if (f.hsa) {
    const hsaDistTaxable = sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0]);
    if (f.hsa.deductionCents > 0) {
      add("Form 8889", "13 (Sch 1 L13)", "Health savings account (HSA) deduction", f.hsa.deductionCents);
    }
    if (hsaDistTaxable > 0) {
      add("Form 8889", "16 (Sch 1 L8f)", "Taxable HSA distributions", hsaDistTaxable);
    }
    if (sch2.hsaDistTaxCents > 0) {
      add("Form 8889", `17b (Sch 2 L${sch2.labels.hsaDistTax})`, "Additional 20% tax on HSA distributions", sch2.hsaDistTaxCents);
    }
    if (f.hsa.part3TotalIncomeCents > 0) {
      add("Form 8889", "20 (Sch 1 L8f)", "HSA Part III testing-period recapture income", f.hsa.part3TotalIncomeCents);
    }
    if (sch2.hsaEligTaxCents > 0) {
      add("Form 8889", `21 (Sch 2 L${sch2.labels.hsaEligTax})`, "Additional 10% tax on HSA Part III recapture", sch2.hsaEligTaxCents);
    }
  }
  for (const entry of sch2.form5329Lines) {
    add("Form 5329", entry.line, entry.label, entry.amountCents);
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

  if (options?.includeStates === false) return lines;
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
