import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  dependentCount,
  isJointSpouseReturn,
  optionalScheduleA,
  resolveStateDeduction,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
} from "../brackets.js";
import { mePropertyTaxFairnessWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { filerCount, stateAgiCents, steppedCents, treasuryInterestCents } from "../northeast-helpers.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { ratioOfTaxApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { mePrintedTax2026Cents } from "./me-tax-2026.js";

type Pair = readonly [number, number];

function tops(single: Pair, hoh: Pair, mfj: Pair): Record<FilingStatus, Pair> {
  return { single, mfs: single, hoh, mfj };
}

const ME_RATES = [58_000, 67_500, 71_500];

const ME_TOPS: Record<TaxYear, Record<FilingStatus, Pair>> = {
  2022: tops([23_000, 54_450], [34_500, 81_700], [46_000, 108_900]),
  2023: tops([24_500, 58_050], [36_750, 87_100], [49_050, 116_100]),
  2024: tops([26_050, 61_600], [39_050, 92_450], [52_100, 123_250]),
  2025: tops([26_800, 63_450], [40_200, 95_150], [53_600, 126_900]),
  2026: tops([27_400, 64_850], [41_100, 97_300], [54_850, 129_750]),
};

const ME_STANDARD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
  2025: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
  2026: { single: 1_570_000, mfs: 1_570_000, hoh: 2_355_000, mfj: 3_140_000 },
};

const ME_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 8_585_000, mfs: 8_585_000, hoh: 12_875_000, mfj: 17_170_000 },
  2023: { single: 9_150_000, mfs: 9_150_000, hoh: 13_730_000, mfj: 18_305_000 },
  2024: { single: 9_715_000, mfs: 9_715_000, hoh: 14_575_000, mfj: 19_430_000 },
  2025: { single: 10_000_000, mfs: 10_000_000, hoh: 15_000_000, mfj: 20_005_000 },
  2026: { single: 10_225_000, mfs: 10_225_000, hoh: 15_340_000, mfj: 20_455_000 },
};

const ME_PHASE_WIDTH: Record<FilingStatus, number> = { single: 7_500_000, mfs: 7_500_000, hoh: 11_250_000, mfj: 15_000_000 };

const ME_EXEMPTION: Record<TaxYear, number> = { 2022: 445_000, 2023: 470_000, 2024: 500_000, 2025: 515_000, 2026: 530_000 };

const ME_EXEMPTION_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 28_620_000, hoh: 31_480_000, mfj: 34_340_000, mfs: 17_170_000 },
  2023: { single: 30_515_000, hoh: 33_565_000, mfj: 36_610_000, mfs: 18_305_000 },
  2024: { single: 32_390_000, hoh: 35_630_000, mfj: 38_865_000, mfs: 19_432_500 },
  2025: { single: 33_345_000, hoh: 36_675_000, mfj: 40_010_000, mfs: 20_005_000 },
  2026: { single: 34_100_000, hoh: 37_505_000, mfj: 40_915_000, mfs: 20_457_500 },
};

const ME_EXEMPTION_PHASE_WIDTH: Record<FilingStatus, number> = { single: 12_500_000, hoh: 12_500_000, mfj: 12_500_000, mfs: 6_250_000 };

const ME_SURCHARGE_TOP: Record<FilingStatus, number> = { single: 100_000_000, mfs: 75_000_000, mfj: 150_000_000, hoh: 150_000_000 };

const ME_SENIOR_ADDL_STD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 175_000, hoh: 175_000, mfj: 140_000, mfs: 140_000 },
  2023: { single: 185_000, hoh: 185_000, mfj: 150_000, mfs: 150_000 },
  2024: { single: 195_000, hoh: 195_000, mfj: 155_000, mfs: 155_000 },
  2025: { single: 200_000, hoh: 200_000, mfj: 160_000, mfs: 160_000 },
  2026: { single: 205_000, hoh: 205_000, mfj: 165_000, mfs: 165_000 },
};

const ME_DEP_CREDIT_BASE: Record<TaxYear, number> = { 2022: d(300), 2023: d(300), 2024: d(300), 2025: d(305), 2026: d(315) };

const ME_DEP_CREDIT_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2023: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2024: { single: d(200_000), hoh: d(200_000), mfs: d(200_000), mfj: d(400_000) },
  2025: { single: d(100_000), hoh: d(125_000), mfs: d(75_000), mfj: d(150_000) },
  2026: { single: d(102_350), hoh: d(127_950), mfs: d(76_750), mfj: d(153_500) },
};

const ME_ITEMIZED_CAP: Record<TaxYear, number> = { 2022: d(31_150), 2023: d(33_200), 2024: d(35_250), 2025: d(36_300), 2026: d(37_100) };

const ME_PENSION_CAP_CENTS: Record<TaxYear, number> = {
  2022: d(25_000),
  2023: d(30_000),
  2024: d(45_864),
  2025: d(48_216),
  2026: d(49_824),
};

const ME_PENSION_PHASEOUT_THRESHOLD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(125_000), mfs: d(125_000), hoh: d(187_500), mfj: d(250_000) },
  2023: { single: d(125_000), mfs: d(125_000), hoh: d(187_500), mfj: d(250_000) },
  2024: { single: d(125_000), mfs: d(125_000), hoh: d(187_500), mfj: d(250_000) },
  2025: { single: d(125_000), mfs: d(125_000), hoh: d(187_500), mfj: d(250_000) },
  2026: { single: d(127_950), mfs: d(127_950), hoh: d(191_900), mfj: d(255_900) },
};

const ME_PENSION_PHASEOUT_WIDTH_CENTS: Record<FilingStatus, number> = {
  single: d(100_000),
  mfs: d(50_000),
  hoh: d(100_000),
  mfj: d(100_000),
};

const ME_STFC_ELIGIBLE: Partial<Record<FilingStatus, boolean>> = { single: true, hoh: true, mfj: true };

const ME_STFC_BASE: Record<TaxYear, readonly [number, number, number, number]> = {
  2022: [d(125), d(175), d(210), d(240)],
  2023: [d(135), d(190), d(225), d(255)],
  2024: [d(150), d(210), d(240), d(270)],
  2025: [d(155), d(215), d(250), d(280)],
  2026: [d(170), d(225), d(260), d(290)],
};

const ME_STFC_PHASE_START: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(21_850), hoh: d(32_750), mfj: d(43_700), mfs: 0 },
  2023: { single: d(23_300), hoh: d(34_950), mfj: d(46_600), mfs: 0 },
  2024: { single: d(24_750), hoh: d(37_100), mfj: d(49_500), mfs: 0 },
  2025: { single: d(25_450), hoh: d(38_200), mfj: d(50_950), mfs: 0 },
  2026: { single: d(26_150), hoh: d(39_250), mfj: d(52_300), mfs: 0 },
};

const ME_STFC_PHASE_STEP: Record<FilingStatus, readonly [intervalCents: number, reductionCents: number]> = {
  single: [d(500), d(10)],
  hoh: [d(750), d(15)],
  mfj: [d(1_000), d(20)],
  mfs: [d(1_000), d(20)],
};

export const ME_FORM_NAME = "Form 1040ME";

function meTax2026Cents(taxableCents: number, status: FilingStatus, math: LineMath): number {
  const excess = Math.max(0, taxableCents - ME_SURCHARGE_TOP[status]);
  if (!math.wholeDollar) {
    return sumSafeCents([
      computeProgressiveTaxCents(taxableCents, ME_TOPS[2026][status], ME_RATES, "cents"),
      math.applyRationalRate(excess, 2n, 100n),
    ]);
  }
  return mePrintedTax2026Cents(taxableCents, status, ME_TOPS[2026][status], excess, math);
}

function meDependentCreditCents(input: TaxReturnInput, agiCents: number): number {
  const facts = input.federalDependentCredits;
  if (facts?.primaryTin === "none" || (filerCount(input) === 2 && facts?.spouseTin === "none")) return 0;
  const { taxYear, filingStatus } = input;
  const expanded = taxYear >= 2025;
  const perDependentCents = ME_DEP_CREDIT_BASE[taxYear];
  const baseCents = sumSafeCents(
    (facts?.dependents ?? []).map((dependent) => {
      if (dependent.tin === "none" || dependent.meetsCitizenshipRequirement === false) return 0;
      const birthYear = dependent.eicDetails?.birthYear;
      const age = dependent.age ?? (birthYear === undefined ? undefined : taxYear - birthYear);
      return expanded && age !== undefined && age >= 0 && age < 6 ? 2 * perDependentCents : perDependentCents;
    }),
  );
  const reductionCents = steppedCents(
    agiCents,
    ME_DEP_CREDIT_PHASE_START[taxYear][filingStatus],
    expanded ? d(500) : d(1_000),
    expanded ? d(20) : 750,
    baseCents,
  );
  return sumSafeCents([baseCents, -reductionCents]);
}

function mePensionDeductionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const perOwnerCents = (owner: "primary" | "spouse"): number => {
    const eligibleCents = Math.max(
      0,
      sumSafeCents([
        math.line(owner === "primary" ? (federal.primaryTaxableNonIraPensionCents ?? 0) : (federal.spouseTaxableNonIraPensionCents ?? 0)),
        math.line(
          owner === "primary" ? (federal.primaryTaxableIraDistributionCents ?? 0) : (federal.spouseTaxableIraDistributionCents ?? 0),
        ),
      ]),
    );
    if (eligibleCents <= 0) return 0;
    const ssGrossCents = Math.max(
      0,
      sumSafeCents(
        input.ssa1099s.filter((form) => (form.recipient ?? "primary") === owner).map((form) => math.line(form.box5NetBenefitsCents)),
      ),
    );
    const capAfterSsCents = Math.max(0, sumSafeCents([ME_PENSION_CAP_CENTS[input.taxYear], -ssGrossCents]));
    const baseCents = Math.min(eligibleCents, capAfterSsCents);
    if (input.taxYear < 2025) return baseCents;
    const excessCents = Math.max(
      0,
      sumSafeCents([federal.agiCents, -ME_PENSION_PHASEOUT_THRESHOLD_CENTS[input.taxYear][input.filingStatus]]),
    );
    const widthCents = ME_PENSION_PHASEOUT_WIDTH_CENTS[input.filingStatus];
    const appliedExcessCents = Math.min(widthCents, excessCents);
    return math.applyRationalRate(baseCents, BigInt(widthCents - appliedExcessCents), BigInt(widthCents));
  };
  return sumSafeCents([perOwnerCents("primary"), isJointSpouseReturn(input) ? perOwnerCents("spouse") : 0]);
}

function calculateMe(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  agiCents: number,
  ssSubtractionCents: number,
  pensionDeductionCents: number,
  depCreditRefundable: boolean,
  nonresidentCredits = false,
  muniAddbackCents = 0,
  muniWarnings: readonly EngineWarning[] = [],
) {
  const status = input.filingStatus;
  const blindCount = Number(input.primaryBlind === true) + Number(isJointSpouseReturn(input) && input.spouseBlind === true);
  const standardCents = sumSafeCents([
    ME_STANDARD[input.taxYear][status],
    ME_SENIOR_ADDL_STD[input.taxYear][status] * (seniorCount(input) + blindCount),
  ]);
  const medicalCents = optionalScheduleA(input, federal)
    ? stateItemizedDeductionCents(input, agiCents, {
        federal,
        math,
        includeRealEstateTaxes: false,
        includeOtherTaxes: false,
        mortgageCapCents: 0,
        includeInvestmentInterest: false,
        includeCharitable: false,
        includeGamblingLosses: false,
        includeOtherItemized: false,
      })
    : 0;
  const rawAllItemized = optionalScheduleA(input, federal)
    ? stateItemizedDeductionCents(input, agiCents, { federal, math, includeCasualtyAndTheftLosses: federal.usedItemizedDeduction === true })
    : 0;
  const nonMedicalCents = Math.max(0, sumSafeCents([rawAllItemized, -medicalCents]));
  const meItemizedCents = sumSafeCents([medicalCents, Math.min(nonMedicalCents, ME_ITEMIZED_CAP[input.taxYear])]);
  const { deductionCents: baseDeductionCents, usedItemized } = resolveStateDeduction(input, standardCents, meItemizedCents);
  const phaseCents = Math.min(ME_PHASE_WIDTH[status], Math.max(0, agiCents - ME_PHASE_START[input.taxYear][status]));
  const reductionCents = math.applyRationalRate(baseDeductionCents, BigInt(phaseCents), BigInt(ME_PHASE_WIDTH[status]));
  const deductionCents = sumSafeCents([baseDeductionCents, -reductionCents]);
  const baseExemptionCents = ME_EXEMPTION[input.taxYear] * filerCount(input);
  const exemptionPhaseCents = Math.min(
    ME_EXEMPTION_PHASE_WIDTH[status],
    Math.max(0, agiCents - ME_EXEMPTION_PHASE_START[input.taxYear][status]),
  );
  const exemptionReductionCents = math.applyRationalRate(
    baseExemptionCents,
    BigInt(exemptionPhaseCents),
    BigInt(ME_EXEMPTION_PHASE_WIDTH[status]),
  );
  const exemptionCents = sumSafeCents([baseExemptionCents, -exemptionReductionCents]);
  const taxableCents = Math.max(0, agiCents - deductionCents - exemptionCents);
  const taxBeforeCreditsCents =
    input.taxYear === 2026
      ? meTax2026Cents(taxableCents, status, math)
      : computeProgressiveTaxCents(taxableCents, ME_TOPS[input.taxYear][status], ME_RATES, input.roundingMode);
  const depCreditCents = meDependentCreditCents(input, agiCents);
  const eitcRate = (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) === 0 ? 50n : 25n;
  const eitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcRate, 100n);
  const cdccBaseCents = federal.childAndDependentCareCreditCents ?? 0;
  const cdccRawCents = math.applyRationalRate(cdccBaseCents, 25n, 100n);
  const cdccRefundableCents = nonresidentCredits ? 0 : Math.min(d(500), cdccRawCents);
  const cdccNonrefundableCents = Math.min(Math.max(0, taxBeforeCreditsCents), Math.max(0, cdccRawCents - cdccRefundableCents));
  const deps = dependentCount(input);
  const stfcIdx = status === "single" ? 0 : status === "mfj" ? Math.min(3, 1 + deps) : Math.min(3, deps);
  const stfcBaseCents = !nonresidentCredits && ME_STFC_ELIGIBLE[status] ? (ME_STFC_BASE[input.taxYear][stfcIdx] ?? 0) : 0;
  const stfcIncomeCents = sumSafeCents([
    federal.totalIncomeCents ?? federal.agiCents,
    Math.max(0, sumSafeCents([federal.socialSecurityGrossCents ?? 0, -(federal.socialSecurityTaxableCents ?? 0)])),
  ]);
  const [stfcIntervalCents, stfcStepCents] = ME_STFC_PHASE_STEP[status];
  const stfcReductionCents = steppedCents(
    stfcIncomeCents,
    ME_STFC_PHASE_START[input.taxYear][status],
    stfcIntervalCents,
    stfcStepCents,
    stfcBaseCents,
  );
  const stfcCents = Math.max(0, sumSafeCents([stfcBaseCents, -stfcReductionCents]));
  const depNonrefundableCents = depCreditRefundable
    ? 0
    : Math.min(depCreditCents, Math.max(0, sumSafeCents([taxBeforeCreditsCents, -cdccNonrefundableCents])));
  const depRefundableCents = depCreditRefundable ? depCreditCents : 0;
  const eitcNonrefundableCents = nonresidentCredits
    ? Math.min(eitcCents, Math.max(0, sumSafeCents([taxBeforeCreditsCents, -cdccNonrefundableCents, -depNonrefundableCents])))
    : 0;
  const eitcRefundableCents = nonresidentCredits ? 0 : eitcCents;
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(
    sumSafeCents([taxBeforeCreditsCents, -cdccNonrefundableCents, -depNonrefundableCents, -eitcNonrefundableCents]),
    sumSafeCents([cdccRefundableCents, depRefundableCents, eitcRefundableCents, stfcCents]),
  );
  return buildCalculatedStateResult(input, math, {
    code: "ME",
    formName: ME_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    deductionUsed: usedItemized ? "itemized" : "standard",
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    ...(muniWarnings.length > 0 && { warnings: [...muniWarnings] }),
    lines: [
      { line: "1", label: "Maine AGI", amountCents: agiCents },
      ...(muniAddbackCents > 0
        ? [{ line: "MUNI-ADD", label: "Maine taxable out-of-state municipal bond interest", amountCents: muniAddbackCents }]
        : []),
      ...(ssSubtractionCents > 0 ? [{ line: "1s", label: "Social Security benefits subtraction", amountCents: ssSubtractionCents }] : []),
      ...(pensionDeductionCents > 0 ? [{ line: "1p", label: "Pension income deduction", amountCents: pensionDeductionCents }] : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...stateLines(everyStateRefundSubtraction(federal, math).rows),
      { line: "2", label: usedItemized ? "Maine itemized deductions" : "Maine standard deduction", amountCents: deductionCents },
      { line: "3", label: "Maine personal exemption", amountCents: exemptionCents },
      { line: "4", label: "Maine taxable income", amountCents: taxableCents },
      { line: "25d", label: "Dependent exemption tax credit", amountCents: sumSafeCents([depNonrefundableCents, depRefundableCents]) },
      {
        line: "25a",
        label: `Maine earned income credit (${eitcRate}%)`,
        amountCents: sumSafeCents([eitcRefundableCents, eitcNonrefundableCents]),
      },
      { line: "25b", label: "Maine child care credit (25%)", amountCents: sumSafeCents([cdccRefundableCents, cdccNonrefundableCents]) },
      { line: "25c", label: "Maine sales tax fairness credit", amountCents: stfcCents },
      { line: "5", label: "Maine income tax", amountCents: taxCents },
    ],
  });
}

const ME_FOOTING_LINES = new Set(["2", "3"]);

export const ME_STATE_MODULE: StateModule<"ME"> = {
  code: "ME",
  calculate(input, federal, math) {
    const refundable = input.taxYear >= 2024;
    const ssSubtractionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
    const pensionDeductionCents = mePensionDeductionCents(input, federal, math);
    const muni = stateMuniInterestSummary(input, "ME", math);
    const refundCents = everyStateRefundSubtraction(federal, math).cents;
    const worldwideIncomeCents = Math.max(
      0,
      sumSafeCents([
        stateAgiCents(federal, math),
        muni.outOfStateMuniInterestCents,
        -ssSubtractionCents,
        -pensionDeductionCents,
        -refundCents,
      ]),
    );
    const resident = calculateMe(
      input,
      federal,
      math,
      worldwideIncomeCents,
      ssSubtractionCents,
      pensionDeductionCents,
      refundable,
      false,
      muni.outOfStateMuniInterestCents,
      [...muni.muniInterestWarnings, ...mePropertyTaxFairnessWarnings(input, federal)],
    );
    const formName = "Form 1040ME (Schedule NR)";
    const apportionment = ratioOfTaxApportionment("ME", formName, resident, worldwideIncomeCents, math);
    return {
      ...resident,
      apportionment: {
        ...apportionment,
        calculate(entry, ratio) {
          const source =
            entry.residency !== "nonresident"
              ? resident
              : calculateMe(input, federal, math, worldwideIncomeCents, ssSubtractionCents, pensionDeductionCents, false, true);
          const result =
            entry.residency !== "nonresident"
              ? apportionment.calculate(entry, ratio)
              : ratioOfTaxApportionment("ME", formName, source, worldwideIncomeCents, math).calculate(entry, ratio);
          return { ...result, lines: [...result.lines, ...source.state.lines.filter((row) => ME_FOOTING_LINES.has(row.line))] };
        },
      },
    };
  },
};
