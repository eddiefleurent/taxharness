import type { EngineWarning, WarningTarget, WarningTargetGroup } from "./core/engine-warning.js";
import { miscOwner, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";

interface ExcludedCategory {
  label: string;
  count: number;
  target: WarningTarget;
}

function excludedCategory<T>(
  rows: readonly T[],
  isSpouse: (row: T) => boolean,
  label: string,
  targetForIndex: (index: number) => WarningTarget,
): ExcludedCategory | undefined {
  let count = 0;
  let firstIndex = -1;
  rows.forEach((row, index) => {
    if (!isSpouse(row)) return;
    if (firstIndex < 0) firstIndex = index;
    count += 1;
  });
  if (count === 0) return undefined;
  return { label, count, target: targetForIndex(firstIndex) };
}

function ownerFieldTarget(group: WarningTargetGroup): (index: number) => WarningTarget {
  return (index) => ({ group, index, field: "owner" });
}

export function nonJointSpouseWarnings(input: TaxReturnInput, excludedW2Count: number): EngineWarning[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  if (includesSpouse) return [];

  const spouseW2Index = input.w2s.findIndex((w) => w.owner === "spouse");
  const spouseScheduleC =
    (input.scheduleCOwner === "spouse" && input.scheduleCNetProfitCents !== 0) ||
    input.spouseScheduleCNetProfitCents !== 0 ||
    (input.scheduleCBusinesses ?? []).some((b) => b.owner === "spouse");

  const categories: ExcludedCategory[] = [];
  if (excludedW2Count > 0) {
    categories.push({
      label: "W-2",
      count: excludedW2Count,
      target: spouseW2Index >= 0 ? { group: "w2s", index: spouseW2Index, field: "owner" } : { section: "review-section-tech" },
    });
  }
  if (spouseScheduleC) {
    const businessCount = (input.scheduleCBusinesses ?? []).filter((b) => b.owner === "spouse").length;
    categories.push({ label: "Schedule C", count: Math.max(1, businessCount), target: { section: "review-section-tech" } });
  }

  const formChecks: Array<ExcludedCategory | undefined> = [
    excludedCategory(input.form1099Ints, (f) => f.owner === "spouse", "Form 1099-INT", ownerFieldTarget("form1099Ints")),
    excludedCategory(input.form1099Divs, (f) => f.owner === "spouse", "Form 1099-DIV", ownerFieldTarget("form1099Divs")),
    excludedCategory(
      input.form1099Necs,
      (f) => f.owner === "spouse",
      "Form 1099-NEC",
      () => ({ section: "review-section-tech" }),
    ),
    excludedCategory(
      input.form1099Miscs,
      (f) => miscOwner(f, input) === "spouse",
      "Form 1099-MISC",
      () => ({ section: "review-section-tech" }),
    ),
    excludedCategory(input.form1099Gs, (f) => f.owner === "spouse", "Form 1099-G", ownerFieldTarget("form1099Gs")),
    excludedCategory(input.form1099Ks, (f) => f.owner === "spouse", "Form 1099-K", ownerFieldTarget("form1099Ks")),
    excludedCategory(input.formW2Gs, (f) => f.owner === "spouse", "Form W-2G", ownerFieldTarget("formW2Gs")),
    excludedCategory(
      input.ssa1099s,
      (f) => (f.recipient ?? "primary") === "spouse",
      "SSA-1099",
      () => ({ section: "review-group-ssa1099s" }),
    ),
    excludedCategory(input.capitalLots, (lot) => lot.owner === "spouse", "capital lot", ownerFieldTarget("capitalLots")),
    excludedCategory(
      [...(input.k1s ?? []), ...(input.scheduleK1s ?? [])],
      (k1) => k1.owner === "spouse",
      "Schedule K-1",
      () => ({ section: "review-section-tech" }),
    ),
  ];
  for (const item of formChecks) {
    if (item) categories.push(item);
  }
  const first = categories[0];
  if (!first) return [];

  const summary = categories.map((c) => `${c.label} (${c.count})`).join(", ");
  return [
    {
      code: "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
      message: `Excluded spouse income on this non-joint return: ${summary}. Check the owners or recipients in Review & Fix. Community property allocation requires separate review.`,
      target: first.target,
    },
  ];
}
