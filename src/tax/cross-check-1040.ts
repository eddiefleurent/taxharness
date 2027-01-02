import { form1040CrossCheckAliases, form1040LineLabels } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { FilingStatus } from "./core/schemas.js";
import { scheduleTwoPartTwoTaxCents } from "./family-filing-readiness.js";
import { form1040BalanceLines, form1040Line1aCents } from "./form-1040-balance.js";
import { nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "./obbb-deductions.js";
import type { TaxCalculationResult } from "./results.js";

export type TaxReturnResult = TaxCalculationResult;

export interface Filed1040Lines {
  taxYear?: number;
  line1aWagesCents?: number;
  line1zWagesCents?: number;
  line2bTaxableInterestCents?: number;
  line3bOrdinaryDividendsCents?: number;
  line7CapitalGainLossCents?: number;
  line9TotalIncomeCents?: number;
  line10AdjustmentsCents?: number;
  line11AgiCents?: number;
  line12DeductionCents?: number;
  line12fNonItemizerCharitableCents?: number;
  line13QbiDeductionCents?: number;
  line13ScheduleOneADeductionCents?: number;
  line15TaxableIncomeCents?: number;
  line16TaxCents?: number;
  line23OtherTaxesCents?: number;
  line24TotalTaxCents?: number;
  line25dWithholdingCents?: number;
  line33TotalPaymentsCents?: number;
  line34RefundCents?: number;
  line37AmountOwedCents?: number;
  line38PenaltyCents?: number;
}

export type Filed1040LineKey = Exclude<keyof Filed1040Lines, "taxYear">;

export type CrossCheckStatus = "match" | "rounding" | "mismatch" | "missing";

export const ROUNDING_TOLERANCE_CENTS = 100;

export interface CrossCheckRow {
  key: Filed1040LineKey;
  line: string;
  label: string;
  taxHarnessCents: number;
  filedCents: number | null;
  diffCents: number | null;
  status: CrossCheckStatus;
}

interface CrossCheckSummary {
  matchedCount: number;
  roundingCount: number;
  mismatchCount: number;
  missingCount: number;
  maxAbsDiffCents: number;
}

export interface CrossCheckReport {
  taxYear: number;
  filingStatus: FilingStatus;
  filedTaxYear: number | null;
  taxYearMismatch: boolean;
  rows: CrossCheckRow[];
  summary: CrossCheckSummary;
}

interface SanitizedCrossCheckRow {
  line: string;
  taxHarnessCents: number;
  filedCents: number | null;
  diffCents: number | null;
  status: CrossCheckStatus;
}

interface SanitizedCrossCheckReport {
  taxYear: number;
  filedTaxYear: number | null;
  filingStatus: FilingStatus;
  summary: CrossCheckSummary;
  rows: SanitizedCrossCheckRow[];
}

interface LineSpec {
  key: Filed1040LineKey;
  line: string;
  aliases?: readonly string[];
  label: string;
  taxharness: (federal: TaxCalculationResult["federal"]) => number;
}

export function form1040CrossCheckLineSpecs(taxYear: number): readonly LineSpec[] {
  const labels = form1040LineLabels(taxYear);
  const scheduleOneA: LineSpec = {
    key: "line13ScheduleOneADeductionCents",
    line: labels.scheduleOneA,
    label: "Schedule 1-A deductions",
    taxharness: scheduleOneADeductionsCents,
  };
  const qbi: LineSpec = {
    key: "line13QbiDeductionCents",
    line: labels.qbi,
    label: "Qualified business income deduction",
    taxharness: (f) => f.qbiDeductionCents,
  };
  const line12f: readonly LineSpec[] = labels.nonItemizerCharitable
    ? [
        {
          key: "line12fNonItemizerCharitableCents",
          line: labels.nonItemizerCharitable,
          label: "Charitable contributions deduction for non-itemizers",
          taxharness: nonItemizerCharitableDeductionCents,
        },
      ]
    : [];
  const line13 = taxYear >= 2025 ? [qbi, scheduleOneA].sort((a, b) => a.line.localeCompare(b.line)) : [qbi];
  return [
    { key: "line1aWagesCents", line: "1a", label: "W-2 box 1 wages", taxharness: form1040Line1aCents },
    { key: "line1zWagesCents", line: "1z", label: "Total wages", taxharness: (f) => f.wagesCents },
    { key: "line2bTaxableInterestCents", line: "2b", label: "Taxable interest", taxharness: (f) => f.taxableInterestCents },
    { key: "line3bOrdinaryDividendsCents", line: "3b", label: "Ordinary dividends", taxharness: (f) => f.ordinaryDividendsCents },
    {
      key: "line7CapitalGainLossCents",
      line: labels.capitalGain,
      aliases: form1040CrossCheckAliases(taxYear, labels.capitalGain),
      label: "Capital gain or (loss)",
      taxharness: (f) => f.scheduleD.allowableCapitalGainLossCents,
    },
    { key: "line9TotalIncomeCents", line: "9", label: "Total income", taxharness: (f) => f.totalIncomeCents },
    { key: "line10AdjustmentsCents", line: "10", label: "Adjustments to income", taxharness: (f) => f.adjustmentsCents },
    {
      key: "line11AgiCents",
      line: labels.agi,
      aliases: form1040CrossCheckAliases(taxYear, labels.agi),
      label: "Adjusted gross income",
      taxharness: (f) => f.agiCents,
    },
    {
      key: "line12DeductionCents",
      line: labels.deduction,
      aliases: form1040CrossCheckAliases(taxYear, labels.deduction),
      label: "Standard or itemized deduction",
      taxharness: (f) => f.deductionCents,
    },
    ...line12f,
    ...line13,
    { key: "line15TaxableIncomeCents", line: "15", label: "Taxable income", taxharness: (f) => f.taxableIncomeCents },
    { key: "line16TaxCents", line: "16", label: "Tax", taxharness: (f) => f.incomeTaxCents },
    { key: "line23OtherTaxesCents", line: "23", label: "Other taxes (Schedule 2)", taxharness: scheduleTwoPartTwoTaxCents },
    {
      key: "line24TotalTaxCents",
      line: labels.totalTax,
      aliases: form1040CrossCheckAliases(taxYear, labels.totalTax),
      label: "Total tax",
      taxharness: (f) => f.totalTaxCents,
    },
    { key: "line25dWithholdingCents", line: "25d", label: "Federal tax withheld", taxharness: (f) => f.totalWithheldCents },
    { key: "line33TotalPaymentsCents", line: "33", label: "Total payments", taxharness: (f) => f.totalPaymentsCents },
    { key: "line34RefundCents", line: "34", label: "Overpayment (refund)", taxharness: (f) => form1040BalanceLines(f).overpaymentCents },
    { key: "line37AmountOwedCents", line: "37", label: "Amount you owe", taxharness: (f) => form1040BalanceLines(f).owedCents },
    { key: "line38PenaltyCents", line: "38", label: "Estimated tax penalty", taxharness: (f) => form1040BalanceLines(f).penaltyCents },
  ];
}

export const FILED_1040_LINE_SPECS: readonly LineSpec[] = form1040CrossCheckLineSpecs(2024);

export const CROSS_CHECK_STATUS_LABELS: Record<CrossCheckStatus, string> = {
  match: "Match",
  rounding: "±$1 Rounding",
  mismatch: "Mismatch",
  missing: "Not entered",
};

function classifyDiff(diffCents: number): Exclude<CrossCheckStatus, "missing"> {
  const magnitude = Math.abs(diffCents);
  if (magnitude === 0) return "match";
  return magnitude <= ROUNDING_TOLERANCE_CENTS ? "rounding" : "mismatch";
}

function filedValue(filed: Filed1040Lines, key: Filed1040LineKey): number | null {
  const value = filed[key];
  return value !== undefined && Number.isSafeInteger(value) ? value : null;
}

export function compareAgainstFiled1040(result: TaxReturnResult, filed: Filed1040Lines): CrossCheckReport {
  const rows: CrossCheckRow[] = form1040CrossCheckLineSpecs(result.federal.taxYear).map((spec) => {
    const taxHarnessCents = spec.taxharness(result.federal);
    const filedCents = filedValue(filed, spec.key);
    const base = { key: spec.key, line: spec.line, label: spec.label, taxHarnessCents };
    if (filedCents === null) return { ...base, filedCents: null, diffCents: null, status: "missing" };
    const diffCents = sumSafeCents([taxHarnessCents, -filedCents]);
    return { ...base, filedCents, diffCents, status: classifyDiff(diffCents) };
  });
  const count = (status: CrossCheckStatus): number => rows.filter((row) => row.status === status).length;
  const maxAbsDiffCents = rows.reduce((max, row) => Math.max(max, Math.abs(row.diffCents ?? 0)), 0);
  const filedTaxYear = Number.isInteger(filed.taxYear) ? (filed.taxYear ?? null) : null;
  return {
    taxYear: result.federal.taxYear,
    filingStatus: result.filingStatus,
    filedTaxYear,
    taxYearMismatch: filedTaxYear !== null && filedTaxYear !== result.federal.taxYear,
    rows,
    summary: {
      matchedCount: count("match"),
      roundingCount: count("rounding"),
      mismatchCount: count("mismatch"),
      missingCount: count("missing"),
      maxAbsDiffCents,
    },
  };
}

function safeOrNull(value: number | null): number | null {
  return value !== null && Number.isSafeInteger(value) ? value : null;
}

export function buildSanitizedCrossCheckReport(
  result: TaxReturnResult,
  filed: Filed1040Lines,
  report: CrossCheckReport,
): SanitizedCrossCheckReport {
  const known = new Map(form1040CrossCheckLineSpecs(result.federal.taxYear).map((spec) => [spec.key, spec.line]));
  const rows: SanitizedCrossCheckRow[] = [];
  for (const row of report.rows) {
    const line = known.get(row.key);
    if (line === undefined || !Number.isSafeInteger(row.taxHarnessCents)) continue;
    const filedCents = safeOrNull(row.filedCents);
    const diffCents = filedCents === null ? null : sumSafeCents([row.taxHarnessCents, -filedCents]);
    rows.push({
      line,
      taxHarnessCents: row.taxHarnessCents,
      filedCents,
      diffCents,
      status: diffCents === null ? "missing" : classifyDiff(diffCents),
    });
  }
  const filedTaxYear = Number.isInteger(filed.taxYear) ? (filed.taxYear ?? null) : null;
  const count = (status: CrossCheckStatus): number => rows.filter((row) => row.status === status).length;
  return {
    taxYear: result.federal.taxYear,
    filedTaxYear,
    filingStatus: result.filingStatus,
    summary: {
      matchedCount: count("match"),
      roundingCount: count("rounding"),
      mismatchCount: count("mismatch"),
      missingCount: count("missing"),
      maxAbsDiffCents: rows.reduce((max, row) => Math.max(max, Math.abs(row.diffCents ?? 0)), 0),
    },
    rows,
  };
}
