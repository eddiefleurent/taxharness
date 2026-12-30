import type { FederalDependent, FederalDependentCreditsInput, TaxReturnInputDraft } from "./core/schemas.js";
import { effectiveForm8962 } from "./form-1095a-coverage.js";

export type Form8962ReadinessIssue = "part_iv_v" | "incomplete";

type ScheduleEicChildDetails = NonNullable<FederalDependent["eicDetails"]>;

function scheduleEicChildMissingFields(d: ScheduleEicChildDetails | undefined, taxYear: number): string[] {
  if (!d) return ["eicDetails"];
  const missing: string[] = [];
  if (!d.firstName?.trim()) missing.push("firstName");
  if (!d.lastName?.trim()) missing.push("lastName");
  if (!/^\d{3}-?\d{2}-?\d{4}$/.test(d.ssn ?? "")) missing.push("ssn");
  if (d.birthYear === undefined || d.birthYear > taxYear) missing.push("birthYear");
  if (!d.relationship?.trim()) missing.push("relationship");
  if (d.monthsInUs === undefined || d.monthsInUs < 7) missing.push("monthsInUs");
  if (d.youngerChild === undefined) {
    missing.push("youngerChild");
  } else if (d.youngerChild) {
    if (d.birthYear !== undefined && d.birthYear <= taxYear - 19) missing.push("youngerChild");
  } else {
    const studentQualifies = d.studentUnder24 === true && d.birthYear !== undefined && d.birthYear > taxYear - 24;
    const disabledQualifies = d.studentUnder24 === false && d.disabled === true;
    if (!studentQualifies && !disabledQualifies) {
      missing.push("youngerChild");
      if (d.studentUnder24 === undefined) missing.push("studentUnder24");
      else if (d.studentUnder24 === false && d.disabled !== true) missing.push("disabled");
      else if (d.studentUnder24 === true && d.birthYear !== undefined && d.birthYear <= taxYear - 24) missing.push("studentUnder24");
    }
  }
  return missing;
}

function scheduleEicChildCandidates(input: TaxReturnInputDraft | undefined) {
  return (input?.federalDependentCredits?.dependents ?? [])
    .map((dependent, dependentIndex) => ({ dependentIndex, details: dependent.eicDetails }))
    .filter((entry) => entry.details?.qualifyingForEic === true);
}

export function isScheduleEicComplete(input: TaxReturnInputDraft | undefined, taxYear: number, fallbackQualifyingCount = 0): boolean {
  const qualifyingCount = input?.earnedIncomeCredit?.qualifyingChildrenCount ?? fallbackQualifyingCount;
  if (qualifyingCount <= 0) return true;
  const count = Math.min(3, qualifyingCount);
  const candidates = scheduleEicChildCandidates(input);
  if (!(qualifyingCount > 3 ? candidates.length >= 3 : candidates.length === qualifyingCount)) return false;
  return candidates.slice(0, count).every((candidate) => scheduleEicChildMissingFields(candidate.details, taxYear).length === 0);
}

export function missingScheduleEicDetailsMessage(
  input: TaxReturnInputDraft | undefined,
  taxYear: number,
  fallbackQualifyingCount = 0,
): string {
  const qualifyingCount = input?.earnedIncomeCredit?.qualifyingChildrenCount ?? fallbackQualifyingCount;
  const checkCount = Math.min(3, Math.max(0, qualifyingCount));
  const candidates = scheduleEicChildCandidates(input);
  const issues: string[] = [];
  const hasEnough = qualifyingCount > 3 ? candidates.length >= 3 : candidates.length === qualifyingCount;
  if (!hasEnough) {
    const expected = qualifyingCount > 3 ? "at least 3" : String(qualifyingCount);
    issues.push(`expected ${expected} qualifying child(ren) with eicDetails.qualifyingForEic=true, found ${candidates.length}`);
  }
  for (const candidate of candidates.slice(0, checkCount)) {
    const missing = scheduleEicChildMissingFields(candidate.details, taxYear);
    if (missing.length > 0) {
      issues.push(`federalDependentCredits.dependents[${candidate.dependentIndex}].eicDetails missing/invalid ${missing.join(", ")}`);
    }
  }
  if (issues.length === 0) return "Schedule EIC is missing required qualifying child details. Complete Schedule EIC details before filing.";
  return `Schedule EIC is missing required qualifying child details: ${issues.join("; ")}. Complete Schedule EIC details before filing.`;
}

type Form8863StudentDraft = NonNullable<TaxReturnInputDraft["form8863"]>["students"][number];

function isClaimedForm8863Student(student: Form8863StudentDraft): boolean {
  return student.qualifiedExpensesCents > 0 && (student.creditType === "llc" || student.meetsAotcEligibility !== false);
}

export function claimedForm8863Students(input: TaxReturnInputDraft | undefined) {
  return (input?.form8863?.students ?? []).filter(isClaimedForm8863Student);
}

function form8863StudentMissingFields(student: Form8863StudentDraft | undefined): string[] {
  if (!student) return ["details"];
  const d = student.details ?? {};
  const missing: string[] = [];
  if (!d.name?.trim()) missing.push("details.name");
  if (!/^\d{9}$/.test((d.ssn ?? "").replace(/-/g, ""))) missing.push("details.ssn");
  if (!d.institution?.trim()) missing.push("details.institution");
  if (!d.address?.trim()) missing.push("details.address");
  if (d.noSecondInstitution !== true) {
    missing.push(d.noSecondInstitution === false ? "details.noSecondInstitution (must be true)" : "details.noSecondInstitution");
  }
  if (d.received1098T === undefined) missing.push("details.received1098T");
  if (d.prior1098TBox7 === undefined) missing.push("details.prior1098TBox7");
  const needsEin = student.creditType === "aotc" || d.received1098T === true || d.prior1098TBox7 === true;
  if (needsEin && !/^\d{9}$/.test((d.ein ?? "").replace(/-/g, ""))) missing.push("details.ein");
  if (student.creditType === "aotc") {
    if (d.fourPriorYears !== false) missing.push("details.fourPriorYears (must be false for aotc)");
    if (d.halfTime !== true) missing.push("details.halfTime (must be true for aotc)");
    if (d.completedFourYears !== false) missing.push("details.completedFourYears (must be false for aotc)");
    if (d.felony !== false) missing.push("details.felony (must be false for aotc)");
  } else {
    if (d.fourPriorYears === undefined) missing.push("details.fourPriorYears");
    else if (!d.fourPriorYears) {
      if (d.halfTime === undefined) missing.push("details.halfTime");
      else if (d.halfTime) {
        if (d.completedFourYears === undefined) missing.push("details.completedFourYears");
        else if (!d.completedFourYears) {
          if (d.felony === undefined) missing.push("details.felony");
          else if (!d.felony) missing.push("creditType (use aotc when eligible)");
        }
      }
    }
  }
  return missing;
}

export function isForm8863StudentComplete(student: Form8863StudentDraft | undefined): boolean {
  return !!student && !!student.details && form8863StudentMissingFields(student).length === 0;
}

export function isForm8863Complete(input: TaxReturnInputDraft | undefined): boolean {
  const students = claimedForm8863Students(input);
  return students.length > 0 && students.every((student) => isForm8863StudentComplete(student));
}

export function missingForm8863DetailsMessage(input: TaxReturnInputDraft | undefined): string {
  const missing = (input?.form8863?.students ?? []).flatMap((student, index) => {
    if (!isClaimedForm8863Student(student)) return [];
    const fields = form8863StudentMissingFields(student);
    return fields.length > 0 ? [`form8863.students[${index}]: missing ${fields.join(", ")}`] : [];
  });
  return missing.length > 0
    ? `Form 8863 is missing required Part III student, school, or eligibility details: ${missing.join("; ")}. Complete Form 8863 details before filing.`
    : "Form 8863 is missing required Part III student, school, or eligibility details for one or more claimed students. Complete Form 8863 details before filing.";
}

export function form8962ReadinessIssue(input: TaxReturnInputDraft | undefined): Form8962ReadinessIssue | null {
  const data = effectiveForm8962(input);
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

export function areForm1040DependentsPrefilled(dependents: readonly FederalDependent[]): boolean {
  return (
    dependents.length > 0 &&
    dependents.length <= 4 &&
    dependents.every((d) => {
      const e = d.eicDetails;
      const ssnDigits = (e?.ssn ?? "").replace(/[-\s]/g, "").trim();
      return Boolean(e?.firstName?.trim() && e?.lastName?.trim() && /^\d{9}$/.test(ssnDigits) && e?.relationship?.trim());
    })
  );
}
