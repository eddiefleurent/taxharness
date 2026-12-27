import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  exemptionCount,
  federalTreasuryIncomeCents,
  filerCount,
  isJointSpouseReturn,
  isQss,
  type ProgressiveBracket,
  resolveStateDeduction,
  scaledBrackets,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Kansas K-40";

const THREE_BRACKETS: readonly ProgressiveBracket[] = bracketTable([15_000, 30_000], [31_000, 52_500, 57_000]);

const TWO_BRACKETS: readonly ProgressiveBracket[] = bracketTable([23_000], [52_000, 55_800]);

const BRACKETS: Record<TaxYear, readonly ProgressiveBracket[]> = {
  2022: THREE_BRACKETS,
  2023: THREE_BRACKETS,
  2024: TWO_BRACKETS,
  2025: TWO_BRACKETS,
  2026: TWO_BRACKETS,
};

const FROZEN_DEDUCTION_CENTS = { single: d(3_605), mfj: d(8_240), hoh: d(6_180), mfs: d(4_120) };

const STANDARD_DEDUCTION_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(3_500), mfj: d(8_000), hoh: d(6_000), mfs: d(4_000) },
  2023: { single: d(3_500), mfj: d(8_000), hoh: d(6_000), mfs: d(4_000) },
  2024: FROZEN_DEDUCTION_CENTS,
  2025: FROZEN_DEDUCTION_CENTS,
  2026: FROZEN_DEDUCTION_CENTS,
};

const EARLY_PERSONAL_EXEMPTION_CENTS = d(2_250);
const LATE_DEPENDENT_EXEMPTION_CENTS = d(2_320);

const SENIOR_ADDL_STD_DED_CENTS: Record<FilingStatus, number> = { single: d(850), hoh: d(850), mfj: d(700), mfs: d(700) };

const LATE_PERSONAL_EXEMPTION_CENTS: Record<FilingStatus, number> = {
  single: d(9_160),
  mfj: d(18_320),
  hoh: sumSafeCents([d(9_160), d(2_320)]),
  mfs: d(9_160),
};

function newbornExemptionCents(input: TaxReturnInput): number {
  if (input.taxYear < 2025) return 0;
  const newborns = (input.federalDependentCredits?.dependents ?? []).filter(
    ({ age, eicDetails }) => (age ?? (eicDetails?.birthYear === undefined ? undefined : input.taxYear - eicDetails.birthYear)) === 0,
  );
  return LATE_DEPENDENT_EXEMPTION_CENTS * newborns.length;
}

function personalExemptionCents(input: TaxReturnInput, ksStatus: FilingStatus): number {
  if (input.taxYear <= 2023) {
    return EARLY_PERSONAL_EXEMPTION_CENTS * (exemptionCount(input) + Number(ksStatus === "hoh"));
  }
  return sumSafeCents([
    LATE_PERSONAL_EXEMPTION_CENTS[ksStatus],
    LATE_DEPENDENT_EXEMPTION_CENTS * dependentCount(input),
    newbornExemptionCents(input),
  ]);
}

function ksFoodSalesTaxCreditCents(input: TaxReturnInput, federalAgiCents: number, isFullYear: boolean): number {
  if (!isFullYear || input.taxYear > 2024 || federalAgiCents > d(30_615)) return 0;
  const hasSenior55Plus = isPrimaryAtLeastAge(input, 55) || (filerCount(input) === 2 && isSpouseAtLeastAge(input, 55));
  const hasDisabled =
    Boolean(input.spouseIncapableOfSelfCare) || input.primaryBlind === true || (filerCount(input) === 2 && input.spouseBlind === true);
  const childrenUnder18Count =
    input.federalDependentCredits?.dependents?.filter((dep) => (dep.age !== undefined ? dep.age < 18 : dep.qualifyingChildUnder17 === true))
      .length ?? 0;
  if (!hasSenior55Plus && !hasDisabled && childrenUnder18Count === 0) return 0;
  return d(125) * (filerCount(input) + childrenUnder18Count);
}

function ksModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ssCents = input.taxYear >= 2024 || federal.agiCents <= d(75_000) ? (federal.socialSecurityTaxableCents ?? 0) : 0;
  const ptetAddbackCents = ptetAddbackForStateCents(input, "KS", math);
  const muni = stateMuniInterestSummary(input, "KS", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const ksAgiCents = taxableAfter(
    sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
    sumSafeCents([treasuryCents, ssCents, refund.cents]),
  );
  return { treasuryCents, ssCents, refund, ptetAddbackCents, muni, ksAgiCents };
}

const KS_RESIDENT_MODULE: StateModule<"KS"> = {
  code: "KS",
  calculate: (input, federal, math) => {
    const ksStatus = isQss(input) ? "hoh" : input.filingStatus;
    const { treasuryCents, ssCents, refund, ptetAddbackCents, muni, ksAgiCents } = ksModifiedAgiComponents(input, federal, math);
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
    const standardDeductionCents = sumSafeCents([
      STANDARD_DEDUCTION_CENTS[input.taxYear][ksStatus],
      SENIOR_ADDL_STD_DED_CENTS[ksStatus] * (seniorCount(input) + blindCount),
    ]);
    const itemizedDeductionCents = input.scheduleA
      ? stateItemizedDeductionCents(input, ksAgiCents, {
          federal,
          math,
          includeInvestmentInterest: false,
          includeOtherTaxes: false,
          includeGamblingLosses: false,
          includeOtherItemized: false,
        })
      : 0;
    const { deductionCents, usedItemized } = resolveStateDeduction(input, standardDeductionCents, itemizedDeductionCents);
    const exemptionCents = personalExemptionCents(input, ksStatus);
    const newbornCents = newbornExemptionCents(input);
    const taxableIncomeCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      sumSafeCents([treasuryCents, ssCents, refund.cents, deductionCents, exemptionCents]),
    );
    const brackets = ksStatus === "mfj" ? scaledBrackets(BRACKETS[input.taxYear], 2, 1) : BRACKETS[input.taxYear];
    const grossTaxCents = computeBracketTaxCents(taxableIncomeCents, brackets, "perBracket");
    const ksResidency = input.partYearStates?.find((entry) => entry.state === "KS")?.residency ?? "full_year";
    const isFullYear = ksResidency === "full_year";
    const cdccPct = input.taxYear >= 2024 ? 50n : 25n;
    const ksCdccCents = isFullYear ? math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, cdccPct, 100n) : 0;
    const appliedCdccCents = Math.min(grossTaxCents, ksCdccCents);
    const taxAfterCdccCents = Math.max(0, sumSafeCents([grossTaxCents, -ksCdccCents]));
    const foodSalesCreditCents = ksFoodSalesTaxCreditCents(input, federal.agiCents, isFullYear);
    const appliedFoodSalesCreditCents = Math.min(taxAfterCdccCents, foodSalesCreditCents);
    const taxAfterFoodSalesCents = Math.max(0, sumSafeCents([taxAfterCdccCents, -appliedFoodSalesCreditCents]));
    const ksEitcCents = isFullYear ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 17n, 100n) : 0;
    const {
      totalTaxCents: taxCents,
      refundableCreditsCents,
      ostcEligibleTaxCents,
      absorbedRefundableCreditsCents,
    } = splitRefundableCredits(taxAfterFoodSalesCents, ksEitcCents);
    return buildCalculatedStateResult(input, math, {
      code: "KS",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      appliedCreditsCents: sumSafeCents([appliedCdccCents, appliedFoodSalesCreditCents, ksEitcCents]),
      ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(ptetAddbackCents > 0
          ? [{ line: "PTET-ADD", label: "Kansas PTET federal deduction add-back", amountCents: ptetAddbackCents }]
          : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Kansas taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        { line: "2s", label: "Social Security subtraction", amountCents: ssCents },
        ...stateLines(refund.rows),
        { line: "3", label: usedItemized ? "Kansas itemized deductions" : "Kansas standard deduction", amountCents: deductionCents },
        ...(newbornCents > 0
          ? [
              {
                line: "4n",
                label: "Kansas exemption for children born in the tax year (included in the personal exemption)",
                amountCents: newbornCents,
              },
            ]
          : []),
        { line: "4", label: "Kansas personal exemption", amountCents: exemptionCents },
        { line: "5", label: "Kansas taxable income", amountCents: taxableIncomeCents },
        { line: "6", label: "Kansas income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
  },
};

export const KS_STATE_MODULE = withRatioOfTaxApportionment(
  KS_RESIDENT_MODULE,
  "Kansas K-40 (Schedule S Part B)",
  (input, federal, math) => ksModifiedAgiComponents(input, federal, math).ksAgiCents,
);
