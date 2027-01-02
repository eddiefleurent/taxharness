import { lotFederalWithheldCents } from "../../tax/core/capital-lot-withholding.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { adjustmentAmountDetail, type TxfUnexportedDescriptor } from "./txf-unexported-types.js";

export function buildUnexportedAdjustmentsAndWithholding(input: TaxReturnInput, includesSpouse: boolean, result?: TaxCalculationResult) {
  const byOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((f) => f.owner !== "spouse");
  const hasResult = result !== undefined;
  const breaks = result?.federal.individualBreaks;
  const items: TxfUnexportedDescriptor[] = [];

  const seHealthOwner = input.seHealthInsurance?.owner ?? input.scheduleCOwner;
  const seHealthIncluded = Boolean(input.seHealthInsurance && (includesSpouse || seHealthOwner !== "spouse"));
  const seHealthInputCents = seHealthIncluded
    ? sumSafeCents([input.seHealthInsurance?.premiumsPaidCents ?? 0, input.seHealthInsurance?.ltcPremiumsPaidCents ?? 0])
    : 0;
  const seHealthDedCents = seHealthIncluded ? (breaks?.seHealthInsurance?.deductionCents ?? 0) : 0;
  const seHealthActive = seHealthIncluded && (seHealthInputCents > 0 || seHealthDedCents > 0);
  if (seHealthActive) {
    const detail = adjustmentAmountDetail(seHealthInputCents, seHealthDedCents, hasResult);
    items.push({
      key: "se-health-insurance",
      title: `Self-employed health insurance deduction (${formatUsd(hasResult && seHealthDedCents > 0 ? seHealthDedCents : seHealthInputCents)})`,
      notice: `Self-employed health insurance deduction (${detail}, Schedule 1 line 17 / Form 7206) is not supported by TXF V042; enter premiums manually in desktop tax software.`,
      stepBody: `Enter self-employed health insurance (${detail}) manually on Schedule 1, line 17 (Form 7206).`,
      amountCents: seHealthInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: seHealthDedCents,
    });
  }

  const bizSepCents = sumSafeCents(byOwner(input.scheduleCBusinesses).map((b) => b.sepContributionCents ?? 0));
  const topPlan = input.seRetirement;
  const topPlanOwner = topPlan?.owner ?? input.scheduleCOwner;
  const topPlanIncluded = Boolean(topPlan && (includesSpouse || topPlanOwner !== "spouse"));
  const seRetInputCents =
    bizSepCents > 0
      ? bizSepCents
      : topPlanIncluded && topPlan
        ? sumSafeCents([topPlan.employerContributionCents, topPlan.employeeDeferralCents])
        : 0;
  const seRetDedCents = breaks?.seRetirement?.deductionCents ?? 0;
  const seRetActive = seRetInputCents > 0 || seRetDedCents > 0;
  if (seRetActive) {
    const detail = adjustmentAmountDetail(seRetInputCents, seRetDedCents, hasResult);
    items.push({
      key: "se-retirement",
      title: `Self-employed retirement plan deduction (${formatUsd(hasResult && seRetDedCents > 0 ? seRetDedCents : seRetInputCents)})`,
      notice: `Self-employed SEP/SIMPLE/Solo 401(k) retirement deduction (${detail}, Schedule 1 line 16) is not supported by TXF V042; enter contributions manually in desktop tax software.`,
      stepBody: `Enter self-employed retirement plan contributions (${detail}) manually on Schedule 1, line 16.`,
      amountCents: seRetInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: seRetDedCents,
    });
  }

  const iraInputCents = sumSafeCents([
    input.iraDeduction?.primary?.traditionalContributionCents ?? 0,
    includesSpouse ? (input.iraDeduction?.spouse?.traditionalContributionCents ?? 0) : 0,
  ]);
  const iraDedCents = breaks?.iraDeduction?.deductionCents ?? 0;
  const iraActive = iraInputCents > 0 || iraDedCents > 0;
  if (iraActive) {
    const detail = adjustmentAmountDetail(iraInputCents, iraDedCents, hasResult);
    items.push({
      key: "ira-deduction",
      title: `Traditional IRA deduction (${formatUsd(hasResult && iraDedCents > 0 ? iraDedCents : iraInputCents)})`,
      notice: `Traditional IRA deduction (${detail}, Schedule 1 line 20) is not supported by TXF V042; enter traditional IRA contributions manually in desktop tax software.`,
      stepBody: `Enter traditional IRA contributions (${detail}) manually on Schedule 1, line 20.`,
      amountCents: iraInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: iraDedCents,
    });
  }

  const ed = input.educatorExpenses;
  const edInputCents = ed
    ? sumSafeCents([
        ed.primaryEligibleEducator ? ed.primaryExpensesCents : 0,
        includesSpouse && ed.spouseEligibleEducator ? ed.spouseExpensesCents : 0,
      ])
    : 0;
  const edDedCents = breaks?.educatorExpenses?.deductionCents ?? 0;
  const edActive = edInputCents > 0 || edDedCents > 0;
  if (edActive) {
    const detail = adjustmentAmountDetail(edInputCents, edDedCents, hasResult);
    items.push({
      key: "educator-expenses",
      title: `Educator expenses deduction (${formatUsd(hasResult && edDedCents > 0 ? edDedCents : edInputCents)})`,
      notice: `Educator expenses deduction (${detail}, Schedule 1 line 11) is not supported by TXF V042; enter qualified educator expenses manually in desktop tax software.`,
      stepBody: `Enter qualified educator expenses (${detail}) manually on Schedule 1, line 11.`,
      amountCents: edInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: edDedCents,
    });
  }

  const form1098ECents = sumSafeCents(byOwner(input.form1098Es).map((f) => f.box1StudentLoanInterestCents));
  const sli = input.studentLoanInterest;
  const manualSliInputCents = sli
    ? includesSpouse
      ? sumSafeCents([sli.interestPaidCents, sli.spouseInterestPaidCents ?? 0])
      : sli.owner === "spouse"
        ? 0
        : sli.interestPaidCents
    : 0;
  const sliDedCents = breaks?.studentLoanInterest?.deductionCents ?? 0;
  const manualSliActive = manualSliInputCents > 0;
  if (manualSliActive) {
    const dedNote = hasResult && form1098ECents === 0 && sliDedCents > 0 ? ` (${formatUsd(sliDedCents)} allowed deduction)` : "";
    items.push({
      key: "manual-student-loan-interest",
      title: `Manual student loan interest (${formatUsd(manualSliInputCents)})`,
      notice: `Manual student loan interest (${formatUsd(manualSliInputCents)}${dedNote}, Schedule 1 line 21) is not exported on TXF N636; enter it manually in desktop tax software.`,
      stepBody: `Enter manual student loan interest of ${formatUsd(manualSliInputCents)}${dedNote} on Schedule 1, line 21.`,
      amountCents: manualSliInputCents,
      fedWithheldCents: 0,
      stateWithheldCents: 0,
      adjustmentDeductionCents: form1098ECents === 0 ? sliDedCents : 0,
    });
  }

  const includedLots = byOwner(input.capitalLots);
  const lotsWithFed = includedLots.filter((lot) => (lot.box4FedWithheldCents ?? 0) > 0);
  const lotFedWithheld = lotFederalWithheldCents(includedLots);
  if (lotFedWithheld > 0) {
    items.push({
      key: "form-1099-b-backup-withholding",
      title: `1099-B / 1099-DA Box 4 backup withholding (${formatUsd(lotFedWithheld)})`,
      notice: `1099-B / 1099-DA Box 4 federal backup withholding (${formatUsd(lotFedWithheld)}) is not carried by TXF Form 8949 records; enter Box 4 backup withholding manually in desktop tax software so Form 1040 line 25b matches.`,
      stepBody: `Enter 1099-B / 1099-DA Box 4 federal backup withholding (${formatUsd(lotFedWithheld)}) manually on the brokerage / withholding screen.`,
      amountCents: lotFedWithheld,
      fedWithheldCents: lotFedWithheld,
      stateWithheldCents: 0,
      adjustmentDeductionCents: 0,
    });
  }

  const includedNecs = byOwner(input.form1099Necs);
  const necsWithState = includedNecs.filter(
    (f) => (f.stateWithheldCents ?? 0) > 0 || (f.additionalStates ?? []).some((r) => r.withheldCents > 0),
  );
  const necStateWithheld = sumSafeCents(
    includedNecs.flatMap((f) => [f.stateWithheldCents ?? 0, ...(f.additionalStates ?? []).map((r) => r.withheldCents)]),
  );
  if (necStateWithheld > 0) {
    items.push({
      key: "form-1099-nec-state-withholding",
      title: `1099-NEC state tax withholding (${formatUsd(necStateWithheld)})`,
      notice: `1099-NEC Box 5 state tax withholding (${formatUsd(necStateWithheld)}) is not supported by TXF V042; enter 1099-NEC state withholding manually in desktop tax software.`,
      stepBody: `Enter 1099-NEC state tax withholding (${formatUsd(necStateWithheld)}) manually on the 1099-NEC / state withholding screen.`,
      amountCents: necStateWithheld,
      fedWithheldCents: 0,
      stateWithheldCents: necStateWithheld,
      adjustmentDeductionCents: 0,
    });
  }

  return {
    items,
    includedLots,
    seHealthInsurance: { active: seHealthActive, inputCents: seHealthInputCents, deductionCents: seHealthDedCents },
    seRetirement: { active: seRetActive, inputCents: seRetInputCents, deductionCents: seRetDedCents },
    iraDeduction: { active: iraActive, inputCents: iraInputCents, deductionCents: iraDedCents },
    educatorExpenses: { active: edActive, inputCents: edInputCents, deductionCents: edDedCents },
    manualStudentLoanInterest: { active: manualSliActive, inputCents: manualSliInputCents, form1098ECents, deductionCents: sliDedCents },
    capitalLotBackupWithholding: { count: lotsWithFed.length, fedWithheldCents: lotFedWithheld },
    form1099NecStateWithholding: { count: necsWithState.length, stateWithheldCents: necStateWithheld },
    totalUnexportedAdjustmentsDeductionCents: sumSafeCents([seHealthDedCents, seRetDedCents, iraDedCents, edDedCents]),
  };
}
