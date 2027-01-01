import { FORM_1040_FIELDS, SCHEDULE_1_FIELDS, SCHEDULE_2_FIELDS, SCHEDULE_D_FIELDS } from "../../../src/export/federal/irs-field-maps.js";
import { form8853Schedule1Line8eCents } from "../../../src/export/schedule-descriptors.js";
import { type FilingLine, buildFilingTransferSheet } from "../../../src/export/transfer-sheet.js";
import { form1040LineLabels, form8962ExcessAptcRepaymentLine } from "../../../src/tax/core/form-1040-lines.js";
import type { TaxCalculationResult } from "../../../src/tax/engine.js";
import { form1040BalanceLines } from "../../../src/tax/form-1040-balance.js";
import { readBreakAmounts } from "./form1040-and-8949-checks.js";
import { assertCents, optionalAmount } from "./shared.js";

export function checkTransferSheet(
  result: TaxCalculationResult,
  form1040Text: Record<string, string>,
  scheduleDText: Record<string, string>,
  label: string,
  scheduleTexts: { schedule1Text?: Record<string, string>; schedule2Text?: Record<string, string> } = {},
): number {
  const f = result.federal;
  const f1040Lines = form1040LineLabels(f.taxYear);
  const lines = buildFilingTransferSheet(result);
  const byKey = new Map<string, FilingLine>();
  for (const entry of lines) {
    const key = `${entry.form}::${entry.line}`;
    if (byKey.has(key)) throw new Error(`${label} transfer sheet duplicate key ${key}`);
    byKey.set(key, entry);
  }
  const mustLine = (form: string, line: string): bigint => {
    const found = byKey.get(`${form}::${line}`);
    if (!found) throw new Error(`${label} transfer sheet missing ${form} line ${line}`);
    return BigInt(found.amountCents);
  };
  const optLine = (form: string, line: string): bigint => {
    const found = byKey.get(`${form}::${line}`);
    return found ? BigInt(found.amountCents) : 0n;
  };
  const f1040 = (field: string) => optionalAmount(form1040Text, field);
  const schedule1Text = scheduleTexts.schedule1Text;
  const s1 = schedule1Text
    ? (field: string) => optionalAmount(schedule1Text, field)
    : undefined;
  const schedule2Text = scheduleTexts.schedule2Text;
  const s2 = schedule2Text
    ? (field: string) => optionalAmount(schedule2Text, field)
    : undefined;
  const F = FORM_1040_FIELDS;
  let checks = 0;

  const checkPair = (name: string, sheetVal: bigint, engineVal: bigint, acroVal?: bigint): void => {
    assertCents(`${label} transfer ${name} vs engine`, sheetVal, engineVal);
    if (acroVal !== undefined) assertCents(`${label} transfer ${name} vs 1040`, sheetVal, acroVal);
    checks++;
  };

  const careTaxable = BigInt(f.form2441?.taxableEmployerBenefitsCents ?? 0);
  const sheetBreaks = readBreakAmounts(f.individualBreaks);
  const tipsTaxable = BigInt(f.form4137?.unreportedTipsIncomeCents ?? 0);
  const wages8919Taxable = BigInt(f.form8919?.totalWagesCents ?? 0);
  const line1hTaxable =
    BigInt(f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0) +
    BigInt(f.clergyTax?.taxableExcessHousingAllowanceCents ?? 0);
  checkPair(
    "1a",
    mustLine("Form 1040", "1a"),
    BigInt(f.wagesCents) - careTaxable - tipsTaxable - wages8919Taxable - line1hTaxable,
    f1040(F.line1aWages),
  );
  checkPair("1c", optLine("Form 1040", "1c"), tipsTaxable, f1040(F.line1cTipIncome));
  checkPair("1e", optLine("Form 1040", "1e"), careTaxable, f1040(F.line1eDependentCareBenefits));
  checkPair("1g", optLine("Form 1040", "1g"), wages8919Taxable, f1040(F.line1gForm8919Wages));
  checkPair("1h", optLine("Form 1040", "1h"), line1hTaxable, f1040(F.line1hOtherEarnedIncome));
  if (careTaxable !== 0n || tipsTaxable !== 0n || wages8919Taxable !== 0n || line1hTaxable !== 0n)
    checkPair("1z", mustLine("Form 1040", "1z"), BigInt(f.wagesCents), f1040(F.line1zTotalWages));
  checkPair("2a", mustLine("Form 1040", "2a"), BigInt(f.taxExemptInterestCents), f1040(F.line2aTaxExemptInterest));
  checkPair("2b", mustLine("Form 1040", "2b"), BigInt(f.taxableInterestCents), f1040(F.line2bTaxableInterest));
  checkPair("3a", mustLine("Form 1040", "3a"), BigInt(f.qualifiedDividendsCents), f1040(F.line3aQualifiedDividends));
  checkPair("3b", mustLine("Form 1040", "3b"), BigInt(f.ordinaryDividendsCents), f1040(F.line3bOrdinaryDividends));
  checkPair(
    "4b/5b",
    optLine("Form 1040", "4b / 5b"),
    BigInt(f.taxableIraAndPensionCents),
    f1040(F.line4bIraTaxable) + f1040(F.line5bPensionsTaxable),
  );
  checkPair("6a", optLine("Form 1040", "6a"), BigInt(f.socialSecurityGrossCents ?? 0), f1040(F.line6aSocialSecurityBenefits));
  checkPair("6b", optLine("Form 1040", "6b"), BigInt(f.socialSecurityTaxableCents ?? 0), f1040(F.line6bSocialSecurityTaxable));
  const hasSheet6d = byKey.has("Form 1040::6d");
  const expectedSheet6d = Boolean(f.socialSecurityMfsLivedApart);
  if (hasSheet6d !== expectedSheet6d) {
    throw new Error(`${label} transfer 6d presence ${hasSheet6d} !== ${expectedSheet6d}`);
  }
  checks++;
  checkPair(f1040Lines.capitalGain, mustLine("Form 1040", f1040Lines.capitalGain), BigInt(f.scheduleD.allowableCapitalGainLossCents), f1040(F.line7aCapitalGainLoss));
  const sheetSch1Income =
    optLine("Form 1040", "Sch 1 L3") +
    optLine("Form 1040", "Sch 1 L4") +
    optLine("Form 1040", "Sch 1 L5") +
    optLine("Form 1040", "Sch 1 L6") +
    optLine("Form 1040", "Sch 1 L8b") +
    optLine("Form 1040", "Sch 1 L8e") +
    optLine("Form 8889", "16 (Sch 1 L8f)") +
    optLine("Form 8889", "20 (Sch 1 L8f)") +
    optLine("Form 1040", "Sch 1 L8g") +
    optLine("Form 1040", "Sch 1 L8z");
  checkPair(
    "Sch 1 L8e",
    optLine("Form 1040", "Sch 1 L8e"),
    BigInt(form8853Schedule1Line8eCents(f)),
    s1?.(SCHEDULE_1_FIELDS.line8eForm8853),
  );
  checkPair(
    "8",
    sheetSch1Income,
    BigInt(f.scheduleCNetProfitCents) + BigInt(f.form4797OrdinaryLossCents) + BigInt(f.scheduleEOrdinaryIncomeCents) + BigInt(f.scheduleF?.line34NetFarmProfitCents ?? 0) + BigInt(f.otherIncomeCents),
    f1040(F.line8OtherIncome),
  );
  checkPair("9", mustLine("Form 1040", "9"), BigInt(f.totalIncomeCents), f1040(F.line9TotalIncome));
  checkPair("Sch 1 L12", optLine("Form 1040", "Sch 1 L12"), BigInt(f.form2106?.schedule1Line12Cents ?? 0), s1?.(SCHEDULE_1_FIELDS.line12Form2106));
  checkPair("Sch 1 L14", optLine("Form 1040", "Sch 1 L14"), BigInt(f.form3903?.schedule1Line14Cents ?? 0), s1?.(SCHEDULE_1_FIELDS.line14MovingExpenses));
  checkPair("Sch 1 L15", optLine("Form 1040", "Sch 1 L15"), BigInt(f.deductibleHalfSeTaxCents), s1?.(SCHEDULE_1_FIELDS.line15HalfSeTax));
  checkPair("Sch 1 L18", optLine("Form 1040", "Sch 1 L18"), BigInt(f.earlyWithdrawalPenaltyCents), s1?.(SCHEDULE_1_FIELDS.line18EarlyWithdrawalPenalty));
  checkPair("Sch 1 L24f", optLine("Form 1040", "Sch 1 L24f"), BigInt(f.section501c18dCents), s1?.(SCHEDULE_1_FIELDS.line24fSection501c18d));
  checkPair("Sch 1 L24h", optLine("Form 1040", "Sch 1 L24h"), BigInt(f.legalFeeAdjustments?.schedule1Line24hCents ?? 0), s1?.(SCHEDULE_1_FIELDS.line24hDiscriminationLegalFees));
  checkPair("Sch 1 L24i", optLine("Form 1040", "Sch 1 L24i"), BigInt(f.legalFeeAdjustments?.schedule1Line24iCents ?? 0), s1?.(SCHEDULE_1_FIELDS.line24iWhistleblowerLegalFees));
  checkPair("Sch 1 L24z", optLine("Form 1040", "Sch 1 L24z"), BigInt(f.otherAdjustmentsCents), s1?.(SCHEDULE_1_FIELDS.line24zOtherAdjustments));
  const sheetLine10 = optLine("Form 1040", "10");
  checkPair("10", sheetLine10, BigInt(f.adjustmentsCents), f1040(F.line10Adjustments));
  const sheetAdjustmentsSum =
    optLine("Form 1040", "Sch 1 L11") +
    optLine("Form 1040", "Sch 1 L12") +
    optLine("Form 8889", "13 (Sch 1 L13)") +
    optLine("Form 1040", "Sch 1 L14") +
    optLine("Form 1040", "Sch 1 L15") +
    optLine("Form 1040", "Sch 1 L18") +
    optLine("Form 1040", "Sch 1 L21") +
    optLine("Form 1040", "Sch 1 L24f") +
    optLine("Form 1040", "Sch 1 L24h") +
    optLine("Form 1040", "Sch 1 L24i") +
    optLine("Form 1040", "Sch 1 L24z");
  assertCents(`${label} transfer L10 vs adjustment components sum`, sheetLine10, sheetAdjustmentsSum);
  checks++;
  checkPair(f1040Lines.agi, mustLine("Form 1040", f1040Lines.agi), BigInt(f.agiCents), f1040(F.line11aAgi));
  assertCents(`${label} transfer L9 - L10 vs L11`, mustLine("Form 1040", "9") - sheetLine10, mustLine("Form 1040", f1040Lines.agi));
  checks++;
  checkPair(f1040Lines.deduction, mustLine("Form 1040", f1040Lines.deduction), BigInt(f.deductionCents), f1040(F.line12eDeduction));
  checkPair(f1040Lines.qbi, optLine("Form 1040", f1040Lines.qbi), BigInt(f.qbiDeductionCents), f1040(F.line13aQbiDeduction));
  checkPair("13b", optLine("Form 1040", "13b (Sch 1-A)"), BigInt(f.obbbDeductionsCents), f1040(F.line13bScheduleOneADeductions));
  if (f.obbbDeductionsCents !== 0 && f.obbbDeductions) {
    const partsSum = lines.filter((l) => l.form === "Schedule 1-A").reduce((s, l) => s + BigInt(l.amountCents), 0n);
    assertCents(`${label} transfer Schedule 1-A parts sum`, partsSum, BigInt(f.obbbDeductionsCents));
    checks++;
  }
  checkPair("15", mustLine("Form 1040", "15"), BigInt(f.taxableIncomeCents), f1040(F.line15TaxableIncome));
  checkPair("16", mustLine("Form 1040", "16"), BigInt(f.incomeTaxCents), f1040(F.line16Tax));
  if (f.form6251) {
    checkPair("6251 L11", mustLine("Form 6251", `11 (Sch 2 L${f1040Lines.schedule2Amt})`), BigInt(f.amtCents));
  }
  checkPair("NIIT", mustLine("Form 8960 / 8959", "NIIT"), BigInt(f.niitCents));
  checkPair("Addl Med", mustLine("Form 8960 / 8959", "Addl Med"), BigInt(f.additionalMedicareTaxCents));
  if (f.dependentCredits.schedule8812) {
    checkPair("19", mustLine("Form 1040", "19"), BigInt(f.childTaxCreditAndOdcCents), f1040(F.line19ChildTaxCredit));
  }
  checkPair(
    "20",
    mustLine("Form 1040", "20"),
    BigInt(f.foreignTaxCreditCents) + BigInt(f.childAndDependentCareCreditCents) + BigInt(f.priorYearAmtCreditUsedCents)
      + BigInt(f.educationNonrefundableCreditCents) + BigInt(sheetBreaks.saversCreditCents) + BigInt(sheetBreaks.adoptionNonrefundableCreditCents)
      + BigInt(sheetBreaks.form5695PartICreditCents) + BigInt(sheetBreaks.form5695PartIICreditCents)
      + BigInt(f.scheduleRCreditCents ?? 0) + BigInt(sheetBreaks.mortgageInterestCreditCents),
    f1040(F.line20Schedule3Credits),
  );
  checkPair("Sch 1 L11", optLine("Form 1040", "Sch 1 L11"), BigInt(sheetBreaks.educatorExpenseDeductionCents), s1?.(SCHEDULE_1_FIELDS.line11EducatorExpenses));
  checkPair("Sch 1 L21", optLine("Form 1040", "Sch 1 L21"), BigInt(sheetBreaks.studentLoanInterestDeductionCents), s1?.(SCHEDULE_1_FIELDS.line21StudentLoanInterest));
  checkPair("8880 L12", optLine("Form 8880", "12 (Sch 3 L4)"), BigInt(sheetBreaks.saversCreditCents));
  checkPair("8839 L18a", optLine("Form 8839", "18a (Sch 3 L6c)"), BigInt(sheetBreaks.adoptionNonrefundableCreditCents));
  checkPair("30", optLine("Form 1040", "30 (Form 8839 L13)"), BigInt(sheetBreaks.adoptionRefundableCreditCents), f1040(F.line30RefundableAdoptionCredit));
  checkPair("Sch 3 L1", optLine("Form 1040", "Sch 3 L1"), BigInt(f.foreignTaxCreditCents));
  const activeF1116 = (basket: typeof f.form1116) =>
    basket && (basket.foreignTaxPaidCents > 0 || basket.priorCarryforwardCents > 0 || basket.carryforwardOutCents > 0)
      ? basket
      : undefined;
  const passiveF1116 = activeF1116(f.form1116);
  const generalF1116 = activeF1116(f.form1116General);
  const f1116BasketCount = Number(!!passiveF1116) + Number(!!generalF1116);
  const f1116Form = (category: "Passive" | "General") =>
    f1116BasketCount > 1 ? `Form 1116 (${category})` : "Form 1116";
  const checkForm1116Sheet = (basket: NonNullable<typeof passiveF1116>, category: "Passive" | "General") => {
    const form = f1116Form(category);
    checkPair(`${category} 1116 L17`, mustLine(form, "17"), BigInt(basket.netForeignPassiveIncomeCents));
    checkPair(`${category} 1116 L21`, mustLine(form, "21"), BigInt(basket.limitationCents));
    checkPair(`${category} 1116 L35`, mustLine(form, "35 (Sch 3 L1)"), BigInt(basket.allowedCreditCents));
    if (basket.carryforwardOutCents > 0) {
      checkPair(`${category} 1116 Carryfwd`, mustLine(form, "Carryfwd"), BigInt(basket.carryforwardOutCents));
    }
  };
  if (passiveF1116) checkForm1116Sheet(passiveF1116, "Passive");
  if (generalF1116) checkForm1116Sheet(generalF1116, "General");
  checkPair("2441 L11", optLine("Form 2441", "11 (Sch 3 L2)"), BigInt(f.childAndDependentCareCreditCents));
  checkPair("8801 L25", optLine("Form 8801", "25 (Sch 3 L6b)"), BigInt(f.priorYearAmtCreditUsedCents));
  for (const r of f.form7203s ?? []) {
    checkPair(`7203 L15 ${r.id}`, optLine(`Form 7203 (${r.entityName})`, "15"), BigInt(r.line15EndingStockBasisCents));
    checkPair(`7203 L47e ${r.id}`, optLine(`Form 7203 (${r.entityName})`, "47(e)"), BigInt(r.suspendedLossCents));
  }
  for (const r of f.partnershipBases ?? []) {
    checkPair(`704(d) allowed ${r.id}`, optLine(`Partner basis worksheet (${r.entityName})`, "Allowed"), BigInt(r.allowedLossCents));
  }
  for (const r of f.form6198s ?? []) {
    checkPair(`6198 L21 ${r.id}`, optLine(`Form 6198 (${r.activityName})`, "21"), BigInt(r.line21DeductibleLossCents));
  }
  for (const r of f.scheduleK1Waterfall?.rows ?? []) {
    const allowed = r.categories.reduce((sum, c) => sum + BigInt(c.afterAtRiskCents), 0n);
    checkPair(`K-1 at risk ${r.id}`, optLine(`Schedule K-1 (${r.entityName})`, "At risk"), allowed);
    checkPair(`K-1 passive ${r.id}`, optLine(`Schedule K-1 (${r.entityName})`, "Passive"), BigInt(r.passiveSuspendedCents));
  }
  if (f.form8801) checkPair("8801 next year", mustLine("Form 8801", "Next year"), BigInt(f.form8801.nextYearCreditAvailableCents));
  if (f.dependentCredits.schedule8812?.lines[27] !== undefined) {
    checkPair("28", mustLine("Form 1040", "28"), BigInt(f.additionalChildTaxCreditCents), f1040(F.line28AdditionalChildTaxCredit));
  }
  if (f.form8863) {
    checkPair("8863 L19", mustLine("Form 8863", "19 (Sch 3 L3)"), BigInt(f.educationNonrefundableCreditCents));
    checkPair("8863 L8", mustLine("Form 8863", "8 (1040 L29)"), BigInt(f.educationRefundableCreditCents), f1040(F.line29EducationCredit));
  }
  if (f.form8962) {
    checkPair("8962 L24", mustLine("Form 8962", "24"), BigInt(f.form8962.totalPtcCents));
    checkPair("8962 L25", mustLine("Form 8962", "25"), BigInt(f.form8962.totalAptcCents));
    checkPair("8962 L26", mustLine("Form 8962", "26 (Sch 3 L9)"), BigInt(f.netPremiumTaxCreditCents));
    const f8962RepaymentLine = form8962ExcessAptcRepaymentLine(f.taxYear);
    checkPair(
      `8962 L${f8962RepaymentLine}`,
      mustLine("Form 8962", `${f8962RepaymentLine} (Sch 2 L1a)`),
      BigInt(f.excessAptcRepaymentCents),
    );
  }
  checkPair(
    "31",
    optLine("Form 1040", "31"),
    BigInt(f.excessSocialSecurityCreditCents) + BigInt(f.netPremiumTaxCreditCents) + BigInt(f.irc1341?.schedule3Line13zCreditCents ?? 0),
    f1040(F.line31Schedule3Payments),
  );
  const hsaExciseTotal = BigInt(f.hsa?.primary.excessContributionExciseCents ?? 0)
    + BigInt(f.hsa?.spouse?.excessContributionExciseCents ?? 0);
  const f5329Total = BigInt(f.earlyDistributionPenaltyCents) + hsaExciseTotal;
  checkPair("Sch 2 L4", optLine("Form 1040", "Sch 2 L4"), BigInt(f.seTaxCents), s2?.(SCHEDULE_2_FIELDS.line4SelfEmploymentTax));
  checkPair("Sch 2 L8", optLine("Form 1040", "Sch 2 L8"), f5329Total, s2?.(SCHEDULE_2_FIELDS.line8AdditionalRetirementTax));
  checkPair("Sch 2 L13", optLine("Form 1040", "Sch 2 L13"), BigInt(f.uncollectedFicaTaxCents), s2?.(SCHEDULE_2_FIELDS.line13UncollectedFicaTax));
  checkPair(f1040Lines.totalTax, mustLine("Form 1040", f1040Lines.totalTax), BigInt(f.totalTaxCents), f1040(F.line24TotalTax));
  checkPair("33", mustLine("Form 1040", "33"), BigInt(f.totalPaymentsCents), f1040(F.line33TotalPayments));
  if (f.refundOrOwedCents >= 0) checkPair("34", mustLine("Form 1040", "34"), BigInt(f.refundOrOwedCents), f1040(F.line34Overpayment));
  const owed37 = BigInt(form1040BalanceLines(f).owedCents);
  if (owed37 > 0n) checkPair("37", mustLine("Form 1040", "37"), owed37, f1040(F.line37AmountOwed));
  checkPair("Sch D L7", mustLine("Schedule D", "7"), BigInt(f.scheduleD.netShortTermGainLossCents), optionalAmount(scheduleDText, SCHEDULE_D_FIELDS.line7NetShortTerm));
  checkPair("Sch D L15", mustLine("Schedule D", "15"), BigInt(f.scheduleD.netLongTermGainLossCents), optionalAmount(scheduleDText, SCHEDULE_D_FIELDS.line15NetLongTerm));
  checkPair("Sch D Carryfwd", mustLine("Schedule D", "Carryfwd"), BigInt(f.scheduleD.capitalLossCarryforwardCents));
  const checkForm8606Sheet = (form: "Form 8606" | "Form 8606 (Spouse)", form8606: NonNullable<typeof f.form8606>) => {
    checkPair(`${form} L14`, mustLine(form, "14"), BigInt(form8606.remainingBasisCarryforwardCents));
    if (form8606.rothConversionCents > 0) {
      checkPair(`${form} L18`, mustLine(form, "18"), BigInt(form8606.taxableConversionCents));
    }
  };
  if (f.form8606) checkForm8606Sheet("Form 8606", f.form8606);
  if (f.spouseForm8606) checkForm8606Sheet("Form 8606 (Spouse)", f.spouseForm8606);
  if (f.hsa) {
    const hsaDistTaxable = BigInt(f.hsa.primary.taxableDistributionCents) + BigInt(f.hsa.spouse?.taxableDistributionCents ?? 0);
    const hsaDistTax = BigInt(f.hsa.primary.distributionAdditionalTaxCents) + BigInt(f.hsa.spouse?.distributionAdditionalTaxCents ?? 0);
    if (f.hsa.deductionCents > 0) {
      checkPair("8889 L13", mustLine("Form 8889", "13 (Sch 1 L13)"), BigInt(f.hsa.deductionCents), s1?.(SCHEDULE_1_FIELDS.line13HsaDeduction));
    }
    if (hsaDistTaxable > 0n) checkPair("8889 L16", mustLine("Form 8889", "16 (Sch 1 L8f)"), hsaDistTaxable);
    if (hsaDistTax > 0n) checkPair("8889 L17b", mustLine("Form 8889", "17b (Sch 2 L17c)"), hsaDistTax);
    if (f.hsa.part3TotalIncomeCents > 0) checkPair("8889 L20", mustLine("Form 8889", "20 (Sch 1 L8f)"), BigInt(f.hsa.part3TotalIncomeCents));
    if (f.hsa.part3AdditionalTaxCents > 0) checkPair("8889 L21", mustLine("Form 8889", "21 (Sch 2 L17d)"), BigInt(f.hsa.part3AdditionalTaxCents));
  }
  if (s1) {
    const sheetHsaSch1L8f = optLine("Form 8889", "16 (Sch 1 L8f)") + optLine("Form 8889", "20 (Sch 1 L8f)");
    assertCents(`${label} transfer 8889 L16+L20 vs Sch 1 L8f`, sheetHsaSch1L8f, s1(SCHEDULE_1_FIELDS.line8fForm8889));
    checks++;
  }
  if (s2) {
    assertCents(
      `${label} transfer 8889 L17b vs Sch 2 L17c`,
      optLine("Form 8889", "17b (Sch 2 L17c)"),
      s2(SCHEDULE_2_FIELDS.line17cHsaDistributionTax),
    );
    assertCents(
      `${label} transfer 8889 L21 vs Sch 2 L17d`,
      optLine("Form 8889", "21 (Sch 2 L17d)"),
      s2(SCHEDULE_2_FIELDS.line17dHsaEligibilityTax),
    );
    checks += 2;
  }
  if (f5329Total > 0n) {
    if (f.earlyDistributionPenaltyCents > 0) {
      checkPair("5329 L4", mustLine("Form 5329", "4 (Sch 2 L8)"), BigInt(f.earlyDistributionPenaltyCents));
    }
    if (hsaExciseTotal > 0n) {
      checkPair("5329 L49", mustLine("Form 5329", "49 (Sch 2 L8)"), hsaExciseTotal);
    }
    const sheetF5329Total = mustLine("Form 5329", "Sch 2 L8");
    checkPair("5329 Sch 2 L8", sheetF5329Total, f5329Total);
    assertCents(`${label} transfer 1040 Sch 2 L8 vs 5329 Sch 2 L8`, optLine("Form 1040", "Sch 2 L8"), sheetF5329Total);
    checks++;
  }
  if (f.passiveLossDisallowedCents > 0 || f.form8582) {
    if (f.form8582 && f.form8582.specialAllowanceCents > 0) {
      checkPair("8582 L9", mustLine("Form 8582", "9"), BigInt(f.form8582.specialAllowanceCents));
    }
    checkPair("8582 L11", mustLine("Form 8582", "11"), BigInt(f.passiveLossAllowedCents));
    if (f.passiveLossDisallowedCents > 0) {
      checkPair("8582 Carryfwd", mustLine("Form 8582", "Carryfwd"), BigInt(f.passiveLossDisallowedCents));
    }
  }
  if (f.form2210) {
    checkPair("2210 L9", mustLine("Form 2210", "9"), BigInt(f.form2210.requiredAnnualPaymentCents));
    if (f.form2210.shortfallCents > 0) {
      checkPair("2210 Shortfall", mustLine("Form 2210", "Shortfall"), BigInt(f.form2210.shortfallCents));
    }
    const estimatedPenaltyCents = f.form2210.estimatedPenaltyCents ?? 0;
    if (estimatedPenaltyCents > 0) {
      checkPair("2210 L19", mustLine("Form 2210", "19"), BigInt(estimatedPenaltyCents));
    }
  }
  const states = result.stateReturns?.length ? result.stateReturns : [result.state];
  for (const entry of states) {
    if (entry.status !== "calculated" || entry.formName === null) continue;
    for (const line of entry.lines) {
      checkPair(`${entry.formName} ${line.line}`, mustLine(entry.formName, line.line), BigInt(line.amountCents));
    }
  }
  if (result.stateReturns && result.stateReturns.length > 1) {
    const form = "Multi-State Summary";
    let gross = 0n;
    let credits = 0n;
    let tax = 0n;
    let payments = 0n;
    for (const entry of result.stateReturns) {
      const net = BigInt(entry.totalTaxCents);
      checkPair(`state summary ${entry.code}`, mustLine(form, entry.code), net);
      gross += BigInt(entry.apportionedTaxBeforeCreditsCents);
      credits += BigInt(entry.otherStateTaxCreditCents);
      tax += net;
      payments += BigInt(entry.withholdingCents) + BigInt(entry.estimatedPaymentsCents) + BigInt(entry.refundableCreditsCents ?? 0);
    }
    checkPair("state summary gross", mustLine(form, "Gross Tax"), gross);
    checkPair("state summary credits", credits > 0n ? mustLine(form, "Credits") : optLine(form, "Credits"), credits);
    checkPair("state summary tax", mustLine(form, "Total Tax"), tax);
    checkPair("state summary payments", mustLine(form, "Payments"), payments);
    const balance = payments - tax;
    checkPair("state summary balance", mustLine(form, balance >= 0n ? "Net Refund" : "Net Owed"), balance >= 0n ? balance : -balance);
  }
  return checks;
}

