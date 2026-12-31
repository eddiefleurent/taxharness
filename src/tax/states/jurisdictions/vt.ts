import { computeForm2441RatePercent, d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  positiveNetLongTermGainCents,
  resolveStateScheduleAComponents,
  seniorCount,
  splitRefundableCredits,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { dependentCount, exemptionCount, filerCount, stateAgiCents, steppedCents, treasuryInterestCents } from "../northeast-helpers.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { ratioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

type Triple = readonly [number, number, number];

function tops(single: Triple, hoh: Triple, mfj: Triple, mfs: Triple): Record<FilingStatus, Triple> {
  return { single, hoh, mfj, mfs };
}

const VT_RATES = [33_500, 66_000, 76_000, 87_500];
const VT_MINIMUM_RATE = 30_000n;
const VT_MINIMUM_GATE_CENTS = 15_000_000;

const VT_TOPS: Record<TaxYear, Record<FilingStatus, Triple>> = {
  2022: tops([42_150, 102_200, 213_150], [56_500, 145_950, 236_350], [70_450, 170_300, 259_500], [35_225, 85_150, 129_750]),
  2023: tops([45_400, 110_050, 229_550], [60_850, 157_150, 254_500], [75_850, 183_400, 279_450], [37_925, 91_700, 139_725]),
  2024: tops([47_900, 116_000, 242_000], [64_200, 165_700, 268_300], [79_950, 193_300, 294_600], [39_975, 96_650, 147_300]),
  2025: tops([49_400, 119_700, 249_700], [66_200, 171_000, 276_850], [82_500, 199_450, 304_000], [41_250, 99_725, 152_000]),
  2026: tops([50_750, 122_850, 256_300], [68_000, 175_500, 284_150], [84_700, 204_750, 312_050], [42_350, 102_375, 156_025]),
};

const VT_STANDARD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 650_000, mfs: 650_000, hoh: 980_000, mfj: 1_305_000 },
  2023: { single: 700_000, mfs: 700_000, hoh: 1_055_000, mfj: 1_405_000 },
  2024: { single: 740_000, mfs: 740_000, hoh: 1_110_000, mfj: 1_485_000 },
  2025: { single: 765_000, mfs: 765_000, hoh: 1_145_000, mfj: 1_530_000 },
  2026: { single: 785_000, mfs: 785_000, hoh: 1_180_000, mfj: 1_570_000 },
};

const VT_SENIOR_ADDL: Record<TaxYear, number> = { 2022: 105_000, 2023: 115_000, 2024: 120_000, 2025: 125_000, 2026: 130_000 };

const VT_EXEMPTION: Record<TaxYear, number> = { 2022: 450_000, 2023: 485_000, 2024: 510_000, 2025: 530_000, 2026: 540_000 };

export const VT_FORM_NAME = "Form IN-111";

function calculateVt(input: TaxReturnInput, federal: StateFederalContext, math: LineMath, includeResidentRefundableCredits = true) {
  const threshold: Record<FilingStatus, number> = { single: 50_000, hoh: 50_000, mfs: 50_000, mfj: 65_000 };
  const upperCents = d(threshold[input.filingStatus] + (input.taxYear >= 2025 ? 15_000 : 10_000));
  const remainingCents = Math.min(d(10_000), Math.max(0, sumSafeCents([upperCents, -federal.agiCents])));
  const ssCents = math.applyRationalRate(federal.socialSecurityTaxableCents ?? 0, BigInt(remainingCents), BigInt(d(10_000)));
  const muni = stateMuniInterestSummary(input, "VT", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const ptetAddbackCents = ptetAddbackForStateCents(input, "VT", math);
  const agiCents = Math.max(
    0,
    sumSafeCents([stateAgiCents(federal, math), ptetAddbackCents, muni.outOfStateMuniInterestCents, -ssCents, -refund.cents]),
  );
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  const deductionCents = sumSafeCents([
    VT_STANDARD[input.taxYear][input.filingStatus],
    VT_SENIOR_ADDL[input.taxYear] * (seniorCount(input) + blindCount),
  ]);
  const exemptionCents = VT_EXEMPTION[input.taxYear] * exemptionCount(input);
  const netLtcgCents = positiveNetLongTermGainCents(federal);
  const ltcgExclusionCapCents = math.applyRationalRate(Math.max(0, federal.taxableIncomeCents), 40n, 100n);
  const ltcgExclusionCents = Math.min(netLtcgCents, d(5_000), ltcgExclusionCapCents);
  const taxableCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -exemptionCents, -ltcgExclusionCents]));
  let taxBeforeCreditsCents = computeProgressiveTaxCents(
    taxableCents,
    VT_TOPS[input.taxYear][input.filingStatus],
    VT_RATES,
    input.roundingMode,
  );
  if (federal.agiCents > VT_MINIMUM_GATE_CENTS) {
    taxBeforeCreditsCents = Math.max(taxBeforeCreditsCents, math.applyRationalRate(agiCents, VT_MINIMUM_RATE, 1_000_000n));
  }
  const scheduleAComponents = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
  const scheduleACharityCents = scheduleAComponents
    ? Math.max(0, federal.charitableDeductionCents ?? scheduleAComponents.charitableDeductibleCents)
    : 0;
  const nonItemizerCharityCents = input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0;
  const eligibleCharityCents = Math.min(d(20_000), input.scheduleA ? scheduleACharityCents : nonItemizerCharityCents);
  const charityCreditCents = Math.min(taxBeforeCreditsCents, math.applyRationalRate(eligibleCharityCents, 5n, 100n));
  const taxAfterNonrefCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -charityCreditCents]));
  const eitcQualifyingChildren = input.earnedIncomeCredit?.qualifyingChildrenCount ?? dependentCount(input);
  const eitcCents = !includeResidentRefundableCredits
    ? 0
    : input.taxYear >= 2025 && eitcQualifyingChildren === 0
      ? (federal.earnedIncomeCreditCents ?? 0)
      : math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 38n, 100n);
  const cdccCappedCents = federal.childAndDependentCareCreditCents ?? 0;
  const cdccTentativeCents = federal.childAndDependentCareTentativeCreditCents ?? cdccCappedCents;
  const cdccBaseCents = !includeResidentRefundableCredits
    ? 0
    : input.taxYear >= 2026 && cdccTentativeCents > 0
      ? (() => {
          const preObbbaRate = computeForm2441RatePercent(
            federal.agiCents,
            taxParamsFor(2025, input.filingStatus).federal.form2441[input.filingStatus],
          );
          const currentRate = federal.form2441CreditRatePercent ?? 0;
          if (currentRate <= preObbbaRate) return cdccCappedCents;
          const preObbbaTentativeCents = math.applyRationalRate(cdccTentativeCents, BigInt(preObbbaRate), BigInt(currentRate));
          return cdccCappedCents < cdccTentativeCents ? Math.min(preObbbaTentativeCents, cdccCappedCents) : preObbbaTentativeCents;
        })()
      : cdccCappedCents;
  const cdccCents = includeResidentRefundableCredits ? math.applyRationalRate(cdccBaseCents, 72n, 100n) : 0;
  const ctcMaxAge = input.taxYear >= 2025 ? 6 : 5;
  const ctcChildren = (input.federalDependentCredits?.dependents ?? []).filter(
    (dep) => dep.age !== undefined && dep.age <= ctcMaxAge,
  ).length;
  const vtCtcBaseCents = d(1_000) * ctcChildren;
  const vtCtcReductionCents = steppedCents(federal.agiCents, d(125_000), d(1_000), d(20) * ctcChildren, vtCtcBaseCents);
  const vtCtcCents = includeResidentRefundableCredits ? Math.max(0, sumSafeCents([vtCtcBaseCents, -vtCtcReductionCents])) : 0;
  const seNetEarningsCents = Math.max(
    federal.selfEmploymentNetEarningsCents ?? 0,
    sumSafeCents([
      math.applyRationalRate(Math.max(0, federal.primarySeProfitCents ?? 0), 9235n, 10_000n),
      math.applyRationalRate(Math.max(0, federal.spouseSeProfitCents ?? 0), 9235n, 10_000n),
    ]),
  );
  const childCareContributionCents =
    input.taxYear < 2024
      ? 0
      : input.taxYear === 2024
        ? math.applyRationalRate(seNetEarningsCents, 11n, 20_000n)
        : math.applyRationalRate(seNetEarningsCents, 11n, 10_000n);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(
    sumSafeCents([taxAfterNonrefCents, childCareContributionCents]),
    sumSafeCents([eitcCents, cdccCents, vtCtcCents]),
  );
  return buildCalculatedStateResult(input, math, {
    code: "VT",
    formName: VT_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
    lines: [
      { line: "1", label: "Vermont AGI", amountCents: agiCents },
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Vermont taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      ...(ptetAddbackCents > 0
        ? [{ line: "PTET-OOS-ADD", label: "Vermont out-of-state PTET federal deduction add-back", amountCents: ptetAddbackCents }]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...stateLines(refund.rows),
      { line: "4", label: "Vermont standard deduction", amountCents: deductionCents },
      { line: "5", label: "Vermont personal exemption", amountCents: exemptionCents },
      { line: "6", label: "Vermont capital gain exclusion", amountCents: ltcgExclusionCents },
      { line: "7", label: "Vermont taxable income", amountCents: taxableCents },
      { line: "8", label: "Vermont income tax", amountCents: taxCents },
      ...(childCareContributionCents > 0
        ? [{ line: "21", label: "Child care contributions for self-employed individuals", amountCents: childCareContributionCents }]
        : []),
    ],
  });
}

const VT_RESIDENT_MODULE: StateModule<"VT"> = { code: "VT", calculate: calculateVt };

export const VT_STATE_MODULE: StateModule<"VT"> = {
  code: "VT",
  calculate(input, federal, math) {
    const resident = VT_RESIDENT_MODULE.calculate(input, federal, math);
    if (resident.apportionment || resident.state.status !== "calculated") return resident;
    const formName = "Form IN-111 (Schedule IN-113)";
    const apportionment = ratioOfTaxApportionment("VT", formName, resident, federal.agiCents, math);
    return {
      ...resident,
      apportionment: {
        ...apportionment,
        calculate(entry, ratio) {
          if (entry.residency !== "nonresident") return apportionment.calculate(entry, ratio);
          const nonresident = calculateVt(input, federal, math, false);
          return ratioOfTaxApportionment("VT", formName, nonresident, federal.agiCents, math).calculate(entry, ratio);
        },
      },
    };
  },
};
