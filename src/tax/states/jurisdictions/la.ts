import type { EngineWarning } from "../../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  computeBracketTaxCents,
  dependentCount,
  federalStandardDeductionCents,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  type ProgressiveBracket,
  scaledBrackets,
  seniorCount,
  splitRefundableCredits,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Louisiana IT-540";

const BRACKETED: Record<TaxYear, readonly ProgressiveBracket[]> = {
  2022: bracketTable([12_500, 50_000], [18_500, 35_000, 42_500]),
  2023: bracketTable([12_500, 50_000], [18_500, 35_000, 42_500]),
  2024: bracketTable([12_500, 50_000], [18_500, 35_000, 42_500]),
  2025: bracketTable([], [30_000]),
  2026: bracketTable([], [30_000]),
};

const SINGLE_DEDUCTION_CENTS: Record<TaxYear, number> = {
  2022: d(4_500),
  2023: d(4_500),
  2024: d(4_500),
  2025: d(12_500),
  2026: d(12_838),
};

const DEDUCTION_MULTIPLIER: Record<FilingStatus, number> = { single: 1, mfs: 1, hoh: 2, mfj: 2 };

const RETIREMENT_EXEMPTION_CAP_CENTS: Record<TaxYear, number> = {
  2022: d(6_000),
  2023: d(6_000),
  2024: d(6_000),
  2025: d(12_000),
  2026: d(12_324),
};

function laRetirementIncomeCents(federal: StateFederalContext, owner: "primary" | "spouse"): number {
  const pensionCents = owner === "primary" ? federal.primaryTaxableNonIraPensionCents : federal.spouseTaxableNonIraPensionCents;
  const iraCents = owner === "primary" ? federal.primaryTaxableIraDistributionCents : federal.spouseTaxableIraDistributionCents;
  return Math.max(0, sumSafeCents([Math.max(0, pensionCents ?? 0), Math.max(0, iraCents ?? 0)]));
}

const LA_PUBLIC_PENSION_WARNING: EngineWarning = {
  code: "LA_PUBLIC_PENSION_REVIEW",
  message:
    "Louisiana fully exempts federal, military, and qualifying Louisiana public pensions separately from the R.S. 47:44.1 age-65 retirement cap. Confirm whether any capped pension qualifies for full exemption on Schedule E.",
};

function laRetirementExemption(input: TaxReturnInput, federal: StateFederalContext): { cents: number; hitCap: boolean } {
  const capCents = RETIREMENT_EXEMPTION_CAP_CENTS[input.taxYear];
  const primaryIncome = laRetirementIncomeCents(federal, "primary");
  const spouseIncome = isJointSpouseReturn(input) ? laRetirementIncomeCents(federal, "spouse") : 0;
  const primaryCents = isPrimaryAtLeastAge(input, 65) ? Math.min(primaryIncome, capCents) : 0;
  const spouseCents = isJointSpouseReturn(input) && isSpouseAtLeastAge(input, 65) ? Math.min(spouseIncome, capCents) : 0;
  const hitCap =
    (isPrimaryAtLeastAge(input, 65) && primaryIncome > capCents) ||
    (isJointSpouseReturn(input) && isSpouseAtLeastAge(input, 65) && spouseIncome > capCents);
  return { cents: sumSafeCents([primaryCents, spouseCents]), hitCap };
}

const USES_JOINT_BRACKETS: Record<FilingStatus, boolean> = { single: false, mfs: false, hoh: false, mfj: true };

function laChildCareCredit(
  federal: StateFederalContext,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): { refundableCents: number; nonrefundableCents: number } {
  const agiCents = federal.agiCents;
  if (agiCents <= d(25_000)) {
    const tentativeCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
    return { refundableCents: applyRate(tentativeCents, 50n, 100n), nonrefundableCents: 0 };
  }
  const fedCdccCents = federal.childAndDependentCareCreditCents ?? 0;
  if (agiCents <= d(35_000)) {
    return { refundableCents: 0, nonrefundableCents: applyRate(fedCdccCents, 30n, 100n) };
  }
  if (agiCents <= d(60_000)) {
    return { refundableCents: 0, nonrefundableCents: applyRate(fedCdccCents, 10n, 100n) };
  }
  return { refundableCents: 0, nonrefundableCents: Math.min(d(25), applyRate(fedCdccCents, 10n, 100n)) };
}

export const LA_STATE_MODULE: StateModule<"LA"> = {
  code: "LA",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const standardDeductionCents = SINGLE_DEDUCTION_CENTS[input.taxYear] * DEDUCTION_MULTIPLIER[input.filingStatus];
    const extraExemptionCents = input.taxYear <= 2024 ? d(1_000) * (dependentCount(input) + seniorCount(input)) : 0;
    const retirementExemption = laRetirementExemption(input, federal);
    const retirementExemptionCents = math.line(retirementExemption.cents);
    const ptetExclusionCents = ptetExclusionForStateCents(input, "LA", math);
    const muni = stateMuniInterestSummary(input, "LA", math);
    const laAgiCents = Math.max(
      0,
      sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents, -treasuryCents, -ssSubtractionCents, -ptetExclusionCents]),
    );
    const excessItemizedCents =
      input.taxYear <= 2024 && federal.usedItemizedDeduction === true
        ? math.line(Math.max(0, sumSafeCents([federal.deductionCents, -federalStandardDeductionCents(input, federal)])))
        : 0;
    const totalDeductionAndExemptionCents = sumSafeCents([standardDeductionCents, extraExemptionCents, retirementExemptionCents]);
    const taxableIncomeCents = Math.max(0, sumSafeCents([laAgiCents, -totalDeductionAndExemptionCents, -excessItemizedCents]));
    const jointBrackets = USES_JOINT_BRACKETS[input.filingStatus];
    const brackets = input.taxYear <= 2024 && jointBrackets ? scaledBrackets(BRACKETED[input.taxYear], 2, 1) : BRACKETED[input.taxYear];
    const taxOn = (taxableCents: number, deductionOffsetCents: number) =>
      input.taxYear <= 2024
        ? Math.max(
            0,
            sumSafeCents([
              computeBracketTaxCents(sumSafeCents([taxableCents, deductionOffsetCents]), brackets, "perBracket"),
              -computeBracketTaxCents(deductionOffsetCents, brackets, "perBracket"),
            ]),
          )
        : computeBracketTaxCents(taxableCents, brackets, "perBracket");
    const taxBeforeCreditsCents = taxOn(taxableIncomeCents, totalDeductionAndExemptionCents);
    const laResidency = input.partYearStates?.find((entry) => entry.state === "LA")?.residency ?? "full_year";
    const cdcc =
      laResidency === "nonresident" ? { refundableCents: 0, nonrefundableCents: 0 } : laChildCareCredit(federal, math.applyRationalRate);
    const nonrefundableCdccCents = Math.min(taxBeforeCreditsCents, cdcc.nonrefundableCents);
    const taxAfterNonrefundableCents = sumSafeCents([taxBeforeCreditsCents, -nonrefundableCdccCents]);
    const laEitcCents = laResidency === "nonresident" ? 0 : math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 5n, 100n);
    const totalRefundableCents = sumSafeCents([laEitcCents, cdcc.refundableCents]);
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      taxAfterNonrefundableCents,
      totalRefundableCents,
    );
    const resident = buildCalculatedStateResult(input, math, {
      code: "LA",
      formName: FORM_NAME,
      federal,
      warnings: [...(retirementExemption.hitCap ? [LA_PUBLIC_PENSION_WARNING] : []), ...muni.muniInterestWarnings],
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      appliedCreditsCents: sumSafeCents([nonrefundableCdccCents, totalRefundableCents]),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Louisiana taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        ...(ptetExclusionCents > 0
          ? [{ line: "PTET-EXCL", label: "Louisiana PTET pass-through income exclusion", amountCents: ptetExclusionCents }]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        {
          line: "3",
          label:
            retirementExemptionCents > 0
              ? "Louisiana standard deduction, exemption and retirement income exemption (65+)"
              : "Louisiana standard deduction and exemption",
          amountCents: totalDeductionAndExemptionCents,
        },
        ...(excessItemizedCents > 0
          ? [{ line: "10B", label: "Excess federal itemized personal deductions", amountCents: excessItemizedCents }]
          : []),
        { line: "4", label: "Louisiana taxable income", amountCents: taxableIncomeCents },
        { line: "5", label: "Louisiana income tax", amountCents: totalTaxCents },
        ...communityPropertyMfsStateLines(input, "LA", federal, math),
      ],
      stateNamedPaymentLines: { withholding: "12", refund: "15", owed: "14" },
    });
    const baseApportionmentPlan = {
      code: "LA" as const,
      formName: "Form IT-540B",
      totalIncomeCents: laAgiCents,
      deductionCents: totalDeductionAndExemptionCents,
      taxBeforeCredits: (taxableCents: number, prorate: (cents: number) => number) =>
        taxOn(taxableCents, prorate(totalDeductionAndExemptionCents)),
      credits: { nonrefundableCents: cdcc.nonrefundableCents, refundableCents: totalRefundableCents },
      lines: { income: "1", deduction: "3", taxable: "4", tax: "5" },
    };
    return {
      ...resident,
      apportionment:
        excessItemizedCents <= 0
          ? proratedDeductionApportionment(baseApportionmentPlan, math)
          : {
              worldwideIncomeCents: () => laAgiCents,
              calculate: (entry: StateResidency, ratio: Rational) => {
                const proratedStdCents = math.applyRationalRate(totalDeductionAndExemptionCents, ratio.num, ratio.den);
                const proratedExcessCents = math.applyRationalRate(excessItemizedCents, ratio.num, ratio.den);
                const inner = proratedDeductionApportionment(
                  {
                    ...baseApportionmentPlan,
                    unproratedDeductionCents: proratedExcessCents,
                    taxBeforeCredits: (taxableCents) => taxOn(taxableCents, proratedStdCents),
                  },
                  math,
                ).calculate(entry, ratio);
                return {
                  ...inner,
                  lines: inner.lines.flatMap((row) =>
                    row.line === "3"
                      ? [
                          { ...row, amountCents: proratedStdCents },
                          { line: "10D", label: "Excess federal itemized personal deductions", amountCents: excessItemizedCents },
                          { line: "10E", label: "Prorated excess federal itemized personal deductions", amountCents: proratedExcessCents },
                        ]
                      : [row],
                  ),
                };
              },
            },
    };
  },
};
