import { allocateProportionally, sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode } from "../../tax/core/schemas.js";
import { formatIrsDollarString } from "../field-format.js";
import type { Form8582ActivityRow } from "./f8582-table.js";
import { minus, type SupportingFieldWriter } from "./supporting-kit.js";

type Form8582AllocationPart = "six" | "seven" | "eight";

const PART_LAYOUT = {
  six: {
    tables: ["Table_Part6", "Table_PartVI"],
    base: 36,
    columns: 6,
    hasRatio: true,
    totals: ["f2_66", "f2_68", "f2_69"],
    label: "Part VI - Special Allowance",
    headers: ["(a) Loss", "(c) Special allowance", "(d) Subtract (c) from (a)"],
  },
  seven: {
    tables: ["Table_Part7", "Table_PartVII"],
    base: 70,
    columns: 5,
    hasRatio: true,
    totals: ["f2_95", "f2_97"],
    label: "Part VII - Allocation of Unallowed Losses",
    headers: ["(a) Loss", "(c) Unallowed loss"],
  },
  eight: {
    tables: ["Table_PartVIII", "Table_PartVIII"],
    base: 98,
    columns: 5,
    hasRatio: false,
    totals: ["f2_123", "f2_124", "f2_125"],
    label: "Part VIII - Allowed Losses",
    headers: ["(a) Loss", "(b) Unallowed loss", "(c) Allowed loss"],
  },
} as const;

export const FORM_8582_ALLOCATION_MAX_ROWS = 5;

const page2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export function form8582AllocationRow(part: Form8582AllocationPart, index: number, taxYear = 2025) {
  const layout = PART_LAYOUT[part];
  const table = layout.tables[taxYear >= 2026 ? 1 : 0];
  const cells = Array.from({ length: layout.columns }, (_, offset) =>
    page2(`${table}[0].Row${index + 1}[0].f2_${layout.base + index * layout.columns + offset}[0]`),
  );
  const [name = "", schedule = "", loss = "", ...rest] = cells;
  const ratio = layout.hasRatio ? (rest.shift() ?? "") : undefined;
  return { name, schedule, ratio, amounts: [loss, ...rest] };
}

function form8582AllocationTotals(part: Form8582AllocationPart): string[] {
  return PART_LAYOUT[part].totals.map((field) => page2(`${field}[0]`));
}

interface AllocationRow {
  name: string;
  schedule: string;
  amounts: number[];
}

function ratioText(weight: number, total: number): string {
  if (total <= 0) return "";
  const thousandths = (BigInt(weight) * 2000n + BigInt(total)) / (BigInt(total) * 2n);
  return `${thousandths / 1000n}.${String(thousandths % 1000n).padStart(3, "0")}`;
}

function sumColumn(rows: readonly AllocationRow[], column: number): number {
  return sumSafeCents(rows.map((r) => r.amounts[column] ?? 0));
}

interface PartContext {
  out: SupportingFieldWriter;
  taxYear: number;
  roundingMode: RoundingMode;
}

function writePart(ctx: PartContext, part: Form8582AllocationPart, rows: readonly AllocationRow[]): void {
  if (rows.length === 0) return;
  const { out, taxYear, roundingMode } = ctx;
  const layout = PART_LAYOUT[part];
  const lossTotal = sumColumn(rows, 0);
  const overflow = rows.length > FORM_8582_ALLOCATION_MAX_ROWS;
  const direct = overflow ? rows.slice(0, FORM_8582_ALLOCATION_MAX_ROWS - 1) : rows;
  const rest = rows.slice(direct.length);
  const visible = overflow
    ? [
        ...direct,
        {
          name: `Additional activities (${rest.length}) (see attached statement)`,
          schedule: "See statement",
          amounts: layout.headers.map((_, column) => sumColumn(rest, column)),
        },
      ]
    : direct;

  visible.forEach((row, index) => {
    const fields = form8582AllocationRow(part, index, taxYear);
    out.note(fields.name, row.name);
    out.note(fields.schedule, row.schedule);
    if (fields.ratio !== undefined) out.note(fields.ratio, ratioText(row.amounts[0] ?? 0, lossTotal));
    fields.amounts.forEach((field, column) => {
      out.amount(field, row.amounts[column] ?? 0);
    });
  });

  form8582AllocationTotals(part).forEach((field, column) => {
    out.amount(field, sumColumn(rows, column));
  });

  if (!overflow) return;
  const summary = form8582AllocationRow(part, FORM_8582_ALLOCATION_MAX_ROWS - 1, taxYear);
  const format = (cents: number) => formatIrsDollarString(cents, roundingMode);
  out.addContinuation({
    formTitle: "Form 8582",
    taxYear,
    partLabel: layout.label,
    subtitle: `Overflow passive activities summarized on row ${FORM_8582_ALLOCATION_MAX_ROWS}`,
    roundingMode,
    columns: [
      { header: "Name of activity", width: 164 },
      { header: "Form or schedule", width: 90 },
      ...layout.headers.map((header) => ({ header, width: 90, align: "right" as const })),
    ],
    rows: rest.map((row) => [row.name, row.schedule, ...row.amounts.map(format)]),
    totalsRow: ["Total", "", ...layout.headers.map((_, column) => format(sumColumn(rest, column)))],
    totalChecks: summary.amounts.map((parentField, column) => ({ parentField, columnIndex: column + 2 })),
  });
}

function allocateInOrder(
  rows: readonly Form8582ActivityRow[],
  totalCents: number,
  weight: (row: Form8582ActivityRow) => number,
  roundRational: (num: bigint, den: bigint) => number,
): Map<Form8582ActivityRow, number> {
  const shares = allocateProportionally(totalCents, rows.map(weight), roundRational);
  return new Map(rows.map((row, i) => [row, shares[i] ?? 0]));
}

export function writeForm8582Allocations(
  params: PartContext & {
    activeRows: readonly Form8582ActivityRow[];
    otherRows: readonly Form8582ActivityRow[];
    specialAllowanceCents: number;
    unallowedCents: number;
    roundRational: (num: bigint, den: bigint) => number;
  },
): void {
  const { activeRows, otherRows, specialAllowanceCents, unallowedCents, roundRational } = params;
  const activeLosses = activeRows.filter((r) => r.overallLoss > 0);
  const losses = [...activeRows, ...otherRows].filter((r) => sumSafeCents([r.loss, r.priorLoss]) > 0);
  const engineOrder = [...losses].sort((a, b) => a.order - b.order);
  const shares = allocateInOrder(engineOrder, specialAllowanceCents, (r) => (activeLosses.includes(r) ? r.overallLoss : 0), roundRational);
  if (specialAllowanceCents > 0) {
    writePart(
      params,
      "six",
      activeLosses.map((r) => {
        const share = shares.get(r) ?? 0;
        return { name: r.name, schedule: r.reportedOn, amounts: [r.overallLoss, share, minus(r.overallLoss, share)] };
      }),
    );
  }
  if (unallowedCents <= 0) return;

  const remaining = (r: Form8582ActivityRow) => minus(r.overallLoss, shares.get(r) ?? 0);
  const unallowed = allocateInOrder(engineOrder, unallowedCents, remaining, roundRational);
  writePart(
    params,
    "seven",
    losses.flatMap((r) => {
      const loss = remaining(r);
      return loss > 0 ? [{ name: r.name, schedule: r.reportedOn, amounts: [loss, unallowed.get(r) ?? 0] }] : [];
    }),
  );
  writePart(
    params,
    "eight",
    losses.map((r) => {
      const loss = sumSafeCents([r.loss, r.priorLoss]);
      const disallowed = unallowed.get(r) ?? 0;
      return { name: r.name, schedule: r.reportedOn, amounts: [loss, disallowed, minus(loss, disallowed)] };
    }),
  );
}
