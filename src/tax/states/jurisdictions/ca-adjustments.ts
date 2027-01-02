import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { formatUsd, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import { preObbbaDependentCareAdditionCents } from "../pre-obbba-dependent-care.js";
import type { StateFederalContext } from "../types.js";

const CA_CAPITAL_LOSS_LIMIT_DOLLARS: Record<FilingStatus, number> = { single: 3_000, mfj: 3_000, hoh: 3_000, mfs: 1_500 };

interface CaFederalDifferences {
  stateRefundCents: number;
  additionsCents: number;
  claimsSection911: boolean;
  lines: ReadonlyArray<readonly [string, string, number]>;
  warnings: EngineWarning[];
}

function capitalGainAdditionCents(filingStatus: FilingStatus, federal: StateFederalContext): number {
  const federalOnlyReliefCents = sumSafeCents([
    federal.qsbsExcludedGainCents ?? 0,
    federal.section1045DeferredGainCents ?? 0,
    federal.opportunityFundDeferredGainCents ?? 0,
  ]);
  if (federalOnlyReliefCents <= 0) return 0;
  const federalAllowedCents = federal.allowableCapitalGainLossCents ?? federal.combinedCapitalGainLossCents;
  const californiaNetCents = sumSafeCents([federal.combinedCapitalGainLossCents, federalOnlyReliefCents]);
  const californiaAllowedCents = Math.max(californiaNetCents, -d(CA_CAPITAL_LOSS_LIMIT_DOLLARS[filingStatus]));
  return sumSafeCents([californiaAllowedCents, -federalAllowedCents]);
}

function federalDifferenceWarnings(federal: StateFederalContext): EngineWarning[] {
  const review = (message: string): EngineWarning => ({ code: "CA_FEDERAL_DIFFERENCE_REVIEW", message });
  const netOperatingLossCents = federal.netOperatingLossDeductionCents ?? 0;
  const fundInclusionCents = federal.opportunityFundInclusionGainCents ?? 0;
  return [
    ...(netOperatingLossCents > 0
      ? [
          review(
            `California adds back the ${formatUsd(netOperatingLossCents)} federal net operating loss deduction (Schedule CA Section B line 8a). Figure any California carryover on form FTB 3805V and enter it in caScheduleCaSubtractionsCents.`,
          ),
        ]
      : []),
    ...(fundInclusionCents > 0
      ? [
          review(
            `Federal income includes ${formatUsd(fundInclusionCents)} of gain earlier deferred into a qualified opportunity fund. If California already taxed that gain in the year of sale, enter it in caScheduleCaSubtractionsCents (FTB Pub. 1001).`,
          ),
        ]
      : []),
  ];
}

export function caFederalDifferences(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): CaFederalDifferences {
  const stateRefundCents = federal.taxableStateTaxRefundCents ?? 0;
  const dependentCareCents = preObbbaDependentCareAdditionCents(input, federal, math);
  const capitalGainCents = capitalGainAdditionCents(input.filingStatus, federal);
  const netOperatingLossCents = federal.netOperatingLossDeductionCents ?? 0;
  const section911Cents = sumSafeCents([federal.section911ExclusionCents ?? 0, federal.foreignHousingDeductionCents ?? 0]);
  const rows: ReadonlyArray<readonly [string, string, number]> = [
    ["Sch CA 1e", "Dependent care benefits above California exclusion limit", dependentCareCents],
    ["Sch CA B1", "State income tax refund not taxed by California", stateRefundCents],
    ["Sch CA 7a", "Gain excluded or deferred only under federal law", capitalGainCents],
    ["Sch CA 8a", "Federal net operating loss deduction add-back", netOperatingLossCents],
    ["Sch CA 8d", "Foreign earned income exclusion and housing deduction add-back", section911Cents],
  ];
  return {
    stateRefundCents,
    additionsCents: sumSafeCents([dependentCareCents, capitalGainCents, netOperatingLossCents, section911Cents]),
    claimsSection911: section911Cents > 0,
    lines: rows.filter(([, , amountCents]) => amountCents > 0),
    warnings: federalDifferenceWarnings(federal),
  };
}
