import type { TxfCoverage } from "../../export/filing-plan/filing-plan.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { StateCode, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { form1040LineLabels } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { type FilingStateCode, stateName } from "../../tax/states/client.js";

export interface GuideStep {
  key: string;
  title: string;
  body: string;
}

interface GuideState {
  code: StateCode;
  label: string;
  calculated: boolean;
  residency: string | null;
  withholdingCents: number;
  otherStateTaxCreditCents: number;
}

const RESIDENCY_LABELS: Record<string, string> = {
  full_year: "full-year resident",
  part_year: "part-year resident",
  nonresident: "nonresident",
};

export function activeStateCodes(input: Pick<TaxReturnInputDraft, "state" | "partYearStates">): FilingStateCode[] {
  const codes: FilingStateCode[] = [];
  const add = (code: StateCode | undefined) => {
    if (code && code !== "none" && !codes.includes(code)) codes.push(code);
  };
  add(input.state ?? "none");
  for (const entry of input.partYearStates ?? []) add(entry.state);
  return codes;
}

export function stateEstimatedPaymentCents(
  input: Pick<TaxReturnInputDraft, "ncEstimatedPaymentsCents" | "stateEstimatedPaymentsCents">,
  code: FilingStateCode,
): number {
  const explicit = input.stateEstimatedPaymentsCents?.[code];
  if (explicit !== undefined) return explicit;
  return code === "NC" ? (input.ncEstimatedPaymentsCents ?? 0) : 0;
}

export function setStateEstimatedPaymentCents(
  input: TaxReturnInputDraft,
  code: FilingStateCode,
  cents: number | undefined,
): TaxReturnInputDraft {
  const sanitized = Math.max(0, cents ?? 0);
  const nextMap: Partial<Record<FilingStateCode, number>> = { ...(input.stateEstimatedPaymentsCents ?? {}) };
  if (sanitized > 0) {
    nextMap[code] = sanitized;
  } else {
    delete nextMap[code];
  }
  const hasAny = Object.keys(nextMap).length > 0;
  const { stateEstimatedPaymentsCents: _dropped, ...rest } = input;
  const withMap: TaxReturnInputDraft = hasAny ? { ...rest, stateEstimatedPaymentsCents: nextMap } : rest;
  return code === "NC" ? { ...withMap, ncEstimatedPaymentsCents: sanitized } : withMap;
}

function stateLabel(code: StateCode, formName: string | null, status: string): string {
  if (status === "calculated" && formName) return `${stateName(code)} (${formName})`;
  if (status === "no_income_tax") return `${stateName(code)} (no state individual income tax)`;
  return `${stateName(code)}: TaxHarness does not calculate this state return yet`;
}

export function guideStates(input: TaxReturnInputDraft, result: TaxCalculationResult): GuideState[] {
  if (result.stateReturns && result.stateReturns.length > 0) {
    return result.stateReturns
      .filter((row) => row.status !== "no_income_tax" || row.withholdingCents > 0)
      .map((row) => ({
        code: row.code,
        label: stateLabel(row.code, row.formName, row.status),
        calculated: row.status === "calculated",
        residency: RESIDENCY_LABELS[row.residency] ?? row.residency,
        withholdingCents: row.withholdingCents,
        otherStateTaxCreditCents: row.otherStateTaxCreditCents,
      }));
  }
  const code = input.state ?? "none";
  if (code === "none") return [];
  if (result.state.status === "no_income_tax" && result.state.withholdingCents === 0) return [];
  const calculated = result.state.status === "calculated";
  return [
    {
      code,
      label: stateLabel(code, result.state.formName, result.state.status),
      calculated,
      residency: null,
      withholdingCents: result.state.withholdingCents,
      otherStateTaxCreditCents: 0,
    },
  ];
}

export function stateStep(state: GuideState, multiState: boolean): GuideStep {
  const parts = [
    `Add ${state.label}${state.residency ? ` as a ${state.residency}` : ""}.`,
    state.calculated
      ? `Copy the ${state.code} lines from the transfer sheet above. ${state.code} withholding from W-2 Box 17: ${formatUsd(state.withholdingCents)}.`
      : `Enter ${state.code} withholding from W-2 Box 17 (${formatUsd(state.withholdingCents)}) in your filing software.`,
  ];
  if (state.otherStateTaxCreditCents > 0) {
    parts.push(`Claim the credit for tax paid to other states: ${formatUsd(state.otherStateTaxCreditCents)}.`);
  }
  if (multiState && state.residency !== "full-year resident") {
    parts.push("File this nonresident or part-year return before your resident return so the other-state credit is available.");
  }
  return { key: `state-${state.code}`, title: `${state.code} state return`, body: parts.join(" ") };
}

function joinAmounts(items: ReadonlyArray<readonly [string, number]>): string {
  return items
    .filter(([, cents]) => cents > 0)
    .map(([label, cents]) => `${label} ${formatUsd(cents)}`)
    .join(", ");
}

export function formSteps(input: TaxReturnInputDraft, result: TaxCalculationResult): GuideStep[] {
  const f = result.federal;
  const steps: GuideStep[] = [];
  const forms8606 = [f.form8606, f.spouseForm8606].filter((item): item is NonNullable<typeof item> => Boolean(item));
  if ((input.form1099Rs?.length ?? 0) > 0 || forms8606.length > 0) {
    const ira =
      forms8606.length > 0
        ? ` Complete Form 8606: total basis ${formatUsd(sumSafeCents(forms8606.map((item) => item.totalBasisCents)))}, taxable conversion ${formatUsd(sumSafeCents(forms8606.map((item) => item.taxableConversionCents)))}, basis carried to next year ${formatUsd(sumSafeCents(forms8606.map((item) => item.remainingBasisCarryforwardCents)))}.`
        : "";
    const penalty =
      f.earlyDistributionPenaltyCents > 0
        ? ` Additional 10% tax on early distributions: ${formatUsd(f.earlyDistributionPenaltyCents)}.`
        : "";
    steps.push({
      key: "form-1099-r",
      title: forms8606.length > 0 ? "Retirement distributions (1099-R / Form 8606)" : "Retirement distributions (1099-R)",
      body: `Enter each 1099-R with Box 1, Box 2a, Box 4, and the Box 7 code. Taxable IRA and pension total: ${formatUsd(f.taxableIraAndPensionCents)}.${ira}${penalty}`,
    });
  }
  if ((input.form1099Necs?.length ?? 0) > 0) {
    steps.push({
      key: "form-1099-nec",
      title: "Self-employment (1099-NEC / Schedule C)",
      body: `Enter each 1099-NEC Box 1 as business income on Schedule C. Schedule C net profit: ${formatUsd(f.scheduleCNetProfitCents)}. Self-employment tax: ${formatUsd(f.seTaxCents)}.`,
    });
  }
  if ((input.form1099Miscs?.length ?? 0) > 0) {
    steps.push({
      key: "form-1099-misc",
      title: "Other income (1099-MISC)",
      body: `Enter each 1099-MISC box exactly as printed on the matching rents, royalties, or other income screen. TaxHarness other income: ${formatUsd(f.otherIncomeCents)}.`,
    });
  }
  if (f.deductionUsed === "itemized") {
    steps.push({
      key: "schedule-a",
      title: "Itemized deductions (Schedule A)",
      body: `Choose to itemize. Enter state and local taxes, mortgage interest, charity, and medical expenses from your records. TaxHarness itemized total: ${formatUsd(f.deductionCents)}.`,
    });
  }
  if (f.obbbDeductions && f.obbbDeductions.totalDeductionCents > 0) {
    const o = f.obbbDeductions;
    const charityLine = form1040LineLabels(f.taxYear).nonItemizerCharitable;
    const detail = joinAmounts([
      ["qualified tips", o.tipsDeductionCents],
      ["qualified overtime", o.overtimeDeductionCents],
      ["senior deduction", o.seniorDeductionCents],
      ["car loan interest", o.autoLoanInterestDeductionCents],
      ["non-itemizer charity", charityLine ? 0 : o.nonItemizerCharitableDeductionCents],
    ]);
    const charity =
      charityLine && o.nonItemizerCharitableDeductionCents > 0
        ? ` Enter non-itemizer charity of ${formatUsd(o.nonItemizerCharitableDeductionCents)} on Form 1040 line ${charityLine}, not on Schedule 1-A.`
        : "";
    steps.push({
      key: "schedule-1-a",
      title: "New deductions (Schedule 1-A)",
      body: `Enter ${detail || "no Schedule 1-A amounts"}. Total: ${formatUsd(charityLine ? sumSafeCents([o.tipsDeductionCents, o.overtimeDeductionCents, o.seniorDeductionCents, o.autoLoanInterestDeductionCents]) : o.totalDeductionCents)}.${charity} Each amount needs your own records; TaxHarness applies the income phaseouts.`,
    });
  }
  if (f.form2441 && (f.form2441.creditCents > 0 || f.form2441.employerDependentCareBenefitsCents > 0)) {
    const benefits =
      f.form2441.employerDependentCareBenefitsCents > 0
        ? ` Employer benefits from W-2 Box 10: ${formatUsd(f.form2441.employerDependentCareBenefitsCents)} (excluded ${formatUsd(f.form2441.excludedEmployerBenefitsCents)}).`
        : "";
    steps.push({
      key: "form-2441",
      title: "Child and dependent care (Form 2441)",
      body: `Enter each care provider and qualifying person. Qualifying expenses: ${formatUsd(f.form2441.qualifyingExpensesCents)}. Credit: ${formatUsd(f.form2441.creditCents)}.${benefits}`,
    });
  }
  if (f.form6251 && (f.amtCents > 0 || f.form6251.isoBargainElementCents > 0)) {
    steps.push({
      key: "form-6251",
      title: "Alternative minimum tax (Form 6251)",
      body: `Enter the ISO bargain element from each Form 3921: ${formatUsd(f.form6251.isoBargainElementCents)}. TaxHarness AMT: ${formatUsd(f.amtCents)}.`,
    });
  }
  if (f.priorYearAmtCreditUsedCents > 0 || f.amtCreditCarryforwardOutCents > 0) {
    steps.push({
      key: "form-8801",
      title: "Prior-year minimum tax credit (Form 8801)",
      body: `Credit used this year: ${formatUsd(f.priorYearAmtCreditUsedCents)}. Remaining credit for next year: ${formatUsd(f.amtCreditCarryforwardOutCents)}. Save the next-year carryforward file to keep it.`,
    });
  }
  const properties = input.scheduleEProperties?.length ?? 0;
  const k1s = input.k1s?.length ?? 0;
  const passiveActivities = input.passiveActivities?.length ?? 0;
  if (properties > 0 || k1s > 0 || passiveActivities > 0) {
    const disallowed = f.passiveLossDisallowedCents;
    const entryParts: string[] = [];
    if (properties > 0 || k1s > 0) {
      entryParts.push(
        `Enter ${properties} rental ${properties === 1 ? "property" : "properties"} and ${k1s} K-1 ${k1s === 1 ? "entity" : "entities"} on Schedule E.`,
      );
    }
    if (passiveActivities > 0) {
      entryParts.push(
        `Enter ${passiveActivities} passive ${passiveActivities === 1 ? "activity" : "activities"} on Schedule E (Form 8582).`,
      );
    }
    steps.push({
      key: "schedule-e",
      title: "Rental & K-1 income (Schedule E)",
      body: `${entryParts.join(" ")} Schedule E total: ${formatUsd(f.scheduleEOrdinaryIncomeCents)}.${disallowed > 0 ? ` Disallowed passive loss carried forward: ${formatUsd(disallowed)}.` : ""}`,
    });
  }
  if (input.form5695 !== undefined || f.individualBreaks?.form5695 !== undefined) {
    const energy = f.individualBreaks?.form5695;
    steps.push({
      key: "form-5695",
      title: "Energy credits (Form 5695)",
      body: `Enter residential clean energy costs and energy efficient home improvements on Form 5695. Part I credit: ${formatUsd(energy?.partICreditCents ?? 0)}. Part II credit: ${formatUsd(energy?.partIICreditCents ?? 0)}. Total: ${formatUsd(energy?.totalCreditCents ?? 0)}. Carryforward: ${formatUsd(energy?.carryforwardToNextYearCents ?? 0)}.`,
    });
  }
  if (input.form8958 !== undefined || f.form8958 !== undefined) {
    steps.push({
      key: "form-8958",
      title: "Community property allocation (Form 8958)",
      body: `Allocate community income and withholding between spouses on Form 8958. Total: ${formatUsd(f.form8958?.totalAmountCents ?? 0)}. Taxpayer: ${formatUsd(f.form8958?.totalTaxpayerAllocatedCents ?? 0)}. Spouse: ${formatUsd(f.form8958?.totalSpouseAllocatedCents ?? 0)}.`,
    });
  }
  if (input.scheduleR !== undefined || f.scheduleR !== undefined || (f.scheduleRCreditCents ?? 0) > 0) {
    steps.push({
      key: "schedule-r",
      title: "Credit for the elderly or disabled (Schedule R)",
      body: `Claim the credit for the elderly or disabled on Schedule R and report it on Schedule 3, line 6d. Credit: ${formatUsd(f.scheduleRCreditCents ?? 0)}. Nontaxable Social Security: ${formatUsd(f.scheduleR?.nontaxableSocialSecurityCents ?? 0)}.`,
    });
  }
  if (input.form8863 !== undefined || f.form8863 !== undefined) {
    steps.push({
      key: "form-8863",
      title: "Education credits (Form 8863)",
      body: `Enter each student's qualified education expenses on Form 8863. Nonrefundable education credit: ${formatUsd(f.educationNonrefundableCreditCents)}. Refundable American opportunity credit: ${formatUsd(f.educationRefundableCreditCents)}.`,
    });
  }
  if (input.form8962 !== undefined || f.form8962 !== undefined) {
    steps.push({
      key: "form-8962",
      title: "Premium tax credit (Form 8962)",
      body: `Enter 1095-A enrollment premiums, second lowest cost silver plan, and advance premium tax credit on Form 8962. Net credit: ${formatUsd(f.netPremiumTaxCreditCents)}. Repayment: ${formatUsd(f.excessAptcRepaymentCents)}.`,
    });
  }
  if (input.hsa !== undefined || f.hsa !== undefined) {
    steps.push({
      key: "form-8889",
      title: "Health savings accounts (Form 8889)",
      body: `Enter HSA contributions and distributions on Form 8889. HSA deduction: ${formatUsd(f.hsa?.deductionCents ?? 0)}. Taxable HSA distributions: ${formatUsd(f.hsa?.taxableIncomeCents ?? 0)}. Additional taxes: ${formatUsd(f.hsa?.additionalTaxesCents ?? 0)}.`,
    });
  }
  return steps;
}

export function txfManualSteps(input: TaxReturnInputDraft, result: TaxCalculationResult, coverage: TxfCoverage): GuideStep[] {
  const covered = new Set(coverage.coveredFormStepKeys);
  const categories = new Set(coverage.categories);
  const f = result.federal;
  const forms8606 = [f.form8606, f.spouseForm8606].filter((item): item is NonNullable<typeof item> => Boolean(item));
  const manual: GuideStep[] = [];
  for (const step of formSteps(input, result)) {
    if (covered.has(step.key)) continue;
    if (step.key === "form-1099-r" && categories.has("form_1099_r") && forms8606.length > 0) {
      manual.push({
        key: "form-8606",
        title: "Nondeductible IRA basis (Form 8606)",
        body: `Complete Form 8606: total basis ${formatUsd(sumSafeCents(forms8606.map((item) => item.totalBasisCents)))}, taxable conversion ${formatUsd(sumSafeCents(forms8606.map((item) => item.taxableConversionCents)))}, basis carried to next year ${formatUsd(sumSafeCents(forms8606.map((item) => item.remainingBasisCarryforwardCents)))}.`,
      });
      continue;
    }
    if (step.key === "schedule-e" && (categories.has("schedule_e") || categories.has("k1")) && (input.passiveActivities?.length ?? 0) > 0) {
      const count = input.passiveActivities?.length ?? 0;
      const disallowed = f.passiveLossDisallowedCents;
      manual.push({
        key: "form-8582",
        title: "Passive activities (Form 8582)",
        body: `Enter ${count} passive ${count === 1 ? "activity" : "activities"} on Form 8582.${disallowed > 0 ? ` Disallowed passive loss carried forward: ${formatUsd(disallowed)}.` : ""}`,
      });
      continue;
    }
    manual.push(step);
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
  return manual;
}
