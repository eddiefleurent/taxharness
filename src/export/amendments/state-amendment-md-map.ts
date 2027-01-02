import { roundToWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { md502SubtractionLines } from "../states/md-502-field-map.js";
import { mdUsesItemized, type ResolvedFilingStatus, resolveCheckboxStatus } from "../states/state-checkbox-maps.js";
import { md502TaxSummary, ptetCreditTotalCentsOf, stateLineCents, wholeDollarDigits } from "../states/state-field-map-kit.js";

type ColumnTriple = readonly [string, string, string];

export const MD_502X_ROWS = {
  federalAgi: ["Text Field 29", "Text Field 30", "Text Field 31"],
  additions: ["Text Field 35", "Text Field 36", "Text Field 302"],
  totalIncome: ["Text Field 38", "Text Field 39", "Text Field 37"],
  subtractions: ["Text Field 41", "Text Field 42", "Text Field 357"],
  mdAgi: ["Text Field 44", "Text Field 45", "Text Field 358"],
  deduction: ["Text Field 364", "Text Field 48", "Text Field 49"],
  netIncome: ["Text Field 365", "Text Field 51", "Text Field 52"],
  exemption: ["Text Field 366", "Text Field 54", "Text Field 55"],
  taxableIncome: ["Text Field 367", "Text Field 57", "Text Field 58"],
  capitalGainSurtax: ["Text Field 363", "Text Field 293", "Text Field 292"],
  totalCredits: ["Text Field 65", "Text Field 66", "Text Field 67"],
  stateTaxAfterCredits: ["Text Field 368", "Text Field 69", "Text Field 70"],
  localTax: ["Text Field 369", "Text Field 72", "Text Field 73"],
  localCredits: ["Text Field 371", "Text Field 75", "Text Field 76"],
  localAfterCredits: ["Text Field 372", "Text Field 78", "Text Field 79"],
  totalTax: ["Text Field 373", "Text Field 81", "Text Field 82"],
  contributions: ["Text Field 83", "Text Field 84", "Text Field 85"],
  totalWithContributions: ["Text Field 86", "Text Field 87", "Text Field 88"],
  withholding: ["Text Field 89", "Text Field 90", "Text Field 91"],
  estimatedPayments: ["Text Field 92", "Text Field 93", "Text Field 94"],
  nonresidentWithholding: ["Text Field 228", "Text Field 2013", "Text Field 2010"],
  refundableEitc: ["Text Field 227", "Text Field 226", "Text Field 225"],
  passThroughPayments: ["Text Field 224", "Text Field 223", "Text Field 101"],
  refundableCredits: ["Text Field 1034", "Text Field 1033", "Text Field 1032"],
  totalPayments: ["Text Field 1031", "Text Field 1030", "Text Field 1029"],
} as const satisfies Record<string, ColumnTriple>;

export const MD_502X_FIELDS = {
  marylandTaxOriginal: "Text Field 361",
  marylandTaxChange: "Text Field 60",
  balanceDue: "Text Field 1018",
  overpayment: "Text Field 1019",
  priorPaid: "Text Field 1020",
  priorOverpayment: "Text Field 1021",
  refund: "Text Field 1022",
  additionalDue: "Text Field 1023",
  totalAmountDue: "Text Field 1025",
  explanation: "Text Field 2011",
  amendedFederal: "Check Box 12",
  residency: "Check Box 16",
  deductionMethod: "Check Box 40",
  age65You: "Check Box 54",
  age65Spouse: "Check Box 55",
  blindYou: "Check Box 50",
  blindSpouse: "Check Box 57",
} as const;

const MD_502X_FILING_STATUS: Record<ResolvedFilingStatus, string> = {
  single: "Check Box 65",
  mfj: "Check Box 62",
  mfs: "Check Box 61",
  hoh: "Check Box 25",
  qss: "Check Box 27",
};

export const MD_502X_FORM_PAGE_INDICES = [0, 1, 2, 3] as const;

export const MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD = "Text Field 376";

const MD_502X_2026_ROWS: Record<keyof typeof MD_502X_ROWS, ColumnTriple> = {
  ...MD_502X_ROWS,
  estimatedPayments: ["Text Field 382", "Text Field 381", "Text Field 380"],
};

export function md502XRowsForYear(taxYear: number): Record<keyof typeof MD_502X_ROWS, ColumnTriple> {
  return taxYear >= 2026 ? MD_502X_2026_ROWS : MD_502X_ROWS;
}

type Md502XColumn = Record<keyof typeof MD_502X_ROWS | "marylandTax", number>;

const wholeCents = roundToWholeDollarsCents;

function footToRoundedTotal<K extends string>(exactCents: Record<K, number>): { amounts: Record<K, number>; totalCents: number } {
  let runningCents = 0;
  let printedCents = 0;
  const amounts = { ...exactCents };
  for (const key in exactCents) {
    runningCents = sumSafeCents([runningCents, exactCents[key]]);
    const nextPrintedCents = wholeCents(runningCents);
    amounts[key] = sumSafeCents([nextPrintedCents, -printedCents]);
    printedCents = nextPrintedCents;
  }
  return { amounts, totalCents: printedCents };
}

function md502XColumn(s: StateReturnResult, r: TaxCalculationResult): Md502XColumn {
  const { additionsTotal, additionsAndAgi, mdAgi } = md502SubtractionLines(s, r);
  const t = md502TaxSummary(s);
  const federalAgi = wholeCents(r.federal.agiCents);
  const rawAdditions = wholeCents(additionsTotal);
  const totalIncome = additionsTotal === 0 ? federalAgi : wholeCents(additionsAndAgi);
  const additions = totalIncome === sumSafeCents([federalAgi, rawAdditions]) ? rawAdditions : sumSafeCents([totalIncome, -federalAgi]);
  const mdAgiWhole = wholeCents(mdAgi);
  const subtractions = Math.max(0, sumSafeCents([totalIncome, -mdAgiWhole]));
  const deduction = wholeCents(stateLineCents(s, "17") ?? 0);
  const netIncome = Math.max(0, sumSafeCents([mdAgiWhole, -deduction]));
  const eitcRefundableRaw = stateLineCents(s, "44") ?? 0;
  const totalRefundableRaw = Math.max(0, sumSafeCents([t.totalTax34, -s.totalTaxCents, s.refundableCreditsCents ?? 0]));
  const remainingRefundableRaw = Math.max(0, sumSafeCents([totalRefundableRaw, -eitcRefundableRaw]));
  const passThroughPaymentsRaw = Math.max(0, Math.min(ptetCreditTotalCentsOf(s), remainingRefundableRaw));
  const refundableCreditsRaw = Math.max(0, sumSafeCents([remainingRefundableRaw, -passThroughPaymentsRaw]));
  const { amounts: payments, totalCents: totalPayments } = footToRoundedTotal({
    withholding: sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]),
    passThroughPayments: passThroughPaymentsRaw,
    refundableEitc: eitcRefundableRaw,
    refundableCredits: refundableCreditsRaw,
    nonresidentWithholding: 0,
    estimatedPayments: s.estimatedPaymentsCents,
  });
  return {
    federalAgi,
    additions,
    totalIncome,
    subtractions,
    mdAgi: mdAgiWhole,
    deduction,
    netIncome,
    exemption: stateLineCents(s, "19") ?? 0,
    taxableIncome: s.taxableIncomeCents,
    marylandTax: t.bracket,
    capitalGainSurtax: t.surtax,
    totalCredits: t.totalCredits26,
    stateTaxAfterCredits: t.stateAfter,
    localTax: t.grossLocal,
    localCredits: t.totalLocalCredits,
    localAfterCredits: t.localAfter,
    totalTax: t.totalTax34,
    contributions: 0,
    totalWithContributions: t.totalTax34,
    ...payments,
    totalPayments,
  };
}

function columnText(original: number, corrected: number): [string, string, string] {
  const a = wholeCents(original);
  const c = wholeCents(corrected);
  return [wholeDollarDigits(a), wholeDollarDigits(sumSafeCents([c, -a])), wholeDollarDigits(c)];
}

export function mapMd502XFields(
  input: TaxReturnInputDraft,
  beforeState: StateReturnResult,
  before: TaxCalculationResult,
  afterState: StateReturnResult,
  after: TaxCalculationResult,
  stateReport: StateAmendmentReport,
  report: AmendmentReport,
): FormFieldValues {
  const F = MD_502X_FIELDS;
  const rows = md502XRowsForYear(input.taxYear);
  const original = md502XColumn(beforeState, before);
  const corrected = md502XColumn(afterState, after);
  const text: Record<string, string> = {};
  const originalByRow = new Map<string, number>(Object.entries(original));
  const correctedByRow = new Map<string, number>(Object.entries(corrected));
  for (const [rowKey, [fa, fb, fc]] of Object.entries(rows)) {
    const [a, b, c] = columnText(originalByRow.get(rowKey) ?? 0, correctedByRow.get(rowKey) ?? 0);
    text[fa] = a;
    text[fb] = b;
    text[fc] = c;
  }
  const [taxA, taxB, taxC] = columnText(original.marylandTax, corrected.marylandTax);
  text[F.marylandTaxOriginal] = taxA;
  text[F.marylandTaxChange] = taxB;
  if (input.taxYear >= 2026) {
    text[MD_502X_2026_MARYLAND_TAX_CORRECTED_FIELD] = taxC;
  }
  const line14 = wholeCents(corrected.totalWithContributions);
  const line21 = wholeCents(corrected.totalPayments);
  const line22 = Math.max(0, sumSafeCents([line14, -line21]));
  const line23 = Math.max(0, sumSafeCents([line21, -line14]));
  const line24 = wholeCents(stateReport.settlement?.priorPaidCents ?? 0);
  const line25 = wholeCents(stateReport.settlement?.priorOverpaymentCents ?? 0);
  const net = sumSafeCents([line23, -line22, line24, -line25]);
  text[F.balanceDue] = wholeDollarDigits(line22);
  text[F.overpayment] = wholeDollarDigits(line23);
  text[F.priorPaid] = wholeDollarDigits(line24);
  text[F.priorOverpayment] = wholeDollarDigits(line25);
  text[F.refund] = wholeDollarDigits(Math.max(0, net));
  text[F.additionalDue] = wholeDollarDigits(Math.max(0, -net));
  text[F.totalAmountDue] = wholeDollarDigits(Math.max(0, -net));
  text[F.explanation] = report.explanation.slice(0, 320);
  const status = resolveCheckboxStatus(input);
  const joint = status === "mfj";
  const federalChanged = report.rows.some((row) => row.changeCents !== 0);
  const checkboxes: Record<string, boolean | string> = {
    [MD_502X_FILING_STATUS[status]]: "Amended",
    [F.amendedFederal]: federalChanged ? "Yes" : "No",
    [F.residency]: "Full-year#20",
    [F.deductionMethod]: mdUsesItemized(afterState, "17") ? "Itemized" : "Standard",
    [F.age65You]: (input.primaryAge ?? 0) >= 65,
    [F.age65Spouse]: joint && (input.spouseAge ?? 0) >= 65,
    [F.blindYou]: input.primaryBlind === true,
    [F.blindSpouse]: joint && input.spouseBlind === true,
  };
  const warnings =
    input.taxYear >= 2026
      ? [
          "MD_502X_ORIGINAL_FILING_STATUS: Only the Amended filing-status column is marked on this Form 502X export; mark the Original column to match the return as originally filed.",
        ]
      : [
          `MD_502X_LINE10_CORRECTED_MANUAL: The official 2025 Form 502X template shares one field between Line 10 and Line 10a Column C; enter the corrected Maryland tax of $${wholeDollarDigits(corrected.marylandTax)} on Line 10, Column C by hand before filing.`,
          "MD_502X_ORIGINAL_FILING_STATUS: Only the Amended filing-status column is marked on this Form 502X export; mark the Original column to match the return as originally filed.",
        ];
  return { text, checkboxes, warnings };
}
