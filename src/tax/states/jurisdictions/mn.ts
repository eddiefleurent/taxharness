import type { EngineWarning } from "../../core/engine-warning.js";
import { computeForm2441RatePercent, computePrintedTariffTaxCents, d, includedSsa1099s, taxParamsFor } from "../../core/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { clampUnit, roundStateRatio, ZERO } from "../apportionment-ratio.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  MILLIONTHS,
  qualifyingChildUnder17Count,
  resolveStateDeduction,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import {
  MN_AGE65_ADDITIONAL_DEDUCTION_CENTS,
  MN_BRACKET_EDGES,
  MN_CDCC_PHASEOUT_START_DOLLARS,
  MN_CWFC_PARAMS,
  MN_DEPENDENT_EXEMPTION_CENTS,
  MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS,
  MN_MARRIED_STATUS,
  MN_MFS_LIMIT,
  MN_RATES,
  MN_SS_ALT_CAP_CENTS,
  MN_SS_ALT_PROVISIONAL_THRESHOLD_CENTS,
  MN_SS_SIMPLIFIED_THRESHOLD_CENTS,
  MN_STANDARD_DEDUCTION_CENTS,
  minnesotaStandardDeductionReductionCents,
  mnM1maLine5Cents,
  mnMarriageCreditCents,
  mnOlderChildCounts,
  mnSpouseEarnedCents,
} from "../mn-tables.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { evaluateMnAmt } from "./mn-amt.js";
import { minnesotaItemizedDeductionCents, minnesotaNonItemizerCharitableSubtractionCents } from "./mn-itemized.js";

export { minnesotaStandardDeductionReductionCents } from "../mn-tables.js";

import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Minnesota Form M1";

const NET_INVESTMENT_INCOME_RATE_MILLIONTHS = 10_000;
const NET_INVESTMENT_INCOME_THRESHOLD_CENTS = d(1_000_000);

function mnDependentExemptionCents(
  input: TaxReturnInput,
  agiCents: number,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const deps = dependentCount(input);
  if (deps <= 0) return 0;
  const baseCents = MN_DEPENDENT_EXEMPTION_CENTS[input.taxYear] * deps;
  const mfs = MN_MFS_LIMIT[input.filingStatus];
  const startCents = MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS[input.taxYear][input.filingStatus];
  if (agiCents <= startCents) return baseCents;
  const stepCents = mfs ? d(1_250) : d(2_500);
  const steps = Math.min(50, Math.ceil((agiCents - startCents) / stepCents));
  return applyRate(baseCents, BigInt(100 - steps * 2), 100n);
}

function mnSocialSecuritySubtractionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const ssTaxableCents = federal.socialSecurityTaxableCents ?? 0;
  if (ssTaxableCents <= 0) return 0;
  const ssGrossCents =
    federal.socialSecurityGrossCents ??
    sumSafeCents(
      includedSsa1099s(
        input.ssa1099s,
        taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages,
      ).map((s) => s.box5NetBenefitsCents),
    );
  const taxExemptInterestCents = sumSafeCents([
    ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
    ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
  ]);
  const provisionalIncomeCents = sumSafeCents([federal.agiCents, -ssTaxableCents, taxExemptInterestCents, Math.floor(ssGrossCents / 2)]);
  const altCapCents = MN_SS_ALT_CAP_CENTS[input.taxYear][input.filingStatus];
  const altThresholdCents = MN_SS_ALT_PROVISIONAL_THRESHOLD_CENTS[input.taxYear][input.filingStatus];
  const altExcessCents = Math.max(0, sumSafeCents([provisionalIncomeCents, -altThresholdCents]));
  const altReductionCents = applyRate(altExcessCents, 20n, 100n);
  const altSubtractionCents = Math.min(ssTaxableCents, Math.max(0, sumSafeCents([altCapCents, -altReductionCents])));
  const simplifiedThresholds = MN_SS_SIMPLIFIED_THRESHOLD_CENTS[input.taxYear];
  if (!simplifiedThresholds) return altSubtractionCents;
  const simplifiedThresholdCents = simplifiedThresholds[input.filingStatus];
  if (federal.agiCents <= simplifiedThresholdCents) return ssTaxableCents;
  const stepCents = MN_MFS_LIMIT[input.filingStatus] ? d(2_000) : d(4_000);
  const steps = Math.min(10, Math.ceil((federal.agiCents - simplifiedThresholdCents) / stepCents));
  const simplifiedSubtractionCents = applyRate(ssTaxableCents, BigInt(100 - steps * 10), 100n);
  return Math.max(simplifiedSubtractionCents, altSubtractionCents);
}

function mnChildAndWorkingFamilyCredit(
  input: TaxReturnInput,
  agiCents: number,
  totalEarnedCents: number,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): { cwfcCents: number; hasUnaccountedNonUnder17Dependent: boolean; olderChildReview: boolean; olderCount: number } {
  if (input.taxYear < 2023 || MN_MFS_LIMIT[input.filingStatus]) {
    return { cwfcCents: 0, hasUnaccountedNonUnder17Dependent: false, olderChildReview: false, olderCount: 0 };
  }
  const params = MN_CWFC_PARAMS[input.taxYear];
  const deps = input.federalDependentCredits?.dependents ?? [];
  const ctcChildren = deps.filter((dep) => (dep.age !== undefined ? dep.age <= 17 : dep.qualifyingChildUnder17 === true)).length;
  const { olderCount, olderChildReview, hasUnaccountedOlderDependent } = mnOlderChildCounts(deps, input.taxYear, input.primaryAge);
  const hasAgeUnknownNonUnder17Dependent = deps.some(
    (dep) => dep.age === undefined && dep.eicDetails?.birthYear === undefined && dep.qualifyingChildUnder17 !== true,
  );
  const hasUnaccountedNonUnder17Dependent = hasUnaccountedOlderDependent || hasAgeUnknownNonUnder17Dependent;
  const olderCents = olderCount > 0 ? d(params.older[Math.min(olderCount, 3) - 1] ?? 0) : 0;
  const ctcCents = d(input.taxYear >= 2026 ? 1_800 : 1_750) * ctcChildren;
  const wfcBaseCents = totalEarnedCents > 0 ? applyRate(Math.min(totalEarnedCents, d(params.maxEarned)), 4n, 100n) : 0;
  const maxCreditCents = sumSafeCents([ctcCents, wfcBaseCents, olderCents]);
  if (maxCreditCents <= 0) return { cwfcCents: 0, hasUnaccountedNonUnder17Dependent, olderChildReview, olderCount };
  const thresholdCents = d(isJointSpouseReturn(input) ? params.mfjThresh : params.otherThresh);
  const phaseIncomeCents = Math.max(agiCents, totalEarnedCents);
  const excessCents = Math.max(0, sumSafeCents([phaseIncomeCents, -thresholdCents]));
  const phaseRate = ctcChildren === 0 && olderCount > 0 ? 9n : 12n;
  const reductionCents = applyRate(excessCents, phaseRate, 100n);
  return {
    cwfcCents: Math.max(0, sumSafeCents([maxCreditCents, -reductionCents])),
    hasUnaccountedNonUnder17Dependent,
    olderChildReview,
    olderCount,
  };
}

function mnCdccCreditCents(
  input: TaxReturnInput,
  agiCents: number,
  federal: StateFederalContext,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const fedCdccCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  const qualifyingPersons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  if (fedCdccCents <= 0 || MN_MFS_LIMIT[input.filingStatus] || qualifyingPersons <= 0) return 0;
  const preObbbaRate = computeForm2441RatePercent(agiCents, taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus]);
  const form2441Rate = federal.form2441CreditRatePercent ?? 0;
  const fedTentativeCents =
    input.taxYear >= 2026 && form2441Rate > 0 ? applyRate(fedCdccCents, BigInt(preObbbaRate), BigInt(form2441Rate)) : fedCdccCents;
  const maxCapCents = Math.min(2, qualifyingPersons) * d(600);
  const baseCreditCents = Math.min(fedTentativeCents, maxCapCents);
  const startCents = d(MN_CDCC_PHASEOUT_START_DOLLARS[input.taxYear]);
  const excessCents = Math.max(0, sumSafeCents([agiCents, -startCents]));
  const reductionCents = applyRate(excessCents, 5n, 100n);
  return Math.max(0, sumSafeCents([baseCreditCents, -reductionCents]));
}

function netInvestmentIncomeSummary(
  taxYear: TaxYear,
  federal: StateFederalContext,
  treasuryCents: number,
): { totalNiiCents: number; excessNiiCents: number } {
  if (taxYear < 2024) return { totalNiiCents: 0, excessNiiCents: 0 };
  const baseNiiCents =
    federal.federalNetInvestmentIncomeCents ??
    sumSafeCents([federal.taxableInterestCents, federal.ordinaryDividendsCents, Math.max(0, federal.combinedCapitalGainLossCents)]);
  const totalNiiCents = Math.max(0, sumSafeCents([baseNiiCents, -treasuryCents]));
  const excessNiiCents = Math.max(0, sumSafeCents([totalNiiCents, -NET_INVESTMENT_INCOME_THRESHOLD_CENTS]));
  return { totalNiiCents, excessNiiCents };
}

export const MN_STATE_MODULE: StateModule<"MN"> = {
  code: "MN",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ssSubtractionCents = math.line(mnSocialSecuritySubtractionCents(input, federal, math.applyRationalRate));
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MN", math);
    const muni = stateMuniInterestSummary(input, "MN", math);
    const blindCount = Number(!!input.primaryBlind) + Number(isJointSpouseReturn(input) && !!input.spouseBlind);
    const age65AdditionalCents =
      (seniorCount(input) + blindCount) *
      MN_AGE65_ADDITIONAL_DEDUCTION_CENTS[input.taxYear][MN_MARRIED_STATUS[input.filingStatus] ? "married" : "single"];
    const baseDeductionCents = sumSafeCents([MN_STANDARD_DEDUCTION_CENTS[input.taxYear][input.filingStatus], age65AdditionalCents]);
    const deductionReductionCents = math.line(
      minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, federal.agiCents, baseDeductionCents),
    );
    const standardAmtCents = sumSafeCents([baseDeductionCents, -deductionReductionCents]);
    const itemizedAmt = minnesotaItemizedDeductionCents(input, federal, math);
    const potentialCharitableSubtractionCents = minnesotaNonItemizerCharitableSubtractionCents(input, federal, math);
    const resolvedDeduction = resolveStateDeduction(
      input,
      sumSafeCents([standardAmtCents, potentialCharitableSubtractionCents]),
      itemizedAmt.deductionCents,
    );
    const standardDeductionCents = resolvedDeduction.usedItemized ? itemizedAmt.deductionCents : standardAmtCents;
    const charitableSubtractionCents = resolvedDeduction.usedItemized ? 0 : potentialCharitableSubtractionCents;
    const fedModifiedAgiCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -ssSubtractionCents,
        -charitableSubtractionCents,
      ]),
    );
    const depExemptionCents = mnDependentExemptionCents(input, federal.agiCents, math.applyRationalRate);
    const taxableIncomeCents = taxableAfter(fedModifiedAgiCents, sumSafeCents([standardDeductionCents, depExemptionCents]));
    const brackets = bracketTable(MN_BRACKET_EDGES[input.taxYear][input.filingStatus], MN_RATES);
    const incomeTaxCents = math.line(
      computePrintedTariffTaxCents({
        taxableIncomeCents,
        brackets,
        bandWidthCents: d(100),
        tableCeilingCents: d(100_000),
        aboveCeilingRounding: math.wholeDollar ? "wholeDollar" : "perBracket",
        evaluateBracketTax: computeBracketTaxCents,
      }),
    );
    const { totalNiiCents, excessNiiCents } = netInvestmentIncomeSummary(input.taxYear, federal, treasuryCents);
    const surtaxCents = math.line(mulRateHalfUp(excessNiiCents, NET_INVESTMENT_INCOME_RATE_MILLIONTHS, MILLIONTHS));
    const mnAmtItemizedCents = resolvedDeduction.usedItemized
      ? Math.max(0, sumSafeCents([itemizedAmt.deductionCents, -itemizedAmt.taxesCents]))
      : 0;
    const mnAmt = evaluateMnAmt(input, federal, fedModifiedAgiCents, mnAmtItemizedCents, incomeTaxCents, math);
    const grossTaxCents = sumSafeCents([incomeTaxCents, mnAmt.amtCents, surtaxCents]);
    const primaryEarned = mnSpouseEarnedCents(input, "primary");
    const spouseEarned = mnSpouseEarnedCents(input, "spouse");
    const primaryLine5Cents = mnM1maLine5Cents(input, federal, "primary");
    const spouseLine5Cents = mnM1maLine5Cents(input, federal, "spouse");
    const lowerSpouseLine5Cents = Math.min(primaryLine5Cents, spouseLine5Cents);
    const marriageCreditCents = mnMarriageCreditCents(input, taxableIncomeCents, incomeTaxCents, lowerSpouseLine5Cents);
    const taxAfterMarriageCents = Math.max(0, sumSafeCents([grossTaxCents, -marriageCreditCents]));
    const totalEarned = sumSafeCents([primaryEarned, spouseEarned]);
    const { cwfcCents, hasUnaccountedNonUnder17Dependent, olderChildReview, olderCount } = mnChildAndWorkingFamilyCredit(
      input,
      federal.agiCents,
      totalEarned,
      math.applyRationalRate,
    );
    const mnCdccCents = mnCdccCreditCents(input, federal.agiCents, federal, math.applyRationalRate);
    const refundableCreditsTotal = sumSafeCents([cwfcCents, mnCdccCents]);
    const taxCents = Math.max(0, sumSafeCents([taxAfterMarriageCents, -refundableCreditsTotal]));
    const refundableCreditsCents = Math.max(0, sumSafeCents([refundableCreditsTotal, -taxAfterMarriageCents]));
    const olderChildMessage =
      olderCount > 0
        ? "Minnesota Credit for Qualifying Older Children (Schedule M1CWFC line 5) requires a qualifying older child age 18+ who is permanently and totally disabled, under 19, or a full-time student under 24; unverified age 19-23 dependents were excluded from the older-child credit, while clearly eligible older children are counted. Verify Schedule M1DQC rows 9-12 and studentUnder24/disabled facts."
        : "Minnesota Credit for Qualifying Older Children (Schedule M1CWFC line 5) requires a qualifying older child age 18+ who is permanently and totally disabled, under 19, or a full-time student under 24; student/disability status for a dependent age 19-23 is unverified in this input, so no older-child amount is counted. Verify Schedule M1DQC rows 9-12 and studentUnder24/disabled facts.";
    const warnings: EngineWarning[] = [
      ...(olderChildReview
        ? [{ code: "MN_OLDER_CHILD_WFC_REVIEW" as const, message: olderChildMessage }]
        : hasUnaccountedNonUnder17Dependent
          ? [
              {
                code: "MN_OLDER_CHILD_WFC_REVIEW" as const,
                message:
                  "A dependent age 18 or older is present; verify Schedule M1DQC qualifying-older-child status (disabled, under 19, or full-time student under 24) before claiming the Minnesota Credit for Qualifying Older Children on Schedule M1CWFC.",
              },
            ]
          : []),
      ...mnAmt.warnings,
      ...muni.muniInterestWarnings,
    ];
    const additionLines = [
      ...(muni.outOfStateMuniInterestCents > 0
        ? [["M1M-1", "Out-of-state municipal bond interest (Schedule M1M Line 1)", muni.outOfStateMuniInterestCents] as const]
        : []),
      ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Minnesota PTET add-back", ptetAddbackCents] as const] : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "MN",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ostcEligibleTaxCents: taxAfterMarriageCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents: Math.min(taxAfterMarriageCents, refundableCreditsTotal),
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...additionLines,
        ["3", "US Treasury interest/dividends subtraction", treasuryCents],
        ...(ssSubtractionCents > 0 ? [["3a", "Minnesota Social Security subtraction", ssSubtractionCents] as const] : []),
        ...(charitableSubtractionCents > 0
          ? [["3b", "Minnesota charitable contribution subtraction (Schedule M1M)", charitableSubtractionCents] as const]
          : []),
        [
          "4",
          resolvedDeduction.usedItemized ? "Minnesota itemized deductions (Schedule M1SA)" : "Minnesota standard deduction",
          standardDeductionCents,
        ],
        ["6", "Minnesota taxable income", taxableIncomeCents],
        ["7", "Minnesota income tax", incomeTaxCents],
        ["M1MA", "Minnesota marriage credit", marriageCreditCents],
        ...(mnAmt.amtCents > 0 ? [["M1MT", "Minnesota alternative minimum tax (Schedule M1MT)", mnAmt.amtCents] as const] : []),
        ...(surtaxCents > 0 ? [["8", "Minnesota net investment income tax (1%)", surtaxCents] as const] : []),
      ]),
      stateNamedPaymentLines: { withholding: "18", refund: "24", owed: "23" },
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => fedModifiedAgiCents,
        ratioScale: 100_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const worldwideCents = Math.max(0, fedModifiedAgiCents);
          const mnSourceCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(worldwideCents);
          const filingMinimumCents = MN_STANDARD_DEDUCTION_CENTS[input.taxYear].single;
          const belowNrMinimum = entry.residency === "nonresident" && mnSourceCents < filingMinimumCents;
          const mnTaxableCents = belowNrMinimum ? 0 : prorate(taxableIncomeCents);
          const mnRegularTaxCents = belowNrMinimum ? 0 : prorate(incomeTaxCents);
          const mnAmtCents = belowNrMinimum ? 0 : prorate(mnAmt.amtCents);
          const totalNonNiiCents = Math.max(0, sumSafeCents([worldwideCents, -totalNiiCents]));
          const outOfStateW2WagesCents = math.line(
            sumSafeCents(
              input.w2s.filter((w) => w.state.trim() !== "" && w.state.trim().toUpperCase() !== "MN").map((w) => w.box1WagesCents),
            ),
          );
          const mnAttributableNonNiiCents = Math.max(0, sumSafeCents([totalNonNiiCents, -outOfStateW2WagesCents]));
          const mnAllocableNiiCents = belowNrMinimum
            ? 0
            : Math.min(totalNiiCents, Math.max(0, sumSafeCents([mnSourceCents, -mnAttributableNonNiiCents])));
          const mnNiiRatio =
            totalNiiCents > 0 && mnAllocableNiiCents > 0
              ? roundStateRatio(clampUnit({ num: BigInt(mnAllocableNiiCents), den: BigInt(totalNiiCents) }), 100_000n)
              : ZERO;
          const mnSurtaxCents =
            excessNiiCents > 0 && mnNiiRatio.num > 0n ? math.applyRationalRate(surtaxCents, mnNiiRatio.num, mnNiiRatio.den) : 0;
          const mnGrossTaxCents = sumSafeCents([mnRegularTaxCents, mnAmtCents, mnSurtaxCents]);
          const isPartYear = entry.residency === "part_year";
          const mnMarriageCreditCents = isPartYear ? prorate(marriageCreditCents) : 0;
          const mnTaxAfterMarriageCents = Math.max(0, sumSafeCents([mnGrossTaxCents, -mnMarriageCreditCents]));
          const mnRefundableTotalCents = isPartYear ? sumSafeCents([prorate(cwfcCents), prorate(mnCdccCents)]) : 0;
          const mnTotalTaxCents = Math.max(0, sumSafeCents([mnTaxAfterMarriageCents, -mnRefundableTotalCents]));
          const mnRefundableCreditsCents = Math.max(0, sumSafeCents([mnRefundableTotalCents, -mnTaxAfterMarriageCents]));
          const apportionmentWarnings =
            excessNiiCents > 0 && ratio.num > 0n
              ? [
                  {
                    code: "MN_NIIT_APPORTIONMENT_REVIEW" as const,
                    message:
                      "Minnesota 1% net investment income tax is apportioned using MN-allocable NII / total NII on Schedule NIIT; verify Minnesota-sourced net investment income before filing.",
                  },
                ]
              : [];
          return {
            formName: "Minnesota Form M1 (Schedule M1NR)",
            taxableIncomeCents: mnTaxableCents,
            totalTaxCents: mnTotalTaxCents,
            ostcEligibleTaxCents: mnTaxAfterMarriageCents,
            ...(mnRefundableCreditsCents > 0 ? { refundableCreditsCents: mnRefundableCreditsCents } : {}),
            paymentLines: { withholding: "18", estimated: "19", refund: "24", owed: "23" },
            lines: stateLines([
              ...additionLines,
              ["M1MA", "Minnesota marriage credit", mnMarriageCreditCents],
              ["M1NR 26", "Federal modified adjusted gross income (Column A)", worldwideCents],
              ["M1NR 27", "Minnesota-source income (Column B)", mnSourceCents],
              [
                "M1NR 32",
                `Apportioned Minnesota regular income tax (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(5)})`,
                mnRegularTaxCents,
              ],
              ...(mnAmtCents > 0 ? [["M1MT", "Apportioned Minnesota alternative minimum tax", mnAmtCents] as const] : []),
              ...(excessNiiCents > 0
                ? [["M1NI 12", "Minnesota net investment income tax (1% on MN-allocable NII)", mnSurtaxCents] as const]
                : []),
              ["M1 12", "Minnesota total income tax", mnTotalTaxCents],
            ]),
            ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
          };
        },
      },
    };
  },
};
