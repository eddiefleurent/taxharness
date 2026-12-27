import type { EngineWarning } from "../../core/engine-warning.js";
import { computePrintedTariffTaxCents, d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  filerCount,
  isMfsMandatoryItemized,
  splitRefundableCredits,
} from "../brackets.js";
import { riPropertyTaxReliefWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { exemptionCount, phaseOutAmountCents, stateAgiCents, treasuryInterestCents } from "../northeast-helpers.js";
import { withRatioOfTaxApportionment } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const RI_RATES = [37_500, 47_500, 59_900];

const RI_TOPS: Record<TaxYear, readonly [number, number]> = {
  2022: [68_200, 155_050],
  2023: [73_450, 166_950],
  2024: [77_450, 176_050],
  2025: [79_900, 181_650],
  2026: [82_050, 186_450],
};

const RI_STANDARD: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: 930_000, mfs: 930_000, hoh: 1_395_000, mfj: 1_860_000 },
  2023: { single: 1_000_000, mfs: 1_002_500, hoh: 1_505_000, mfj: 2_005_000 },
  2024: { single: 1_055_000, mfs: 1_057_500, hoh: 1_585_000, mfj: 2_115_000 },
  2025: { single: 1_090_000, mfs: 1_090_000, hoh: 1_635_000, mfj: 2_180_000 },
  2026: { single: 1_120_000, mfs: 1_120_000, hoh: 1_680_000, mfj: 2_240_000 },
};

const RI_EXEMPTION: Record<TaxYear, number> = { 2022: 435_000, 2023: 470_000, 2024: 495_000, 2025: 510_000, 2026: 525_000 };

const RI_PHASEOUT: Record<TaxYear, readonly [number, number]> = {
  2022: [21_705_000, 620_000],
  2023: [23_375_000, 670_000],
  2024: [24_645_000, 705_000],
  2025: [25_425_000, 725_000],
  2026: [26_100_000, 745_000],
};

const RI_SS_THRESHOLD_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(95_800), hoh: d(95_800), mfs: d(95_800), mfj: d(119_750) },
  2023: { single: d(101_000), hoh: d(101_000), mfs: d(101_000), mfj: d(126_250) },
  2024: { single: d(104_200), hoh: d(104_200), mfs: d(104_225), mfj: d(130_250) },
  2025: { single: d(107_000), hoh: d(107_000), mfs: d(107_000), mfj: d(133_750) },
  2026: { single: d(110_500), hoh: d(110_500), mfs: d(110_500), mfj: d(138_100) },
};

const RI_PENSION_CAP_CENTS: Record<TaxYear, number> = {
  2022: d(15_000),
  2023: d(20_000),
  2024: d(20_000),
  2025: d(50_000),
  2026: d(50_000),
};

interface RiFraStatus {
  eligible: boolean;
  needsFraReview: boolean;
}

function riSpouseFraStatus(age: number | undefined, fallback65Plus: boolean, taxYear: TaxYear): RiFraStatus {
  if (age === undefined) {
    return { eligible: false, needsFraReview: fallback65Plus };
  }
  const birthYear = taxYear - age;
  if (birthYear <= 1954) {
    return { eligible: age >= 66, needsFraReview: false };
  }
  if (birthYear >= 1960) {
    return { eligible: age >= 67, needsFraReview: false };
  }
  if (age >= 67) {
    return { eligible: true, needsFraReview: false };
  }
  if (age === 66) {
    return { eligible: false, needsFraReview: true };
  }
  return { eligible: false, needsFraReview: false };
}

function riSocialSecuritySubtraction(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
): { subtractionCents: number; warnings: EngineWarning[] } {
  const ssTaxableCents = federal.socialSecurityTaxableCents ?? 0;
  if (ssTaxableCents <= 0 || federal.agiCents > RI_SS_THRESHOLD_CENTS[input.taxYear][input.filingStatus]) {
    return { subtractionCents: 0, warnings: [] };
  }
  const primaryStatus = riSpouseFraStatus(input.primaryAge, isPrimaryAtLeastAge(input, 65), input.taxYear);
  const isJoint = filerCount(input) === 2;
  const warnings: EngineWarning[] = [];

  if (!isJoint) {
    if (primaryStatus.needsFraReview) {
      warnings.push({
        code: "RI_SOCIAL_SECURITY_FRA_REVIEW",
        message:
          "Rhode Island Social Security subtraction requires reaching full retirement age (FRA, 66–67); exact age/DOB is required to verify FRA (and birth month for 1955–1959 birth years).",
      });
    }
    return { subtractionCents: primaryStatus.eligible ? ssTaxableCents : 0, warnings };
  }

  const spouseStatus = riSpouseFraStatus(input.spouseAge, isSpouseAtLeastAge(input, 65), input.taxYear);
  const ssa1099s = includedSsa1099s(input.ssa1099s, isJoint);
  const primaryGross = Math.max(
    0,
    sumSafeCents(ssa1099s.filter((s) => (s.recipient ?? "primary") === "primary").map((s) => s.box5NetBenefitsCents)),
  );
  const spouseGross = Math.max(0, sumSafeCents(ssa1099s.filter((s) => s.recipient === "spouse").map((s) => s.box5NetBenefitsCents)));
  const totalGross = sumSafeCents([primaryGross, spouseGross]);
  const primaryTaxable = totalGross > 0 ? math.applyRationalRate(ssTaxableCents, BigInt(primaryGross), BigInt(totalGross)) : ssTaxableCents;
  const spouseTaxable = totalGross > 0 ? sumSafeCents([ssTaxableCents, -primaryTaxable]) : 0;

  const hasOmittedRecipient = ssa1099s.some((s) => s.recipient === undefined && s.box5NetBenefitsCents > 0);
  if (hasOmittedRecipient && primaryStatus.eligible !== spouseStatus.eligible) {
    warnings.push({
      code: "RI_SOCIAL_SECURITY_RECIPIENT_REVIEW",
      message:
        "Joint return has SSA-1099 benefits without an explicit recipient and only one spouse qualifies for Rhode Island's Social Security subtraction; unassigned benefits were allocated to primary.",
    });
  }
  if ((primaryStatus.needsFraReview && primaryTaxable > 0) || (spouseStatus.needsFraReview && spouseTaxable > 0)) {
    warnings.push({
      code: "RI_SOCIAL_SECURITY_FRA_REVIEW",
      message:
        "Rhode Island Social Security subtraction requires reaching full retirement age (FRA); for 1955–1959 birth years, birth month determines whether FRA (66 + 2–10 months) was reached in the tax year.",
    });
  }
  const subtractionCents = Math.min(
    ssTaxableCents,
    sumSafeCents([primaryStatus.eligible ? primaryTaxable : 0, spouseStatus.eligible ? spouseTaxable : 0]),
  );
  return { subtractionCents, warnings };
}

function riPensionSubtraction(
  input: TaxReturnInput,
  federal: StateFederalContext,
): { subtractionCents: number; warnings: EngineWarning[] } {
  if (federal.agiCents > RI_SS_THRESHOLD_CENTS[input.taxYear][input.filingStatus]) {
    return { subtractionCents: 0, warnings: [] };
  }
  const ownedPensionCents = (owner: "primary" | "spouse") =>
    sumSafeCents(
      input.form1099Rs
        .filter((r) => !r.iraSepSimple && (owner === "primary" ? r.owner !== "spouse" : r.owner === "spouse"))
        .map((r) => r.box2aTaxableAmountCents ?? 0),
    );
  const primaryStatus = riSpouseFraStatus(input.primaryAge, isPrimaryAtLeastAge(input, 65), input.taxYear);
  const isJoint = filerCount(input) === 2;
  const spouseStatus = riSpouseFraStatus(input.spouseAge, isSpouseAtLeastAge(input, 65), input.taxYear);
  const primaryPensionCents = ownedPensionCents("primary");
  const spousePensionCents = isJoint ? ownedPensionCents("spouse") : 0;
  const warnings: EngineWarning[] = [];
  if ((primaryStatus.needsFraReview && primaryPensionCents > 0) || (isJoint && spouseStatus.needsFraReview && spousePensionCents > 0)) {
    warnings.push({
      code: "RI_PENSION_FRA_REVIEW",
      message:
        "Rhode Island pension and annuity modification requires reaching full retirement age (FRA); for 1955–1959 birth years, birth month determines whether FRA (66 + 2–10 months) was reached in the tax year.",
    });
  }
  const capCents = RI_PENSION_CAP_CENTS[input.taxYear];
  const subtractionCents = sumSafeCents([
    primaryStatus.eligible ? Math.min(capCents, primaryPensionCents) : 0,
    isJoint && spouseStatus.eligible ? Math.min(capCents, spousePensionCents) : 0,
  ]);
  return { subtractionCents, warnings };
}

export const RI_FORM_NAME = "Form RI-1040";

function riModifiedAgiComponents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const { subtractionCents: rawSsSubtractionCents, warnings: ssWarnings } = riSocialSecuritySubtraction(input, federal, math);
  const ssSubtractionCents = math.line(rawSsSubtractionCents);
  const { subtractionCents: rawPensionSubtractionCents, warnings: pensionWarnings } = riPensionSubtraction(input, federal);
  const pensionSubtractionCents = math.line(rawPensionSubtractionCents);
  const ptetAddbackCents = ptetAddbackForStateCents(input, "RI", math);
  const muni = stateMuniInterestSummary(input, "RI", math);
  const warnings = [...ssWarnings, ...pensionWarnings, ...muni.muniInterestWarnings, ...riPropertyTaxReliefWarnings(input, federal)];
  const agiCents = Math.max(
    0,
    sumSafeCents([
      stateAgiCents(federal, math),
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      -ssSubtractionCents,
      -pensionSubtractionCents,
    ]),
  );
  return { ssSubtractionCents, pensionSubtractionCents, warnings, ptetAddbackCents, muni, agiCents };
}

function calculateRi(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const { ssSubtractionCents, pensionSubtractionCents, warnings, ptetAddbackCents, muni, agiCents } = riModifiedAgiComponents(
    input,
    federal,
    math,
  );
  const [phaseStartCents, phaseIncrementCents] = RI_PHASEOUT[input.taxYear];
  const deductionCents = isMfsMandatoryItemized(input)
    ? 0
    : phaseOutAmountCents(RI_STANDARD[input.taxYear][input.filingStatus], agiCents, phaseStartCents, phaseIncrementCents, math);
  const exemptionCents = phaseOutAmountCents(
    RI_EXEMPTION[input.taxYear] * exemptionCount(input),
    agiCents,
    phaseStartCents,
    phaseIncrementCents,
    math,
  );
  const taxableCents = Math.max(0, agiCents - sumSafeCents([deductionCents, exemptionCents]));
  const taxBeforeCreditsCents = computePrintedTariffTaxCents({
    taxableIncomeCents: taxableCents,
    brackets: bracketTable(RI_TOPS[input.taxYear], RI_RATES),
    bandWidthCents: d(50),
    tableCeilingCents: d(100_000),
    zeroBelowCents: d(50),
    aboveCeilingRounding: input.roundingMode,
    evaluateBracketTax: computeBracketTaxCents,
  });
  const cdccCents = Math.min(taxBeforeCreditsCents, math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 25n, 100n));
  const eitcRate = input.taxYear <= 2023 ? 15n : 16n;
  const eitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcRate, 100n);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(Math.max(0, sumSafeCents([taxBeforeCreditsCents, -cdccCents])), eitcCents);
  return buildCalculatedStateResult(input, math, {
    code: "RI",
    formName: RI_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    appliedCreditsCents: sumSafeCents([cdccCents, eitcCents]),
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    ...(warnings.length > 0 ? { warnings } : {}),
    lines: [
      { line: "1", label: "Rhode Island AGI", amountCents: agiCents },
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Rhode Island PTET add-back", amountCents: ptetAddbackCents }] : []),
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Rhode Island taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...(ssSubtractionCents > 0 ? [{ line: "1s", label: "Rhode Island Social Security exemption", amountCents: ssSubtractionCents }] : []),
      ...(pensionSubtractionCents > 0
        ? [{ line: "1r", label: "Rhode Island pension and annuity modification", amountCents: pensionSubtractionCents }]
        : []),
      { line: "4", label: "Rhode Island standard deduction", amountCents: deductionCents },
      { line: "6", label: "Rhode Island personal exemption", amountCents: exemptionCents },
      { line: "7", label: "Rhode Island taxable income", amountCents: taxableCents },
      { line: "8b", label: "Rhode Island child and dependent care credit (25%)", amountCents: cdccCents },
      { line: "14b", label: `Rhode Island earned income credit (${eitcRate}%)`, amountCents: eitcCents },
      { line: "8", label: "Rhode Island income tax", amountCents: taxCents },
    ],
  });
}

const RI_RESIDENT_MODULE: StateModule<"RI"> = { code: "RI", calculate: calculateRi };

export const RI_STATE_MODULE = withRatioOfTaxApportionment(
  RI_RESIDENT_MODULE,
  "Form RI-1040NR",
  (input, federal, math) => riModifiedAgiComponents(input, federal, math).agiCents,
);
