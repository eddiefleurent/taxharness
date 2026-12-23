import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode } from "../../tax/core/schemas.js";
import { allocateWholeDollarsCents, type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import type { SupportingFieldWriter } from "./supporting-kit.js";

export interface Form4562Section179Entry {
  readonly description: string;
  readonly costCents?: number;
  readonly electedCents: number;
}

interface Form4562Section179Row {
  readonly description: string;
  readonly cost: string;
  readonly elected: string;
}

interface Form4562RealPropertyRow {
  readonly monthYear: string;
  readonly basis: string;
  readonly period?: string;
  readonly deduction: string;
}

interface Form4562RealPropertyEntry {
  readonly monthYear: string;
  readonly basisCents: number;
  readonly deductionCents: number;
}

function allocate(values: readonly number[], totalCents: number, mode: RoundingMode): number[] {
  if (mode !== "wholeDollar" || values.length === 0) return [...values];
  return allocateWholeDollarsCents(values, totalCents);
}

export function fillForm4562Section179Rows(params: {
  out: SupportingFieldWriter;
  entries: readonly Form4562Section179Entry[];
  rows: readonly [Form4562Section179Row, Form4562Section179Row];
  line8TotalElected: number;
  taxYear: number;
  roundingMode: RoundingMode;
}): void {
  const { out, entries, rows, line8TotalElected, taxYear, roundingMode } = params;
  if (entries.length === 0) return;

  const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);
  const overflow = entries.length > rows.length;
  const directEntries = overflow ? entries.slice(0, 1) : entries;
  const overflowEntries = overflow ? entries.slice(1) : [];

  const visibleElectedRaw = [
    ...directEntries.map((entry) => entry.electedCents),
    ...(overflow ? [sumSafeCents(overflowEntries.map((entry) => entry.electedCents))] : []),
  ];
  const visibleElected = allocate(visibleElectedRaw, line8TotalElected, roundingMode);

  directEntries.forEach((entry, index) => {
    const row = rows[index];
    if (!row) return;
    out.note(row.description, entry.description);
    if (entry.costCents !== undefined) out.amount(row.cost, entry.costCents);
    out.amount(row.elected, visibleElected[index] ?? entry.electedCents);
  });

  if (overflow) {
    const row2 = rows[1];
    const costEntries = overflowEntries
      .map((entry, idx) => (entry.costCents !== undefined ? { idx, costCents: entry.costCents } : undefined))
      .filter((item): item is { idx: number; costCents: number } => item !== undefined);
    const hasOverflowCost = costEntries.length > 0;
    const costRaw = costEntries.map((item) => item.costCents);
    const costTotal = sumSafeCents(costRaw);
    const costAllocValues = allocate(costRaw, costTotal, roundingMode);
    const costByIndex = new Map(costEntries.map((item, pos) => [item.idx, costAllocValues[pos] ?? item.costCents]));

    const electedRaw = overflowEntries.map((entry) => entry.electedCents);
    const electedTotal = visibleElected[1] ?? sumSafeCents(electedRaw);
    const electedAlloc = allocate(electedRaw, electedTotal, roundingMode);

    out.note(row2.description, `Additional section 179 property (${overflowEntries.length}) (see attached statement)`);
    if (hasOverflowCost) out.amount(row2.cost, costTotal);
    out.amount(row2.elected, electedTotal);

    const statement: ContinuationStatement = {
      formTitle: "Form 4562",
      taxYear,
      partLabel: "Part I - Section 179 Property (Line 6)",
      subtitle: "Overflow section 179 property summarized on Part I, Line 6, row 2",
      roundingMode,
      columns: [
        { header: "Description of property", width: 284 },
        { header: "Cost (business use only)", width: 120, align: "right" },
        { header: "Elected cost", width: 120, align: "right" },
      ],
      rows: overflowEntries.map((entry, idx) => {
        const allocatedCost = costByIndex.get(idx);
        return [entry.description, allocatedCost !== undefined ? fmt(allocatedCost) : "", fmt(electedAlloc[idx] ?? entry.electedCents)];
      }),
      totalsRow: ["Total (Form 4562, Part I, Line 6, row 2)", hasOverflowCost ? fmt(costTotal) : "", fmt(electedTotal)],
      totalChecks: [
        ...(hasOverflowCost ? [{ parentField: row2.cost, columnIndex: 1 }] : []),
        { parentField: row2.elected, columnIndex: 2 },
      ],
    };
    out.addContinuation(statement);
  }
}

export function fillForm4562RealPropertyRows(params: {
  out: SupportingFieldWriter;
  period: 27.5 | 39;
  entries: readonly Form4562RealPropertyEntry[];
  rows: readonly [Form4562RealPropertyRow, Form4562RealPropertyRow];
  taxYear: number;
  roundingMode: RoundingMode;
}): number {
  const { out, period, entries, rows, taxYear, roundingMode } = params;
  if (entries.length === 0) return 0;

  const fmt = (cents: number) => formatIrsDollarString(cents, roundingMode);
  const totalBasis = sumSafeCents(entries.map((entry) => entry.basisCents));
  const totalDeduction = sumSafeCents(entries.map((entry) => entry.deductionCents));
  const overflow = entries.length > rows.length;
  const directEntries = overflow ? entries.slice(0, 1) : entries;
  const overflowEntries = overflow ? entries.slice(1) : [];

  const visibleBasisRaw = [
    ...directEntries.map((entry) => entry.basisCents),
    ...(overflow ? [sumSafeCents(overflowEntries.map((entry) => entry.basisCents))] : []),
  ];
  const visibleDedRaw = [
    ...directEntries.map((entry) => entry.deductionCents),
    ...(overflow ? [sumSafeCents(overflowEntries.map((entry) => entry.deductionCents))] : []),
  ];
  const visibleBasis = allocate(visibleBasisRaw, totalBasis, roundingMode);
  const visibleDed = allocate(visibleDedRaw, totalDeduction, roundingMode);

  directEntries.forEach((entry, index) => {
    const row = rows[index];
    if (!row) return;
    out.note(row.monthYear, entry.monthYear);
    out.amount(row.basis, visibleBasis[index] ?? entry.basisCents);
    if (row.period) out.note(row.period, "39 yrs");
    out.amount(row.deduction, visibleDed[index] ?? entry.deductionCents);
  });

  if (overflow) {
    const row2 = rows[1];
    const basisRaw = overflowEntries.map((entry) => entry.basisCents);
    const dedRaw = overflowEntries.map((entry) => entry.deductionCents);
    const basisTotal = visibleBasis[1] ?? sumSafeCents(basisRaw);
    const dedTotal = visibleDed[1] ?? sumSafeCents(dedRaw);
    const basisAlloc = allocate(basisRaw, basisTotal, roundingMode);
    const dedAlloc = allocate(dedRaw, dedTotal, roundingMode);
    const lineCode = period === 27.5 ? "19i" : "19j";
    const partLabel =
      period === 27.5 ? "Part III - Residential Rental Property (Line 19i)" : "Part III - Nonresidential Real Property (Line 19j)";

    out.note(row2.monthYear, "Various");
    out.amount(row2.basis, basisTotal);
    if (row2.period) out.note(row2.period, "39 yrs");
    out.amount(row2.deduction, dedTotal);

    const statement: ContinuationStatement = {
      formTitle: "Form 4562",
      taxYear,
      partLabel,
      subtitle: `Overflow ${period}-year real property months summarized on Part III, Line ${lineCode}, row 2`,
      roundingMode,
      columns: [
        { header: "Month and year placed in service", width: 224 },
        { header: "Basis for depreciation", width: 150, align: "right" },
        { header: "Depreciation deduction", width: 150, align: "right" },
      ],
      rows: overflowEntries.map((entry, idx) => [
        entry.monthYear,
        fmt(basisAlloc[idx] ?? entry.basisCents),
        fmt(dedAlloc[idx] ?? entry.deductionCents),
      ]),
      totalsRow: [`Total (Form 4562, Part III, Line ${lineCode}, row 2)`, fmt(basisTotal), fmt(dedTotal)],
      totalChecks: [
        { parentField: row2.basis, columnIndex: 1 },
        { parentField: row2.deduction, columnIndex: 2 },
      ],
    };
    out.addContinuation(statement);
  }

  return totalDeduction;
}
