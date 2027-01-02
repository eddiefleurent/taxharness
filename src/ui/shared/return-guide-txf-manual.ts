import type { TxfCoverage } from "../../export/filing-plan/filing-plan.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";

export interface GuideStep {
  key: string;
  title: string;
  body: string;
}

function buildForm8582ManualStep(passiveActivityCount: number, disallowedCents: number): GuideStep {
  const body =
    passiveActivityCount > 0
      ? `Enter ${passiveActivityCount} passive ${passiveActivityCount === 1 ? "activity" : "activities"} on Form 8582.${disallowedCents > 0 ? ` Disallowed passive loss carried forward: ${formatUsd(disallowedCents)}.` : ""}`
      : `Confirm Schedule E or K-1 passive activity status and Form 8582 loss limitation in desktop tax software. Disallowed passive loss carried forward: ${formatUsd(disallowedCents)}.`;
  return { key: "form-8582", title: "Passive activities (Form 8582)", body };
}

export function buildTxfManualSteps(
  steps: GuideStep[],
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  coverage: TxfCoverage,
): GuideStep[] {
  const covered = new Set(coverage.coveredFormStepKeys);
  const categories = new Set(coverage.categories);
  const f = result.federal;
  const forms8606 = [f.form8606, f.spouseForm8606].filter((item): item is NonNullable<typeof item> => Boolean(item));
  const qcdExcludedCents = Math.max(0, f.individualBreaks?.qcd?.excludedQcdCents ?? 0);
  const publicSafety402lExcludedCents = Math.max(0, f.publicSafety402l?.totalExcludedCents ?? 0);
  const disasterDeferredCents = Math.max(0, f.form5329?.totalDisasterDeferredIncomeCents ?? 0);
  const hasNon8606RetirementExclusion = qcdExcludedCents > 0 || publicSafety402lExcludedCents > 0 || disasterDeferredCents > 0;
  const manual: GuideStep[] = [];
  for (const step of steps) {
    if (covered.has(step.key)) continue;
    if (step.key === "form-1099-r" && categories.has("form_1099_r") && (forms8606.length > 0 || hasNon8606RetirementExclusion)) {
      if (forms8606.length > 0) {
        manual.push({
          key: "form-8606",
          title: "Nondeductible IRA basis (Form 8606)",
          body: `Complete Form 8606: total basis ${formatUsd(sumSafeCents(forms8606.map((item) => item.totalBasisCents)))}, taxable conversion ${formatUsd(sumSafeCents(forms8606.map((item) => item.taxableConversionCents)))}, basis carried to next year ${formatUsd(sumSafeCents(forms8606.map((item) => item.remainingBasisCarryforwardCents)))}.`,
        });
      }
      if (hasNon8606RetirementExclusion) {
        const parts: string[] = [];
        if (qcdExcludedCents > 0) {
          parts.push(
            `Enter the ${formatUsd(qcdExcludedCents)} Qualified Charitable Distribution (QCD) exclusion in the Form 1099-R interview so desktop software reduces Form 1040 line 4b and prints the QCD notation.`,
          );
        }
        if (publicSafety402lExcludedCents > 0) {
          parts.push(
            `Enter the ${formatUsd(publicSafety402lExcludedCents)} retired public safety officer health insurance exclusion (IRC section 402(l)) in the Form 1099-R interview so desktop software reduces Form 1040 line 5b and prints the PSO notation.`,
          );
        }
        if (disasterDeferredCents > 0) {
          parts.push(
            `Complete Form 8915-F to defer ${formatUsd(disasterDeferredCents)} of qualified disaster recovery distribution income over three years and verify Form 1040 lines 4b and 5b.`,
          );
        }
        manual.push({
          key: "form-1099-r",
          title: "Retirement distribution exclusions (1099-R)",
          body: `${parts.join(" ")} TaxHarness taxable IRA and pension total: ${formatUsd(f.taxableIraAndPensionCents)}.`,
        });
      }
      continue;
    }
    if (step.key === "schedule-a" && categories.has("schedule_a") && (coverage.uncoveredScheduleAItems?.length ?? 0) > 0) {
      const itemsList = (coverage.uncoveredScheduleAItems ?? []).map((item) => item.label).join("; ");
      manual.push({
        key: "schedule-a-manual",
        title: "Remaining itemized deductions (Schedule A)",
        body: `TXF imported core Schedule A deductions. Enter the remaining Schedule A items manually: ${itemsList}. TaxHarness itemized total: ${formatUsd(f.deductionCents)}.`,
      });
      continue;
    }
    if (
      step.key === "schedule-e" &&
      (categories.has("schedule_e") || categories.has("k1")) &&
      ((input.passiveActivities?.length ?? 0) > 0 || f.passiveLossDisallowedCents > 0)
    ) {
      manual.push(buildForm8582ManualStep(input.passiveActivities?.length ?? 0, f.passiveLossDisallowedCents));
      continue;
    }
    manual.push(step);
  }
  if (
    (categories.has("schedule_e") || categories.has("k1")) &&
    f.passiveLossDisallowedCents > 0 &&
    !manual.some((s) => s.key === "form-8582")
  ) {
    manual.push(buildForm8582ManualStep(input.passiveActivities?.length ?? 0, f.passiveLossDisallowedCents));
  }
  const includesSpouse = (input.filingStatus === undefined || input.filingStatus === "mfj") && input.qualifyingSurvivingSpouse !== true;
  const includedScheduleK1s = (input.scheduleK1s ?? []).filter((k1) => includesSpouse || k1.owner !== "spouse");
  const includedK1s = (input.k1s ?? []).filter((k1) => includesSpouse || k1.owner !== "spouse");
  const divSection199aCents = sumSafeCents(
    (input.form1099Divs ?? [])
      .filter((form) => includesSpouse || form.owner !== "spouse")
      .map((form) => Math.max(0, form.section199aDividendsCents ?? 0)),
  );
  if (divSection199aCents > 0) {
    manual.push({
      key: "form-1099-div-199a",
      title: "1099-DIV Box 5 Section 199A dividends",
      body: `Enter 1099-DIV Box 5 Section 199A dividends (${formatUsd(divSection199aCents)}) manually because TXF V042 has no refnum for Box 5.`,
    });
  }
  const k1ReitDividendsCents = sumSafeCents(includedScheduleK1s.map((k1) => Math.max(0, k1.qbiReitDividendsCents ?? 0)));
  if (k1ReitDividendsCents > 0) {
    manual.push({
      key: "k1-reit-199a",
      title: "Schedule K-1 Section 199A REIT dividends",
      body: `Enter Schedule K-1 Section 199A qualified REIT dividends (${formatUsd(k1ReitDividendsCents)}) manually on Form 8995 / 8995-A because TXF V042 has no refnum for K-1 Section 199A statements.`,
    });
  }
  const hasK1Qbi =
    includedScheduleK1s.some(
      (k1) =>
        (k1.qbiIncomeCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0 || (k1.qbiPtpIncomeCents ?? 0) !== 0,
    ) ||
    includedK1s.some(
      (k1) => (k1.qbi?.qbiCents ?? 0) !== 0 || (k1.qbi?.ptpCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0,
    );
  if (hasK1Qbi) {
    manual.push({
      key: "k1-qbi-199a",
      title: "Schedule K-1 Section 199A QBI items",
      body: "Enter Schedule K-1 Section 199A QBI income, W-2 wages, UBIA, and PTP amounts manually on Form 8995 / 8995-A because TXF V042 has no refnum for K-1 QBI statements.",
    });
  }
  const existingKeys = new Set(manual.map((step) => step.key));
  for (const item of coverage.unexportedItems ?? []) {
    if (existingKeys.has(item.key)) continue;
    manual.push({ key: item.key, title: item.title, body: item.stepBody });
    existingKeys.add(item.key);
  }
  return manual;
}
