import type { EngineWarning } from "./engine-warning.js";
import type { LineMath } from "./line-math.js";
import { sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./params.js";
import type { TaxReturnInput } from "./schemas.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "./standard-deduction.js";
import { sumW2Box12CodeByOwner } from "./w2-box12-evidence.js";

export function effectiveHsaMonths(
  eligibleMonths: number,
  lastMonthRule: boolean | undefined,
  medicareStartMonth: number | undefined,
): number {
  if (medicareStartMonth !== undefined) {
    return Math.min(eligibleMonths, medicareStartMonth - 1);
  }
  return lastMonthRule && eligibleMonths > 0 ? 12 : eligibleMonths;
}

function calculateAccount(
  annualLimitCents: number,
  effectiveEligibleMonths: number,
  employerBox12WCents: number,
  directContributionsCents: number,
  priorYearExcessCents: number,
  distributions: TaxReturnInput["form1099SAs"],
  yearEndAccountValueCents: number | undefined,
  part3Failures: { lastMonthRuleFailureCents: number; qhfdFailureCents: number },
  ownerAge65OrOlder: boolean,
  math: LineMath,
) {
  const { line, applyRationalRate } = math;
  let remainingEmployerCents = employerBox12WCents;
  let remainingDirectCents = directContributionsCents;
  let reducibleExcessCents = Math.max(0, sumSafeCents([employerBox12WCents, directContributionsCents, -annualLimitCents]));
  let employerExcessWithdrawnCents = 0;
  const distributionParts = distributions.map((form) => {
    const isCode4 = form.distributionCode === "4";
    const isCode5 = form.distributionCode === "5";
    const grossCents = Math.max(form.box1GrossDistributionCents, isCode4 ? (form.box4FmvOnDateOfDeathCents ?? 0) : 0);
    const gross = line(grossCents);
    const rollover = isCode5 ? 0 : Math.min(gross, line(form.rolloverCents));
    const earnings = Math.min(gross - rollover, line(form.box2EarningsOnExcessCents));
    const withdrawn = isCode5 ? 0 : Math.min(gross - rollover - earnings, line(form.timelyExcessContributionWithdrawalCents));
    const reducibleCents = Math.min(reducibleExcessCents, withdrawn);
    const directWithdrawal = Math.min(remainingDirectCents, reducibleCents);
    remainingDirectCents -= directWithdrawal;
    const employerWithdrawal = Math.min(remainingEmployerCents, Math.max(0, reducibleCents - directWithdrawal));
    remainingEmployerCents = Math.max(0, sumSafeCents([remainingEmployerCents, -employerWithdrawal]));
    reducibleExcessCents = Math.max(0, sumSafeCents([reducibleExcessCents, -directWithdrawal, -employerWithdrawal]));
    employerExcessWithdrawnCents = sumSafeCents([employerExcessWithdrawnCents, employerWithdrawal]);
    const ordinaryDistribution = sumSafeCents([gross, -rollover, -earnings, -withdrawn]);
    const qualifiedMedical = isCode5 ? 0 : line(form.qualifiedMedicalExpensesCents);
    const taxable = Math.max(0, ordinaryDistribution - qualifiedMedical);
    const exempt =
      ownerAge65OrOlder || form.additionalTaxException || form.distributionCode === "3" || isCode4 || form.distributionCode === "6";
    return { gross, taxable, earnings, penalized: exempt ? 0 : taxable };
  });
  const taxableDistributionCents = sumSafeCents(distributionParts.map((part) => part.taxable));
  const earningsOnExcessCents = sumSafeCents(distributionParts.map((part) => part.earnings));
  const contributionCents = sumSafeCents([remainingEmployerCents, remainingDirectCents]);
  const currentYearExcessCents = Math.max(0, contributionCents - annualLimitCents);
  const unusedLimitCents = Math.max(0, annualLimitCents - contributionCents);
  const priorYearExcessReducedByDistributionsCents = Math.min(priorYearExcessCents, taxableDistributionCents);
  const remainingPriorYearExcessCents = sumSafeCents([priorYearExcessCents, -priorYearExcessReducedByDistributionsCents]);
  const priorYearExcessAbsorbedCents = Math.min(remainingPriorYearExcessCents, unusedLimitCents);
  const unabsorbedPriorYearExcessCents = sumSafeCents([remainingPriorYearExcessCents, -priorYearExcessAbsorbedCents]);
  const excessContributionCents = sumSafeCents([currentYearExcessCents, unabsorbedPriorYearExcessCents]);
  const excessEmployerContributionCents = Math.max(0, remainingEmployerCents - annualLimitCents);
  const taxableExcessEmployerCents = Math.min(
    Math.max(0, employerBox12WCents - annualLimitCents),
    sumSafeCents([excessEmployerContributionCents, employerExcessWithdrawnCents]),
  );
  const distributionAdditionalTaxCents = applyRationalRate(sumSafeCents(distributionParts.map((part) => part.penalized)), 1n, 5n);
  const excessContributionExciseCents = applyRationalRate(
    Math.min(excessContributionCents, line(yearEndAccountValueCents ?? excessContributionCents)),
    3n,
    50n,
  );
  const { lastMonthRuleFailureCents, qhfdFailureCents } = part3Failures;
  const part3TotalIncomeCents = sumSafeCents([lastMonthRuleFailureCents, qhfdFailureCents]);
  const part3AdditionalTaxCents = applyRationalRate(part3TotalIncomeCents, 1n, 10n);
  const currentYearDeductionCents = Math.min(remainingDirectCents, Math.max(0, annualLimitCents - remainingEmployerCents));
  const deductionCents = sumSafeCents([currentYearDeductionCents, priorYearExcessAbsorbedCents]);
  return {
    annualLimitCents,
    effectiveEligibleMonths,
    employerBox12WCents,
    directContributionsCents,
    priorYearExcessCents,
    priorYearExcessReducedByDistributionsCents,
    priorYearExcessAbsorbedCents,
    deductionCents,
    excessContributionCents,
    grossDistributionCents: sumSafeCents(distributionParts.map((part) => part.gross)),
    taxableDistributionCents,
    earningsOnExcessCents,
    excessEmployerContributionCents,
    distributionAdditionalTaxCents,
    excessContributionExciseCents,
    lastMonthRuleFailureCents,
    qhfdFailureCents,
    part3TotalIncomeCents,
    part3AdditionalTaxCents,
    taxableIncomeCents: sumSafeCents([taxableDistributionCents, earningsOnExcessCents, taxableExcessEmployerCents, part3TotalIncomeCents]),
    additionalTaxesCents: sumSafeCents([distributionAdditionalTaxCents, excessContributionExciseCents, part3AdditionalTaxCents]),
  };
}

function isMsa1099Sa(form: TaxReturnInput["form1099SAs"][number]): boolean {
  return form.accountType === "archerMsa" || form.accountType === "maMsa";
}

export function form1099SaWarnings(input: TaxReturnInput, params: ReturnTaxParams): EngineWarning[] {
  const forms = params.includesSpouseWages ? input.form1099SAs : input.form1099SAs.filter((form) => form.owner !== "spouse");
  const warnings: EngineWarning[] = [];
  if (forms.some(isMsa1099Sa)) {
    warnings.push({
      code: "FORM_1099SA_MSA_FORM_8853_REVIEW",
      message:
        "Form 1099-SA distributions from an Archer MSA or Medicare Advantage MSA require Form 8853 and are not calculated on Form 8889. Confirm the MSA distribution treatment before filing.",
    });
  }
  if (forms.some((form) => form.distributionCode === "6")) {
    warnings.push({
      code: "FORM_1099SA_DEATH_DISTRIBUTION_REVIEW",
      message:
        "Form 1099-SA Code 6 reports a death distribution after the year of death. It is excluded from Form 8889 here so the prior year-of-death Box 4 FMV is not taxed again; beneficiary and post-death earnings treatment require manual review outside Form 8889 before filing.",
    });
  } else if (forms.some((form) => form.distributionCode === "4" || (form.box4FmvOnDateOfDeathCents ?? 0) > 0)) {
    warnings.push({
      code: "FORM_1099SA_DEATH_DISTRIBUTION_REVIEW",
      message:
        "Form 1099-SA reports a death distribution (Code 4) or Box 4 date-of-death FMV. Confirm beneficiary type, year of death, and any post-death earnings (Box 1 minus Box 4) before filing.",
    });
  }
  if (
    forms.some(
      (form) =>
        !isMsa1099Sa(form) &&
        form.distributionCode !== "2" &&
        form.distributionCode !== "4" &&
        form.distributionCode !== "5" &&
        form.distributionCode !== "6" &&
        form.box1GrossDistributionCents > 0 &&
        form.qualifiedMedicalExpensesCents === 0 &&
        form.rolloverCents === 0,
    )
  ) {
    warnings.push({
      code: "FORM_1099SA_QUALIFIED_EXPENSES_UNCONFIRMED",
      message:
        "Form 1099-SA reports an HSA distribution with no qualified medical expenses or rollover entered. Confirm and enter qualified medical expenses or any rollover amount before filing, or the full distribution will be taxable.",
    });
  }
  if (forms.some((form) => !isMsa1099Sa(form) && (form.distributionCode === "2" || form.timelyExcessContributionWithdrawalCents > 0))) {
    warnings.push({
      code: "FORM_1099SA_CODE2_EXCESS_WITHDRAWAL_REVIEW",
      message:
        "Form 1099-SA reports a Code 2 timely withdrawal of excess contributions. Confirm the withdrawn principal matches actual current-year or timely prior-year excess contributions rather than deducted contributions, and confirm Box 2 earnings.",
    });
  }
  return warnings;
}

export function calculateHsaDeduction(input: TaxReturnInput, params: ReturnTaxParams, math: LineMath) {
  const { hsa } = input;
  const { line, applyRationalRate } = math;
  const distributions = input.form1099SAs.filter((form) => !isMsa1099Sa(form) && form.distributionCode !== "6");
  const primaryDistributions = distributions.filter((form) => form.owner === "primary");
  const spouseDistributions = params.includesSpouseWages ? distributions.filter((form) => form.owner === "spouse") : [];
  const joint = params.includesSpouseWages;
  const primaryEmployer = line(sumW2Box12CodeByOwner(input.w2s, "primary", "W"));
  const spouseEmployer = joint ? line(sumW2Box12CodeByOwner(input.w2s, "spouse", "W")) : 0;
  if (!hsa && primaryDistributions.length === 0 && spouseDistributions.length === 0 && primaryEmployer === 0 && spouseEmployer === 0) {
    return undefined;
  }
  const limits = params.federal.hsa;
  const primaryCatchUp = isPrimaryAtLeastAge(input, 55) ? limits.catchUpCents : 0;
  const spouseCatchUp = isSpouseAtLeastAge(input, 55) ? limits.catchUpCents : 0;
  const primaryDirect = line(hsa?.directContributionsCents ?? 0);
  const primaryPriorExcess = line(hsa?.priorYearExcessHsaCents ?? 0);
  const spouseDirect = joint ? line(hsa?.spouseDirectContributionsCents ?? 0) : 0;
  const spousePriorExcess = joint ? line(hsa?.spousePriorYearExcessHsaCents ?? 0) : 0;
  const primaryPart3 = {
    lastMonthRuleFailureCents: line(hsa?.lastMonthRuleFailureCents ?? 0),
    qhfdFailureCents: line(hsa?.qhfdFailureCents ?? 0),
  };
  const spousePart3 = {
    lastMonthRuleFailureCents: joint ? line(hsa?.spouseLastMonthRuleFailureCents ?? 0) : 0,
    qhfdFailureCents: joint ? line(hsa?.spouseQhfdFailureCents ?? 0) : 0,
  };
  const hasSpousePart3 = spousePart3.lastMonthRuleFailureCents > 0 || spousePart3.qhfdFailureCents > 0;
  const hasSpouseHsa = spouseEmployer > 0 || spouseDirect > 0 || (spousePriorExcess > 0 && hsa?.coverage === "family");
  const rawSpouseCoverage = hsa?.spouseCoverage;
  const resolvedSpouseCoverage = joint
    ? (rawSpouseCoverage ?? (hasSpouseHsa ? hsa?.coverage : undefined))
    : params.allowsSpouseHsaCoverage
      ? rawSpouseCoverage
      : undefined;
  const spouseCoverage = resolvedSpouseCoverage === "none" ? undefined : resolvedSpouseCoverage;
  const primaryClaimable = input.primaryClaimable === true;
  const spouseClaimable = joint && input.spouseClaimable === true;
  const sharesFamilyLimit =
    !primaryClaimable && !spouseClaimable && spouseCoverage !== undefined && (hsa?.coverage === "family" || spouseCoverage === "family");

  const primaryMonths = hsa?.coverage ? effectiveHsaMonths(hsa.eligibleMonths, hsa.lastMonthRule, hsa.medicareStartMonth) : 0;
  const spouseMonths =
    hsa && spouseCoverage ? effectiveHsaMonths(hsa.spouseEligibleMonths, hsa.spouseLastMonthRule, hsa.spouseMedicareStartMonth) : 0;
  const prorate = (amount: number, months: number) => applyRationalRate(amount, BigInt(months), 12n);

  let primaryBaseLimit = hsa?.coverage ? prorate(limits[hsa.coverage], primaryMonths) : 0;
  let spouseBaseLimit = spouseCoverage === undefined ? 0 : prorate(limits[spouseCoverage], spouseMonths);
  if (sharesFamilyLimit) {
    const primaryMaxLimit = prorate(limits.family, primaryMonths);
    const spouseMaxLimit = prorate(limits.family, spouseMonths);
    if (primaryMonths === 0 || spouseMonths === 0) {
      primaryBaseLimit = primaryMaxLimit;
      spouseBaseLimit = spouseMaxLimit;
    } else {
      const combinedLimit = prorate(limits.family, Math.max(primaryMonths, spouseMonths));
      const agreedShare = hsa?.primaryFamilyLimitCents;
      if (agreedShare !== undefined) {
        const primaryMinLimit = Math.max(0, sumSafeCents([combinedLimit, -spouseMaxLimit]));
        primaryBaseLimit = Math.max(primaryMinLimit, Math.min(primaryMaxLimit, line(agreedShare)));
        spouseBaseLimit = sumSafeCents([combinedLimit, -primaryBaseLimit]);
      } else {
        const overlapLimit = prorate(limits.family, Math.min(primaryMonths, spouseMonths));
        const primaryOverlap = applyRationalRate(overlapLimit, 1n, 2n);
        if (primaryMonths >= spouseMonths) {
          spouseBaseLimit = sumSafeCents([overlapLimit, -primaryOverlap]);
          primaryBaseLimit = sumSafeCents([combinedLimit, -spouseBaseLimit]);
        } else {
          primaryBaseLimit = primaryOverlap;
          spouseBaseLimit = sumSafeCents([combinedLimit, -primaryBaseLimit]);
        }
      }
    }
  }

  const primaryLimit = primaryClaimable ? 0 : sumSafeCents([primaryBaseLimit, prorate(primaryCatchUp, primaryMonths)]);
  const spouseLimit = spouseClaimable ? 0 : sumSafeCents([spouseBaseLimit, prorate(spouseCatchUp, spouseMonths)]);
  const primary = calculateAccount(
    primaryLimit,
    primaryMonths,
    primaryEmployer,
    primaryDirect,
    primaryPriorExcess,
    primaryDistributions,
    hsa?.yearEndAccountValueCents,
    primaryPart3,
    isPrimaryAtLeastAge(input, 65),
    math,
  );
  const spouse =
    joint &&
    (spouseCoverage || spouseDistributions.length > 0 || spouseEmployer > 0 || spouseDirect > 0 || spousePriorExcess > 0 || hasSpousePart3)
      ? calculateAccount(
          spouseLimit,
          spouseMonths,
          spouseEmployer,
          spouseDirect,
          spousePriorExcess,
          spouseDistributions,
          hsa?.spouseYearEndAccountValueCents,
          spousePart3,
          isSpouseAtLeastAge(input, 65),
          math,
        )
      : undefined;
  return {
    primary,
    ...(spouse && { spouse }),
    deductionCents: sumSafeCents([primary.deductionCents, spouse?.deductionCents ?? 0]),
    priorYearExcessAbsorbedCents: sumSafeCents([primary.priorYearExcessAbsorbedCents, spouse?.priorYearExcessAbsorbedCents ?? 0]),
    excessContributionCents: sumSafeCents([primary.excessContributionCents, spouse?.excessContributionCents ?? 0]),
    lastMonthRuleFailureCents: sumSafeCents([primary.lastMonthRuleFailureCents, spouse?.lastMonthRuleFailureCents ?? 0]),
    qhfdFailureCents: sumSafeCents([primary.qhfdFailureCents, spouse?.qhfdFailureCents ?? 0]),
    part3TotalIncomeCents: sumSafeCents([primary.part3TotalIncomeCents, spouse?.part3TotalIncomeCents ?? 0]),
    part3AdditionalTaxCents: sumSafeCents([primary.part3AdditionalTaxCents, spouse?.part3AdditionalTaxCents ?? 0]),
    taxableIncomeCents: sumSafeCents([primary.taxableIncomeCents, spouse?.taxableIncomeCents ?? 0]),
    additionalTaxesCents: sumSafeCents([primary.additionalTaxesCents, spouse?.additionalTaxesCents ?? 0]),
  };
}

export type HsaDeductionResult = NonNullable<ReturnType<typeof calculateHsaDeduction>>;
