import type { EngineWarning } from "./core/engine-warning.js";
import { individualBreaksParamsFor } from "./core/individual-breaks-params.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { Form8815Input } from "./core/schemas-individual-breaks.js";
import { ratioPhaseoutCents, taperRoundingFor } from "./core/tapers.js";

export interface Form8815Result {
  totalProceedsCents: number;
  interestRedeemedCents: number;
  qualifiedHigherEducationExpensesCents: number;
  nontaxableEducationalBenefitsCents: number;
  netQualifiedExpensesCents: number;
  tentativeExclusionCents: number;
  magiCents: number;
  phaseoutStartCents: number;
  phaseoutEndCents: number;
  phaseoutReductionCents: number;
  excludableInterestCents: number;
  appliedExclusionCents: number;
  disallowedReason?: "married_filing_separately" | "owner_under_age_24";
}

interface Form8815Evaluation {
  result: Form8815Result;
  warnings: EngineWarning[];
}

export function calculateForm8815(
  input: Form8815Input | undefined,
  params: ReturnTaxParams,
  magiBeforeStudentLoanCents: number,
  taxableInterestBeforeExclusionCents: number,
  math: LineMath,
  section911AddBackCents?: number,
  adoptionExclusionAddBackCents?: number,
  territoryAddBackCents = 0,
): Form8815Evaluation | undefined {
  if (!input) return undefined;
  const warnings: EngineWarning[] = [];
  const { line, roundRational } = math;
  const phaseout = individualBreaksParamsFor(params.taxYear).form8815Phaseout[
    params.isQualifyingSurvivingSpouse ? "single" : params.filingStatus
  ];

  const totalProceedsCents = line(input.totalProceedsCents);
  const rawInterestRedeemedCents = line(input.interestRedeemedCents);
  const interestRedeemedCents = Math.min(rawInterestRedeemedCents, totalProceedsCents);
  const qualifiedHigherEducationExpensesCents = line(input.qualifiedHigherEducationExpensesCents);
  const nontaxableEducationalBenefitsCents = line(input.nontaxableEducationalBenefitsCents);
  const netQualifiedExpensesCents = Math.max(0, sumSafeCents([qualifiedHigherEducationExpensesCents, -nontaxableEducationalBenefitsCents]));

  const resolvedSection911Cents =
    section911AddBackCents !== undefined
      ? section911AddBackCents
      : sumSafeCents([line(input.foreignEarnedIncomeExclusionCents), line(input.foreignHousingExclusionOrDeductionCents)]);
  const resolvedAdoptionCents =
    adoptionExclusionAddBackCents !== undefined ? adoptionExclusionAddBackCents : line(input.excludedEmployerAdoptionBenefitsCents);
  const magiCents = Math.max(
    0,
    sumSafeCents([magiBeforeStudentLoanCents, resolvedSection911Cents, territoryAddBackCents, resolvedAdoptionCents]),
  );

  const base = {
    totalProceedsCents,
    interestRedeemedCents,
    qualifiedHigherEducationExpensesCents,
    nontaxableEducationalBenefitsCents,
    netQualifiedExpensesCents,
    magiCents,
    phaseoutStartCents: phaseout?.startCents ?? 0,
    phaseoutEndCents: phaseout?.endCents ?? 0,
  };

  if (!phaseout) {
    warnings.push({
      code: "FORM_8815_MFS_INELIGIBLE",
      message: "Form 8815 savings bond interest exclusion is not available for Married Filing Separately.",
    });
    return {
      result: {
        ...base,
        tentativeExclusionCents: 0,
        phaseoutReductionCents: 0,
        excludableInterestCents: 0,
        appliedExclusionCents: 0,
        disallowedReason: "married_filing_separately",
      },
      warnings,
    };
  }

  if (!input.ownerAge24BeforeIssue) {
    warnings.push({
      code: "FORM_8815_OWNER_AGE_24_REQUIRED",
      message: "Form 8815 requires the bond owner to be age 24 or older before the bond's issue date; exclusion is $0.",
    });
    return {
      result: {
        ...base,
        tentativeExclusionCents: 0,
        phaseoutReductionCents: 0,
        excludableInterestCents: 0,
        appliedExclusionCents: 0,
        disallowedReason: "owner_under_age_24",
      },
      warnings,
    };
  }

  const tentativeExclusionCents =
    totalProceedsCents <= 0 || interestRedeemedCents <= 0 || netQualifiedExpensesCents <= 0
      ? 0
      : netQualifiedExpensesCents >= totalProceedsCents
        ? interestRedeemedCents
        : roundRational(BigInt(interestRedeemedCents) * BigInt(netQualifiedExpensesCents), BigInt(totalProceedsCents));

  const excludableInterestCents = ratioPhaseoutCents({
    maxCents: tentativeExclusionCents,
    floorCents: 0,
    incomeCents: magiCents,
    startCents: phaseout.startCents,
    rangeCents: sumSafeCents([phaseout.endCents, -phaseout.startCents]),
    rounding: taperRoundingFor(math),
    basis: "reduction",
  });
  const phaseoutReductionCents = sumSafeCents([tentativeExclusionCents, -excludableInterestCents]);
  const appliedExclusionCents = Math.min(excludableInterestCents, Math.max(0, taxableInterestBeforeExclusionCents));

  if (excludableInterestCents > appliedExclusionCents) {
    warnings.push({
      code: "FORM_8815_CAPPED_AT_TAXABLE_INTEREST",
      message: `Form 8815 excludable interest (${formatUsd(excludableInterestCents)}) exceeded reported taxable interest and was capped at ${formatUsd(appliedExclusionCents)}.`,
    });
  }

  return { result: { ...base, tentativeExclusionCents, phaseoutReductionCents, excludableInterestCents, appliedExclusionCents }, warnings };
}

export function form8815InputWithKnownAge(
  input: { form8815?: Form8815Input; primaryAge?: number; spouseAge?: number },
  includesSpouse: boolean,
): Form8815Input | undefined {
  if (!input.form8815) return undefined;
  const under24 = includesSpouse
    ? input.primaryAge !== undefined && input.primaryAge < 24 && input.spouseAge !== undefined && input.spouseAge < 24
    : input.primaryAge !== undefined && input.primaryAge < 24;
  return under24 ? { ...input.form8815, ownerAge24BeforeIssue: false } : input.form8815;
}

export function applyForm8815Exclusion(
  input: Form8815Input | undefined,
  params: ReturnTaxParams,
  magiBeforeStudentLoanCents: number,
  interest: { taxableInterestCents: number; usTreasuryInterestCents: number },
  totalIncomeCents: number,
  math: LineMath,
  section911AddBackCents?: number,
  adoptionExclusionAddBackCents?: number,
  territoryAddBackCents = 0,
) {
  const evaluated = calculateForm8815(
    input,
    params,
    magiBeforeStudentLoanCents,
    interest.taxableInterestCents,
    math,
    section911AddBackCents,
    adoptionExclusionAddBackCents,
    territoryAddBackCents,
  );
  const applied = evaluated?.result.appliedExclusionCents ?? 0;
  return {
    form8815: evaluated?.result,
    warnings: evaluated?.warnings ?? [],
    taxableInterestCents: sumSafeCents([interest.taxableInterestCents, -applied]),
    usTreasuryInterestCents: sumSafeCents([interest.usTreasuryInterestCents, -Math.min(interest.usTreasuryInterestCents, applied)]),
    totalIncomeCents: sumSafeCents([totalIncomeCents, -applied]),
  };
}
