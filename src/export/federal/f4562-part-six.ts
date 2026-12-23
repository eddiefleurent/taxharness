import { allocateWholeDollarsCents, sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode } from "../../tax/core/schemas.js";
import type { Section195StartupResult } from "../../tax/index.js";
import { type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import type { SupportingFieldWriter } from "./supporting-kit.js";

interface Form4562PartSixRow {
  readonly description: string;
  readonly dateBegins: string;
  readonly amortizableAmount: string;
  readonly codeSection: string;
  readonly period: string;
  readonly amortizationForYear: string;
}

export function fillForm4562PartSix(params: {
  out: SupportingFieldWriter;
  startupItems: readonly Section195StartupResult[];
  rows: readonly [Form4562PartSixRow, Form4562PartSixRow];
  line43Field: string;
  line44Field: string;
  taxYear: number;
  roundingMode: RoundingMode;
}): void {
  const { out, startupItems, rows, line43Field, line44Field, taxYear, roundingMode } = params;
  if (startupItems.length === 0) return;
  const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);
  const currentYearItems = startupItems.filter((item) => item.beganInCurrentYear);
  const priorYearCents = sumSafeCents(
    startupItems.filter((item) => !item.beganInCurrentYear).map((item) => item.currentYearAmortizationCents),
  );
  const totalAmortCents = sumSafeCents(startupItems.map((item) => item.currentYearAmortizationCents));
  const overflow = currentYearItems.length > rows.length;
  const directItems = overflow ? currentYearItems.slice(0, 1) : currentYearItems;
  const overflowItems = overflow ? currentYearItems.slice(1) : [];
  const overflowAmortRaw = overflowItems.map((item) => item.currentYearAmortizationCents);
  const rowRaw = [
    ...directItems.map((item) => item.currentYearAmortizationCents),
    ...(overflow ? [sumSafeCents(overflowAmortRaw)] : []),
    ...(priorYearCents > 0 ? [priorYearCents] : []),
  ];
  const rowAmorts = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(rowRaw, totalAmortCents) : rowRaw;

  directItems.forEach((item, index) => {
    const row = rows[index];
    if (!row) return;
    out.note(row.description, item.description);
    out.note(row.dateBegins, item.placedInServiceDate);
    out.amount(row.amortizableAmount, item.amortizableBasisCents);
    out.note(row.codeSection, "195");
    out.note(row.period, "180 mo");
    out.amount(row.amortizationForYear, rowAmorts[index] ?? item.currentYearAmortizationCents);
  });

  if (overflow) {
    const row2 = rows[1];
    const basisRaw = overflowItems.map((item) => item.amortizableBasisCents);
    const basisTotal = sumSafeCents(basisRaw);
    const amortTotal = rowAmorts[1] ?? sumSafeCents(overflowAmortRaw);
    const basisAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(basisRaw, basisTotal) : basisRaw;
    const amortAlloc = roundingMode === "wholeDollar" ? allocateWholeDollarsCents(overflowAmortRaw, amortTotal) : overflowAmortRaw;
    const dates = new Set(overflowItems.map((item) => item.placedInServiceDate));
    out.note(row2.description, `Additional startup costs (${overflowItems.length}) (see attached statement)`);
    out.note(row2.dateBegins, dates.size === 1 ? (overflowItems[0]?.placedInServiceDate ?? "Various") : "Various");
    out.amount(row2.amortizableAmount, basisTotal);
    out.note(row2.codeSection, "195");
    out.note(row2.period, "180 mo");
    out.amount(row2.amortizationForYear, amortTotal);
    const statement: ContinuationStatement = {
      formTitle: "Form 4562",
      taxYear,
      partLabel: "Part VI - Amortization (Line 42)",
      subtitle: "Overflow current-year IRC 195 startup amortization items summarized on Part VI, row 2",
      roundingMode,
      columns: [
        { header: "Description of costs", width: 172 },
        { header: "Date begins", width: 68 },
        { header: "Amortizable amount", width: 100, align: "right" },
        { header: "Code sec.", width: 56 },
        { header: "Period", width: 48 },
        { header: "Amortization", width: 80, align: "right" },
      ],
      rows: overflowItems.map((item, idx) => [
        item.description,
        item.placedInServiceDate,
        fmt(basisAlloc[idx] ?? item.amortizableBasisCents),
        "195",
        "180 mo",
        fmt(amortAlloc[idx] ?? item.currentYearAmortizationCents),
      ]),
      totalsRow: ["Total (Form 4562, Part VI, row 2)", "", fmt(basisTotal), "", "", fmt(amortTotal)],
      totalChecks: [
        { parentField: row2.amortizableAmount, columnIndex: 2 },
        { parentField: row2.amortizationForYear, columnIndex: 5 },
      ],
    };
    out.addContinuation(statement);
  }

  out.nonZero(line43Field, priorYearCents > 0 ? (rowAmorts[rowAmorts.length - 1] ?? priorYearCents) : 0);
  out.amount(line44Field, totalAmortCents);
}
