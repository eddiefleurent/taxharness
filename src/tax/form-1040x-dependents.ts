import type { FederalDependent, TaxReturnInput } from "./core/schemas.js";
import type { Federal1040Result } from "./results.js";

export interface AmendmentDependentRow {
  originalCount: number;
  changeCount: number;
  correctedCount: number;
}

export interface AmendmentDependentLine30Flags {
  livedWithYouMoreThanHalfYear: boolean;
  livedInUsMoreThanHalfYear: boolean;
  fullTimeStudent: boolean;
  permanentlyDisabled: boolean;
  childTaxCredit: boolean;
  creditForOtherDependents: boolean;
}

export interface AmendmentDependents {
  changed?: boolean;
  children: AmendmentDependentRow;
  other: AmendmentDependentRow;
  moreThanFour: boolean;
  line30?: AmendmentDependentLine30Flags[];
}

function isDependentChildLivingWithTaxpayer(dependent: FederalDependent): boolean {
  if (dependent.qualifyingChildUnder17 === true) return true;
  if (dependent.eicDetails?.qualifyingForEic === true) return true;
  return dependent.eicDetails?.monthsInUs !== undefined && dependent.eicDetails.monthsInUs > 6;
}

function countDependents(input: TaxReturnInput): { children: number; other: number; total: number } {
  const list = input.federalDependentCredits?.dependents ?? [];
  let children = 0;
  let other = 0;
  for (const dep of list) {
    if (isDependentChildLivingWithTaxpayer(dep)) children += 1;
    else other += 1;
  }
  return { children, other, total: list.length };
}

function normalizeDependent(dep: FederalDependent) {
  return {
    qualifyingChildUnder17: dep.qualifyingChildUnder17 ?? null,
    meetsCitizenshipRequirement: dep.meetsCitizenshipRequirement ?? null,
    tin: dep.tin ?? null,
    age: dep.age ?? null,
    isDisabled: dep.isDisabled ?? null,
    adoptedInTaxYear: dep.adoptedInTaxYear ?? null,
    eicDetails: dep.eicDetails
      ? {
          firstName: dep.eicDetails.firstName ?? null,
          lastName: dep.eicDetails.lastName ?? null,
          ssn: dep.eicDetails.ssn ?? null,
          birthYear: dep.eicDetails.birthYear ?? null,
          relationship: dep.eicDetails.relationship ?? null,
          monthsInUs: dep.eicDetails.monthsInUs ?? null,
          youngerChild: dep.eicDetails.youngerChild ?? null,
          studentUnder24: dep.eicDetails.studentUnder24 ?? null,
          disabled: dep.eicDetails.disabled ?? null,
          qualifyingForEic: dep.eicDetails.qualifyingForEic ?? null,
        }
      : null,
  };
}

function dependentLine30Flags(
  dep: FederalDependent,
  creditClass: Federal1040Result["dependentCredits"]["dependentClasses"][number] | undefined,
): AmendmentDependentLine30Flags {
  const livedInUsMoreThanHalfYear = dep.eicDetails?.monthsInUs !== undefined && dep.eicDetails.monthsInUs > 6;
  return {
    livedWithYouMoreThanHalfYear: isDependentChildLivingWithTaxpayer(dep),
    livedInUsMoreThanHalfYear,
    fullTimeStudent: dep.eicDetails?.studentUnder24 === true,
    permanentlyDisabled: dep.isDisabled === true || dep.eicDetails?.disabled === true,
    childTaxCredit: creditClass === "ctc",
    creditForOtherDependents: creditClass === "odc",
  };
}

export function computeDependents(
  baseline: TaxReturnInput,
  corrected: TaxReturnInput,
  beforeClasses: readonly string[],
  after: Federal1040Result,
): AmendmentDependents {
  const origList = baseline.federalDependentCredits?.dependents ?? [];
  const nextList = corrected.federalDependentCredits?.dependents ?? [];
  const afterClasses = after.dependentCredits.dependentClasses;
  const changed =
    origList.length !== nextList.length ||
    origList.some((dep, index) => {
      const nextDep = nextList[index];
      return !nextDep || JSON.stringify(normalizeDependent(dep)) !== JSON.stringify(normalizeDependent(nextDep));
    }) ||
    beforeClasses.length !== afterClasses.length ||
    beforeClasses.some((creditClass, index) => creditClass !== afterClasses[index]);
  const orig = countDependents(baseline);
  const next = countDependents(corrected);
  return {
    changed,
    children: { originalCount: orig.children, changeCount: next.children - orig.children, correctedCount: next.children },
    other: { originalCount: orig.other, changeCount: next.other - orig.other, correctedCount: next.other },
    moreThanFour: next.total > 4,
    line30: nextList.map((dep, index) => dependentLine30Flags(dep, afterClasses[index])),
  };
}
