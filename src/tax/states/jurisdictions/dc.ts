import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, type Rational, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { clampUnit, ONE } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  federalSaltCapCents,
  filerCount,
  isMfsMandatoryItemized,
  itemizableScheduleA,
  resolveStateScheduleAComponents,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  taxableAfter,
} from "../brackets.js";
import { jointSpouseAgiPortionsCents, stateAgiCents, steppedCents, treasuryInterestCents } from "../northeast-helpers.js";
import { GENERIC_PAYMENT_LINES, proratedDeductionApportionment } from "../part-year-methods.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import type { StateFederalContext, StateModule, StatutoryStateApportionment } from "../types.js";

const DC_RATES = [40_000, 60_000, 65_000, 85_000, 92_500, 97_500, 107_500];
const DC_TOPS = [10_000, 40_000, 60_000, 250_000, 500_000, 1_000_000];

const DC_STANDARD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 1_295_000, mfs: 1_295_000, hoh: 1_940_000, mfj: 2_590_000 },
  2023: { single: 1_385_000, mfs: 1_385_000, hoh: 2_080_000, mfj: 2_770_000 },
  2024: { single: 1_460_000, mfs: 1_460_000, hoh: 2_190_000, mfj: 2_920_000 },
  2025: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
  2026: { single: 1_500_000, mfs: 1_500_000, hoh: 2_250_000, mfj: 3_000_000 },
};

const DC_SENIOR_TIER: Record<FilingStatus, "unmarried" | "married"> = {
  single: "unmarried",
  hoh: "unmarried",
  mfj: "married",
  mfs: "married",
};

const DC_SENIOR_ADDITIONAL: Record<TaxYear, Record<"unmarried" | "married", number>> = {
  2022: { married: d(1_400), unmarried: d(1_750) },
  2023: { married: d(1_500), unmarried: d(1_850) },
  2024: { married: d(1_550), unmarried: d(1_950) },
  2025: { married: d(1_600), unmarried: d(2_000) },
  2026: { married: d(1_650), unmarried: d(2_050) },
};

const DC_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(200_000), hoh: d(200_000), mfj: d(200_000), mfs: d(100_000) };

const DC_EITC_WITH_CHILD_RATE: Record<TaxYear, bigint> = { 2022: 70n, 2023: 70n, 2024: 70n, 2025: 100n, 2026: 85n };

const DC_CTC_THRESHOLD_CENTS: Record<FilingStatus, number> = { single: d(55_000), hoh: d(55_000), mfj: d(70_000), mfs: d(35_000) };

function dcChildTaxCreditCents(input: TaxReturnInput, federalAgiCents: number): number {
  if (input.taxYear < 2026) return 0;
  const residency = input.partYearStates?.find((entry) => entry.state === "DC")?.residency ?? "full_year";
  if (residency !== "full_year") return 0;
  const qualifyingChildren = (input.federalDependentCredits?.dependents ?? []).filter((dep) =>
    dep.age !== undefined ? dep.age < 18 : dep.qualifyingChildUnder17 === true,
  ).length;
  if (qualifyingChildren <= 0) return 0;
  const baseCents = d(1_000) * qualifyingChildren;
  const thresholdStatus: FilingStatus =
    input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? "single" : input.filingStatus;
  const reductionCents = steppedCents(federalAgiCents, DC_CTC_THRESHOLD_CENTS[thresholdStatus], d(1_000), d(50), baseCents);
  return Math.max(0, sumSafeCents([baseCents, -reductionCents]));
}

export const DC_FORM_NAME = "Form D-40";

function dcItemizedDeductionCents(input: TaxReturnInput, agiCents: number, federal: StateFederalContext, math: LineMath): number {
  const totalItemized = stateItemizedDeductionCents(input, agiCents, {
    federal,
    math,
    realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
  });
  const startCents = DC_ITEMIZED_PHASE_START[input.filingStatus];
  if (agiCents <= startCents) return totalItemized;
  const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  const medicalFloorCents = mulRateHalfUp(Math.max(0, agiCents), 750, 10_000);
  const exemptMedicalCents = components ? Math.max(0, sumSafeCents([components.grossMedicalCents, -medicalFloorCents])) : 0;
  const exemptInvestmentInterestCents = components ? Math.max(0, federal.investmentInterestCents ?? components.investmentInterestCents) : 0;
  const reducibleCents = Math.max(0, sumSafeCents([totalItemized, -exemptMedicalCents, -exemptInvestmentInterestCents]));
  const maxReductionCents = math.applyRationalRate(reducibleCents, 80n, 100n);
  const excessReductionCents = math.applyRationalRate(sumSafeCents([agiCents, -startCents]), 5n, 100n);
  return Math.max(0, sumSafeCents([totalItemized, -Math.min(maxReductionCents, excessReductionCents)]));
}

function calculateDc(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const obbbSubtractionCents = input.taxYear >= 2026 ? Math.max(0, federal.obbbTotalDeductionCents ?? 0) : 0;
  const agiCents = Math.max(
    0,
    sumSafeCents([stateAgiCents(federal, math), -(federal.socialSecurityTaxableCents ?? 0), -obbbSubtractionCents]),
  );
  const usingItemized =
    isMfsMandatoryItemized(input) || (federal.usedItemizedDeduction === true && Boolean(itemizableScheduleA(input, federal)));
  const seniorAdditionalPerPersonCents = DC_SENIOR_ADDITIONAL[input.taxYear][DC_SENIOR_TIER[input.filingStatus]];
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  const standardCents = sumSafeCents([
    DC_STANDARD[input.taxYear][input.filingStatus],
    (seniorCount(input) + blindCount) * seniorAdditionalPerPersonCents,
  ]);
  const deductionCents = usingItemized ? dcItemizedDeductionCents(input, agiCents, federal, math) : standardCents;
  const taxableCents = Math.max(0, sumSafeCents([agiCents, -deductionCents]));
  const taxOn = (amount: number) => computeProgressiveTaxCents(amount, DC_TOPS, DC_RATES, input.roundingMode);
  const portions = jointSpouseAgiPortionsCents(input, federal, agiCents, federal.spouseSocialSecurityTaxableCents ?? 0);
  const taxBeforeCredits = (incomeCents: number, share: Rational) => {
    const scale = (cents: number) => math.applyRationalRate(cents, share.num, share.den);
    const jointCents = taxOn(taxableAfter(incomeCents, scale(deductionCents)));
    if (!portions || incomeCents <= 0 || agiCents <= 0) return jointCents;
    const pAgi = math.applyRationalRate(portions.primaryCents, BigInt(incomeCents), BigInt(agiCents));
    const sAgi = sumSafeCents([incomeCents, -pAgi]);
    const totalDeductionCents = scale(deductionCents);
    const clampDeduction = (cents: number) => Math.max(0, Math.min(totalDeductionCents, cents));
    const candidates = new Set<number>([
      0,
      totalDeductionCents,
      clampDeduction(pAgi),
      clampDeduction(sumSafeCents([totalDeductionCents, -sAgi])),
    ]);
    for (const topDollars of DC_TOPS) {
      const edgeCents = d(topDollars);
      candidates.add(clampDeduction(sumSafeCents([pAgi, -edgeCents])));
      candidates.add(clampDeduction(sumSafeCents([totalDeductionCents, -sAgi, edgeCents])));
    }
    let splitCents = Number.POSITIVE_INFINITY;
    for (const primaryDeductionCents of candidates) {
      const combinedCents = sumSafeCents([
        taxOn(taxableAfter(pAgi, primaryDeductionCents)),
        taxOn(taxableAfter(sAgi, sumSafeCents([totalDeductionCents, -primaryDeductionCents]))),
      ]);
      splitCents = Math.min(splitCents, combinedCents);
    }
    return Math.min(jointCents, splitCents);
  };
  const beforeCreditCents = taxBeforeCredits(agiCents, ONE);
  const cdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  const cdccCents = Math.min(beforeCreditCents, math.applyRationalRate(cdccBaseCents, 32n, 100n));
  const afterCdccCents = Math.max(0, sumSafeCents([beforeCreditCents, -cdccCents]));
  const dcResidency = input.partYearStates?.find((entry) => entry.state === "DC")?.residency ?? "full_year";
  const hasQualifyingChild = (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) > 0;
  const eitcRate = hasQualifyingChild ? DC_EITC_WITH_CHILD_RATE[input.taxYear] : 100n;
  const eitcCents = dcResidency === "full_year" ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcRate, 100n) : 0;
  const ctcCents = dcChildTaxCreditCents(input, federal.agiCents);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(afterCdccCents, sumSafeCents([eitcCents, ctcCents]));
  const resident = buildCalculatedStateResult(input, math, {
    code: "DC",
    formName: DC_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    warnings: provisional2026WarningsIf(input.taxYear, !usingItemized, "DC_STANDARD_DEDUCTION_2026_ESTIMATE"),
    lines: [
      { line: "1", label: "District of Columbia AGI", amountCents: agiCents },
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...(obbbSubtractionCents > 0
        ? [
            {
              line: "1a",
              label: "Federal Schedule 1-A deductions subtraction (D.C. Code §47-1803.04(e))",
              amountCents: obbbSubtractionCents,
            },
          ]
        : []),
      {
        line: "2",
        label: usingItemized ? "District of Columbia itemized deduction" : "District of Columbia standard deduction",
        amountCents: deductionCents,
      },
      { line: "3", label: "District of Columbia taxable income", amountCents: taxableCents },
      { line: "22", label: "DC child and dependent care credit (32%)", amountCents: cdccCents },
      { line: "27", label: `DC earned income tax credit (${eitcRate}%)`, amountCents: eitcCents },
      ...(ctcCents > 0 ? [{ line: "28", label: "DC child tax credit ($1,000 per qualifying child)", amountCents: ctcCents }] : []),
      { line: "4", label: "District of Columbia income tax", amountCents: taxCents },
    ],
  });
  const partYear = proratedDeductionApportionment(
    {
      code: "DC",
      formName: "Form D-40 (Part-Year)",
      totalIncomeCents: agiCents,
      deductionCents,
      deductionShare: (entry, ratio) =>
        entry.residentDays !== undefined
          ? clampUnit({ num: BigInt(entry.residentDays), den: input.taxYear % 4 === 0 ? 366n : 365n })
          : ratio,
      taxBeforeCredits: (_taxable, _prorate, incomeCents, share) => taxBeforeCredits(incomeCents, share),
      credits: { nonrefundableCents: cdccCents, refundableCents: 0 },
      lines: { income: "Line 8", deduction: "Deductions", taxable: "Taxable", tax: "Tax" },
    },
    math,
  );
  return {
    ...resident,
    apportionment: {
      ...partYear,
      calculate: (entry: StateResidency, ratio: Rational) =>
        entry.residency === "nonresident" ? dcNonresidentReturn() : partYear.calculate(entry, ratio),
    },
  };
}

function dcNonresidentReturn(): StatutoryStateApportionment {
  return {
    formName: "Form D-40B (Nonresident Refund Request)",
    taxableIncomeCents: 0,
    totalTaxCents: 0,
    paymentLines: GENERIC_PAYMENT_LINES,
    warnings: [
      {
        code: "DC_NONRESIDENT_NOT_TAXABLE",
        message: "DC does not tax nonresidents' income; request a refund of any DC withholding on Form D-40B.",
      },
    ],
    lines: [],
  };
}

export const DC_STATE_MODULE: StateModule<"DC"> = { code: "DC", calculate: calculateDc };
