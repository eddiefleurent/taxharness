import { sumSafeCents } from "../tax/core/money.js";
import type { Federal1040Result } from "../tax/engine.js";
import { individualBreakAmounts, scheduleThreeCreditsCents, scheduleThreePaymentsCents, scheduleTwoPartTwoTaxCents } from "../tax/index.js";

interface ScheduleDescriptorLine {
  readonly line: string;
  readonly label: string;
  readonly amountCents: number;
}

interface Schedule2LineLabels {
  readonly earlyDistAnd1099Q: "5" | "8";
  readonly excessAndRmd: "8" | "18";
  readonly niit: "6" | "12";
  readonly addlMedSe: "11";
  readonly addlMedWage: "11" | "17b";
  readonly hsaDistTax: "13c" | "17c";
  readonly hsaEligTax: "13d" | "17d";
  readonly form4137: "5" | "16a";
  readonly form8919: "6" | "16b";
  readonly scheduleH: "9" | "17a";
  readonly uncollectedFica: "13" | "17c";
}

export function schedule2LineLabels(taxYear: number): Schedule2LineLabels {
  const is2026Plus = taxYear >= 2026;
  return {
    earlyDistAnd1099Q: is2026Plus ? "5" : "8",
    excessAndRmd: is2026Plus ? "18" : "8",
    niit: is2026Plus ? "6" : "12",
    addlMedSe: "11",
    addlMedWage: is2026Plus ? "17b" : "11",
    hsaDistTax: is2026Plus ? "13c" : "17c",
    hsaEligTax: is2026Plus ? "13d" : "17d",
    form4137: is2026Plus ? "16a" : "5",
    form8919: is2026Plus ? "16b" : "6",
    scheduleH: is2026Plus ? "17a" : "9",
    uncollectedFica: is2026Plus ? "17c" : "13",
  };
}

interface Schedule1PartOneAmounts {
  readonly line1TaxableStateTaxRefundCents: number;
  readonly line3BusinessIncomeCents: number;
  readonly line4OtherGainsLossesCents: number;
  readonly line5RentalIncomeCents: number;
  readonly line6FarmIncomeCents: number;
  readonly line7UnemploymentCents: number;
  readonly line8aNolCents: number;
  readonly line8bGamblingCents: number;
  readonly line8dForeignExclusionCents: number;
  readonly line8eForm8853Cents: number;
  readonly line8fForm8889Cents: number;
  readonly line8gAlaskaDividendsCents: number;
  readonly line8pExcessBusinessLossCents: number;
  readonly line8zOtherIncomeCents: number;
  readonly line9TotalOtherIncomeCents: number;
}

interface Schedule1Descriptor {
  readonly partOne: Schedule1PartOneAmounts;
  readonly partOneLines: readonly ScheduleDescriptorLine[];
  readonly partTwoLines: readonly ScheduleDescriptorLine[];
  readonly hsaOtherIncomeCents: number;
  readonly adjustmentsTotalCents: number;
}

export function form8853Schedule1Line8eCents(f: Federal1040Result): number {
  const adb = f.individualBreaks?.acceleratedDeathBenefits;
  return adb?.illnessStatus === "chronically_ill" && adb.grossBenefitsReceivedCents > 0 ? adb.taxableExcessCents : 0;
}

export function describeSchedule1(f: Federal1040Result): Schedule1Descriptor {
  const breaks = individualBreakAmounts(f.individualBreaks);
  const taxableStateTaxRefundCents = f.taxableStateTaxRefundCents ?? 0;
  const farmIncomeCents = f.scheduleF?.line34NetFarmProfitCents ?? 0;
  const gambling = f.gamblingWinningsCents ?? 0;
  const unemployment = f.unemploymentCompensationCents ?? 0;
  const alaska = f.alaskaPermanentFundDividendsCents ?? 0;
  const nolLine8aCents = f.nolCarryforward?.schedule1Line8aCents ?? 0;
  const form8853Line8eCents = form8853Schedule1Line8eCents(f);
  const hsaOtherIncomeCents = f.hsa
    ? sumSafeCents([f.hsa.primary.taxableDistributionCents, f.hsa.spouse?.taxableDistributionCents ?? 0, f.hsa.part3TotalIncomeCents])
    : 0;
  const form461 = f.form461 ?? f.excessBusinessLoss;
  const excessBusinessLossLine8pCents = form461?.schedule1Line8pCents ?? 0;
  const foreignExclusionCents = -(f.form2555?.netExclusionCents ?? 0);
  const sch1Line8zCents = sumSafeCents([
    f.otherIncomeCents,
    -foreignExclusionCents,
    -nolLine8aCents,
    -gambling,
    -form8853Line8eCents,
    -alaska,
    -hsaOtherIncomeCents,
    -excessBusinessLossLine8pCents,
    -unemployment,
    -taxableStateTaxRefundCents,
  ]);
  const line9TotalOtherIncomeCents = sumSafeCents([f.otherIncomeCents, -unemployment, -taxableStateTaxRefundCents]);
  const form1099QTaxableCents = f.form1099Q?.totalTaxableEarningsCents ?? 0;
  const sch1Line8zLabel =
    form1099QTaxableCents > 0
      ? sch1Line8zCents === form1099QTaxableCents
        ? "Other income (Form 1099-Q taxable earnings)"
        : "Other income"
      : "Other income (Form 1099-MISC)";

  const partOne: Schedule1PartOneAmounts = {
    line1TaxableStateTaxRefundCents: taxableStateTaxRefundCents,
    line3BusinessIncomeCents: f.scheduleCNetProfitCents,
    line4OtherGainsLossesCents: f.form4797OrdinaryLossCents,
    line5RentalIncomeCents: f.scheduleEOrdinaryIncomeCents,
    line6FarmIncomeCents: farmIncomeCents,
    line7UnemploymentCents: unemployment,
    line8aNolCents: nolLine8aCents,
    line8bGamblingCents: gambling,
    line8dForeignExclusionCents: foreignExclusionCents,
    line8eForm8853Cents: form8853Line8eCents,
    line8fForm8889Cents: hsaOtherIncomeCents,
    line8gAlaskaDividendsCents: alaska,
    line8pExcessBusinessLossCents: excessBusinessLossLine8pCents,
    line8zOtherIncomeCents: sch1Line8zCents,
    line9TotalOtherIncomeCents,
  };

  const partOneLines: ScheduleDescriptorLine[] = [
    {
      line: "Sch 1 L1",
      label: "Taxable refunds, credits, or offsets of state and local income taxes",
      amountCents: taxableStateTaxRefundCents,
    },
    { line: "Sch 1 L3", label: "Business income or (loss) (Schedule C)", amountCents: f.scheduleCNetProfitCents },
    { line: "Sch 1 L4", label: "Other gains or (losses) (Form 4797)", amountCents: f.form4797OrdinaryLossCents },
    {
      line: "Sch 1 L5",
      label: "Rental, royalty, partnership, S corporation, or trust income or (loss) (Schedule E)",
      amountCents: f.scheduleEOrdinaryIncomeCents,
    },
    { line: "Sch 1 L6", label: "Farm income or (loss) (Schedule F)", amountCents: farmIncomeCents },
    { line: "Sch 1 L7", label: "Unemployment compensation", amountCents: unemployment },
    { line: "Sch 1 L8a", label: "Net operating loss (NOL) carryforward", amountCents: nolLine8aCents },
    { line: "Sch 1 L8b", label: "Gambling winnings", amountCents: gambling },
    { line: "Sch 1 L8d", label: "Foreign earned income exclusion (Form 2555)", amountCents: foreignExclusionCents },
    { line: "Sch 1 L8e", label: "Income from Form 8853", amountCents: form8853Line8eCents },
    { line: "Sch 1 L8g", label: "Alaska Permanent Fund dividends", amountCents: alaska },
    { line: "Sch 1 L8p", label: "Excess business loss (Form 461)", amountCents: excessBusinessLossLine8pCents },
    { line: "Sch 1 L8z", label: sch1Line8zLabel, amountCents: sch1Line8zCents },
  ];

  const partTwoLines: ScheduleDescriptorLine[] = [
    { line: "Sch 1 L11", label: "Educator expenses", amountCents: breaks.educatorExpenseDeductionCents },
    { line: "Sch 1 L12", label: "Certain business expenses (Form 2106)", amountCents: f.form2106?.schedule1Line12Cents ?? 0 },
    {
      line: "Sch 1 L14",
      label: "Moving expenses for members of the Armed Forces (Form 3903)",
      amountCents: f.form3903?.schedule1Line14Cents ?? 0,
    },
    { line: "Sch 1 L15", label: "Deductible part of self-employment tax (Schedule SE)", amountCents: f.deductibleHalfSeTaxCents },
    { line: "Sch 1 L16", label: "Self-employed SEP, SIMPLE, and qualified plans", amountCents: breaks.seRetirementDeductionCents },
    { line: "Sch 1 L17", label: "Self-employed health insurance deduction", amountCents: breaks.seHealthInsuranceDeductionCents },
    { line: "Sch 1 L18", label: "Penalty on early withdrawal of savings", amountCents: f.earlyWithdrawalPenaltyCents },
    { line: "Sch 1 L20", label: "IRA deduction", amountCents: breaks.iraDeductionCents },
    { line: "Sch 1 L21", label: "Student loan interest deduction", amountCents: breaks.studentLoanInterestDeductionCents },
    { line: "Sch 1 L24f", label: "Contributions to section 501(c)(18)(D) pension plans", amountCents: f.section501c18dCents },
    {
      line: "Sch 1 L24h",
      label: "Attorney fees and court costs for unlawful discrimination claims",
      amountCents: f.legalFeeAdjustments?.schedule1Line24hCents ?? 0,
    },
    {
      line: "Sch 1 L24i",
      label: "Attorney fees and court costs for IRS whistleblower awards",
      amountCents: f.legalFeeAdjustments?.schedule1Line24iCents ?? 0,
    },
    { line: "Sch 1 L24j", label: "Housing deduction (Form 2555)", amountCents: f.form2555?.housingDeductionCents ?? 0 },
    { line: "Sch 1 L24z", label: "Other adjustments to income", amountCents: f.otherAdjustmentsCents },
  ];

  return { partOne, partOneLines, partTwoLines, hsaOtherIncomeCents, adjustmentsTotalCents: f.adjustmentsCents };
}

interface Schedule2Descriptor {
  readonly labels: Schedule2LineLabels;
  readonly partOneExcessAptcCents: number;
  readonly partTwoLines: readonly ScheduleDescriptorLine[];
  readonly partTwoTotalCents: number;
  readonly form5329TotalCents: number;
  readonly form5329Lines: readonly ScheduleDescriptorLine[];
  readonly hsaDistTaxCents: number;
  readonly hsaEligTaxCents: number;
}

export function describeSchedule2(f: Federal1040Result): Schedule2Descriptor {
  const labels = schedule2LineLabels(f.taxYear);
  const is2026Plus = f.taxYear >= 2026;
  const hsaDistTaxCents = f.hsa
    ? sumSafeCents([f.hsa.primary.distributionAdditionalTaxCents, f.hsa.spouse?.distributionAdditionalTaxCents ?? 0])
    : 0;
  const hsaEligTaxCents = f.hsa?.part3AdditionalTaxCents ?? 0;
  const hsaExcessExciseCents = sumSafeCents([
    f.hsa?.primary.excessContributionExciseCents ?? 0,
    f.hsa?.spouse?.excessContributionExciseCents ?? 0,
  ]);
  const tradIraExcessExciseCents = f.form5329?.totalPartThreeTaxCents ?? 0;
  const rothIraExcessExciseCents = f.form5329?.totalPartFourTaxCents ?? 0;
  const rmdExciseCents = f.form5329?.totalPartNineTaxCents ?? 0;
  const form1099QTaxCents = f.form1099Q?.totalAdditionalTaxCents ?? 0;
  const form4137TaxCents = f.form4137?.schedule2Line5Cents ?? 0;
  const form8919TaxCents = f.form8919?.schedule2Line6Cents ?? 0;
  const scheduleHTaxCents = f.scheduleH?.totalTaxCents ?? 0;
  const excessAndRmdCents = sumSafeCents([tradIraExcessExciseCents, rothIraExcessExciseCents, rmdExciseCents, hsaExcessExciseCents]);
  const form5329TotalCents = sumSafeCents([f.earlyDistributionPenaltyCents, excessAndRmdCents, form1099QTaxCents]);
  const partTwoTotalCents = scheduleTwoPartTwoTaxCents(f);

  const seAddlMedCents =
    f.additionalMedicareSeTaxCents ?? (f.seNetEarningsCents > 0 && f.wagesCents === 0 ? f.additionalMedicareTaxCents : 0);
  const wageAddlMedCents = f.additionalMedicareWageAndRrtaTaxCents ?? sumSafeCents([f.additionalMedicareTaxCents, -seAddlMedCents]);

  const partTwoLines: ScheduleDescriptorLine[] = is2026Plus
    ? [
        { line: "Sch 2 L4", label: "Self-employment tax (Schedule SE)", amountCents: f.seTaxCents },
        {
          line: "Sch 2 L5",
          label: "Additional tax on early distributions (Form 5329 / Form 1099-Q)",
          amountCents: sumSafeCents([f.earlyDistributionPenaltyCents, form1099QTaxCents]),
        },
        { line: "Sch 2 L6", label: "Net Investment Income Tax (Form 8960)", amountCents: f.niitCents },
        { line: "Sch 2 L11", label: "Additional Medicare Tax on self-employment income (Form 8959)", amountCents: seAddlMedCents },
        {
          line: "Sch 2 L16a",
          label: "Social security and Medicare tax on unreported tip income (Form 4137)",
          amountCents: form4137TaxCents,
        },
        { line: "Sch 2 L16b", label: "Uncollected social security and Medicare tax on wages (Form 8919)", amountCents: form8919TaxCents },
        { line: "Sch 2 L17a", label: "Household employment taxes (Schedule H)", amountCents: scheduleHTaxCents },
        { line: "Sch 2 L17b", label: "Additional Medicare Tax on wages and RRTA compensation (Form 8959)", amountCents: wageAddlMedCents },
        { line: "Sch 2 L17c", label: "Uncollected social security/Medicare tax on W-2 Box 12", amountCents: f.uncollectedFicaTaxCents },
        {
          line: "Sch 2 L18",
          label: "Additional tax on excess contributions and accumulations (Form 5329)",
          amountCents: excessAndRmdCents,
        },
      ]
    : [
        { line: "Sch 2 L4", label: "Self-employment tax (Schedule SE)", amountCents: f.seTaxCents },
        { line: "Sch 2 L5", label: "Social security and Medicare tax on unreported tip income (Form 4137)", amountCents: form4137TaxCents },
        { line: "Sch 2 L6", label: "Uncollected social security and Medicare tax on wages (Form 8919)", amountCents: form8919TaxCents },
        { line: "Sch 2 L8", label: "Additional tax on IRAs and other tax-favored accounts (Form 5329)", amountCents: form5329TotalCents },
        { line: "Sch 2 L9", label: "Household employment taxes (Schedule H)", amountCents: scheduleHTaxCents },
        { line: "Sch 2 L11", label: "Additional Medicare Tax (Form 8959)", amountCents: f.additionalMedicareTaxCents },
        { line: "Sch 2 L12", label: "Net Investment Income Tax (Form 8960)", amountCents: f.niitCents },
        { line: "Sch 2 L13", label: "Uncollected social security/Medicare tax on W-2 Box 12", amountCents: f.uncollectedFicaTaxCents },
      ];

  const form5329Lines: ScheduleDescriptorLine[] = [];
  if (form5329TotalCents > 0) {
    const earlyLine = `Sch 2 L${labels.earlyDistAnd1099Q}`;
    const excessLine = `Sch 2 L${labels.excessAndRmd}`;
    if (f.earlyDistributionPenaltyCents > 0) {
      form5329Lines.push({
        line: `4 (${earlyLine})`,
        label: "Additional tax on early retirement distributions",
        amountCents: f.earlyDistributionPenaltyCents,
      });
    }
    if (form1099QTaxCents > 0) {
      form5329Lines.push({
        line: `8 (${earlyLine})`,
        label: "Additional tax on education account distributions",
        amountCents: form1099QTaxCents,
      });
    }
    if (tradIraExcessExciseCents > 0) {
      form5329Lines.push({
        line: `17 (${excessLine})`,
        label: "Additional 6% tax on excess traditional IRA contributions",
        amountCents: tradIraExcessExciseCents,
      });
    }
    if (rothIraExcessExciseCents > 0) {
      form5329Lines.push({
        line: `25 (${excessLine})`,
        label: "Additional 6% tax on excess Roth IRA contributions",
        amountCents: rothIraExcessExciseCents,
      });
    }
    if (hsaExcessExciseCents > 0) {
      form5329Lines.push({
        line: `49 (${excessLine})`,
        label: "Additional 6% tax on excess HSA contributions",
        amountCents: hsaExcessExciseCents,
      });
    }
    if (rmdExciseCents > 0) {
      form5329Lines.push({
        line: `55 (${excessLine})`,
        label: "Additional tax on excess accumulation in qualified retirement plans",
        amountCents: rmdExciseCents,
      });
    }
    form5329Lines.push({
      line: is2026Plus ? "Sch 2 L5 / L18" : "Sch 2 L8",
      label: is2026Plus
        ? "Total Form 5329 additional tax (Schedule 2, lines 5 and 18)"
        : "Total Form 5329 additional tax (Schedule 2, line 8)",
      amountCents: form5329TotalCents,
    });
  }

  return {
    labels,
    partOneExcessAptcCents: f.excessAptcRepaymentCents,
    partTwoLines,
    partTwoTotalCents,
    form5329TotalCents,
    form5329Lines,
    hsaDistTaxCents,
    hsaEligTaxCents,
  };
}

interface Schedule3Descriptor {
  readonly nonrefundableCreditLines: readonly ScheduleDescriptorLine[];
  readonly paymentLines: readonly ScheduleDescriptorLine[];
  readonly nonrefundableTotalCents: number;
  readonly paymentsTotalCents: number;
}

export function describeSchedule3(f: Federal1040Result): Schedule3Descriptor {
  const breaks = individualBreakAmounts(f.individualBreaks);
  const nonrefundableCreditLines: ScheduleDescriptorLine[] = [
    { line: "Sch 3 L1", label: "Foreign tax credit", amountCents: f.foreignTaxCreditCents },
    { line: "Sch 3 L5a", label: "Residential clean energy credit (Form 5695)", amountCents: breaks.form5695PartICreditCents },
    ...(f.taxYear < 2026
      ? [
          {
            line: "Sch 3 L5b",
            label: "Energy efficient home improvement credit (Form 5695)",
            amountCents: breaks.form5695PartIICreditCents,
          },
        ]
      : []),
    { line: "Sch 3 L6g", label: "Mortgage interest credit (Form 8396)", amountCents: breaks.mortgageInterestCreditCents },
  ];

  const paymentLines: ScheduleDescriptorLine[] = [
    { line: "Sch 3 L11", label: "Excess social security and tier 1 RRTA tax withheld", amountCents: f.excessSocialSecurityCreditCents },
    { line: "Sch 3 L13b", label: "IRC 1341 claim of right credit", amountCents: f.irc1341?.schedule3Line13zCreditCents ?? 0 },
  ];

  return {
    nonrefundableCreditLines,
    paymentLines,
    nonrefundableTotalCents: scheduleThreeCreditsCents(f),
    paymentsTotalCents: scheduleThreePaymentsCents(f),
  };
}
