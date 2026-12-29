import { sumSafeCents } from "../../tax/core/money.js";
import type { RoundingMode } from "../../tax/core/schemas.js";
import { allocateWholeDollarsCents, type ContinuationStatement, formatIrsDollarString } from "../field-format.js";
import type { SupportingFieldWriter } from "./supporting-kit.js";

export interface Form8582ActivityRow {
  name: string;
  reportedOn: string;
  order: number;
  income: number;
  loss: number;
  priorLoss: number;
  overallGain: number;
  overallLoss: number;
}

interface Form8582TableRowFields {
  readonly name: string;
  readonly netIncome: string;
  readonly netLoss: string;
  readonly priorLoss: string;
  readonly gain: string;
  readonly loss: string;
}

interface Form8582TableTotalsFields {
  readonly income: string;
  readonly loss: string;
  readonly priorLoss: string;
  readonly gain: string;
  readonly overallLoss: string;
}

function allocateColumn(values: readonly number[], totalCents: number, mode: RoundingMode): number[] {
  if (mode !== "wholeDollar" || values.length === 0) return [...values];
  return allocateWholeDollarsCents(values, totalCents);
}

export function writeForm8582TableRows(params: {
  out: SupportingFieldWriter;
  rows: readonly Form8582ActivityRow[];
  maxRows: number;
  rowFields: (index: number) => Form8582TableRowFields;
  totals: Form8582TableTotalsFields;
  taxYear: number;
  roundingMode: RoundingMode;
  partLabel: string;
  row5Label: string;
}): void {
  const { out, rows, maxRows, rowFields, totals, taxYear, roundingMode, partLabel, row5Label } = params;
  if (rows.length === 0) return;

  const totalIncome = sumSafeCents(rows.map((r) => r.income));
  const totalLoss = sumSafeCents(rows.map((r) => r.loss));
  const totalPriorLoss = sumSafeCents(rows.map((r) => r.priorLoss));
  const totalGain = sumSafeCents(rows.map((r) => r.overallGain));
  const totalOverallLoss = sumSafeCents(rows.map((r) => r.overallLoss));

  const overflow = rows.length > maxRows;
  const directLimit = overflow ? maxRows - 1 : rows.length;
  const directRows = rows.slice(0, directLimit);
  const overflowRows = overflow ? rows.slice(directLimit) : [];

  const visibleIncomeRaw = [...directRows.map((r) => r.income), ...(overflow ? [sumSafeCents(overflowRows.map((r) => r.income))] : [])];
  const visibleLossRaw = [...directRows.map((r) => r.loss), ...(overflow ? [sumSafeCents(overflowRows.map((r) => r.loss))] : [])];
  const visiblePriorRaw = [
    ...directRows.map((r) => r.priorLoss),
    ...(overflow ? [sumSafeCents(overflowRows.map((r) => r.priorLoss))] : []),
  ];
  const visibleGainRaw = [
    ...directRows.map((r) => r.overallGain),
    ...(overflow ? [sumSafeCents(overflowRows.map((r) => r.overallGain))] : []),
  ];
  const visibleOverallLossRaw = [
    ...directRows.map((r) => r.overallLoss),
    ...(overflow ? [sumSafeCents(overflowRows.map((r) => r.overallLoss))] : []),
  ];

  const visIncome = allocateColumn(visibleIncomeRaw, totalIncome, roundingMode);
  const visLoss = allocateColumn(visibleLossRaw, totalLoss, roundingMode);
  const visPrior = allocateColumn(visiblePriorRaw, totalPriorLoss, roundingMode);
  const visGain = allocateColumn(visibleGainRaw, totalGain, roundingMode);
  const visOverallLoss = allocateColumn(visibleOverallLossRaw, totalOverallLoss, roundingMode);

  directRows.forEach((row, index) => {
    const f = rowFields(index);
    out.note(f.name, row.name);
    out.nonZero(f.netIncome, visIncome[index] ?? row.income);
    out.nonZero(f.netLoss, visLoss[index] ?? row.loss);
    out.nonZero(f.priorLoss, visPrior[index] ?? row.priorLoss);
    out.nonZero(f.gain, visGain[index] ?? row.overallGain);
    out.nonZero(f.loss, visOverallLoss[index] ?? row.overallLoss);
  });

  if (overflow) {
    const summaryIndex = maxRows - 1;
    const summaryFields = rowFields(summaryIndex);
    const sumInc = visIncome[summaryIndex] ?? 0;
    const sumLoss = visLoss[summaryIndex] ?? 0;
    const sumPrior = visPrior[summaryIndex] ?? 0;
    const sumGain = visGain[summaryIndex] ?? 0;
    const sumOverallLoss = visOverallLoss[summaryIndex] ?? 0;

    out.note(summaryFields.name, `Additional activities (${overflowRows.length}) (see attached statement)`);
    out.nonZero(summaryFields.netIncome, sumInc);
    out.nonZero(summaryFields.netLoss, sumLoss);
    out.nonZero(summaryFields.priorLoss, sumPrior);
    out.nonZero(summaryFields.gain, sumGain);
    out.nonZero(summaryFields.loss, sumOverallLoss);

    const contInc = allocateColumn(
      overflowRows.map((r) => r.income),
      sumInc,
      roundingMode,
    );
    const contLoss = allocateColumn(
      overflowRows.map((r) => r.loss),
      sumLoss,
      roundingMode,
    );
    const contPrior = allocateColumn(
      overflowRows.map((r) => r.priorLoss),
      sumPrior,
      roundingMode,
    );
    const contGain = allocateColumn(
      overflowRows.map((r) => r.overallGain),
      sumGain,
      roundingMode,
    );
    const contOverallLoss = allocateColumn(
      overflowRows.map((r) => r.overallLoss),
      sumOverallLoss,
      roundingMode,
    );

    const fmtNz = (cents: number) => (cents === 0 ? "" : formatIrsDollarString(cents, roundingMode));
    const statement: ContinuationStatement = {
      formTitle: "Form 8582",
      taxYear,
      partLabel,
      subtitle: `Overflow passive activities summarized on ${row5Label}`,
      roundingMode,
      columns: [
        { header: "Name of activity", width: 164 },
        { header: "Net income", width: 72, align: "right" },
        { header: "Net loss", width: 72, align: "right" },
        { header: "Prior loss", width: 72, align: "right" },
        { header: "Overall gain", width: 72, align: "right" },
        { header: "Overall loss", width: 72, align: "right" },
      ],
      rows: overflowRows.map((row, idx) => [
        row.name,
        fmtNz(contInc[idx] ?? row.income),
        fmtNz(contLoss[idx] ?? row.loss),
        fmtNz(contPrior[idx] ?? row.priorLoss),
        fmtNz(contGain[idx] ?? row.overallGain),
        fmtNz(contOverallLoss[idx] ?? row.overallLoss),
      ]),
      totalsRow: [`Total (${row5Label})`, fmtNz(sumInc), fmtNz(sumLoss), fmtNz(sumPrior), fmtNz(sumGain), fmtNz(sumOverallLoss)],
      totalChecks: [
        { parentField: summaryFields.netIncome, columnIndex: 1 },
        { parentField: summaryFields.netLoss, columnIndex: 2 },
        { parentField: summaryFields.priorLoss, columnIndex: 3 },
        { parentField: summaryFields.gain, columnIndex: 4 },
        { parentField: summaryFields.loss, columnIndex: 5 },
      ],
    };
    out.addContinuation(statement);
  }

  out.nonZero(totals.income, totalIncome);
  out.nonZero(totals.loss, totalLoss);
  out.nonZero(totals.priorLoss, totalPriorLoss);
  out.nonZero(totals.gain, totalGain);
  out.nonZero(totals.overallLoss, totalOverallLoss);
}
