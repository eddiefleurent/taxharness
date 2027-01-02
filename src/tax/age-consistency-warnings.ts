import type { EngineWarning } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { sumW2Box12CodeByOwner } from "./core/w2-box12-evidence.js";

function checkDependentUnder17(input: TaxReturnInput): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  (input.federalDependentCredits?.dependents ?? []).forEach((dep, index) => {
    if (dep.qualifyingChildUnder17 !== true) return;
    const birthAge = dep.eicDetails?.birthYear !== undefined ? sumSafeCents([input.taxYear, -dep.eicDetails.birthYear]) : undefined;
    const conflictingAge =
      dep.age !== undefined && dep.age >= 17 ? dep.age : birthAge !== undefined && birthAge >= 17 ? birthAge : undefined;
    if (conflictingAge === undefined) return;
    warnings.push({
      code: "DEPENDENT_AGE_CONTRADICTS_UNDER_17",
      message: `Dependent ${index + 1} has age ${conflictingAge} at year-end, which contradicts qualifyingChildUnder17: true. Set qualifyingChildUnder17 to false or correct the dependent's age or birthYear.`,
      target: { section: "review-section-dependents" },
    });
  });
  return warnings;
}

function checkOwnerAgeFlags(
  label: "primary" | "spouse",
  returnAge: number | undefined,
  hsaAge55: boolean | undefined,
  obbbAge65: boolean | undefined,
  iraEntry: { age?: number; age50OrOlder?: boolean } | undefined,
  qcdEntry: { age70HalfOrOlder?: boolean } | undefined,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const ageField = label === "primary" ? "primaryAge" : "spouseAge";
  if (returnAge !== undefined && returnAge < 55 && hsaAge55 === true) {
    warnings.push({
      code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
      message: `${ageField} (${returnAge}) contradicts the HSA age 55+ catch-up flag. Correct ${ageField} or set the HSA age55OrOlder flag to false.`,
      target: { section: "review-section-breaks" },
    });
  }
  if (returnAge !== undefined && returnAge < 65 && obbbAge65 === true) {
    warnings.push({
      code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
      message: `${ageField} (${returnAge}) contradicts the OBBB age 65+ senior deduction flag. Correct ${ageField} or set the OBBB age65OrOlder flag to false.`,
      target: { section: "review-section-obbb" },
    });
  }
  if (iraEntry) {
    if (returnAge !== undefined && iraEntry.age !== undefined && iraEntry.age !== returnAge) {
      warnings.push({
        code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
        message: `${ageField} (${returnAge}) disagrees with iraDeduction.${label}.age (${iraEntry.age}). Correct the conflicting age field.`,
        target: { section: "review-section-breaks" },
      });
    }
    if (returnAge !== undefined && iraEntry.age50OrOlder !== undefined && iraEntry.age50OrOlder !== returnAge >= 50) {
      warnings.push({
        code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
        message: `${ageField} (${returnAge}) contradicts iraDeduction.${label}.age50OrOlder (${String(iraEntry.age50OrOlder)}). Correct ${ageField} or the IRA age flag.`,
        target: { section: "review-section-breaks" },
      });
    } else if (iraEntry.age !== undefined && iraEntry.age50OrOlder !== undefined && iraEntry.age50OrOlder !== iraEntry.age >= 50) {
      warnings.push({
        code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
        message: `iraDeduction.${label}.age (${iraEntry.age}) contradicts iraDeduction.${label}.age50OrOlder (${String(iraEntry.age50OrOlder)}). Correct the conflicting IRA age fields.`,
        target: { section: "review-section-breaks" },
      });
    }
  }
  if (returnAge !== undefined && qcdEntry?.age70HalfOrOlder !== undefined) {
    const impossibleTrue = returnAge <= 69 && qcdEntry.age70HalfOrOlder === true;
    const impossibleFalse = returnAge >= 72 && qcdEntry.age70HalfOrOlder === false;
    if (impossibleTrue || impossibleFalse) {
      warnings.push({
        code: "AGE_FLAG_CONTRADICTS_RETURN_AGE",
        message: `${ageField} (${returnAge}) contradicts qcd.${label}.age70HalfOrOlder (${String(qcdEntry.age70HalfOrOlder)}). Correct ${ageField} or the QCD age flag.`,
        target: { section: "review-section-breaks" },
      });
    }
  }
  return warnings;
}

function checkHsaMedicare(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const checkOwner = (
    owner: "primary" | "spouse",
    age: number | undefined,
    directCents: number,
    medicareStartMonth: number | undefined,
    eligibleMonths: number,
  ) => {
    if (age === undefined || age < 65 || medicareStartMonth !== undefined || eligibleMonths <= 0) return;
    const hasSsa = input.ssa1099s.some((s) => (s.recipient ?? "primary") === owner && s.box5NetBenefitsCents > 0);
    if (!hasSsa) return;
    const hasHsaContrib = directCents > 0 || sumW2Box12CodeByOwner(input.w2s, owner, "W") > 0;
    if (!hasHsaContrib) return;
    const monthField = owner === "primary" ? "hsa.medicareStartMonth" : "hsa.spouseMedicareStartMonth";
    warnings.push({
      code: "HSA_MEDICARE_ENROLLMENT_UNCONFIRMED",
      message: `${owner === "primary" ? "Primary filer" : "Spouse"} is age ${age} and receives Social Security benefits, which generally triggers Medicare Part A enrollment and zeroes the HSA limit from the enrollment month. Enter ${monthField} (or set eligibleMonths to 0), or confirm that Medicare did not apply.`,
      target: { section: "review-section-breaks" },
    });
  };
  checkOwner(
    "primary",
    input.primaryAge,
    input.hsa?.directContributionsCents ?? 0,
    input.hsa?.medicareStartMonth,
    input.hsa?.eligibleMonths ?? 12,
  );
  if (includesSpouse) {
    checkOwner(
      "spouse",
      input.spouseAge,
      input.hsa?.spouseDirectContributionsCents ?? 0,
      input.hsa?.spouseMedicareStartMonth,
      input.hsa?.spouseCoverage === "none" ? 0 : (input.hsa?.spouseEligibleMonths ?? 12),
    );
  }
  return warnings;
}

export function ageConsistencyWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  const warnings: EngineWarning[] = [
    ...checkDependentUnder17(input),
    ...checkOwnerAgeFlags(
      "primary",
      input.primaryAge,
      input.hsa?.age55OrOlder,
      input.obbbDeductions?.primaryAge65OrOlder,
      input.iraDeduction?.primary,
      input.qcd?.primary,
    ),
    ...(includesSpouse
      ? checkOwnerAgeFlags(
          "spouse",
          input.spouseAge,
          input.hsa?.spouseAge55OrOlder,
          input.obbbDeductions?.spouseAge65OrOlder,
          input.iraDeduction?.spouse,
          input.qcd?.spouse,
        )
      : []),
    ...checkHsaMedicare(input, includesSpouse),
  ];
  return warnings;
}
