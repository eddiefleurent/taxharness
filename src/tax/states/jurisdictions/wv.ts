import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  exemptionCount,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  isQss,
  type ProgressiveBracket,
  stateLines,
} from "../brackets.js";
import { wvPropertyTaxReliefWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { jointSpouseAgiPortionsCents } from "../northeast-helpers.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StateModuleOutput } from "../types.js";

interface WvYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
}

const WV_FULL_EDGES = [10_000, 25_000, 40_000, 60_000] as const;
const WV_SEPARATE_EDGES = [5_000, 12_500, 20_000, 30_000] as const;

const wvBrackets = (ratesMillionths: readonly number[]): Record<FilingStatus, ProgressiveBracket[]> => {
  const full = bracketTable(WV_FULL_EDGES, ratesMillionths);
  const separate = bracketTable(WV_SEPARATE_EDGES, ratesMillionths);
  return { single: full, mfj: full, hoh: full, mfs: separate };
};

export const WV_PARAMS: Record<TaxYear, WvYearParams> = {
  2022: { brackets: wvBrackets([30_000, 40_000, 45_000, 60_000, 65_000]) },
  2023: { brackets: wvBrackets([23_600, 31_500, 35_400, 47_200, 51_200]) },
  2024: { brackets: wvBrackets([23_600, 31_500, 35_400, 47_200, 51_200]) },
  2025: { brackets: wvBrackets([22_200, 29_600, 33_300, 44_400, 48_200]) },
  2026: { brackets: wvBrackets([21_100, 28_100, 31_600, 42_200, 45_800]) },
};

export const WV_PERSONAL_EXEMPTION_CENTS = d(2_000);
export const WV_DEPENDENT_EXEMPTION_CENTS = d(500);

export const WV_FORM_NAME = "Form IT-140";

const WV_FPG_DOLLARS: Record<TaxYear, { base1: number; perExtra: number }> = {
  2022: { base1: 13_590, perExtra: 4_720 },
  2023: { base1: 14_580, perExtra: 5_140 },
  2024: { base1: 15_060, perExtra: 5_380 },
  2025: { base1: 15_650, perExtra: 5_500 },
  2026: { base1: 15_960, perExtra: 5_680 },
};

const WV_FTC_STEP_DOLLARS: Record<FilingStatus, number> = { single: 300, mfj: 300, hoh: 300, mfs: 150 };

const WV_FPG_DIVISOR: Record<FilingStatus, bigint> = { single: 1n, mfj: 1n, hoh: 1n, mfs: 2n };

export function wvLowIncomeFamilyTaxCreditPct(
  modifiedAgiCents: number,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  familySize: number,
): number {
  const { base1, perExtra } = WV_FPG_DOLLARS[taxYear];
  const cappedFamilySize = Math.min(8, Math.max(1, familySize));
  const fullFpgCents = d(base1 + perExtra * (cappedFamilySize - 1));
  const thresholdCents = Number(BigInt(fullFpgCents) / WV_FPG_DIVISOR[filingStatus]);
  if (modifiedAgiCents <= thresholdCents) return 100;
  const stepCents = BigInt(d(WV_FTC_STEP_DOLLARS[filingStatus]));
  const excessCents = BigInt(modifiedAgiCents - thresholdCents);
  const steps = Number((excessCents + stepCents - 1n) / stepCents);
  return Math.max(0, 100 - steps * 10);
}

const WV_SS_ABOVE_THRESHOLD_PCT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 0n, 2024: 35n, 2025: 65n, 2026: 100n };

function wvSsExemptionForTaxableCents(taxableSsCents: number, input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (taxableSsCents <= 0) return 0;
  const thresholdCents = isJointSpouseReturn(input) ? d(100_000) : d(50_000);
  if (federal.agiCents <= thresholdCents) return taxableSsCents;
  const pct = WV_SS_ABOVE_THRESHOLD_PCT[input.taxYear];
  return pct === 0n ? 0 : math.applyRationalRate(taxableSsCents, pct, 100n);
}

function wvSocialSecurityExemptionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  return wvSsExemptionForTaxableCents(federal.socialSecurityTaxableCents ?? 0, input, federal, math);
}

function wvSeniorModificationCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  treasuryCents: number,
  agiAfterTreasuryCents: number,
): number {
  const joint = isJointSpouseReturn(input);
  const primaryAge = input.primaryAge ?? (input.obbbDeductions?.primaryAge65OrOlder ? 65 : undefined);
  const spouseAge = input.spouseAge ?? (input.obbbDeductions?.spouseAge65OrOlder ? 65 : undefined);
  const primarySenior = primaryAge !== undefined && primaryAge >= 65;
  const spouseSenior = joint && spouseAge !== undefined && spouseAge >= 65;
  if (!primarySenior && !spouseSenior) return 0;
  const totalSsTaxableCents = federal.socialSecurityTaxableCents ?? 0;
  const primarySsTaxableCents =
    federal.primarySocialSecurityTaxableCents ??
    Math.max(0, sumSafeCents([totalSsTaxableCents, -(federal.spouseSocialSecurityTaxableCents ?? 0)]));
  const spouseSsTaxableCents =
    federal.spouseSocialSecurityTaxableCents ?? Math.max(0, sumSafeCents([totalSsTaxableCents, -primarySsTaxableCents]));
  const primarySsExemptCents = wvSsExemptionForTaxableCents(primarySsTaxableCents, input, federal, math);
  const spouseSsExemptCents = joint ? wvSsExemptionForTaxableCents(spouseSsTaxableCents, input, federal, math) : 0;
  const portions = joint ? jointSpouseAgiPortionsCents(input, federal, federal.agiCents, 0) : null;
  const primaryAgiCents = portions?.primaryCents ?? federal.agiCents;
  const spouseAgiCents = portions?.spouseCents ?? 0;
  const primaryTreasuryCents =
    joint && federal.agiCents > 0
      ? math.applyRationalRate(treasuryCents, BigInt(Math.max(0, primaryAgiCents)), BigInt(federal.agiCents))
      : treasuryCents;
  const spouseTreasuryCents = joint ? sumSafeCents([treasuryCents, -primaryTreasuryCents]) : 0;
  const primaryAmountCents = primarySenior
    ? Math.max(0, sumSafeCents([Math.min(d(8_000), Math.max(0, primaryAgiCents)), -primaryTreasuryCents, -primarySsExemptCents]))
    : 0;
  const spouseAmountCents = spouseSenior
    ? Math.max(0, sumSafeCents([Math.min(d(8_000), Math.max(0, spouseAgiCents)), -spouseTreasuryCents, -spouseSsExemptCents]))
    : 0;
  return Math.min(agiAfterTreasuryCents, sumSafeCents([primaryAmountCents, spouseAmountCents]));
}

function wvModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const { line } = math;
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ssExemptionCents = line(wvSocialSecurityExemptionCents(input, federal, math));
  const ptetAddbackCents = ptetAddbackForStateCents(input, "WV", math);
  const muni = stateMuniInterestSummary(input, "WV", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const agiAfterTreasuryCents = Math.max(
    0,
    sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents, -treasuryCents, -ssExemptionCents, -refund.cents]),
  );
  const seniorModificationCents = wvSeniorModificationCents(input, federal, math, treasuryCents, agiAfterTreasuryCents);
  const lowIncomeEarnedLimitCents = input.filingStatus === "mfs" ? d(5_000) : d(10_000);
  const earnedIncomeCents = sumSafeCents([
    federal.wagesCents,
    Math.max(0, federal.primarySeProfitCents ?? 0),
    isJointSpouseReturn(input) ? Math.max(0, federal.spouseSeProfitCents ?? 0) : 0,
  ]);
  const lowIncomeEarnedExclusionCents =
    federal.agiCents <= lowIncomeEarnedLimitCents
      ? Math.min(Math.max(0, federal.agiCents), Math.max(0, earnedIncomeCents), lowIncomeEarnedLimitCents)
      : 0;
  const wvAgiCents = Math.max(0, sumSafeCents([agiAfterTreasuryCents, -seniorModificationCents, -lowIncomeEarnedExclusionCents]));
  return {
    treasuryCents,
    refund,
    ssExemptionCents,
    ptetAddbackCents,
    muni,
    agiAfterTreasuryCents,
    seniorModificationCents,
    lowIncomeEarnedExclusionCents,
    wvAgiCents,
  };
}

function calculateWvIt140Output(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput {
  const { line } = math;
  const params = WV_PARAMS[input.taxYear];
  const {
    treasuryCents,
    refund,
    ssExemptionCents,
    ptetAddbackCents,
    muni,
    agiAfterTreasuryCents,
    seniorModificationCents,
    lowIncomeEarnedExclusionCents,
  } = wvModifiedAgiComponents(input, federal, math);
  const joint = isJointSpouseReturn(input);
  const primaryClaimable = input.primaryClaimable === true;
  const spouseClaimable = joint && input.spouseClaimable === true;
  const isDependentReturn = (!joint && primaryClaimable) || (joint && primaryClaimable && spouseClaimable);
  const claimableSingleSpouse = joint && primaryClaimable !== spouseClaimable;
  const exemptions = isDependentReturn ? 0 : exemptionCount(input) + Number(isQss(input)) - (claimableSingleSpouse ? 1 : 0);
  const personalExemptionCents = isDependentReturn ? WV_DEPENDENT_EXEMPTION_CENTS : exemptions * WV_PERSONAL_EXEMPTION_CENTS;
  const taxableIncomeCents = Math.max(
    0,
    sumSafeCents([agiAfterTreasuryCents, -seniorModificationCents, -lowIncomeEarnedExclusionCents, -personalExemptionCents]),
  );
  const taxBeforeCreditsCents = line(computeBracketTaxCents(taxableIncomeCents, params.brackets[input.filingStatus], "cents"));
  const wvResidency = input.partYearStates?.find((entry) => entry.state === "WV")?.residency ?? "full_year";
  const cdccPotentialCents =
    input.taxYear >= 2024 && wvResidency !== "nonresident"
      ? math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 50n, 100n)
      : 0;
  const cdccCents = Math.min(taxBeforeCreditsCents, cdccPotentialCents);
  const taxExemptInterestCents = sumSafeCents([
    ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
    ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
  ]);
  const wvModifiedAgiCents = sumSafeCents([federal.agiCents, taxExemptInterestCents]);
  const ftcFamilySize = isDependentReturn ? 1 : Math.max(1, exemptions - Number(isQss(input)));
  const ftcPct =
    wvResidency === "nonresident" ? 0 : wvLowIncomeFamilyTaxCreditPct(wvModifiedAgiCents, input.taxYear, input.filingStatus, ftcFamilySize);
  const ftcPotentialCents = math.applyRationalRate(taxBeforeCreditsCents, BigInt(ftcPct), 100n);
  const ftcCents = Math.min(ftcPotentialCents, Math.max(0, sumSafeCents([taxBeforeCreditsCents, -cdccCents])));
  const taxCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -cdccPotentialCents, -ftcPotentialCents]));
  const wvWarnings = [...muni.muniInterestWarnings, ...wvPropertyTaxReliefWarnings(input, federal, WV_FPG_DOLLARS[input.taxYear])];
  return buildCalculatedStateResult(input, math, {
    code: "WV",
    formName: WV_FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    appliedCreditsCents: sumSafeCents([cdccCents, ftcCents]),
    ...(wvWarnings.length > 0 ? { warnings: wvWarnings } : {}),
    lines: [
      { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
      ...(muni.outOfStateMuniInterestCents > 0
        ? [{ line: "MUNI-ADD", label: "Out-of-state municipal bond interest addition", amountCents: muni.outOfStateMuniInterestCents }]
        : []),
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "West Virginia PTET add-back", amountCents: ptetAddbackCents }] : []),
      { line: "3", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...stateLines(refund.rows),
      ...(ssExemptionCents > 0 ? [{ line: "3s", label: "West Virginia Social Security exemption", amountCents: ssExemptionCents }] : []),
      { line: "M", label: "Senior citizen modification ($8,000 per age 65+)", amountCents: seniorModificationCents },
      ...(lowIncomeEarnedExclusionCents > 0
        ? [{ line: "5", label: "West Virginia low-income earned income exclusion", amountCents: lowIncomeEarnedExclusionCents }]
        : []),
      {
        line: "6",
        label: isDependentReturn ? "West Virginia dependent exemption ($500)" : `West Virginia personal exemptions (${exemptions})`,
        amountCents: personalExemptionCents,
      },
      { line: "7", label: "West Virginia taxable income", amountCents: taxableIncomeCents },
      { line: "9", label: "West Virginia child and dependent care credit (50%)", amountCents: cdccCents },
      ...(ftcCents > 0 ? [{ line: "10", label: `West Virginia low-income family tax credit (${ftcPct}%)`, amountCents: ftcCents }] : []),
      { line: "8", label: "West Virginia income tax", amountCents: taxCents },
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
  });
}

const WV_RESIDENT_MODULE: StateModule<"WV"> = { code: "WV", calculate: calculateWvIt140Output };

export const WV_STATE_MODULE = withRatioOfTaxApportionment(
  WV_RESIDENT_MODULE,
  "Form IT-140 (Schedule A)",
  (input, federal, math) => wvModifiedAgiComponents(input, federal, math).wvAgiCents,
);
