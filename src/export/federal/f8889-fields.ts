import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../tax/core/standard-deduction.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { effectiveHsaMonths, type HsaDeductionResult, makeLineMath } from "../../tax/index.js";
import type { FormFieldValues } from "../field-format.js";
import { divergence, minus, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (n: number) => `topmostSubform[0].Page1[0].f1_${n}[0]`;

export const FORM_8889_FIELDS = {
  line1SelfOnly: "topmostSubform[0].Page1[0].c1_1[0]",
  line1Family: "topmostSubform[0].Page1[0].c1_1[1]",
  line2Contributions: p1(3),
  line3AnnualLimit: p1(4),
  line4ArcherMsa: p1(5),
  line5AdjustedLimit: p1(6),
  line6DividedLimit: p1(7),
  line7CatchUp: p1(8),
  line8TotalLimit: p1(9),
  line9EmployerContributions: p1(10),
  line10QualifiedFunding: p1(11),
  line11TotalEmployerAndFunding: p1(12),
  line12NetLimit: p1(13),
  line13Deduction: p1(14),
  line14aDistributions: p1(15),
  line14bExcludedDistributions: p1(16),
  line14cNetDistributions: p1(17),
  line15QualifiedMedical: p1(18),
  line16TaxableDistributions: p1(19),
  line17aException: "topmostSubform[0].Page1[0].c1_2[0]",
  line17bAdditionalTax: p1(20),
  line18LastMonthIncome: p1(21),
  line19FundingIncome: p1(22),
  line20TotalIncome: p1(23),
  line21AdditionalTax: p1(24),
} as const;

type HsaAccount = HsaDeductionResult["primary"];

export function hasHsaAccountActivity(acct: HsaAccount): boolean {
  return (
    acct.employerBox12WCents > 0 ||
    acct.directContributionsCents > 0 ||
    acct.grossDistributionCents > 0 ||
    acct.deductionCents > 0 ||
    acct.excessContributionCents > 0 ||
    acct.priorYearExcessAbsorbedCents > 0 ||
    acct.priorYearExcessCents > 0 ||
    acct.part3TotalIncomeCents > 0
  );
}

export function form8889Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const hsa = result.federal.hsa;
  return !!hsa && (hasHsaAccountActivity(hsa.primary) || (!!hsa.spouse && hasHsaAccountActivity(hsa.spouse)));
}

interface AccountMapSpec {
  owner: "primary" | "spouse";
  acct: HsaAccount;
  coverage: "self" | "family" | undefined;
  months: number;
  age55OrOlder: boolean;
  ownerAge65OrOlder: boolean;
  claimable: boolean;
  marriedFamily: boolean;
  combinedFamilyLimitCents: number | undefined;
}

function mapSingleAccount(
  spec: AccountMapSpec,
  input: TaxReturnInput,
  result: TaxCalculationResult,
): { values: FormFieldValues; divergenceCode?: string } {
  const { federal } = result;
  const mode = federal.roundingMode;
  const math = makeLineMath(mode);
  const out = supportingFieldWriter(mode);
  const F = FORM_8889_FIELDS;
  const params = returnParams(input);
  const { acct, coverage, months, age55OrOlder, claimable, marriedFamily, combinedFamilyLimitCents } = spec;

  const hasPartOne =
    acct.directContributionsCents > 0 ||
    acct.employerBox12WCents > 0 ||
    (coverage !== undefined &&
      (acct.annualLimitCents > 0 || acct.deductionCents > 0 || acct.excessContributionCents > 0 || acct.priorYearExcessAbsorbedCents > 0));

  let divergenceCode: string | undefined;
  if (hasPartOne) {
    out.check(F.line1SelfOnly, coverage === "self");
    out.check(F.line1Family, coverage === "family");
    out.amount(F.line2Contributions, acct.directContributionsCents);

    const catchUpCents = claimable || !age55OrOlder ? 0 : math.applyRationalRate(params.federal.hsa.catchUpCents, BigInt(months), 12n);
    const accountMarriedFamily = marriedFamily && !claimable;
    const baseLimitCents = minus(acct.annualLimitCents, catchUpCents);
    const line3 = accountMarriedFamily ? (combinedFamilyLimitCents ?? baseLimitCents) : acct.annualLimitCents;
    const line6 = accountMarriedFamily ? baseLimitCents : line3;
    const line7 = accountMarriedFamily ? catchUpCents : 0;
    const line8 = sumSafeCents([line6, line7]);
    const line11 = acct.employerBox12WCents;
    const line12 = positive(minus(line8, line11));

    out.amount(F.line3AnnualLimit, line3);
    out.amount(F.line4ArcherMsa, 0);
    out.amount(F.line5AdjustedLimit, line3);
    out.amount(F.line6DividedLimit, line6);
    out.amount(F.line7CatchUp, line7);
    out.amount(F.line8TotalLimit, line8);
    out.amount(F.line9EmployerContributions, acct.employerBox12WCents);
    out.amount(F.line10QualifiedFunding, 0);
    out.amount(F.line11TotalEmployerAndFunding, line11);
    out.amount(F.line12NetLimit, line12);
    out.amount(F.line13Deduction, acct.deductionCents);
    if (line8 !== acct.annualLimitCents) {
      divergenceCode = "FORM_8889_LIMIT_MISMATCH";
    }
  }

  const ownerDistributions = input.form1099SAs.filter(
    (form) =>
      form.owner === spec.owner &&
      (spec.owner === "primary" || params.includesSpouseWages) &&
      form.accountType !== "archerMsa" &&
      form.accountType !== "maMsa" &&
      form.distributionCode !== "6",
  );
  if (acct.grossDistributionCents > 0 || ownerDistributions.length > 0) {
    let excludedCents = 0;
    let medicalCents = 0;
    let penalizedBaseCents = 0;
    let hasException = false;
    for (const form of ownerDistributions) {
      const isCode4 = form.distributionCode === "4";
      const isCode5 = form.distributionCode === "5";
      const grossCents = Math.max(form.box1GrossDistributionCents, isCode4 ? (form.box4FmvOnDateOfDeathCents ?? 0) : 0);
      const gross = math.line(grossCents);
      const rollover = isCode5 ? 0 : Math.min(gross, math.line(form.rolloverCents));
      const earnings = Math.min(gross - rollover, math.line(form.box2EarningsOnExcessCents));
      const withdrawn = isCode5 ? 0 : Math.min(gross - rollover - earnings, math.line(form.timelyExcessContributionWithdrawalCents));
      const excluded = sumSafeCents([rollover, earnings, withdrawn]);
      const ordinary = minus(gross, excluded);
      const med = isCode5 ? 0 : math.line(form.qualifiedMedicalExpensesCents);
      const taxable = positive(minus(ordinary, med));
      const exempt =
        spec.ownerAge65OrOlder || form.additionalTaxException || form.distributionCode === "3" || isCode4 || form.distributionCode === "6";
      excludedCents = sumSafeCents([excludedCents, excluded]);
      medicalCents = sumSafeCents([medicalCents, med]);
      if (taxable > 0 && exempt) {
        hasException = true;
      } else if (!exempt) {
        penalizedBaseCents = sumSafeCents([penalizedBaseCents, taxable]);
      }
    }
    const line14c = minus(acct.grossDistributionCents, excludedCents);
    out.amount(F.line14aDistributions, acct.grossDistributionCents);
    out.amount(F.line14bExcludedDistributions, excludedCents);
    out.amount(F.line14cNetDistributions, line14c);
    out.amount(F.line15QualifiedMedical, medicalCents);
    out.amount(F.line16TaxableDistributions, acct.taxableDistributionCents);
    out.check(F.line17aException, hasException);
    out.amount(F.line17bAdditionalTax, acct.distributionAdditionalTaxCents);
    if (
      positive(minus(line14c, medicalCents)) !== acct.taxableDistributionCents ||
      math.applyRationalRate(penalizedBaseCents, 1n, 5n) !== acct.distributionAdditionalTaxCents
    ) {
      divergenceCode ??= "FORM_8889_DISTRIBUTION_MISMATCH";
    }
  }

  if (acct.part3TotalIncomeCents > 0) {
    out.amount(F.line18LastMonthIncome, acct.lastMonthRuleFailureCents);
    out.amount(F.line19FundingIncome, acct.qhfdFailureCents);
    out.amount(F.line20TotalIncome, acct.part3TotalIncomeCents);
    out.amount(F.line21AdditionalTax, acct.part3AdditionalTaxCents);
    if (
      sumSafeCents([acct.lastMonthRuleFailureCents, acct.qhfdFailureCents]) !== acct.part3TotalIncomeCents ||
      math.applyRationalRate(acct.part3TotalIncomeCents, 1n, 10n) !== acct.part3AdditionalTaxCents
    ) {
      divergenceCode ??= "FORM_8889_PART_III_MISMATCH";
    }
  }

  const done = out.done();
  return { values: { text: done.text, checkboxes: done.checkboxes, warnings: done.warnings }, ...(divergenceCode && { divergenceCode }) };
}

export function mapForm8889Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const hsa = federal.hsa;
  if (!hsa) return out.done();

  const params = returnParams(input);
  const math = makeLineMath(federal.roundingMode);
  const primaryCoverage = input.hsa?.coverage;
  const hasSpouseHsa =
    (hsa.spouse?.employerBox12WCents ?? 0) > 0 ||
    (hsa.spouse?.directContributionsCents ?? 0) > 0 ||
    ((hsa.spouse?.priorYearExcessCents ?? 0) > 0 && primaryCoverage === "family");
  const rawSpouseCoverage = input.hsa?.spouseCoverage;
  const resolvedSpouseCoverage = params.includesSpouseWages
    ? (rawSpouseCoverage ?? (hasSpouseHsa ? primaryCoverage : undefined))
    : params.allowsSpouseHsaCoverage
      ? rawSpouseCoverage
      : undefined;
  const spouseCoverage = resolvedSpouseCoverage === "none" ? undefined : resolvedSpouseCoverage;
  const primaryMonths =
    input.hsa && primaryCoverage ? effectiveHsaMonths(input.hsa.eligibleMonths, input.hsa.lastMonthRule, input.hsa.medicareStartMonth) : 0;
  const spouseMonths =
    input.hsa && spouseCoverage
      ? effectiveHsaMonths(input.hsa.spouseEligibleMonths, input.hsa.spouseLastMonthRule, input.hsa.spouseMedicareStartMonth)
      : 0;
  const primaryClaimable = input.primaryClaimable === true;
  const spouseClaimable = params.includesSpouseWages && input.spouseClaimable === true;
  const sharesFamilyLimit =
    !primaryClaimable && !spouseClaimable && spouseCoverage !== undefined && (primaryCoverage === "family" || spouseCoverage === "family");
  const marriedFamily =
    !primaryClaimable &&
    !spouseClaimable &&
    params.allowsSpouseHsaCoverage &&
    (primaryCoverage === "family" || spouseCoverage === "family");
  const combinedFamilyLimitCents =
    sharesFamilyLimit && primaryMonths > 0 && spouseMonths > 0
      ? math.applyRationalRate(params.federal.hsa.family, BigInt(Math.max(primaryMonths, spouseMonths)), 12n)
      : undefined;

  const effectiveShareCoverage = sharesFamilyLimit && primaryMonths > 0 && spouseMonths > 0;
  const effectivePrimaryCoverage = effectiveShareCoverage ? "family" : primaryCoverage;
  const effectiveSpouseCoverage = effectiveShareCoverage ? "family" : spouseCoverage;

  const specs: AccountMapSpec[] = [];
  if (hasHsaAccountActivity(hsa.primary)) {
    specs.push({
      owner: "primary",
      acct: hsa.primary,
      coverage: effectivePrimaryCoverage,
      months: primaryMonths,
      age55OrOlder: isPrimaryAtLeastAge(input, 55),
      ownerAge65OrOlder: isPrimaryAtLeastAge(input, 65),
      claimable: primaryClaimable,
      marriedFamily,
      combinedFamilyLimitCents,
    });
  }
  if (hsa.spouse && hasHsaAccountActivity(hsa.spouse)) {
    specs.push({
      owner: "spouse",
      acct: hsa.spouse,
      coverage: effectiveSpouseCoverage,
      months: spouseMonths,
      age55OrOlder: isSpouseAtLeastAge(input, 55),
      ownerAge65OrOlder: isSpouseAtLeastAge(input, 65),
      claimable: spouseClaimable,
      marriedFamily,
      combinedFamilyLimitCents,
    });
  }
  if (specs.length === 0) return out.done();

  const [primarySpec, spouseSpec] = specs;
  if (!primarySpec) return out.done();

  const first = mapSingleAccount(primarySpec, input, result);
  if (first.divergenceCode) {
    out.diverge(divergence(first.divergenceCode, "Form 8889", "its HSA lines do not reconcile with the return."));
  }
  const done = out.done();
  done.text = first.values.text;
  done.checkboxes = first.values.checkboxes;

  if (spouseSpec) {
    const second = mapSingleAccount(spouseSpec, input, result);
    if (second.divergenceCode) {
      done.divergence ??= divergence(second.divergenceCode, "Form 8889", "the spouse HSA lines do not reconcile with the return.");
    }
    done.extraCopies = [{ suffix: "spouse", label: "Form 8889 (Spouse)", values: second.values }];
    done.manualSteps.push({
      code: "FORM_8889_SPOUSE_IDENTITY",
      message:
        "Form 8889: enter the primary taxpayer's name and SSN on the first Form 8889 and the spouse's name and SSN on the second Form 8889.",
    });
  } else if (primarySpec.owner === "spouse") {
    done.manualSteps.push({
      code: "FORM_8889_SPOUSE_IDENTITY",
      message: "Form 8889: enter the spouse's name and SSN as the HSA beneficiary on the attached Form 8889.",
    });
  }

  return done;
}
