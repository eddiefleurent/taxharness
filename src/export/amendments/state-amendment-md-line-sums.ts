import type { LineSumCheck, LineSumTerm } from "./state-amendment-line-sums.js";
import { MD_502X_FIELDS as F, MD_502X_ROWS, md502XRowsForYear } from "./state-amendment-md-map.js";

const term = (field: string, sign: 1 | -1 = 1): LineSumTerm => ({ field, ...(sign === -1 ? { sign } : {}) });

const sumCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({ label, left, right });

const flooredCheck = (label: string, left: readonly LineSumTerm[], right: readonly LineSumTerm[]): LineSumCheck => ({
  ...sumCheck(label, left, right),
  floorZero: true,
});

const mdIncomeColumnChecks = (
  R: Record<keyof typeof MD_502X_ROWS, readonly [string, string, string]>,
  label: "Col A" | "Col C",
  idx: 0 | 2,
): readonly LineSumCheck[] => [
  sumCheck(`${label} Line 3 = Line 1 + Line 2`, [term(R.totalIncome[idx])], [term(R.federalAgi[idx]), term(R.additions[idx])]),
  flooredCheck(
    `${label} Line 5 = max(0, Line 3 - Line 4)`,
    [term(R.mdAgi[idx])],
    [term(R.totalIncome[idx]), term(R.subtractions[idx], -1)],
  ),
  flooredCheck(`${label} Line 7 = max(0, Line 5 - Line 6)`, [term(R.netIncome[idx])], [term(R.mdAgi[idx]), term(R.deduction[idx], -1)]),
];

function buildMd502XLineSums(R: Record<keyof typeof MD_502X_ROWS, readonly [string, string, string]>): readonly LineSumCheck[] {
  return [
    ...mdIncomeColumnChecks(R, "Col A", 0),
    ...mdIncomeColumnChecks(R, "Col C", 2),
    sumCheck(
      "Col C Line 21 = Lines 15 + 16 + 15a + 15b + 15c + 15d",
      [term(R.totalPayments[2])],
      [
        term(R.withholding[2]),
        term(R.estimatedPayments[2]),
        term(R.nonresidentWithholding[2]),
        term(R.refundableEitc[2]),
        term(R.passThroughPayments[2]),
        term(R.refundableCredits[2]),
      ],
    ),
    sumCheck(
      "Line 23 - Line 22 = Line 21 - Line 14",
      [term(F.overpayment), term(F.balanceDue, -1)],
      [term(R.totalPayments[2]), term(R.totalWithContributions[2], -1)],
    ),
    sumCheck(
      "Line 26 - Line 27 = Line 23 - Line 22 + Line 24 - Line 25",
      [term(F.refund), term(F.additionalDue, -1)],
      [term(F.overpayment), term(F.balanceDue, -1), term(F.priorPaid), term(F.priorOverpayment, -1)],
    ),
    sumCheck("Total Amount Due = Line 27", [term(F.totalAmountDue)], [term(F.additionalDue)]),
  ];
}

const MD_502X_LINE_SUMS: readonly LineSumCheck[] = buildMd502XLineSums(MD_502X_ROWS);

const MD_502X_2026_LINE_SUMS: readonly LineSumCheck[] = buildMd502XLineSums(md502XRowsForYear(2026));

export function md502XLineSumsForYear(taxYear: number): readonly LineSumCheck[] {
  return taxYear >= 2026 ? MD_502X_2026_LINE_SUMS : MD_502X_LINE_SUMS;
}
