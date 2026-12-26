import type { EngineWarning } from "./core/engine-warning.js";
import { taxParamsFor } from "./core/params.js";
import type { FilingStatus, TaxReturnInput } from "./core/schemas.js";

const REQUIRES_QUALIFYING_PERSON: Record<FilingStatus, boolean> = { single: false, mfj: false, hoh: true, mfs: false };

export function filterNonJointScheduleK1s(input: TaxReturnInput, includesSpouse: boolean): TaxReturnInput {
  if (includesSpouse || !input.scheduleK1s) return input;
  return { ...input, scheduleK1s: input.scheduleK1s.filter((k1) => k1.owner !== "spouse") };
}

export function withRawScheduleK1sForWarnings(
  sourceInput: TaxReturnInput,
  rawScheduleK1s: TaxReturnInput["scheduleK1s"],
  includesSpouse: boolean,
): TaxReturnInput {
  if (includesSpouse || !rawScheduleK1s) return sourceInput;
  return { ...sourceInput, scheduleK1s: rawScheduleK1s };
}

function hasRecordedQualifyingPerson(input: TaxReturnInput): boolean {
  return (
    (input.federalDependentCredits?.dependents?.length ?? 0) > 0 ||
    (input.dependentCareQualifyingPersons ?? 0) > 0 ||
    (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) > 0 ||
    (input.form8962?.familySize ?? 0) > 1 ||
    (input.ncQualifyingChildCount ?? 0) > 0
  );
}

export function filingConsistencyWarnings(input: TaxReturnInput): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const confirmedEmptyDependents =
    input.federalDependentCredits?.dependents !== undefined && input.federalDependentCredits.dependents.length === 0;
  if (REQUIRES_QUALIFYING_PERSON[input.filingStatus] && confirmedEmptyDependents && !hasRecordedQualifyingPerson(input)) {
    warnings.push({
      code: "HOH_NO_QUALIFYING_PERSON",
      message:
        "Head of household requires a qualifying person, and no dependent or qualifying person is recorded on this return. Add your dependent, switch filingStatus to single, or confirm a non-dependent qualifying child (such as under Form 8332).",
      target: { section: "review-section-dependents" },
    });
  }
  if (
    params.federal.passiveRentalAllowance.requiresLivingApart &&
    input.mfsLivedApartAllYear === false &&
    input.scheduleEMfsLivedApartAllYear === true
  ) {
    warnings.push({
      code: "MFS_LIVED_APART_CONFLICT",
      message:
        "mfsLivedApartAllYear is false while scheduleEMfsLivedApartAllYear is true. Set both fields to agree on whether you lived apart from your spouse for the entire year.",
      target: { section: "review-section-tech" },
    });
  }
  return warnings;
}
