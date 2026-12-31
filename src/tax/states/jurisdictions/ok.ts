import type { EngineWarning } from "../../core/engine-warning.js";
import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  exemptionCount,
  federalSaltCapCents,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  isMfsMandatoryItemized,
  itemizableScheduleA,
  optionalScheduleA,
  type ProgressiveBracket,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Oklahoma Form 511";

const SINGLE_SIX_BRACKETS: readonly ProgressiveBracket[] = bracketTable(
  [1_000, 2_500, 3_750, 4_900, 7_200],
  [2_500, 7_500, 17_500, 27_500, 37_500, 47_500],
);

const JOINT_2022_2023_BRACKETS: readonly ProgressiveBracket[] = bracketTable(
  [2_000, 5_000, 7_500, 9_800, 12_200],
  [2_500, 7_500, 17_500, 27_500, 37_500, 47_500],
);

const JOINT_2024_2025_BRACKETS: readonly ProgressiveBracket[] = bracketTable(
  [2_000, 5_000, 7_500, 9_800, 14_400],
  [2_500, 7_500, 17_500, 27_500, 37_500, 47_500],
);

const SINGLE_HB_2764_BRACKETS: readonly ProgressiveBracket[] = bracketTable([3_750, 4_900, 7_200], [0, 25_000, 35_000, 45_000]);

const JOINT_HB_2764_BRACKETS: readonly ProgressiveBracket[] = bracketTable([7_500, 9_800, 14_400], [0, 25_000, 35_000, 45_000]);

const BRACKETS: Record<TaxYear, { single: readonly ProgressiveBracket[]; joint: readonly ProgressiveBracket[] }> = {
  2022: { single: SINGLE_SIX_BRACKETS, joint: JOINT_2022_2023_BRACKETS },
  2023: { single: SINGLE_SIX_BRACKETS, joint: JOINT_2022_2023_BRACKETS },
  2024: { single: SINGLE_SIX_BRACKETS, joint: JOINT_2024_2025_BRACKETS },
  2025: { single: SINGLE_SIX_BRACKETS, joint: JOINT_2024_2025_BRACKETS },
  2026: { single: SINGLE_HB_2764_BRACKETS, joint: JOINT_HB_2764_BRACKETS },
};

const STANDARD_DEDUCTION_CENTS: Record<FilingStatus, number> = { single: d(6_350), mfj: d(12_700), hoh: d(9_350), mfs: d(6_350) };

const PERSONAL_EXEMPTION_CENTS = d(1_000);

const OK_2020_EITC_TIERS = [
  { maxCents: d(538), phaseInMillionths: 76_500n, phaseOutMillionths: 76_500n, singleStartCents: d(8_790), mfjStartCents: d(14_680) },
  { maxCents: d(3_584), phaseInMillionths: 340_000n, phaseOutMillionths: 159_800n, singleStartCents: d(19_330), mfjStartCents: d(25_220) },
  { maxCents: d(5_920), phaseInMillionths: 400_000n, phaseOutMillionths: 210_600n, singleStartCents: d(19_330), mfjStartCents: d(25_220) },
  { maxCents: d(6_660), phaseInMillionths: 450_000n, phaseOutMillionths: 210_600n, singleStartCents: d(19_330), mfjStartCents: d(25_220) },
] as const;

const OK_2020_EITC_INVESTMENT_LIMIT_CENTS = d(3_650);

function ok2020FederalEitcCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if ((federal.earnedIncomeCreditCents ?? 0) <= 0) return 0;
  const investmentCents = sumSafeCents([
    federal.taxableInterestCents,
    ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
    ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
    federal.ordinaryDividendsCents,
    Math.max(0, federal.combinedCapitalGainLossCents),
  ]);
  if (investmentCents > OK_2020_EITC_INVESTMENT_LIMIT_CENTS) return 0;
  const children = Math.min(3, Math.max(0, input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0));
  const tier = OK_2020_EITC_TIERS[children];
  if (!tier) return 0;
  const earnedCents = Math.max(
    0,
    federal.eicEarnedIncomeCents ??
      sumSafeCents([
        federal.wagesCents,
        Math.max(0, federal.primarySeProfitCents ?? 0),
        isJointSpouseReturn(input) ? Math.max(0, federal.spouseSeProfitCents ?? 0) : 0,
        -(federal.deductibleHalfSeTaxCents ?? 0),
      ]),
  );
  const phasedInCents = Math.min(tier.maxCents, math.applyRationalRate(earnedCents, tier.phaseInMillionths, 1_000_000n));
  const startCents = isJointSpouseReturn(input) ? tier.mfjStartCents : tier.singleStartCents;
  const phaseoutIncomeCents = Math.max(earnedCents, federal.agiCents);
  const excessCents = Math.max(0, sumSafeCents([phaseoutIncomeCents, -startCents]));
  const reductionCents = math.applyRationalRate(excessCents, tier.phaseOutMillionths, 1_000_000n);
  const phasedOutCents = Math.max(0, sumSafeCents([tier.maxCents, -reductionCents]));
  return Math.min(phasedInCents, phasedOutCents);
}

function okSalesTaxReliefCreditCents(input: TaxReturnInput, federal: StateFederalContext, exemptions: number, math: LineMath): number {
  const okResidency = input.partYearStates?.find((entry) => entry.state === "OK")?.residency ?? "full_year";
  if (okResidency !== "full_year") return 0;
  const taxExemptInterestCents = math.line(
    sumSafeCents([
      ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
      ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
    ]),
  );
  const nontaxableSsCents = Math.max(
    0,
    sumSafeCents([math.line(federal.socialSecurityGrossCents ?? 0), -math.line(federal.socialSecurityTaxableCents ?? 0)]),
  );
  const householdIncomeCents = sumSafeCents([federal.agiCents, taxExemptInterestCents, nontaxableSsCents]);
  const higherThreshold = dependentCount(input) > 0 || seniorCount(input) > 0;
  const thresholdCents = higherThreshold ? d(50_000) : d(20_000);
  return householdIncomeCents <= thresholdCents ? d(40) * exemptions : 0;
}

function okItemizedDeductionCents(input: TaxReturnInput, okAgiCents: number, federal: StateFederalContext, math: LineMath): number {
  const sch = optionalScheduleA(input, federal);
  if (!sch) return 0;
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  if (!components) return 0;
  const medicalAndCharityCents = stateItemizedDeductionCents(input, okAgiCents, {
    federal,
    math,
    mortgageCapCents: 0,
    includeInvestmentInterest: false,
    includeRealEstateTaxes: false,
    includeOtherTaxes: false,
    includeGamblingLosses: false,
    includeOtherItemized: false,
  });
  const propertyTaxesCents = Math.min(
    federalSaltCapCents(input, federal.agiCents, math),
    sumSafeCents([Math.max(0, math.line(sch.realEstateTaxesCents ?? 0)), Math.max(0, math.line(sch.personalPropertyTaxesCents ?? 0))]),
  );
  const cappedNonCharitableNonMedicalCents = Math.min(
    d(17_000),
    sumSafeCents([
      Math.max(0, components.mortgageInterestCents),
      Math.max(0, federal.investmentInterestCents ?? components.investmentInterestCents),
      propertyTaxesCents,
      Math.max(0, components.otherTaxesCents),
      Math.max(0, components.gamblingLossesCents),
      Math.max(0, components.otherItemizedCents),
      Math.max(0, components.casualtyAndTheftLossCents ?? 0),
    ]),
  );
  return sumSafeCents([medicalAndCharityCents, cappedNonCharitableNonMedicalCents]);
}

function okModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ssSubtractionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
  const jointSpouse = isJointSpouseReturn(input);
  const primaryRetirementCents = sumSafeCents([
    Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0),
    Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0),
  ]);
  const spouseRetirementCents = jointSpouse
    ? sumSafeCents([Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0), Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0)])
    : 0;
  const pensionSubtractionCents = sumSafeCents([Math.min(d(10_000), primaryRetirementCents), Math.min(d(10_000), spouseRetirementCents)]);
  const ptetExclusionCents = ptetExclusionForStateCents(input, "OK", math);
  const muni = stateMuniInterestSummary(input, "OK", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const okAgiCents = taxableAfter(
    sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents]),
    sumSafeCents([treasuryCents, refund.cents, ssSubtractionCents, pensionSubtractionCents, ptetExclusionCents]),
  );
  return { treasuryCents, refund, ssSubtractionCents, jointSpouse, pensionSubtractionCents, ptetExclusionCents, muni, okAgiCents };
}

const OK_RESIDENT_MODULE: StateModule<"OK"> = {
  code: "OK",
  calculate: (input, federal, math) => {
    const { treasuryCents, refund, ssSubtractionCents, jointSpouse, pensionSubtractionCents, ptetExclusionCents, muni, okAgiCents } =
      okModifiedAgiComponents(input, federal, math);
    const standardDeductionCents = STANDARD_DEDUCTION_CENTS[input.filingStatus];
    const canItemize =
      isMfsMandatoryItemized(input) || (Boolean(federal.usedItemizedDeduction) && Boolean(itemizableScheduleA(input, federal)));
    const okItemizedCents = canItemize ? okItemizedDeductionCents(input, okAgiCents, federal, math) : 0;
    const { deductionCents, usedItemized } = resolveStateDeduction(input, standardDeductionCents, okItemizedCents);
    const exemptions = exemptionCount(input);
    const seniorSpecialLimitCents: Record<FilingStatus, number> = { single: d(15_000), mfj: d(25_000), hoh: d(19_000), mfs: d(12_500) };
    const primarySeniorLimitCents = input.filingStatus === "mfj" && !jointSpouse ? d(15_000) : seniorSpecialLimitCents[input.filingStatus];
    const seniorSpecialCount =
      (isPrimaryAtLeastAge(input, 65) && federal.agiCents <= primarySeniorLimitCents ? 1 : 0) +
      (jointSpouse && isSpouseAtLeastAge(input, 65) && federal.agiCents <= d(25_000) ? 1 : 0);
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (jointSpouse && input.spouseBlind === true ? 1 : 0);
    const exemptionCents = PERSONAL_EXEMPTION_CENTS * (exemptions + seniorSpecialCount + blindCount);
    const taxableIncomeCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -refund.cents,
        -ssSubtractionCents,
        -pensionSubtractionCents,
        -ptetExclusionCents,
        -deductionCents,
        -exemptionCents,
      ]),
    );
    const brackets =
      input.filingStatus === "mfj" || input.filingStatus === "hoh" ? BRACKETS[input.taxYear].joint : BRACKETS[input.taxYear].single;
    const grossTaxCents = computeBracketTaxCents(taxableIncomeCents, brackets, "perBracket");
    const prorateByOkAgi = (cents: number) =>
      federal.agiCents > 0 && okAgiCents < federal.agiCents
        ? math.applyRationalRate(cents, BigInt(Math.max(0, okAgiCents)), BigInt(federal.agiCents))
        : cents;
    const fedCtcTotalCents = sumSafeCents([federal.childTaxCreditAndOdcCents ?? 0, federal.additionalChildTaxCreditCents ?? 0]);
    const rawOkChildCreditCents =
      federal.agiCents <= d(100_000)
        ? Math.max(
            math.applyRationalRate(fedCtcTotalCents, 5n, 100n),
            math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 20n, 100n),
          )
        : 0;
    const okChildCreditCents = prorateByOkAgi(rawOkChildCreditCents);
    const okEitcCents = prorateByOkAgi(math.applyRationalRate(ok2020FederalEitcCents(input, federal, math), 5n, 100n));
    const salesTaxReliefCents = okSalesTaxReliefCreditCents(input, federal, exemptions, math);
    const warnings: EngineWarning[] = [
      ...(salesTaxReliefCents > 0
        ? [
            {
              code: "OK_FORM_538S_HOUSEHOLD_INCOME_REVIEW" as const,
              message:
                includedSsa1099s(
                  input.ssa1099s,
                  taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages,
                ).length > 0
                  ? "Oklahoma Form 538-S Sales Tax Relief Credit includes reported SSA-1099 Social Security benefits in household income; verify any other unmodeled nontaxable household income against the $20,000 / $50,000 limit before filing."
                  : "Oklahoma Form 538-S Sales Tax Relief Credit requires total gross household income (including nontaxable Social Security and other nontaxable household income). Verify total household income against the $20,000 / $50,000 limit before filing.",
            },
          ]
        : []),
      ...muni.muniInterestWarnings,
    ];
    const appliedChildCreditCents = Math.min(grossTaxCents, okChildCreditCents);
    const taxAfterNonrefundableCents = taxableAfter(grossTaxCents, okChildCreditCents);
    const totalRefundableCents = sumSafeCents([okEitcCents, salesTaxReliefCents]);
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      taxAfterNonrefundableCents,
      totalRefundableCents,
    );
    return buildCalculatedStateResult(input, math, {
      code: "OK",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      appliedCreditsCents: sumSafeCents([appliedChildCreditCents, totalRefundableCents]),
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Municipal bond interest addition (Schedule 511-B)",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        ...(ptetExclusionCents > 0
          ? [{ line: "PTET-EXCL", label: "Oklahoma PTET pass-through income exclusion", amountCents: ptetExclusionCents }]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        ...stateLines(refund.rows),
        ...(ssSubtractionCents > 0 ? [{ line: "2b", label: "Social Security benefits subtraction", amountCents: ssSubtractionCents }] : []),
        ...(pensionSubtractionCents > 0
          ? [{ line: "2c", label: "Oklahoma retirement benefits exclusion (Schedule 511-A)", amountCents: pensionSubtractionCents }]
          : []),
        { line: "3", label: usedItemized ? "Oklahoma itemized deductions" : "Oklahoma standard deduction", amountCents: deductionCents },
        { line: "4", label: "Oklahoma personal exemption", amountCents: exemptionCents },
        { line: "5", label: "Oklahoma taxable income", amountCents: taxableIncomeCents },
        { line: "14g", label: "Oklahoma tax before credits (Form 511 Line 14a)", amountCents: grossTaxCents },
        ...(okChildCreditCents > 0
          ? [{ line: "7", label: "Oklahoma child care / child tax credit", amountCents: okChildCreditCents }]
          : []),
        ...(okEitcCents > 0 ? [{ line: "13", label: "Oklahoma earned income credit (5%)", amountCents: okEitcCents }] : []),
        ...(salesTaxReliefCents > 0 ? [{ line: "13b", label: "Oklahoma sales tax relief credit", amountCents: salesTaxReliefCents }] : []),
        { line: "6", label: "Oklahoma income tax", amountCents: totalTaxCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
  },
};

export const OK_STATE_MODULE = withRatioOfTaxApportionment(
  OK_RESIDENT_MODULE,
  "Form 511-NR",
  (input, federal, math) => okModifiedAgiComponents(input, federal, math).okAgiCents,
);
