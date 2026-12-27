import type { EngineWarning } from "../../core/engine-warning.js";
import { d, FILING_STATUS_LABELS, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  computeBracketTaxCents,
  dependentCount,
  exemptionCount,
  federalSaltCapCents,
  federalStandardDeductionCents,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  type ProgressiveBracket,
  positiveNetLongTermGainCents,
  seniorCount,
  splitRefundableCredits,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StateModuleOutput } from "../types.js";
import { nmChildDayCareCreditCents, nmLictrCreditCents } from "./nm-tables.js";

interface NmYearParams {
  brackets: Record<FilingStatus, ProgressiveBracket[]>;
}

const NM_2022_RATES = [17_000, 32_000, 47_000, 49_000, 59_000] as const;
const NM_2025_RATES = [15_000, 32_000, 43_000, 47_000, 49_000, 59_000] as const;

const NM_BRACKETS_2022: Record<FilingStatus, ProgressiveBracket[]> = {
  single: bracketTable([5_500, 11_000, 16_000, 210_000], NM_2022_RATES),
  mfj: bracketTable([8_000, 16_000, 24_000, 315_000], NM_2022_RATES),
  hoh: bracketTable([8_000, 16_000, 24_000, 315_000], NM_2022_RATES),
  mfs: bracketTable([4_000, 8_000, 12_000, 157_500], NM_2022_RATES),
};

const NM_BRACKETS_2025: Record<FilingStatus, ProgressiveBracket[]> = {
  single: bracketTable([5_500, 16_500, 33_500, 66_500, 210_000], NM_2025_RATES),
  mfj: bracketTable([8_000, 25_000, 50_000, 100_000, 315_000], NM_2025_RATES),
  hoh: bracketTable([8_000, 25_000, 50_000, 100_000, 315_000], NM_2025_RATES),
  mfs: bracketTable([4_000, 12_500, 25_000, 50_000, 157_500], NM_2025_RATES),
};

export const NM_PARAMS: Record<TaxYear, NmYearParams> = {
  2022: { brackets: NM_BRACKETS_2022 },
  2023: { brackets: NM_BRACKETS_2022 },
  2024: { brackets: NM_BRACKETS_2022 },
  2025: { brackets: NM_BRACKETS_2025 },
  2026: { brackets: NM_BRACKETS_2025 },
};

const NM_LMI_BASE_CENTS: Record<FilingStatus, number> = { single: d(20_000), mfj: d(30_000), hoh: d(30_000), mfs: d(15_000) };

const NM_LMI_CEILING_CENTS: Record<FilingStatus, number> = { single: d(36_667), mfj: d(55_000), hoh: d(55_000), mfs: d(27_500) };

const NM_LMI_REDUCTION_PERCENT: Record<FilingStatus, bigint> = { single: 15n, mfj: 10n, hoh: 10n, mfs: 20n };

export const NM_LMI_MAXIMUM_CENTS = d(2_500);

export function nmLowMiddleIncomeExemptionCents(
  agiCents: number,
  filingStatus: FilingStatus,
  math: LineMath,
  exemptions = filingStatus === "mfj" ? 2 : 1,
): number {
  if (agiCents > NM_LMI_CEILING_CENTS[filingStatus]) return 0;
  const baseCents = NM_LMI_BASE_CENTS[filingStatus];
  if (agiCents <= baseCents) {
    return exemptions * NM_LMI_MAXIMUM_CENTS;
  }
  const reductionCents = math.applyRationalRate(agiCents - baseCents, NM_LMI_REDUCTION_PERCENT[filingStatus], 100n);
  const perExemptionCents = Math.max(0, NM_LMI_MAXIMUM_CENTS - reductionCents);
  return exemptions * perExemptionCents;
}

const NM_CTC_DOLLARS: Record<TaxYear, readonly number[]> = {
  2022: [600, 400, 200, 100, 75, 50, 25],
  2023: [600, 400, 200, 100, 75, 50, 25],
  2024: [622, 414, 207, 103, 77, 51, 25],
  2025: [637, 424, 212, 106, 79, 53, 26],
  2026: [656, 437, 218, 109, 82, 54, 27],
};

const NM_WFTC_PERCENT: Record<TaxYear, bigint> = { 2022: 20n, 2023: 25n, 2024: 25n, 2025: 25n, 2026: 25n };

const NM_SEPARATE_DIVISOR: Record<FilingStatus, bigint> = { single: 1n, mfj: 1n, hoh: 1n, mfs: 2n };

const NM_DEP_DEDUCTION_PER_ELIGIBLE_CENTS: Record<FilingStatus, number> = { single: 0, mfs: 0, mfj: d(4_000), hoh: d(4_000) };

const NM_AGE_BLIND_BASE_CENTS: Record<FilingStatus, number> = { single: d(18_000), mfj: d(30_000), hoh: d(30_000), mfs: d(15_000) };

const NM_AGE_BLIND_STEP_CENTS: Record<FilingStatus, number> = { single: d(1_500), mfj: d(3_000), hoh: d(3_000), mfs: d(1_500) };

export function nmAge65BlindExemptionPerPersonCents(agiCents: number, filingStatus: FilingStatus): number {
  const baseCents = NM_AGE_BLIND_BASE_CENTS[filingStatus];
  if (agiCents <= baseCents) return d(8_000);
  const steps = Math.ceil((agiCents - baseCents) / NM_AGE_BLIND_STEP_CENTS[filingStatus]);
  return Math.max(0, d(8_000) - steps * d(1_000));
}

export function nmIsCentenarian(input: TaxReturnInput, owner: "primary" | "spouse"): boolean {
  if (owner === "primary") return isPrimaryAtLeastAge(input, 100) && input.primaryClaimable !== true;
  return isJointSpouseReturn(input) && isSpouseAtLeastAge(input, 100) && input.spouseClaimable !== true;
}

export function nmAge65BlindExemptionCents(input: TaxReturnInput, agiCents: number): number {
  const primaryQualifies = (isPrimaryAtLeastAge(input, 65) || input.primaryBlind === true) && !nmIsCentenarian(input, "primary");
  const spouseQualifies =
    isJointSpouseReturn(input) && (isSpouseAtLeastAge(input, 65) || input.spouseBlind === true) && !nmIsCentenarian(input, "spouse");
  const qualifyingCount = (primaryQualifies ? 1 : 0) + (spouseQualifies ? 1 : 0);
  return qualifyingCount * nmAge65BlindExemptionPerPersonCents(agiCents, input.filingStatus);
}

export function nmChildTaxCreditQualifyingCount(input: Pick<TaxReturnInput, "federalDependentCredits">): number {
  return (
    input.federalDependentCredits?.dependents?.filter((dep) => {
      if (dep.isDisabled === true) return true;
      if (dep.age !== undefined) return dep.age < 19 || (dep.age < 24 && dep.eicDetails?.studentUnder24 === true);
      return dep.qualifyingChildUnder17 === true;
    }).length ?? 0
  );
}

export function nmChildTaxCreditCents(agiCents: number, year: TaxYear, childrenUnder17: number): number {
  if (year < 2023 || childrenUnder17 <= 0) return 0;
  const table = NM_CTC_DOLLARS[year];
  let tier = 6;
  if (agiCents <= d(25_000)) tier = 0;
  else if (agiCents <= d(50_000)) tier = 1;
  else if (agiCents <= d(75_000)) tier = 2;
  else if (agiCents <= d(100_000)) tier = 3;
  else if (agiCents <= d(200_000)) tier = 4;
  else if (agiCents <= d(350_000)) tier = 5;
  return childrenUnder17 * d(table[tier] ?? 0);
}

export const NM_FORM_NAME = "Form PIT-1";

function nmModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ssThreshold: Record<FilingStatus, number> = { single: d(100_000), hoh: d(150_000), mfj: d(150_000), mfs: d(75_000) };
  const ssCents = federal.agiCents <= ssThreshold[input.filingStatus] ? (federal.socialSecurityTaxableCents ?? 0) : 0;
  const separateDivisor = NM_SEPARATE_DIVISOR[input.filingStatus];
  const netLtcgCents = positiveNetLongTermGainCents(federal);
  const rawLtcgDeductionCents =
    netLtcgCents <= 0
      ? 0
      : input.taxYear <= 2024
        ? Math.min(netLtcgCents, Math.max(d(1_000), math.applyRationalRate(netLtcgCents, 40n, 100n)))
        : Math.min(netLtcgCents, d(2_500));
  const ltcgDeductionCents = math.applyRationalRate(rawLtcgDeductionCents, 1n, separateDivisor);
  const primaryCentenarian = nmIsCentenarian(input, "primary");
  const spouseCentenarian = nmIsCentenarian(input, "spouse");
  const centenarianExemptionCents = (() => {
    const baseCents = Math.max(0, federal.agiCents);
    if (isJointSpouseReturn(input)) {
      const count = (primaryCentenarian ? 1 : 0) + (spouseCentenarian ? 1 : 0);
      return count >= 2 ? baseCents : count === 1 ? math.applyRationalRate(baseCents, 1n, 2n) : 0;
    }
    if (!primaryCentenarian) return 0;
    return baseCents;
  })();
  const ptetExclusionCents = ptetExclusionForStateCents(input, "NM", math);
  const muni = stateMuniInterestSummary(input, "NM", math);
  const refund = everyStateRefundSubtraction(federal, math);
  const subtractionsCents = sumSafeCents([
    treasuryCents,
    refund.cents,
    ssCents,
    ptetExclusionCents,
    ltcgDeductionCents,
    centenarianExemptionCents,
  ]);
  const nmAgiCents = Math.max(0, sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents, -subtractionsCents]));
  return {
    treasuryCents,
    refund,
    subtractionsCents,
    separateDivisor,
    netLtcgCents,
    ltcgDeductionCents,
    primaryCentenarian,
    spouseCentenarian,
    centenarianExemptionCents,
    ptetExclusionCents,
    muni,
    nmAgiCents,
  };
}

function calculateNmPit1Output(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput {
  const { line } = math;
  const params = NM_PARAMS[input.taxYear];
  const {
    treasuryCents,
    refund,
    subtractionsCents,
    separateDivisor,
    netLtcgCents,
    ltcgDeductionCents,
    primaryCentenarian,
    spouseCentenarian,
    centenarianExemptionCents,
    ptetExclusionCents,
    muni,
  } = nmModifiedAgiComponents(input, federal, math);
  const federalDeductionCents = federal.deductionCents;
  const saltAddBackCents =
    federal.usedItemizedDeduction === true && input.scheduleA
      ? (() => {
          const incomeTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalTaxesCents));
          const salesTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0));
          if (salesTaxCents > incomeTaxCents) return 0;
          const realEstateCents = math.line(Math.max(0, input.scheduleA.realEstateTaxesCents ?? 0));
          const personalPropertyCents = math.line(Math.max(0, input.scheduleA.personalPropertyTaxesCents ?? 0));
          const totalSaltCents = sumSafeCents([incomeTaxCents, realEstateCents, personalPropertyCents]);
          if (totalSaltCents <= 0) return 0;
          const saltClaimedCents = Math.min(totalSaltCents, federalSaltCapCents(input, federal.agiCents, math));
          const proportionedCents = math.applyRationalRate(saltClaimedCents, BigInt(incomeTaxCents), BigInt(totalSaltCents));
          const excessOverStandardCents = Math.max(
            0,
            sumSafeCents([federalDeductionCents, -federalStandardDeductionCents(input, federal)]),
          );
          return Math.min(proportionedCents, excessOverStandardCents);
        })()
      : 0;
  const lowMiddleIncomeExemptionCents = nmLowMiddleIncomeExemptionCents(federal.agiCents, input.filingStatus, math, exemptionCount(input));
  const certainDepDeductionCents = Math.max(0, dependentCount(input) - 1) * NM_DEP_DEDUCTION_PER_ELIGIBLE_CENTS[input.filingStatus];
  const ageBlindExemptionCents = nmAge65BlindExemptionCents(input, federal.agiCents);
  const taxableIncomeCents = Math.max(
    0,
    sumSafeCents([
      federal.agiCents,
      saltAddBackCents,
      muni.outOfStateMuniInterestCents,
      -subtractionsCents,
      -federalDeductionCents,
      -certainDepDeductionCents,
      -ageBlindExemptionCents,
      -lowMiddleIncomeExemptionCents,
    ]),
  );
  const taxBeforeCreditsCents = line(computeBracketTaxCents(taxableIncomeCents, params.brackets[input.filingStatus], "cents"));
  const nmEntry = input.partYearStates?.find((entry) => entry.state === "NM");
  const nmNonresident = nmEntry?.residency === "nonresident";
  const wftcPct = NM_WFTC_PERCENT[input.taxYear];
  const wftcCents = nmNonresident ? 0 : math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, wftcPct, 100n);
  const rawCtcCents = nmNonresident ? 0 : nmChildTaxCreditCents(federal.agiCents, input.taxYear, nmChildTaxCreditQualifyingCount(input));
  const ctcCents = math.applyRationalRate(rawCtcCents, 1n, separateDivisor);
  const nmLictrResidencyEligible =
    !nmEntry ||
    nmEntry.residency === "full_year" ||
    (nmEntry.residency === "part_year" &&
      (nmEntry.residentDays !== undefined
        ? nmEntry.residentDays >= 183
        : nmEntry.residentMonths !== undefined
          ? nmEntry.residentMonths >= 6
          : true));
  const taxExemptInterestCents = sumSafeCents([
    ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
    ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
  ]);
  const nmMgiCents = sumSafeCents([
    federal.agiCents,
    taxExemptInterestCents,
    Math.max(0, sumSafeCents([federal.socialSecurityGrossCents ?? 0, -(federal.socialSecurityTaxableCents ?? 0)])),
  ]);
  const blindExemptionCount = (input.primaryBlind ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind ? 1 : 0);
  const lictrCents = nmLictrResidencyEligible
    ? nmLictrCreditCents(
        nmMgiCents,
        input.taxYear,
        exemptionCount(input) + 2 * seniorCount(input) + blindExemptionCount,
        separateDivisor,
        math.applyRationalRate,
      )
    : 0;
  const childDayCareCents = nmNonresident
    ? 0
    : nmChildDayCareCreditCents(input, nmMgiCents, federal.childAndDependentCareCreditCents ?? 0, separateDivisor, math.applyRationalRate);
  const totalRefundableCents = sumSafeCents([wftcCents, ctcCents, lictrCents, childDayCareCents]);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(taxBeforeCreditsCents, totalRefundableCents);
  const warnings: EngineWarning[] = [...muni.muniInterestWarnings];
  if (childDayCareCents > 0) {
    warnings.push({
      code: "NM_CHILD_DAY_CARE_PIT_CG_REVIEW",
      message:
        "New Mexico Child Day Care Credit (Schedule PIT-RC) requires attaching Form PIT-CG (New Mexico Caregiver's Statement) and verifying Modified Gross Income does not exceed $30,160.",
    });
  }
  if (lictrCents > 0) {
    warnings.push({
      code: "NM_LICTR_MGI_NONTAXABLE_INCOME_REVIEW",
      message:
        "New Mexico LICTR Modified Gross Income (MGI) includes public assistance and other nontaxable income not modeled here; verify total MGI on Schedule PIT-RC before claiming.",
    });
  }
  const retirementIncomeCents = sumSafeCents([
    Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0),
    Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0),
    isJointSpouseReturn(input) ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0,
    isJointSpouseReturn(input) ? Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0) : 0,
  ]);
  if (isJointSpouseReturn(input) && ((primaryCentenarian && !spouseCentenarian) || (!primaryCentenarian && spouseCentenarian))) {
    warnings.push({
      code: "NM_CENTENARIAN_COMMUNITY_PROPERTY_REVIEW",
      message:
        "New Mexico applies the centenarian exemption as half of joint income for each spouse age 100 or older on a joint return; the community and separate-property split may differ from 50/50, so verify the centenarian spouse's share on Schedule PIT-ADJ before filing.",
    });
  }
  if (input.taxYear >= 2024 && retirementIncomeCents > 0) {
    warnings.push({
      code: "NM_MILITARY_RETIREMENT_REVIEW",
      message:
        "New Mexico exempts up to $30,000 of armed forces retirement pay (NMSA 1978 § 7-2-5.13) for tax years 2024 and later; if any retirement income here is military retired pay or Survivor Benefit Plan payments, claim the exemption on Schedule PIT-ADJ before filing.",
    });
  }
  if (input.taxYear >= 2025 && netLtcgCents > d(2_500)) {
    warnings.push({
      code: "NM_BUSINESS_CAPITAL_GAINS_REVIEW",
      message:
        "New Mexico caps the general capital gain deduction at $2,500 starting in 2025. Review Schedule PIT-ADJ if any gain comes from selling a qualifying New Mexico business.",
    });
  }
  return buildCalculatedStateResult(input, math, {
    code: "NM",
    formName: NM_FORM_NAME,
    federal,
    taxableIncomeCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    appliedCreditsCents: totalRefundableCents,
    lines: [
      { line: "AGI", label: "Federal AGI", amountCents: federal.agiCents },
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Out-of-state municipal bond interest addition (Schedule PIT-ADJ)",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      ...(ptetExclusionCents > 0
        ? [{ line: "PTET-EXCL", label: "New Mexico PTET pass-through income exclusion", amountCents: ptetExclusionCents }]
        : []),
      ...(saltAddBackCents > 0 ? [{ line: "10", label: "Itemized state and local tax add-back", amountCents: saltAddBackCents }] : []),
      { line: "Sub", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...stateLines(refund.rows),
      { line: "CG", label: "New Mexico net capital gain deduction", amountCents: ltcgDeductionCents },
      ...(centenarianExemptionCents > 0
        ? [{ line: "ADJ12", label: "Income of person age 100 or older (Schedule PIT-ADJ line 12)", amountCents: centenarianExemptionCents }]
        : []),
      { line: "12", label: `Federal deduction (${FILING_STATUS_LABELS[input.filingStatus]})`, amountCents: federalDeductionCents },
      ...(certainDepDeductionCents > 0
        ? [{ line: "13", label: "Deduction for certain dependents", amountCents: certainDepDeductionCents }]
        : []),
      ...(ageBlindExemptionCents > 0
        ? [{ line: "15", label: "Exemption for age 65 or older or blind (Schedule PIT-ADJ line 13)", amountCents: ageBlindExemptionCents }]
        : []),
      { line: "14", label: "Low- and middle-income exemption", amountCents: lowMiddleIncomeExemptionCents },
      { line: "17", label: "New Mexico taxable income", amountCents: taxableIncomeCents },
      { line: "18", label: "New Mexico income tax", amountCents: taxCents },
      ...(lictrCents > 0 ? [{ line: "24", label: "Low-income comprehensive tax rebate", amountCents: lictrCents }] : []),
      ...(wftcCents > 0 ? [{ line: "25", label: `Working families tax credit (${wftcPct}%)`, amountCents: wftcCents }] : []),
      ...(ctcCents > 0 ? [{ line: "26", label: "New Mexico child tax credit", amountCents: ctcCents }] : []),
      ...communityPropertyMfsStateLines(input, "NM", federal, math),
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
    warnings,
  });
}

const NM_RESIDENT_MODULE: StateModule<"NM"> = { code: "NM", calculate: calculateNmPit1Output };

export const NM_STATE_MODULE = withRatioOfTaxApportionment(
  NM_RESIDENT_MODULE,
  "Form PIT-1 (Schedule PIT-B)",
  (input, federal, math) => nmModifiedAgiComponents(input, federal, math).nmAgiCents,
);
