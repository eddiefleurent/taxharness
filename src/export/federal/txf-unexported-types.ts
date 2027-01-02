import { formatUsd } from "../../tax/core/money.js";
import type { TxfUnexportedStateWithholdingItemKey } from "./txf-unexported-state-withholding.js";

type TxfUnexportedItemKey =
  | "form-w2g"
  | "gambling-winnings"
  | "form-1099-k"
  | "form-1099-sa"
  | "form-1099-q"
  | "form-4797-1231"
  | "form-4797-trader-mtm"
  | "schedule-f"
  | "schedule-1-a"
  | "non-itemizer-charitable"
  | "se-health-insurance"
  | "se-retirement"
  | "ira-deduction"
  | "educator-expenses"
  | "manual-student-loan-interest"
  | "form-1099-b-backup-withholding"
  | TxfUnexportedStateWithholdingItemKey;

export interface TxfUnexportedDescriptor {
  key: TxfUnexportedItemKey;
  title: string;
  notice: string;
  stepBody: string;
  amountCents: number;
  fedWithheldCents: number;
  stateWithheldCents: number;
  adjustmentDeductionCents: number;
}

export interface TxfUnexportedScheduleFSummary {
  active: boolean;
  owner?: "primary" | "spouse";
  grossIncomeCents: number;
  totalExpensesCents: number;
  netFarmProfitCents: number;
}

export interface TxfUnexportedTraderMtmSummary {
  active: boolean;
  entryCount: number;
  totalProceedsCents: number;
  totalCostBasisCents: number;
  netOrdinaryGainLossCents: number;
}

export interface TxfUnexportedObbbSummary {
  active: boolean;
  tipsDeductionCents: number;
  overtimeDeductionCents: number;
  autoLoanInterestDeductionCents: number;
  seniorDeductionCents: number;
  scheduleOneATotalCents: number;
  nonItemizerCharitableDeductionCents: number;
  totalDeductionCents: number;
}

export interface TxfUnexportedManifest {
  includesSpouse: boolean;
  items: TxfUnexportedDescriptor[];
  w2g: { count: number; grossWinningsCents: number; fedWithheldCents: number; stateWithheldCents: number };
  gamblingWinnings: { amountCents: number };
  form1099K: { count: number; grossAmountCents: number; businessGrossCents: number; fedWithheldCents: number; stateWithheldCents: number };
  form1099Sa: { count: number; grossDistributionCents: number; form8889GrossDistributionCents: number; taxableIncomeCents: number };
  form1099Q: { count: number; grossDistributionCents: number; formRoundedGrossDistributionCents: number; taxableEarningsCents: number };
  form4797: { section1231GainCents: number };
  scheduleF: TxfUnexportedScheduleFSummary;
  traderMtm: TxfUnexportedTraderMtmSummary;
  obbbDeductions: TxfUnexportedObbbSummary;
  seHealthInsurance: { active: boolean; inputCents: number; deductionCents: number };
  seRetirement: { active: boolean; inputCents: number; deductionCents: number };
  iraDeduction: { active: boolean; inputCents: number; deductionCents: number };
  educatorExpenses: { active: boolean; inputCents: number; deductionCents: number };
  manualStudentLoanInterest: { active: boolean; inputCents: number; form1098ECents: number; deductionCents: number };
  capitalLotBackupWithholding: { count: number; fedWithheldCents: number };
  form1099NecStateWithholding: { count: number; stateWithheldCents: number };
  totalUnexportedFedWithheldCents: number;
  totalUnexportedStateWithheldCents: number;
  totalUnexportedAdjustmentsDeductionCents: number;
  hasMaterialOmissions: boolean;
}

export function withholdingDetail(fedCents: number, stateCents: number): string {
  const parts: string[] = [];
  if (fedCents > 0) parts.push(`${formatUsd(fedCents)} federal withholding`);
  if (stateCents > 0) parts.push(`${formatUsd(stateCents)} state withholding`);
  return parts.length > 0 ? ` and ${parts.join(", ")}` : "";
}

export function adjustmentAmountDetail(inputCents: number, deductionCents: number, hasResult: boolean): string {
  if (hasResult && deductionCents > 0) {
    return deductionCents !== inputCents && inputCents > 0
      ? `${formatUsd(deductionCents)} allowed deduction (${formatUsd(inputCents)} entered)`
      : `${formatUsd(deductionCents)} deduction`;
  }
  return `${formatUsd(inputCents)} entered`;
}
