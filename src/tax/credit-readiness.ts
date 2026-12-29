import type { FederalDependent, FederalDependentCreditsInput, TaxReturnInputDraft } from "./core/schemas.js";

export type Form8962ReadinessIssue = "part_iv_v" | "incomplete";

export function isScheduleEicComplete(input: TaxReturnInputDraft | undefined, taxYear: number, fallbackQualifyingCount = 0): boolean {
  const qualifyingCount = input?.earnedIncomeCredit?.qualifyingChildrenCount ?? fallbackQualifyingCount;
  if (qualifyingCount <= 0) return true;
  const count = Math.min(3, qualifyingCount);
  const children = (input?.federalDependentCredits?.dependents ?? []).map((d) => d.eicDetails).filter((d) => d?.qualifyingForEic === true);
  if (!(qualifyingCount > 3 ? children.length >= 3 : children.length === qualifyingCount)) return false;
  return children
    .slice(0, count)
    .every(
      (d) =>
        !!d &&
        !!d.firstName?.trim() &&
        !!d.lastName?.trim() &&
        /^\d{3}-?\d{2}-?\d{4}$/.test(d.ssn ?? "") &&
        d.birthYear !== undefined &&
        d.birthYear <= taxYear &&
        !!d.relationship?.trim() &&
        d.monthsInUs !== undefined &&
        d.monthsInUs >= 7 &&
        d.youngerChild !== undefined &&
        ((d.youngerChild && d.birthYear > taxYear - 19) ||
          (!d.youngerChild &&
            d.studentUnder24 !== undefined &&
            ((d.studentUnder24 === true && d.birthYear > taxYear - 24) || (d.studentUnder24 === false && d.disabled === true)))),
    );
}

export function claimedForm8863Students(input: TaxReturnInputDraft | undefined) {
  return (input?.form8863?.students ?? []).filter(
    (student) => student.qualifiedExpensesCents > 0 && (student.creditType === "llc" || student.meetsAotcEligibility !== false),
  );
}

export function isForm8863StudentComplete(student: NonNullable<TaxReturnInputDraft["form8863"]>["students"][number] | undefined): boolean {
  const d = student?.details;
  if (!student || !d) return false;
  return (
    !!d.name?.trim() &&
    /^\d{9}$/.test((d.ssn ?? "").replace(/-/g, "")) &&
    !!d.institution?.trim() &&
    !!d.address?.trim() &&
    d.noSecondInstitution === true &&
    d.received1098T !== undefined &&
    d.prior1098TBox7 !== undefined &&
    (!(student.creditType === "aotc" || d.received1098T || d.prior1098TBox7) || /^\d{9}$/.test((d.ein ?? "").replace(/-/g, ""))) &&
    d.fourPriorYears !== undefined &&
    (d.fourPriorYears ||
      (d.halfTime !== undefined &&
        (!d.halfTime || (d.completedFourYears !== undefined && (d.completedFourYears || d.felony !== undefined))))) &&
    (student.creditType !== "llc" ||
      d.fourPriorYears === true ||
      d.halfTime === false ||
      d.completedFourYears === true ||
      d.felony === true) &&
    (student.creditType !== "aotc" ||
      (d.fourPriorYears === false && d.halfTime === true && d.completedFourYears === false && d.felony === false))
  );
}

export function isForm8863Complete(input: TaxReturnInputDraft | undefined): boolean {
  const students = claimedForm8863Students(input);
  return students.length > 0 && students.every((student) => isForm8863StudentComplete(student));
}

export function form8962ReadinessIssue(input: TaxReturnInputDraft | undefined): Form8962ReadinessIssue | null {
  const data = input?.form8962;
  if (!data) return "incomplete";
  const hasMonths = Array.isArray(data.months) && data.months.length >= 1 && data.months.length <= 12;
  const hasAnnual = data.annual !== undefined;
  const wantsPartIV = data.sharedPolicyAllocation === true || (data.sharedPolicyAllocations?.length ?? 0) > 0;
  const wantsPartV = data.alternativeMarriageCalculation === true || data.alternativeMarriageYear !== undefined;
  if ((wantsPartIV || wantsPartV) && !hasMonths) return "part_iv_v";
  if (wantsPartIV) {
    const allocs = data.sharedPolicyAllocations ?? [];
    const monthsList = allocs.map((a) => a.month);
    const hasDuplicates = new Set(monthsList).size !== monthsList.length;
    if (hasDuplicates) return "part_iv_v";
    if (data.sharedPolicyAllocation === true && hasMonths) {
      const covered = new Set(monthsList);
      for (let m = 1; m <= (data.months?.length ?? 0); m++) if (!covered.has(m)) return "part_iv_v";
    }
  }
  if (wantsPartV && data.alternativeMarriageCalculation === true && data.alternativeMarriageYear === undefined) return "part_iv_v";
  if (!hasAnnual && !hasMonths) return "incomplete";
  return null;
}

type FilerTin = NonNullable<FederalDependentCreditsInput["primaryTin"]> | undefined;

export function missingTaxpayerTinMessage(primaryTin: FilerTin, spouseTin: FilerTin, includesSpouse: boolean): string {
  const fields = [
    primaryTin === undefined ? "federalDependentCredits.primaryTin" : "",
    includesSpouse && spouseTin === undefined ? "federalDependentCredits.spouseTin" : "",
  ].filter(Boolean);
  return `Confirm the taxpayer identification eligibility of everyone filing this return: set ${fields.join(" and ")}.`;
}

function missingFactFields(dependent: Partial<FederalDependent>, filerCouldHaveWorkSsn: boolean): string[] {
  const { tin, meetsCitizenshipRequirement, qualifyingChildUnder17 } = dependent;
  if (tin === "none" || meetsCitizenshipRequirement === false) return [];
  const needsAge = filerCouldHaveWorkSsn && (tin === undefined || tin === "work_ssn") && qualifyingChildUnder17 === undefined;
  return [
    tin === undefined ? "tin" : "",
    meetsCitizenshipRequirement === undefined ? "meetsCitizenshipRequirement" : "",
    needsAge ? "qualifyingChildUnder17" : "",
  ].filter(Boolean);
}

export function missingDependentFactsMessage(dependents: readonly Partial<FederalDependent>[], filerCouldHaveWorkSsn: boolean): string {
  const missing = dependents.flatMap((dependent, index) => {
    const fields = missingFactFields(dependent, filerCouldHaveWorkSsn);
    return fields.length > 0 ? [`dependent ${index + 1} (${fields.join(", ")})`] : [];
  });
  return missing.length > 0 ? `Complete the eligibility facts for ${missing.join("; ")}.` : "";
}
