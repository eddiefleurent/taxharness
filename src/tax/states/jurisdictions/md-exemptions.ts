import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../core/schemas.js";
import { isMdDependentTaxpayer } from "./md-local-credits.js";

export const MD_LARGE_SCHEDULE: Record<FilingStatus, boolean> = { single: false, mfs: false, hoh: true, mfj: true };

function exemptionPerFilerCents(agiCents: number, largeSchedule: boolean): number {
  const fullExemptionLimit = largeSchedule ? 150_000 : 100_000;
  if (agiCents <= d(fullExemptionLimit)) return d(3_200);
  if (agiCents <= d(fullExemptionLimit + 25_000)) return d(1_600);
  if (agiCents <= d(fullExemptionLimit + 50_000)) return d(800);
  return 0;
}

export function mdExemptionBreakdown(input: TaxReturnInputDraft, agiCents: number) {
  const filingStatus = input.filingStatus ?? "mfj";
  const joint = filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const filers = joint ? 2 : 1;
  const perFilerCents = exemptionPerFilerCents(agiCents, MD_LARGE_SCHEDULE[filingStatus]);
  const regularCount = filers - Number(isMdDependentTaxpayer(input));
  const seniorDependents = (input.federalDependentCredits?.dependents ?? []).filter((dep) => {
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : (input.taxYear ?? 0) - dep.eicDetails.birthYear);
    return age !== undefined && age >= 65;
  }).length;
  const dependentExemptions = (input.federalDependentCredits?.dependents?.length ?? 0) + seniorDependents;
  const seniorFilers = Number(isPrimaryAtLeastAge(input, 65)) + Number(joint && isSpouseAtLeastAge(input, 65));
  const blindFilers = Number(input.primaryBlind === true) + Number(joint && input.spouseBlind === true);
  const ageBlindCount = seniorFilers + blindFilers;
  const regularCents = perFilerCents * regularCount;
  const ageBlindCents = d(1_000) * ageBlindCount;
  const dependentCents = perFilerCents * dependentExemptions;
  return {
    regularCount,
    regularCents,
    ageBlindCount,
    ageBlindCents,
    dependentExemptions,
    dependentCents,
    totalCount: regularCount + ageBlindCount + dependentExemptions,
    totalCents: sumSafeCents([regularCents, ageBlindCents, dependentCents]),
  };
}
