import type { EngineWarning, WarningTarget, WarningTargetGroup } from "./core/engine-warning.js";
import { sumSafeCents } from "./core/money.js";
import { miscOwner, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";

interface ExcludedCategory {
  label: string;
  count: number;
  target: WarningTarget;
  stillIncluded?: true;
}

const TECH_TARGET: WarningTarget = { section: "review-section-tech" };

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

function countedSpouseCategory(count: number, label: string): ExcludedCategory | undefined {
  if (count === 0) return undefined;
  return { label, count, target: TECH_TARGET };
}

function includedSpouseCategory(owner: string | undefined, label: string): ExcludedCategory | undefined {
  if (owner !== "spouse") return undefined;
  return { label, count: 1, target: TECH_TARGET, stillIncluded: true };
}

function form4137SpouseCount(form: TaxReturnInput["form4137"]): number {
  if (!form) return 0;
  const employerCount = (form.employers ?? []).filter((e) => e.owner === "spouse").length;
  const singletonTips = sumSafeCents([
    form.cashTipsReceivedCents,
    form.tipsReportedToEmployerCents,
    form.tipsUnder20MonthlyCents,
    form.allocatedTipsCents,
  ]);
  const singletonCount = form.owner === "spouse" && singletonTips > 0 ? 1 : 0;
  return employerCount + singletonCount;
}

function form8919SpouseCount(form: TaxReturnInput["form8919"]): number {
  if (!form) return 0;
  const rows = form.employers?.length ? form.employers : (form.entries ?? []);
  const rowCount = rows.filter((e) => e.owner === "spouse").length;
  const singletonCount = form.owner === "spouse" && form.totalWagesCents !== undefined && form.reasonCode !== undefined ? 1 : 0;
  return rowCount + singletonCount;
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
      target: spouseW2Index >= 0 ? { group: "w2s", index: spouseW2Index, field: "owner" } : TECH_TARGET,
    });
  }
  if (spouseScheduleC) {
    const businessCount = (input.scheduleCBusinesses ?? []).filter((b) => b.owner === "spouse").length;
    categories.push({ label: "Schedule C", count: Math.max(1, businessCount), target: TECH_TARGET });
  }

  const formChecks: Array<ExcludedCategory | undefined> = [
    excludedCategory(input.form1099Ints, (f) => f.owner === "spouse", "Form 1099-INT", ownerFieldTarget("form1099Ints")),
    excludedCategory(input.form1099Divs, (f) => f.owner === "spouse", "Form 1099-DIV", ownerFieldTarget("form1099Divs")),
    excludedCategory(
      input.form1099Necs,
      (f) => f.owner === "spouse",
      "Form 1099-NEC",
      () => TECH_TARGET,
    ),
    excludedCategory(
      input.form1099Miscs,
      (f) => miscOwner(f, input) === "spouse",
      "Form 1099-MISC",
      () => TECH_TARGET,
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
      () => TECH_TARGET,
    ),
    excludedCategory(
      input.form1099SAs,
      (f) => f.owner === "spouse",
      "Form 1099-SA",
      () => TECH_TARGET,
    ),
    excludedCategory(
      input.form1099Qs,
      (f) => f.owner === "spouse",
      "Form 1099-Q",
      () => TECH_TARGET,
    ),
    excludedCategory(
      input.form1098Es,
      (f) => f.owner === "spouse",
      "Form 1098-E",
      () => TECH_TARGET,
    ),
    countedSpouseCategory(form4137SpouseCount(input.form4137), "Form 4137"),
    countedSpouseCategory(form8919SpouseCount(input.form8919), "Form 8919"),
    includedSpouseCategory(input.scheduleF?.owner, "Schedule F"),
    includedSpouseCategory(input.clergyTax?.owner, "Clergy housing allowance"),
    includedSpouseCategory(input.form2106?.owner, "Form 2106"),
    excludedCategory(
      input.foreignEarnedIncome ?? [],
      (p) => p.owner === "spouse",
      "Form 2555",
      () => TECH_TARGET,
    ),
    excludedCategory(
      input.foreignAssets?.assets ?? [],
      (a) => a.owner === "spouse",
      "foreign asset",
      () => TECH_TARGET,
    ),
  ];
  for (const item of formChecks) {
    if (item) categories.push(item);
  }
  const first = categories[0];
  if (!first) return [];

  const excluded = categories.filter((c) => !c.stillIncluded);
  const included = categories.filter((c) => c.stillIncluded);
  const clauses: string[] = [];
  if (excluded.length > 0) {
    clauses.push(`Excluded spouse income on this non-joint return: ${excluded.map((c) => `${c.label} (${c.count})`).join(", ")}.`);
  }
  if (included.length > 0) {
    clauses.push(
      `Spouse-tagged records still included on this non-joint return: ${included.map((c) => `${c.label} (${c.count})`).join(", ")}.`,
    );
  }
  return [
    {
      code: "SPOUSE_INCOME_ON_NON_JOINT_RETURN",
      message: `${clauses.join(" ")} Check the owners or recipients in Review & Fix. Community property allocation requires separate review.`,
      target: first.target,
    },
  ];
}
