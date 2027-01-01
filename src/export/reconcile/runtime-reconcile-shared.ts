import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form1040BalanceLines, form1040LineLabels, scheduleThreeCreditsCents } from "../../tax/index.js";
import { summarizeMultiStateReturns } from "../../tax/states/client.js";
import { form1040Line1h } from "../federal/f1040-fields.js";
import type { SupportingIrsFormKey } from "../federal/supporting-forms.js";
import type { FormFieldValues } from "../field-format.js";
import type { FilingLine } from "../transfer-sheet.js";
import { supportingTransferPairs } from "./runtime-reconcile-transfer.js";
import { GUARDED_SCHEDULE_KEYS, reconcileTransferSheetAgainstSchedules } from "./runtime-reconcile-transfer-schedules.js";

export type SupportingFormValuesMap = Partial<Record<SupportingIrsFormKey, FormFieldValues | readonly FormFieldValues[]>>;

export type ReconciliationScope =
  "transfer_sheet" | "txf" | "f1040" | "f1040x" | "f1040sb" | "f1040sd" | "f8949" | "f1040s8" | "supporting" | "voucher" | "state";

export interface ExportReconciliationIssue {
  scope: ReconciliationScope;
  code: string;
  field?: string;
}

export class ExportReconciliationError extends Error {
  readonly code: string;
  readonly issues: ExportReconciliationIssue[];

  constructor(issues: ExportReconciliationIssue[], code = issues[0]?.code ?? "reconciliation_mismatch") {
    super(`Export reconciliation failed (${code}): ${issues.length} discrepancy(ies).`);
    this.name = "ExportReconciliationError";
    this.code = code;
    this.issues = issues;
  }
}

const RECONCILE_ROTH_IRA_CODES = new Set(["J", "Q", "T"]);
const RECONCILE_LABELED_BOX7_PREFIX_RE = /^([A-Z0-9](?:(?:\s*[,/-]\s*|\s+)?[A-Z0-9])?)\s*(?:\(|[-–—:]\s+)/;

export function reconcileBox7Tokens(raw: string): readonly string[] {
  const trimmed = raw.trim().toUpperCase();
  const compact = trimmed.replace(/[\s,/-]+/g, "");
  if (compact.length >= 1 && compact.length <= 2 && /^[A-Z0-9]+$/.test(compact)) {
    return [...compact];
  }
  const labeled = RECONCILE_LABELED_BOX7_PREFIX_RE.exec(trimmed);
  if (!labeled?.[1]) return [];
  const prefix = labeled[1].replace(/[\s,/-]+/g, "");
  return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];
}

export function reconcile1099RAccountBucket(form: {
  iraSepSimple: boolean;
  isRothConversion: boolean;
  box7DistributionCode: string;
}): "roth_ira" | "simple_ira" | "traditional_ira" | "non_ira_plan" {
  const tokens = reconcileBox7Tokens(form.box7DistributionCode);
  if (tokens.some((token) => RECONCILE_ROTH_IRA_CODES.has(token))) return "roth_ira";
  if (tokens.includes("S")) return "simple_ira";
  if (form.iraSepSimple || form.isRothConversion) return "traditional_ira";
  return "non_ira_plan";
}

export function selectFieldsForYear<T>(taxYear: number, defaultFields: T, overrides?: Readonly<Partial<Record<number, T>>>): T {
  return overrides?.[taxYear] ?? defaultFields;
}

export function roundCents(cents: bigint, wholeDollar: boolean): bigint {
  if (!wholeDollar) return cents;
  const neg = cents < 0n;
  const mag = neg ? -cents : cents;
  const rounded = ((mag + 50n) / 100n) * 100n;
  return neg && rounded !== 0n ? -rounded : rounded;
}

export function parseAmountCents(text: string | undefined): bigint | null {
  if (text === undefined || text.trim() === "") return 0n;
  const trimmed = text.trim();
  const paren = trimmed.startsWith("(") && trimmed.endsWith(")");
  const body = (paren ? trimmed.slice(1, -1) : trimmed).replace(/[$,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(body);
  if (!match) return null;
  const frac = (match[3] ?? "").padEnd(2, "0");
  const cents = BigInt(match[2] ?? "0") * 100n + BigInt(frac === "" ? "0" : frac);
  return paren || match[1] === "-" ? -cents : cents;
}

export function checkEqual(
  issues: ExportReconciliationIssue[],
  scope: ReconciliationScope,
  code: string,
  actual: bigint,
  expected: bigint,
  field?: string,
): void {
  if (actual !== expected) issues.push({ scope, code, ...(field ? { field } : {}) });
}

export function readFieldCents(
  issues: ExportReconciliationIssue[],
  scope: ReconciliationScope,
  text: Record<string, string>,
  field: string,
): bigint {
  const parsed = parseAmountCents(text[field]);
  if (parsed === null) {
    issues.push({ scope, code: "unparseable_amount", field });
    return 0n;
  }
  return parsed;
}

export function reconcileTransferSheet(
  result: TaxCalculationResult,
  lines: readonly FilingLine[],
  supportingForms?: SupportingFormValuesMap,
): void {
  const issues: ExportReconciliationIssue[] = [];
  const f = result.federal;
  const f1040Lines = form1040LineLabels(f.taxYear);
  const byFormLine = new Map<string, number>();
  for (const row of lines) {
    const key = `${row.form}::${row.line}`;
    if (byFormLine.has(key)) issues.push({ scope: "transfer_sheet", code: "duplicate_line", field: key });
    byFormLine.set(key, row.amountCents);
  }
  const expectLine = (form: string, line: string, expected: number, code: string) => {
    const key = `${form}::${line}`;
    const actual = byFormLine.get(key);
    if (actual === undefined) {
      issues.push({ scope: "transfer_sheet", code: "missing_line", field: key });
      return;
    }
    checkEqual(issues, "transfer_sheet", code, BigInt(actual), BigInt(expected), key);
  };

  const careBenefits = f.form2441?.taxableEmployerBenefitsCents ?? 0;
  const tipsLine4 = f.form4137?.unreportedTipsIncomeCents ?? 0;
  const wages8919Line6 = f.form8919?.totalWagesCents ?? 0;
  const line1hAmount = form1040Line1h(f).totalCents;
  const hasLine1Breakout = careBenefits !== 0 || tipsLine4 !== 0 || wages8919Line6 !== 0 || line1hAmount !== 0;
  const federalPairs: Array<[string, string, number, string]> = [
    ["Form 1040", "1a", sumSafeCents([f.wagesCents, -careBenefits, -tipsLine4, -wages8919Line6, -line1hAmount]), "f1040_line_mismatch"],
    ["Form 1040", "2a", f.taxExemptInterestCents, "f1040_line_mismatch"],
    ["Form 1040", "2b", f.taxableInterestCents, "f1040_line_mismatch"],
    ["Form 1040", "3a", f.qualifiedDividendsCents, "f1040_line_mismatch"],
    ["Form 1040", "3b", f.ordinaryDividendsCents, "f1040_line_mismatch"],
    ["Form 1040", f1040Lines.capitalGain, f.scheduleD.allowableCapitalGainLossCents, "f1040_line_mismatch"],
    ["Form 1040", "9", f.totalIncomeCents, "f1040_line_mismatch"],
    ["Form 1040", f1040Lines.agi, f.agiCents, "f1040_line_mismatch"],
    ["Form 1040", f1040Lines.deduction, f.deductionCents, "f1040_line_mismatch"],
    ["Form 1040", "15", f.taxableIncomeCents, "f1040_line_mismatch"],
    ["Form 1040", "16", f.incomeTaxCents, "f1040_line_mismatch"],
    ["Form 1040", "20", scheduleThreeCreditsCents(f), "f1040_line_mismatch"],
    ["Form 1040", f1040Lines.totalTax, f.totalTaxCents, "f1040_line_mismatch"],
    ["Form 1040", "25d", f.totalWithheldCents, "f1040_line_mismatch"],
    ["Form 1040", "26", f.estimatedPaymentsCents, "f1040_line_mismatch"],
    ["Form 1040", "33", f.totalPaymentsCents, "f1040_line_mismatch"],
    ["Form 8960 / 8959", "NIIT", f.niitCents, "other_tax_mismatch"],
    ["Form 8960 / 8959", "Addl Med", f.additionalMedicareTaxCents, "other_tax_mismatch"],
    ["Schedule D", "7", f.scheduleD.netShortTermGainLossCents, "schedule_d_mismatch"],
    ["Schedule D", "15", f.scheduleD.netLongTermGainLossCents, "schedule_d_mismatch"],
    ["Schedule D", "Carryfwd", f.scheduleD.capitalLossCarryforwardCents, "schedule_d_mismatch"],
    ...supportingTransferPairs(f),
  ];
  const balance = form1040BalanceLines(f);
  if (balance.balanceCents >= 0) federalPairs.push(["Form 1040", "34", balance.overpaymentCents, "f1040_line_mismatch"]);
  if (balance.owedCents > 0) federalPairs.push(["Form 1040", "37", balance.owedCents, "f1040_line_mismatch"]);
  else federalPairs.push(["Form 1040", "35a", balance.refundCents, "f1040_line_mismatch"]);
  if (balance.penaltyCents > 0) federalPairs.push(["Form 1040", "38", balance.penaltyCents, "f1040_line_mismatch"]);
  if (careBenefits !== 0) federalPairs.push(["Form 1040", "1e", careBenefits, "f1040_line_mismatch"]);
  if (tipsLine4 !== 0) federalPairs.push(["Form 1040", "1c", tipsLine4, "f1040_line_mismatch"]);
  if (wages8919Line6 !== 0) federalPairs.push(["Form 1040", "1g", wages8919Line6, "f1040_line_mismatch"]);
  if (line1hAmount !== 0) federalPairs.push(["Form 1040", "1h", line1hAmount, "f1040_line_mismatch"]);
  if (hasLine1Breakout) federalPairs.push(["Form 1040", "1z", f.wagesCents, "f1040_line_mismatch"]);
  if (f.dependentCredits.schedule8812) {
    federalPairs.push(["Form 1040", "19", f.childTaxCreditAndOdcCents, "f1040_line_mismatch"]);
  }
  if (f.dependentCredits.schedule8812?.lines[27] !== undefined) {
    federalPairs.push(["Form 1040", "28", f.additionalChildTaxCreditCents, "f1040_line_mismatch"]);
  }
  for (const [form, line, expected, code] of federalPairs) expectLine(form, line, expected, code);
  const expectedKeys = new Set(federalPairs.map(([form, line]) => `${form}::${line}`));
  for (const key of GUARDED_SCHEDULE_KEYS) {
    if (!expectedKeys.has(key) && byFormLine.has(key)) {
      issues.push({ scope: "transfer_sheet", code: "unexpected_line", field: key });
    }
  }
  for (const key of ["Form 1040::34", "Form 1040::35a", "Form 1040::37", "Form 1040::38"] as const) {
    if (!expectedKeys.has(key) && byFormLine.has(key)) {
      issues.push({ scope: "transfer_sheet", code: "unexpected_line", field: key });
    }
  }
  if (supportingForms) {
    const wholeDollar = f.roundingMode === "wholeDollar";
    const compare = (form: FormFieldValues, field: string, transferCents: number, code: string, label: string) => {
      const mappedCents = readFieldCents(issues, "transfer_sheet", form.text, field);
      checkEqual(issues, "transfer_sheet", code, roundCents(BigInt(transferCents), wholeDollar), mappedCents, label);
    };
    reconcileTransferSheetAgainstSchedules(result, byFormLine, supportingForms, compare);
  }

  const stateEntries = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [result.state];
  for (const entry of stateEntries) {
    if (entry.status !== "calculated" || entry.formName === null) continue;
    for (const stateLine of entry.lines) expectLine(entry.formName, stateLine.line, stateLine.amountCents, "state_line_mismatch");
  }
  if (result.stateReturns && result.stateReturns.length > 1) {
    const summary = summarizeMultiStateReturns(result.stateReturns);
    expectLine("Multi-State Summary", "Total Tax", summary.totalTaxCents, "multistate_mismatch");
    expectLine("Multi-State Summary", "Payments", summary.totalPaymentsCents, "multistate_mismatch");
    expectLine(
      "Multi-State Summary",
      summary.netBalanceCents >= 0 ? "Net Refund" : "Net Owed",
      Math.abs(summary.netBalanceCents),
      "multistate_mismatch",
    );
  }
  if (issues.length > 0) throw new ExportReconciliationError(issues);
}
