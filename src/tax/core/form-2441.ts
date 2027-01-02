import type { EngineWarning } from "./engine-warning.js";
import type { LineMath } from "./line-math.js";
import { formatUsd, sumSafeCents } from "./money.js";
import type { Form2441StatusParams, ReturnTaxParams } from "./params.js";
import type { TaxReturnInput } from "./schemas.js";

interface Form2441OwnerSeEarnings {
  profitCents: number;
  deductibleHalfSeTaxCents: number;
}

interface Form2441Earnings {
  seEarnings: { primary: Form2441OwnerSeEarnings; spouse: Form2441OwnerSeEarnings };
  primaryDisabilityPensionCents?: number;
  spouseDisabilityPensionCents?: number;
  primaryExcludedForeignEarnedIncomeCents?: number;
  spouseExcludedForeignEarnedIncomeCents?: number;
}

interface Form2441Inputs extends Form2441Earnings {
  agiCents: number;
  taxAfterForeignCreditCents: number;
}

type Form2441Benefits = Omit<Form2441Result, "applicableRatePercent" | "tentativeCreditCents" | "creditCents">;

export interface Form2441Result {
  qualifyingPersons: number;
  qualifyingExpensesCents: number;
  employerDependentCareBenefitsCents: number;
  excludedEmployerBenefitsCents: number;
  taxableEmployerBenefitsCents: number;
  dollarLimitCents: number;
  reducedDollarLimitCents: number;
  primaryEarnedIncomeCents: number;
  spouseEarnedIncomeCents: number;
  earnedIncomeLimitCents: number;
  eligibleExpensesCents: number;
  applicableRatePercent: number;
  tentativeCreditCents: number;
  creditCents: number;
  mfsIneligible: boolean;
}

export function form2441ExclusionLimitCents(params: ReturnTaxParams, mfsException: boolean): number {
  const cfg = params.federal.form2441[params.filingStatus];
  return cfg.mfsNeedsEx && mfsException ? params.federal.form2441.single.exclLimit : cfg.exclLimit;
}

export function computeForm2441RatePercent(agiCents: number, cfg: Form2441StatusParams): number {
  let rate = cfg.maxRate;
  for (const s of cfg.stages) {
    if (agiCents > s.at && rate > s.floor) {
      const steps = (BigInt(agiCents) - BigInt(s.at) + BigInt(s.step) - 1n) / BigInt(s.step);
      const maxDrop = BigInt(rate - s.floor);
      rate -= Number(steps > maxDrop ? maxDrop : steps);
    }
  }
  return rate;
}

function countFallbackQualifyingPersons(
  input: TaxReturnInput,
  includesSpouseWages: boolean,
): { count: number; hasUnconfirmedAge: boolean } {
  let count = 0;
  let hasUnconfirmedAge = false;
  for (const dep of input.federalDependentCredits?.dependents ?? []) {
    const disabled = dep.isDisabled === true || dep.eicDetails?.disabled === true;
    const age = dep.age ?? (dep.eicDetails?.birthYear !== undefined ? input.taxYear - dep.eicDetails.birthYear : undefined);
    if (disabled || (age !== undefined && age < 13)) {
      count += 1;
    } else if (age === undefined) {
      hasUnconfirmedAge = true;
    }
  }
  if (includesSpouseWages && input.spouseIncapableOfSelfCare === true) {
    count += 1;
  }
  return { count, hasUnconfirmedAge };
}

export function evaluateForm2441Benefits(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  amounts: Form2441Earnings,
  { line }: LineMath,
): { result?: Form2441Benefits; warnings: EngineWarning[] } {
  const qualifyingExpensesCents = line(input.dependentCareExpensesCents);
  const employerDependentCareBenefitsCents = sumSafeCents([
    line(input.employerDependentCareBenefitsCents),
    line(
      sumSafeCents(
        input.w2s.map((w) =>
          Math.max(0, sumSafeCents([w.box10DependentCareBenefitsCents ?? 0, -(w.dependentCareBenefitsIncludedInBox1Cents ?? 0)])),
        ),
      ),
    ),
  ]);

  if (qualifyingExpensesCents === 0 && employerDependentCareBenefitsCents === 0) {
    return { warnings: [] };
  }

  const warnings: EngineWarning[] = [];
  const cfg = params.federal.form2441[params.filingStatus];
  const { count: qualifyingPersons, hasUnconfirmedAge } =
    input.dependentCareQualifyingPersons === undefined
      ? countFallbackQualifyingPersons(input, params.includesSpouseWages)
      : { count: input.dependentCareQualifyingPersons, hasUnconfirmedAge: false };
  const mfsIneligible = cfg.mfsNeedsEx && !input.dependentCareMfsException;

  if (hasUnconfirmedAge) {
    warnings.push({
      code: "FORM_2441_QUALIFYING_PERSON_AGE_UNCONFIRMED",
      message:
        "Form 2441 qualifying-person count excluded one or more non-disabled dependents with unknown age or birth year. Confirm dependent ages (under 13), disability status, or dependentCareQualifyingPersons before filing.",
    });
  }
  if (qualifyingPersons === 0) {
    warnings.push({ code: "FORM_2441_NO_QUALIFYING_PERSONS", message: "No qualifying persons for Form 2441." });
  }
  if (mfsIneligible && qualifyingExpensesCents > 0) {
    warnings.push({ code: "FORM_2441_MFS_INELIGIBLE", message: "MFS is ineligible for Form 2441 without exception." });
  }

  const ownerActual = (
    owner: "primary" | "spouse",
    se: number,
    halfSe: number,
    disabilityPensionCents: number,
    excludedForeignEarnedIncomeCents: number,
  ) => {
    const wages = line(sumSafeCents(input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents)));
    return Math.max(0, sumSafeCents([wages, se, disabilityPensionCents, -halfSe, -excludedForeignEarnedIncomeCents]));
  };
  const primaryActual = ownerActual(
    "primary",
    amounts.seEarnings.primary.profitCents,
    amounts.seEarnings.primary.deductibleHalfSeTaxCents,
    amounts.primaryDisabilityPensionCents ?? 0,
    amounts.primaryExcludedForeignEarnedIncomeCents ?? 0,
  );
  const spouseActual = params.includesSpouseWages
    ? ownerActual(
        "spouse",
        amounts.seEarnings.spouse.profitCents,
        amounts.seEarnings.spouse.deductibleHalfSeTaxCents,
        amounts.spouseDisabilityPensionCents ?? 0,
        amounts.spouseExcludedForeignEarnedIncomeCents ?? 0,
      )
    : 0;
  const deemedMonthlyCents = qualifyingPersons >= 2 ? cfg.deemedTwo : qualifyingPersons === 1 ? cfg.deemedOne : 0;
  const primaryMonths = params.includesSpouseWages ? input.dependentCarePrimaryStudentOrDisabledMonths : 0;
  const spouseMonths = params.includesSpouseWages ? input.dependentCareSpouseStudentOrDisabledMonths : 0;
  let primaryEarnedIncomeCents = Math.max(primaryActual, primaryMonths * deemedMonthlyCents);
  let spouseEarnedIncomeCents = Math.max(spouseActual, spouseMonths * deemedMonthlyCents);
  const overlap = primaryMonths + spouseMonths - 12;
  if (overlap > 0 && qualifyingPersons > 0) {
    const primaryWithoutOverlap = Math.max(primaryActual, (primaryMonths - overlap) * deemedMonthlyCents);
    const spouseWithoutOverlap = Math.max(spouseActual, (spouseMonths - overlap) * deemedMonthlyCents);
    if (Math.min(primaryEarnedIncomeCents, spouseWithoutOverlap) >= Math.min(primaryWithoutOverlap, spouseEarnedIncomeCents)) {
      spouseEarnedIncomeCents = spouseWithoutOverlap;
    } else {
      primaryEarnedIncomeCents = primaryWithoutOverlap;
    }
    warnings.push({
      code: "FORM_2441_OVERLAPPING_DEEMED_MONTHS",
      message:
        "Form 2441 allows deemed earned income for only one spouse per overlapping month. The estimate uses at most 12 months total. Confirm qualifying months and actual earnings by month before filing.",
    });
  }
  const earnedIncomeLimitCents = params.includesSpouseWages
    ? Math.min(primaryEarnedIncomeCents, spouseEarnedIncomeCents)
    : primaryEarnedIncomeCents;

  const dollarLimitCents = qualifyingPersons >= 2 ? cfg.twoLimit : qualifyingPersons === 1 ? cfg.oneLimit : 0;

  const exclLimitCents = form2441ExclusionLimitCents(params, input.dependentCareMfsException);
  const excludedEmployerBenefitsCents =
    qualifyingPersons > 0
      ? Math.min(employerDependentCareBenefitsCents, qualifyingExpensesCents, exclLimitCents, earnedIncomeLimitCents)
      : 0;
  const taxableEmployerBenefitsCents = Math.max(0, sumSafeCents([employerDependentCareBenefitsCents, -excludedEmployerBenefitsCents]));
  if (taxableEmployerBenefitsCents > 0) {
    warnings.push({
      code: "FORM_2441_TAXABLE_EMPLOYER_BENEFITS",
      message: `Taxable employer dependent care benefits: ${formatUsd(taxableEmployerBenefitsCents)}.`,
    });
  }

  const reducedDollarLimitCents = Math.max(0, sumSafeCents([dollarLimitCents, -excludedEmployerBenefitsCents]));
  const eligibleExpensesCents = mfsIneligible
    ? 0
    : Math.min(qualifyingExpensesCents - excludedEmployerBenefitsCents, reducedDollarLimitCents, earnedIncomeLimitCents);

  return {
    result: {
      qualifyingPersons,
      qualifyingExpensesCents,
      employerDependentCareBenefitsCents,
      excludedEmployerBenefitsCents,
      taxableEmployerBenefitsCents,
      dollarLimitCents,
      reducedDollarLimitCents,
      primaryEarnedIncomeCents,
      spouseEarnedIncomeCents,
      earnedIncomeLimitCents,
      eligibleExpensesCents,
      mfsIneligible,
    },
    warnings,
  };
}

export function limitForm2441Credit(
  benefits: Form2441Benefits | undefined,
  params: ReturnTaxParams,
  agiCents: number,
  taxAfterForeignCreditCents: number,
  { applyRationalRate }: LineMath,
): Form2441Result | undefined {
  if (!benefits) return undefined;
  const applicableRatePercent = computeForm2441RatePercent(agiCents, params.federal.form2441[params.filingStatus]);
  const tentativeCreditCents = applyRationalRate(benefits.eligibleExpensesCents, BigInt(applicableRatePercent), 100n);
  const creditCents = Math.min(tentativeCreditCents, Math.max(0, taxAfterForeignCreditCents));
  return { ...benefits, applicableRatePercent, tentativeCreditCents, creditCents };
}

export function calculateForm2441(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  amounts: Form2441Inputs,
  math: LineMath,
): { result?: Form2441Result; warnings: EngineWarning[] } {
  const { result, warnings } = evaluateForm2441Benefits(input, params, amounts, math);
  return { result: limitForm2441Credit(result, params, amounts.agiCents, amounts.taxAfterForeignCreditCents, math), warnings };
}
