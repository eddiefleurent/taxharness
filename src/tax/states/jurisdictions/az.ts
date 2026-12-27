import { d, steppedPhaseoutCents } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  computeFlatTaxCents,
  computeProgressiveTaxCents,
  dependentCount,
  exemptionCount,
  federalBasicStandardDeductionCents,
  federalObligationCents,
  isQss,
  qualifyingChildUnder17Count,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";

const AZ_FLAT = 25_000;

const AZ_2022_BRACKET_EDGE_DOLLARS: Record<FilingStatus, number> = { single: 28_653, mfs: 28_653, mfj: 57_305, hoh: 57_305 };

const AZ_DEP_CREDIT_PHASEOUT_DOLLARS: Record<FilingStatus, number> = { single: 200_000, mfs: 200_000, hoh: 200_000, mfj: 400_000 };

const AZ_EXCISE_CREDIT_AGI_LIMIT_DOLLARS: Record<FilingStatus, number> = { single: 12_500, mfs: 12_500, mfj: 25_000, hoh: 25_000 };

export function azDependentTaxCreditCents(
  agiCents: number,
  filingStatus: FilingStatus,
  under17Count: number,
  totalDependents: number,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
  taxYear: TaxYear,
): number {
  const over17Count = Math.max(0, totalDependents - under17Count);
  const under17Dollars = taxYear >= 2026 ? 125 : 100;
  const baseCents = sumSafeCents([under17Count * d(under17Dollars), over17Count * d(25)]);
  if (baseCents <= 0) return 0;
  const thresholdCents = d(AZ_DEP_CREDIT_PHASEOUT_DOLLARS[filingStatus]);
  if (agiCents <= thresholdCents) return baseCents;
  const allowedPct = steppedPhaseoutCents({
    maxCents: 100,
    floorCents: 0,
    incomeCents: agiCents,
    startCents: thresholdCents,
    stepCents: d(1_000),
    dropPerStepCents: 5,
  });
  return applyRationalRate(baseCents, BigInt(allowedPct), 100n);
}

export const AZ_STATE_MODULE: StateModule<"AZ"> = {
  code: "AZ",
  calculate: (input, federal, math) => {
    const status = isQss(input) ? "hoh" : input.filingStatus;
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ltcgSubtractionCents = math.applyRationalRate(Math.max(0, federal.netLongTermGainLossCents), 25n, 100n);
    const seniorExemptionCents = seniorCount(input) * d(2_100);
    const blindCount = Number(!!input.primaryBlind) + Number(status === "mfj" && !!input.spouseBlind);
    const blindExemptionCents = blindCount * d(1_500);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetAddbackCents = ptetAddbackForStateCents(input, "AZ", math);
    const muni = stateMuniInterestSummary(input, "AZ", math);
    const azGrossCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      sumSafeCents([treasuryCents, ssSubtractionCents]),
    );
    const basicStdDedCents = federalBasicStandardDeductionCents({ taxYear: input.taxYear, filingStatus: status });
    const azItemizedCents = stateItemizedDeductionCents(input, federal.agiCents, {
      federal,
      math,
      medicalFloorPercent: 0,
      mortgageUseBeforeMcc: true,
      includeCasualtyAndTheftLosses: true,
    });
    const components = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
    const charitableCashCents = Math.max(
      Math.max(0, components?.charitableCashCents ?? 0),
      Math.max(0, input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0),
    );
    const charitableContributionsCents = sumSafeCents([charitableCashCents, Math.max(0, components?.charitableNonCashCents ?? 0)]);
    const potentialCharitableAddOnCents =
      charitableContributionsCents <= 0
        ? 0
        : input.taxYear === 2025
          ? math.applyRationalRate(charitableContributionsCents, 34n, 100n)
          : input.taxYear >= 2026
            ? Math.min(charitableContributionsCents, d(status === "mfj" ? 2_000 : 1_000))
            : 0;
    const { deductionCents: stdDedCents, usedItemized: usingItemizedCents } = resolveStateDeduction(
      input,
      sumSafeCents([basicStdDedCents, potentialCharitableAddOnCents]),
      azItemizedCents,
    );
    const obbbSubtractionCents =
      input.taxYear >= 2025
        ? sumSafeCents([
            federal.seniorDeductionCents ?? 0,
            federal.tipDeductionCents ?? 0,
            federal.overtimeDeductionCents ?? 0,
            ...(input.taxYear === 2025 ? [federal.autoLoanInterestDeductionCents ?? 0] : []),
          ])
        : 0;
    const subtraction = math.line(
      sumSafeCents([
        treasuryCents,
        ssSubtractionCents,
        ltcgSubtractionCents,
        seniorExemptionCents,
        blindExemptionCents,
        stdDedCents,
        obbbSubtractionCents,
      ]),
    );
    const taxableIncomeCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      subtraction,
    );
    const taxOn = (taxableCents: number) =>
      input.taxYear === 2022
        ? computeProgressiveTaxCents(taxableCents, [AZ_2022_BRACKET_EDGE_DOLLARS[status]], [25_500, 29_800], input.roundingMode)
        : computeFlatTaxCents(taxableCents, AZ_FLAT, input.roundingMode);
    const grossTaxCents = taxOn(taxableIncomeCents);
    const depCreditCents = azDependentTaxCreditCents(
      federal.agiCents,
      status,
      qualifyingChildUnder17Count(input),
      dependentCount(input),
      math.applyRationalRate,
      input.taxYear,
    );
    const taxAfterDepCreditCents = taxableAfter(grossTaxCents, depCreditCents);
    const exciseTaxCreditCents =
      federal.agiCents <= d(AZ_EXCISE_CREDIT_AGI_LIMIT_DOLLARS[status]) ? Math.min(d(100), exemptionCount(input) * d(25)) : 0;
    const { totalTaxCents, refundableCreditsCents, ostcEligibleTaxCents } = splitRefundableCredits(
      taxAfterDepCreditCents,
      exciseTaxCreditCents,
    );
    const taxLabel = input.taxYear === 2022 ? "Arizona income tax" : "Arizona income tax (2.50%)";
    const resident = buildCalculatedStateResult(input, math, {
      code: "AZ",
      formName: "Form 140",
      federal,
      taxableIncomeCents,
      totalTaxCents,
      ostcEligibleTaxCents,
      absorbedRefundableCreditsCents: sumSafeCents([ostcEligibleTaxCents, -totalTaxCents]),
      refundableCreditsCents,
      ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
      lines: [
        ...stateLines([
          ["1", "Federal AGI", federal.agiCents],
          ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Arizona PTET federal deduction add-back", ptetAddbackCents] as const] : []),
          ...(muni.outOfStateMuniInterestCents > 0
            ? [["MUNI-ADD", "Arizona taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
            : []),
          [
            "2",
            usingItemizedCents
              ? "Itemized deductions, age 65+ exemption, LTCG & U.S. obligation subtraction"
              : "Standard deduction, age 65+ exemption, LTCG & U.S. obligation subtraction",
            subtraction,
          ],
          ["3", "Arizona taxable income", taxableIncomeCents],
          ...(depCreditCents > 0 ? [["49", "Arizona dependent tax credit", depCreditCents] as const] : []),
          ...(exciseTaxCreditCents > 0 ? [["56", "Increased excise tax credit", exciseTaxCreditCents] as const] : []),
          ["4", taxLabel, totalTaxCents],
        ]),
        ...communityPropertyMfsStateLines(input, "AZ", federal, math),
      ],
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => sumSafeCents([federal.agiCents, ptetAddbackCents]),
        ratioScale: 1_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const partYear = entry.residency === "part_year";
          const azSourceCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(azGrossCents);
          const azStdDedCents = partYear ? stdDedCents : prorate(stdDedCents);
          const azExemptionCents = prorate(sumSafeCents([seniorExemptionCents, blindExemptionCents]));
          const azLtcgSubtractionCents = prorate(ltcgSubtractionCents);
          const azObbbSubtractionCents = prorate(obbbSubtractionCents);
          const azTaxableCents = taxableAfter(
            azSourceCents,
            sumSafeCents([azStdDedCents, azExemptionCents, azLtcgSubtractionCents, azObbbSubtractionCents]),
          );
          const azGrossTaxCents = taxOn(azTaxableCents);
          const azDepCreditCents = prorate(depCreditCents);
          const azTaxCents = taxableAfter(azGrossTaxCents, azDepCreditCents);
          const dedLabel = partYear
            ? "Arizona standard deduction"
            : `Prorated Arizona standard deduction (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(3)})`;
          return {
            formName: partYear ? "Form 140PY" : "Form 140NR",
            taxableIncomeCents: azTaxableCents,
            totalTaxCents: azTaxCents,
            paymentLines: partYear
              ? { withholding: "63", estimated: "64a", refund: "88", owed: "89" }
              : { withholding: "62", estimated: "63a", refund: "86", owed: "87" },
            lines: stateLines([
              ["12", "Federal adjusted gross income", federal.agiCents],
              ["26", "Arizona-source gross income", azSourceCents],
              ["34", dedLabel, azStdDedCents],
              ["55", "Arizona taxable income", azTaxableCents],
              ...(azDepCreditCents > 0 ? [["59", "Arizona dependent tax credit", azDepCreditCents] as const] : []),
              ["56", taxLabel, azTaxCents],
            ]),
          };
        },
      },
    };
  },
};
