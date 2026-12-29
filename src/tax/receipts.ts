import { form1040LineLabels } from "./core/index.js";
import { makeLineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft } from "./core/schemas.js";
import { federalStandardDeductionFor } from "./core/standard-deduction.js";
import { individualBreakAmounts } from "./individual-breaks.js";
import { benefitReceipts, standardDeductionReceiptSteps } from "./receipts-benefits.js";
import type { Federal1040Result, TaxCalculationResult } from "./results.js";
import { type CalculationReceipt, type ReceiptAmount, type ReceiptFact, stateReceipt } from "./state-receipt.js";

export type { CalculationReceipt };

export interface CalculationReceiptBundle {
  schemaVersion: "1.0";
  taxYear: number;
  filingStatus: FilingStatus;
  roundingMode: RoundingMode;
  receipts: CalculationReceipt[];
}

const ZERO_STD_TEXT = "Standard deduction is $0 because filing MFS and spouse itemizes.";
const amount = (label: string, amountCents: number, statute?: string): ReceiptAmount =>
  statute === undefined ? { label, amountCents } : { label, amountCents, statute };
const fact = (factId: string, label: string, amountCents: number, statute?: string): ReceiptFact =>
  statute === undefined ? { factId, label, amountCents } : { factId, label, amountCents, statute };

function federalReceipt(receipt: Omit<CalculationReceipt, "form">): CalculationReceipt {
  return { ...receipt, form: "Form 1040", steps: [...receipt.steps, amount(receipt.label, receipt.amountCents, receipt.statute)] };
}

function totalFederalTaxReceipt(f: Federal1040Result): CalculationReceipt {
  const breaks = individualBreakAmounts(f.individualBreaks);
  const hsaAccounts = [f.hsa?.primary, f.hsa?.spouse];
  const hsaExciseCents = sumSafeCents(hsaAccounts.map((account) => account?.excessContributionExciseCents ?? 0));
  const hsaAdditionalTaxCents = sumSafeCents([f.hsa?.additionalTaxesCents ?? 0, -hsaExciseCents]);
  const tradIraExciseCents = f.form5329?.totalPartThreeTaxCents ?? 0;
  const rothIraExciseCents = f.form5329?.totalPartFourTaxCents ?? 0;
  const rmdExciseCents = f.form5329?.totalPartNineTaxCents ?? 0;
  const scheduleRCreditCents = f.scheduleRCreditCents ?? 0;
  const scheduleHTaxCents = f.scheduleH?.totalTaxCents ?? 0;
  const form1099QTaxCents = f.form1099Q?.totalAdditionalTaxCents ?? 0;
  const form4137TaxCents = f.form4137?.totalTaxCents ?? 0;
  const form8919TaxCents = f.form8919?.totalTaxCents ?? 0;
  const incomeTaxStatute = f.preferentialTaxCents > 0 ? "IRC § 1(j), § 1(h)" : "IRC § 1(j)";
  const incomeTaxes = [
    fact("f1040.16", "Federal income tax", f.incomeTaxCents, incomeTaxStatute),
    fact("f6251.amt", "Alternative minimum tax (Form 6251)", f.amtCents, "IRC § 55"),
    ...(f.excessAptcRepaymentCents > 0
      ? [fact("f8962.repayment", "Excess advance premium tax credit repayment (Form 8962)", f.excessAptcRepaymentCents, "IRC § 36B(f)(2)")]
      : []),
  ];
  const nonrefundableCredits = [
    fact("f1040.foreign_tax_credit", "Foreign tax credit", f.foreignTaxCreditCents, "IRC §§ 27, 901"),
    fact("f2441.credit", "Child and dependent care credit (Form 2441)", f.childAndDependentCareCreditCents, "IRC § 21"),
    ...(f.educationNonrefundableCreditCents > 0
      ? [fact("f8863.nonrefundable", "Education credits (Form 8863)", f.educationNonrefundableCreditCents, "IRC § 25A")]
      : []),
    ...(scheduleRCreditCents > 0
      ? [fact("schedule_r.credit", "Credit for the elderly or the disabled (Schedule R)", scheduleRCreditCents, "IRC § 22")]
      : []),
    ...(breaks.saversCreditCents > 0
      ? [fact("f8880.credit", "Retirement savings contributions credit (Form 8880)", breaks.saversCreditCents, "IRC § 25B")]
      : []),
    ...(breaks.form5695PartICreditCents > 0
      ? [fact("f5695.part1", "Residential clean energy credit (Form 5695, Part I)", breaks.form5695PartICreditCents, "IRC § 25D")]
      : []),
    ...(breaks.form5695PartIICreditCents > 0
      ? [
          fact(
            "f5695.part2",
            "Energy efficient home improvement credit (Form 5695, Part II)",
            breaks.form5695PartIICreditCents,
            "IRC § 25C",
          ),
        ]
      : []),
    fact(
      "schedule8812.nonrefundable",
      "Child tax credit and credit for other dependents (Schedule 8812)",
      f.childTaxCreditAndOdcCents,
      "IRC § 24",
    ),
    ...(breaks.adoptionNonrefundableCreditCents > 0
      ? [fact("f8839.nonrefundable", "Nonrefundable adoption credit (Form 8839)", breaks.adoptionNonrefundableCreditCents, "IRC § 23")]
      : []),
    ...(breaks.mortgageInterestCreditCents > 0
      ? [fact("f8396.credit", "Mortgage interest credit (Form 8396)", breaks.mortgageInterestCreditCents, "IRC § 25")]
      : []),
    fact("f8801.credit", "Prior-year minimum tax credit (Form 8801)", f.priorYearAmtCreditUsedCents, "IRC § 53"),
  ];
  const otherTaxes = [
    fact("schedule_se.tax", "Self-employment tax (Schedule SE)", f.seTaxCents, "IRC § 1401"),
    fact("f8960.tax", "Net investment income tax (Form 8960)", f.niitCents, "IRC § 1411"),
    fact("f8959.tax", "Additional Medicare tax (Form 8959)", f.additionalMedicareTaxCents, "IRC § 3101(b)(2) & § 1401(b)(2)"),
    fact("f5329.early_distribution", "Early retirement distribution tax (Form 5329)", f.earlyDistributionPenaltyCents, "IRC § 72(t)"),
    ...(tradIraExciseCents > 0
      ? [
          fact(
            "f5329.traditional_ira_excise",
            "Traditional IRA excess contribution excise tax (Form 5329, Part III)",
            tradIraExciseCents,
            "IRC § 4973",
          ),
        ]
      : []),
    ...(rothIraExciseCents > 0
      ? [fact("f5329.roth_ira_excise", "Roth IRA excess contribution excise tax (Form 5329, Part IV)", rothIraExciseCents, "IRC § 4973")]
      : []),
    ...(rmdExciseCents > 0 ? [fact("f5329.rmd_excise", "Missed RMD excise tax (Form 5329, Part IX)", rmdExciseCents, "IRC § 4974")] : []),
    fact("f5329.hsa_excise", "HSA excess contribution excise tax (Form 5329)", hsaExciseCents, "IRC § 4973"),
    fact("f8889.additional_tax", "HSA distributions and other additional tax (Form 8889)", hsaAdditionalTaxCents, "IRC § 223(f)(4)"),
    ...(scheduleHTaxCents > 0 ? [fact("schedule_h.tax", "Household employment taxes (Schedule H)", scheduleHTaxCents, "IRC § 3121")] : []),
    ...(form1099QTaxCents > 0
      ? [fact("f1099q.additional_tax", "Additional tax on education distributions (Form 1099-Q)", form1099QTaxCents, "IRC § 529(c)(6)")]
      : []),
    ...(form4137TaxCents > 0
      ? [fact("f4137.tax", "Social security and Medicare tax on unreported tips (Form 4137)", form4137TaxCents, "IRC § 3101")]
      : []),
    ...(form8919TaxCents > 0
      ? [fact("f8919.tax", "Uncollected social security and Medicare tax on wages (Form 8919)", form8919TaxCents, "IRC § 3101")]
      : []),
    fact(
      "schedule2.line13_uncollected_fica",
      "Uncollected social security and Medicare tax (Schedule 2 line 13)",
      f.uncollectedFicaTaxCents,
      "IRC § 3101",
    ),
  ];
  return federalReceipt({
    id: "f1040.24",
    line: "24",
    label: "Total federal tax",
    amountCents: f.totalTaxCents,
    citation: "Form 1040, line 24; Schedule 2, Parts I and II; Schedules 3 and 8812",
    statute: "IRC §§ 1, 55, 1401, 1411, 3101(b)(2)",
    ruleId: "federal.total_tax",
    evidenceTier: "worksheet_verified",
    inputs: [...incomeTaxes, ...nonrefundableCredits, ...otherTaxes],
    steps: [
      ...incomeTaxes.map(({ label, amountCents, statute }) => amount(label, amountCents, statute)),
      ...nonrefundableCredits.map(({ label, amountCents, statute }) => amount(`Subtract ${label}`, 0 - amountCents, statute)),
      ...otherTaxes.map(({ label, amountCents, statute }) => amount(label, amountCents, statute)),
    ],
    notes: ["Add Schedule 2 Part I tax to line 16, subtract nonrefundable credits, then add Schedule 2 Part II taxes."],
  });
}

export function buildCalculationReceipts(input: TaxReturnInputDraft, result: TaxCalculationResult): CalculationReceiptBundle {
  const { federal: f, filingStatus } = result;
  const adoptionRefundableCents = individualBreakAmounts(f.individualBreaks).adoptionRefundableCreditCents;
  const { taxYear, roundingMode, scheduleD, qbiDeductionCents: qbiCents } = f;
  const params = taxParamsFor(input.taxYear, filingStatus, input.qualifyingSurvivingSpouse === true);
  const { line } = makeLineMath(roundingMode);
  const taxableCareCents = f.form2441?.taxableEmployerBenefitsCents ?? 0;
  const form4137TipsCents = f.form4137?.unreportedTipsIncomeCents ?? 0;
  const form8919WagesCents = f.form8919?.totalWagesCents ?? 0;
  const excessDeferralsCents = f.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0;
  const clergyExcessCents = f.clergyTax?.taxableExcessHousingAllowanceCents ?? 0;
  const w2Facts = (input.w2s ?? []).flatMap((w2, index) =>
    params.includesSpouseWages || w2.owner !== "spouse"
      ? [fact(`w2.${index + 1}.box1`, `W-2 ${index + 1} Box 1 wages`, w2.box1WagesCents)]
      : [],
  );
  const { capitalGain: capitalGainLine, agi: agiLine, deduction: deductionLine } = form1040LineLabels(taxYear);
  const standard = f.deductionUsed === "standard";
  const spouseForcesItemizing = params.federal.spouseItemizingForcesItemized && input.spouseItemizes === true;
  const enteredItemizedCents = line(input.itemizedDeductionsCents ?? 0);
  const spouseZero = spouseForcesItemizing && f.deductionCents === 0 && enteredItemizedCents <= 0;
  const deductionFromSubtotal = !standard && !f.scheduleA && !spouseZero;
  const enteredAdjustments = (input.adjustmentsToIncomeCents ?? 0) > 0;
  const capitalLimitCents = sumSafeCents([scheduleD.allowableCapitalGainLossCents, -scheduleD.combinedCapitalGainLossCents]);
  const totalDeductionsCents = sumSafeCents([f.deductionCents, f.qbiDeductionCents, f.obbbDeductionsCents]);
  const unflooredTaxableCents = sumSafeCents([f.agiCents, -totalDeductionsCents]);
  const balanceLine = f.refundOrOwedCents < 0 ? "37" : f.refundOrOwedCents > 0 ? "34" : "34 / 37";
  const hasHsaDeduction = (f.hsa?.deductionCents ?? 0) > 0;
  const agiAdjustmentStatute = hasHsaDeduction ? "IRC §§ 62, 223" : "IRC § 62";
  const deductionStatute = standard ? "IRC § 63(c)" : "IRC § 63(d)";
  const deductionParts = ["IRC § 63", ...(qbiCents > 0 ? ["IRC § 199A"] : []), ...(f.obbbDeductionsCents > 0 ? ["Pub. L. 119-21"] : [])];
  const totalDeductionStatute = deductionParts.join("; ");
  const taxStatute = f.preferentialTaxCents > 0 ? "IRC § 1(j), § 1(h)" : "IRC § 1(j)";
  const paymentStatute = [
    "IRC § 31",
    ...(f.additionalChildTaxCreditCents > 0 ? ["IRC § 24(d)"] : []),
    ...(f.earnedIncomeCreditCents > 0 ? ["IRC § 32"] : []),
    ...(f.educationRefundableCreditCents > 0 ? ["IRC § 25A(i)"] : []),
    ...(f.netPremiumTaxCreditCents > 0 ? ["IRC § 36B"] : []),
    ...(adoptionRefundableCents > 0 ? ["IRC § 23"] : []),
  ].join("; ");

  const receipts = [
    federalReceipt({
      id: "f1040.1z",
      line: "1z",
      label: "Total wages",
      amountCents: f.wagesCents,
      citation: [
        "IRC §61(a)(1); Form 1040, line 1z; Form 2441",
        ...(form4137TipsCents > 0 ? ["Form 4137"] : []),
        ...(form8919WagesCents > 0 ? ["Form 8919"] : []),
      ].join("; "),
      statute: "IRC § 61(a)(1)",
      ruleId: "federal.wages",
      evidenceTier: "statutory_exact",
      inputs: [
        ...w2Facts,
        ...(form4137TipsCents > 0
          ? [fact("f4137.unreported_tips", "Unreported tips (Form 4137, line 1c)", form4137TipsCents, "IRC § 3101")]
          : []),
        fact("f2441.taxable_benefits", "Taxable dependent care benefits", taxableCareCents),
        ...(form8919WagesCents > 0 ? [fact("f8919.wages", "Wages from Form 8919 (line 1g)", form8919WagesCents, "IRC § 3101")] : []),
        ...(excessDeferralsCents > 0
          ? [fact("f1040.1h.excess_deferrals", "Excess elective deferrals add-back (IRC § 402(g))", excessDeferralsCents, "IRC § 402(g)")]
          : []),
        ...(clergyExcessCents > 0 ? [fact("clergy.excess_allowance", "Taxable excess clergy housing allowance", clergyExcessCents)] : []),
      ],
      steps: [
        amount(
          "Included W-2 Box 1 wages after line rounding",
          sumSafeCents([
            f.wagesCents,
            -taxableCareCents,
            -form4137TipsCents,
            -form8919WagesCents,
            -excessDeferralsCents,
            -clergyExcessCents,
          ]),
          "IRC § 61(a)(1)",
        ),
        ...(form4137TipsCents > 0 ? [amount("Add unreported tips (Form 4137, line 1c)", form4137TipsCents, "IRC § 3101")] : []),
        amount("Add taxable dependent care benefits", taxableCareCents, "IRC § 129"),
        ...(form8919WagesCents > 0 ? [amount("Add Form 8919 wages (line 1g)", form8919WagesCents, "IRC § 3101")] : []),
        ...(excessDeferralsCents > 0
          ? [amount("Add taxable excess elective deferrals (line 1h)", excessDeferralsCents, "IRC § 402(g)")]
          : []),
        ...(clergyExcessCents > 0 ? [amount("Add taxable excess clergy housing allowance", clergyExcessCents, "IRC § 107")] : []),
      ],
      notes: ["W-2 references use their one-based positions in the return input."],
    }),
    federalReceipt({
      id: "f1040.7",
      line: capitalGainLine,
      label: "Capital gain or loss",
      amountCents: scheduleD.allowableCapitalGainLossCents,
      citation: `IRC §§1211, 1222; Schedule D; Form 1040, line ${capitalGainLine}`,
      statute: "IRC §§ 1211, 1222",
      ruleId: "federal.capital_gain_loss",
      evidenceTier: "worksheet_verified",
      inputs: [
        fact("schedule_d.7", "Net short-term capital gain or loss", scheduleD.netShortTermGainLossCents),
        fact("schedule_d.15", "Net long-term capital gain or loss", scheduleD.netLongTermGainLossCents),
      ],
      steps: [
        amount("Combined net short- and long-term capital gain or loss", scheduleD.combinedCapitalGainLossCents, "IRC § 1222"),
        ...(capitalLimitCents !== 0 ? [amount("Capital loss limit", capitalLimitCents, "IRC § 1211(b)")] : []),
      ],
      notes: scheduleD.combinedCapitalGainLossCents < 0 ? ["Apply the filing-status capital loss limit."] : [],
    }),
    federalReceipt({
      id: "f1040.11",
      line: agiLine,
      label: "Adjusted gross income",
      amountCents: f.agiCents,
      citation: `IRC §62; Schedule 1; Form 1040, line ${agiLine}`,
      statute: agiAdjustmentStatute,
      ruleId: "federal.adjusted_gross_income",
      evidenceTier: enteredAdjustments ? "estimate" : "statutory_exact",
      inputs: [fact("f1040.9", "Total income", f.totalIncomeCents), fact("f1040.10", "Adjustments to income", f.adjustmentsCents)],
      steps: [
        amount("Start with total income", f.totalIncomeCents, "IRC § 61"),
        amount("Subtract adjustments to income", 0 - f.adjustmentsCents, agiAdjustmentStatute),
      ],
      notes: enteredAdjustments ? ["Adjustments include an entered subtotal."] : [],
    }),
    federalReceipt({
      id: "f1040.12",
      line: deductionLine,
      label: "Standard or itemized deduction",
      amountCents: f.deductionCents,
      citation: `IRC §63; ${standard ? "" : "Schedule A; "}Form 1040, line ${deductionLine}`,
      statute: deductionStatute,
      ruleId: `federal.deduction.${f.deductionUsed}`,
      evidenceTier: standard ? "statutory_exact" : deductionFromSubtotal ? "estimate" : "worksheet_verified",
      inputs: [
        fact("f1040.standard_deduction", "Standard deduction before eligibility restrictions", federalStandardDeductionFor(input, params)),
        f.scheduleA
          ? fact("schedule_a.itemized_before_section_68", "Schedule A deductions before IRC §68", f.scheduleA.itemizedBeforeSection68Cents)
          : fact("input.itemized_deductions", "Entered itemized deduction subtotal after line rounding", enteredItemizedCents),
      ],
      steps:
        f.scheduleA && !(standard && f.qualifiedDisasterLossCents)
          ? [
              amount("Subtract IRC §68 reduction from Schedule A deductions", 0 - f.scheduleA.section68ReductionCents, "IRC § 68"),
              amount("Schedule A deduction after limits", f.scheduleA.itemizedDeductionsCents, "IRC § 63(d)"),
            ]
          : standardDeductionReceiptSteps({ ...input, filingStatus }, f),
      notes: [
        standard ? "The standard deduction applies." : spouseZero ? ZERO_STD_TEXT : "Itemized deductions apply.",
        ...(f.scheduleA
          ? [
              f.scheduleA.saltElection === "sales"
                ? "Schedule A line 5a elected state and local general sales taxes over income taxes under IRC § 164(b)(5)."
                : "Schedule A line 5a used state and local income taxes under IRC § 164(b)(5).",
              ...(f.scheduleA.mortgageInterestCreditReductionCents > 0
                ? ["Schedule A mortgage interest was reduced by the Form 8396 current-year credit under IRC § 163(g)."]
                : []),
            ]
          : []),
        ...(input.electItemized && !spouseForcesItemizing ? ["The taxpayer elected to itemize deductions."] : []),
        ...(spouseForcesItemizing ? ["The spouse itemizes on a separate return, so itemized deductions are required."] : []),
        ...(deductionFromSubtotal ? ["Itemized deductions come from an entered subtotal."] : []),
      ],
    }),
    federalReceipt({
      id: "f1040.15",
      line: "15",
      label: "Taxable income",
      amountCents: f.taxableIncomeCents,
      citation: "IRC §63(a)–(b); Form 1040, line 15",
      statute: "IRC § 63(a)–(b)",
      ruleId: "federal.taxable_income",
      evidenceTier: "statutory_exact",
      inputs: [
        fact("f1040.11", "Adjusted gross income", f.agiCents),
        fact("f1040.12", "Standard or itemized deduction", f.deductionCents),
        fact("f1040.qbi_deduction", "Qualified business income deduction", f.qbiDeductionCents),
        fact("f1040.additional_deductions", "Additional deductions", f.obbbDeductionsCents),
      ],
      steps: [
        amount("Start with adjusted gross income", f.agiCents, "IRC § 62"),
        amount("Subtract total deductions", 0 - totalDeductionsCents, totalDeductionStatute),
        ...(unflooredTaxableCents < 0 ? [amount("Floor at zero", 0 - unflooredTaxableCents, "IRC § 63(a)")] : []),
      ],
      notes: ["Taxable income has a floor of zero."],
    }),
    federalReceipt({
      id: "f1040.16",
      line: "16",
      label: "Federal income tax",
      amountCents: f.incomeTaxCents,
      citation: "IRC §1(a)–(j), including §1(h); Form 1040, line 16; Qualified Dividends and Capital Gain Tax Worksheet",
      statute: taxStatute,
      ruleId: "federal.income_tax",
      evidenceTier: roundingMode === "wholeDollar" ? "worksheet_verified" : "estimate",
      inputs: [
        fact("f1040.15", "Taxable income", f.taxableIncomeCents),
        fact("f1040.3a", "Qualified dividends", f.qualifiedDividendsCents),
        fact("schedule_d.15", "Net long-term capital gain or loss", scheduleD.netLongTermGainLossCents),
        fact("schedule_d.16", "Combined capital gain or loss", scheduleD.combinedCapitalGainLossCents),
      ],
      steps: [
        amount("Ordinary-rate tax in the selected calculation", f.ordinaryTaxCents, "IRC § 1(j)"),
        amount("Preferential-rate tax in the selected calculation", f.preferentialTaxCents, "IRC § 1(h)"),
      ],
      notes: [
        "Where preferential income applies, use the lower of the ordinary-only tax and the worksheet calculation.",
        ...(roundingMode === "cents" ? ["Cents mode applies ordinary tax brackets directly to taxable amounts."] : []),
      ],
    }),
    totalFederalTaxReceipt(f),
    ...benefitReceipts({ ...input, filingStatus }, f),
    federalReceipt({
      id: "f1040.34_or_37",
      line: balanceLine,
      label: balanceLine === "37" ? "Amount owed" : f.refundOrOwedCents > 0 ? "Overpayment" : "No balance",
      amountCents: f.refundOrOwedCents,
      citation: "Form 1040, lines 34 and 37",
      statute: "IRC §§ 31, 6401, 6151",
      ruleId: "federal.payments_less_tax",
      evidenceTier: "statutory_exact",
      inputs: [
        fact("f1040.withholding", "Federal withholding", f.totalWithheldCents),
        fact("f1040.estimated_payments", "Estimated payments", f.estimatedPaymentsCents),
        fact("f1040.excess_ss_credit", "Excess Social Security withholding credit", f.excessSocialSecurityCreditCents),
        fact("schedule8812.refundable", "Additional child tax credit (Schedule 8812)", f.additionalChildTaxCreditCents),
        ...(f.earnedIncomeCreditCents > 0 ? [fact("f1040.27", "Earned income credit (EIC)", f.earnedIncomeCreditCents)] : []),
        ...(f.educationRefundableCreditCents > 0
          ? [fact("f8863.refundable", "American opportunity credit (Form 8863)", f.educationRefundableCreditCents)]
          : []),
        ...(f.netPremiumTaxCreditCents > 0
          ? [fact("f8962.net_ptc", "Net premium tax credit (Form 8962)", f.netPremiumTaxCreditCents)]
          : []),
        ...(adoptionRefundableCents > 0
          ? [fact("f8839.refundable", "Refundable adoption credit (Form 8839)", adoptionRefundableCents)]
          : []),
        fact("f1040.24", "Total federal tax", f.totalTaxCents),
      ],
      steps: [
        amount("Total payments and refundable credits", f.totalPaymentsCents, paymentStatute),
        amount("Subtract total federal tax", 0 - f.totalTaxCents, "IRC § 6151"),
      ],
      notes: ["Positive amounts are overpayments. Negative amounts are owed and appear as positive amounts on line 37."],
    }),
    ...(result.stateReturns ?? [result.state])
      .filter((state) => state.status === "calculated" || state.status === "no_income_tax")
      .map((state) => stateReceipt(state, input)),
  ];

  return { schemaVersion: "1.0", taxYear, filingStatus, roundingMode, receipts };
}
