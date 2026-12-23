import type { TaxReturnInput } from "../../../src/tax/core/schemas.js";
import { roundToWholeDollarsCents, sumSafeCents, type TaxCalculationResult } from "../../../src/tax/engine.js";
import { form1099StateWithholdingCents } from "../../../src/tax/states/index.js";
import { applyCorrections, type CorrectionIndex } from "./corrections.js";
import { type Jurisdiction, scoringFields } from "./scoring-fields.js";
import { extractXmlDollars } from "./xml-extract.js";

function federalAmounts(f: TaxCalculationResult["federal"]): Record<string, number> {
  const refund = Math.max(f.refundOrOwedCents, 0);
  return {
    "1a": f.wagesCents,
    "9": f.totalIncomeCents,
    "10": f.adjustmentsCents,
    "11a": f.agiCents,
    "12e": f.deductionCents,
    "15": f.taxableIncomeCents,
    "16": f.incomeTaxCents,
    "19": f.childTaxCreditAndOdcCents,
    "24": f.totalTaxCents,
    "25d": f.totalWithheldCents,
    "26": f.estimatedPaymentsCents,
    "27a": f.earnedIncomeCreditCents,
    "28": f.additionalChildTaxCreditCents,
    "29": f.educationRefundableCreditCents,
    "32": sumSafeCents([f.totalPaymentsCents, -f.totalWithheldCents, -f.estimatedPaymentsCents]),
    "33": f.totalPaymentsCents,
    "34": refund,
    "35a": refund,
    "37": Math.max(-f.refundOrOwedCents, 0),
  };
}

function stateAmounts(
  jurisdiction: Exclude<Jurisdiction, "us">,
  input: TaxReturnInput,
  { federal: f, state: s }: TaxCalculationResult,
): Record<string, number | undefined> {
  if (s.status !== "calculated" || s.code.toLowerCase() !== jurisdiction) return {};
  const line = (lineNumber: string) => s.lines.find((row) => row.line === lineNumber)?.amountCents;
  const payments = sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, s.refundableCreditsCents ?? 0]);
  switch (jurisdiction) {
    case "ca":
      return {
        "13": f.agiCents,
        "17": line("17"),
        "18": line("18"),
        "19": s.taxableIncomeCents,
        "31": line("31"),
        "32": line("32"),
        "64": line("64"),
        "71": s.withholdingCents,
        "75": line("75") ?? 0,
        "76": line("76") ?? 0,
        "78": sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, line("75") ?? 0, line("76") ?? 0]),
        "97": s.refundCents,
        "111": s.amountOwedCents,
        "115": s.refundCents,
      };
    case "il":
      return {
        "1": f.agiCents,
        "4": line("4"),
        "9": line("9"),
        "10": line("10"),
        "11": s.taxableIncomeCents,
        "12": line("12"),
        "14": line("14"),
        "18": line("18"),
        "23": line("23"),
        "29": line("29"),
        "30": line("30"),
        "31": line("31"),
        "32": s.refundCents,
        "38": s.refundCents,
        "41": s.amountOwedCents,
      };
    case "ny":
      return {
        "1": f.wagesCents,
        "19": f.agiCents,
        "24": line("24"),
        "32": line("32"),
        "33": line("33"),
        "34": line("34"),
        "37": s.taxableIncomeCents,
        "39": line("39"),
        "43": line("40") ?? 0,
        "44": line("46"),
        "62": s.totalTaxCents,
        "72": s.withholdingCents,
        "75": s.estimatedPaymentsCents,
        "73": line("73"),
        "74": line("74"),
        "76": line("76") ?? payments,
        "77": s.refundCents,
        "78": s.refundCents,
      };
    case "va": {
      const isJoint = input.filingStatus === "mfj" && !input.qualifyingSurvivingSpouse;
      const w2Withholding = (owner: "primary" | "spouse") =>
        sumSafeCents(
          input.w2s.filter((w2) => w2.state.trim().toUpperCase() === "VA" && w2.owner === owner).map((w2) => w2.box17StateWithheldCents),
        );
      const deduction = s.lines.find((row) => row.line === "11");
      const credit23 = line("23");
      return {
        "1": f.agiCents,
        "9": line("9"),
        "11": deduction?.label === "Virginia itemized deductions" ? 0 : deduction?.amountCents,
        "12": line("12"),
        "14": line("14"),
        "15": line("15") ?? s.taxableIncomeCents,
        "16": line("16"),
        "18": line("18"),
        "19a": sumSafeCents([w2Withholding("primary"), form1099StateWithholdingCents(input, "VA")]),
        "19b": isJoint ? w2Withholding("spouse") : 0,
        "20": s.estimatedPaymentsCents,
        "23": credit23,
        "24": line("24"),
        "26":
          line("26") ??
          sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents, line("21") ?? 0, line("22") ?? 0, credit23 ?? 0, line("24") ?? 0]),
        "33": line("33"),
        "35": s.amountOwedCents,
        "36": s.refundCents,
      };
    }
  }
}

export interface GradedCell {
  label: string;
  published: number;
  corrected: number;
  actual: number | undefined;
}

export type AnswerKey = "published" | "corrected";

export function gradeHousehold(
  household: string,
  jurisdiction: Jurisdiction,
  xml: string,
  input: TaxReturnInput,
  result: TaxCalculationResult,
  corrections: CorrectionIndex,
): GradedCell[] {
  const fields = scoringFields(jurisdiction);
  const paths = [...fields.map((field) => field.xpath), ...(corrections.get(household)?.keys() ?? [])];
  const published = extractXmlDollars(xml, paths);
  const corrected = applyCorrections(household, published, corrections);
  const actual = jurisdiction === "us" ? federalAmounts(result.federal) : stateAmounts(jurisdiction, input, result);
  return fields.map(({ line, label, xpath }) => {
    const cents = actual[line];
    return {
      label,
      published: published.get(xpath) ?? 0,
      corrected: corrected.get(xpath) ?? 0,
      actual: cents === undefined ? undefined : roundToWholeDollarsCents(cents) / 100,
    };
  });
}

export function score(cells: readonly GradedCell[], key: AnswerKey) {
  let exact = 0;
  let withinOne = 0;
  let unavailable = 0;
  for (const cell of cells) {
    if (cell.actual === undefined) {
      unavailable++;
      continue;
    }
    const delta = Math.abs(cell.actual - cell[key]);
    if (delta === 0) exact++;
    if (delta <= 1) withinOne++;
  }
  return { exact, withinOne, unavailable, total: cells.length };
}

export function topDiscrepancies(cells: readonly GradedCell[], key: AnswerKey, limit = 10) {
  const byLine = new Map<string, { label: string; count: number; high: number; low: number; absoluteTotal: number }>();
  for (const cell of cells) {
    if (cell.actual === undefined) continue;
    const delta = cell.actual - cell[key];
    if (delta === 0) continue;
    const row = byLine.get(cell.label) ?? { label: cell.label, count: 0, high: 0, low: 0, absoluteTotal: 0 };
    row.count++;
    row.high += Number(delta > 0);
    row.low += Number(delta < 0);
    row.absoluteTotal += Math.abs(delta);
    byLine.set(cell.label, row);
  }
  return [...byLine.values()]
    .sort((a, b) => b.count - a.count || b.absoluteTotal - a.absoluteTotal || a.label.localeCompare(b.label))
    .slice(0, limit)
    .map(({ absoluteTotal, ...row }) => ({ ...row, meanAbsoluteDollars: absoluteTotal / row.count }));
}
