import { scheduleDForm8949Lots, scheduleDForm8949Pages } from "../../export/filing-plan/filing-plan.js";
import { buildFilingTransferSheet, describeSchedule2, type FilingLine } from "../../export/transfer-sheet.js";
import { traceKey, traceRelations } from "../../pipeline/line-provenance-graph.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import { form1040LineLabels, form8949Box, type LineProvenance, scheduleOneAdditionalIncomeCents } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { getCachedReturnProvenance } from "./return-parse-cache.js";

export { traceRelations };

const DISPLAY_PRIORITY = [
  "Form 1040",
  "Schedule 1",
  "Schedule 1-A",
  "Schedule 2",
  "Schedule 3",
  "Schedule A",
  "Schedule B",
  "Schedule C",
  "Schedule D",
  "Schedule E",
  "Schedule F",
  "Schedule SE",
  "Form 8949",
  "Form 8995",
  "Form 8995-A",
  "Form 6251",
  "Form 8960 / 8959",
  "Form 8962",
  "Form 1116",
  "Form 8889",
  "Form 8582",
  "Form 4684",
  "Form 5695",
];

const MULTI_STATE_SUMMARY_FORM = "Multi-State Summary";

export const mirrorRowKey = (row: FilingLine) => JSON.stringify([row.form, row.line || row.label]);

function supplementalRows(result: TaxCalculationResult, input?: TaxReturnInput, includeForm8949 = true): FilingLine[] {
  const f = result.federal;
  const rows: FilingLine[] = [];
  const add = (form: string, line: string, label: string, amountCents: number) => rows.push({ form, line, label, amountCents });

  const f1040Lines = form1040LineLabels(f.taxYear);
  add("Form 1040", "1z", "Total wages", f.wagesCents);
  const additionalIncome = scheduleOneAdditionalIncomeCents(f);
  if (additionalIncome !== 0 || f.adjustmentsCents !== 0) {
    add("Form 1040", "8", "Additional income from Schedule 1", additionalIncome);
    add("Schedule 1", "10", "Additional income", additionalIncome);
    add("Schedule 1", "26", "Adjustments to income", f.adjustmentsCents);
  }
  if (f.excessAptcRepaymentCents !== 0) add("Schedule 2", "1a", "Excess advance premium tax credit repayment", f.excessAptcRepaymentCents);
  if (f.amtCents !== 0) add("Schedule 2", f1040Lines.schedule2Amt, "Alternative minimum tax", f.amtCents);
  const sch2 = describeSchedule2(f);
  const surtaxLines = new Set([`Sch 2 L${sch2.labels.niit}`, `Sch 2 L${sch2.labels.addlMedSe}`, `Sch 2 L${sch2.labels.addlMedWage}`]);
  for (const entry of sch2.partTwoLines) {
    if (entry.amountCents !== 0 && surtaxLines.has(entry.line)) {
      add("Schedule 2", entry.line.slice("Sch 2 L".length), entry.label, entry.amountCents);
    }
  }
  if (f.deductionUsed === "itemized") add("Schedule A", "17", "Total itemized deductions", f.deductionCents);
  if (f.taxableInterestCents !== 0 || f.ordinaryDividendsCents !== 0) {
    add("Schedule B", "4", "Taxable interest", f.taxableInterestCents);
    add("Schedule B", "6", "Ordinary dividends", f.ordinaryDividendsCents);
  }
  if (f.scheduleCNetProfitCents !== 0) add("Schedule C", "", "Net profit or loss across businesses", f.scheduleCNetProfitCents);
  if (f.scheduleEOrdinaryIncomeCents !== 0) add("Schedule E", "", "Reported ordinary income or loss", f.scheduleEOrdinaryIncomeCents);
  const farmProfit = f.scheduleF?.line34NetFarmProfitCents ?? 0;
  if (farmProfit !== 0) add("Schedule F", "34", "Net farm profit or (loss)", farmProfit);
  if (f.seTaxCents !== 0) {
    add("Schedule SE", "", "Self-employment tax across filers", f.seTaxCents);
    add("Schedule SE", "", "Deductible part across filers", f.deductibleHalfSeTaxCents);
  }
  if (f.qbiDeductionCents !== 0 || f.qbiLossCarryforwardOutCents !== 0) {
    add(
      f.qbiAboveThreshold ? "Form 8995-A" : "Form 8995",
      f.qbiAboveThreshold ? "39" : "15",
      "Qualified business income deduction",
      f.qbiDeductionCents,
    );
  }
  if (includeForm8949 && input && scheduleDForm8949Lots(input, f).length > 0) {
    const { short, long } = scheduleDForm8949Pages(input, f);
    for (const [part, pages] of [
      ["I", short],
      ["II", long],
    ] as const) {
      for (const [index, { box, totals }] of pages.entries()) {
        add("Form 8949", "", `Page ${index + 1} · Part ${part} · Box ${box} total gain or loss`, totals.gainLossCents);
      }
    }
  }
  return rows;
}

function normalize(row: FilingLine): FilingLine {
  if (row.form !== "Form 1040") return row;
  const schedule = /^Sch ([123]) L(.+)$/.exec(row.line);
  return schedule ? { ...row, form: `Schedule ${schedule[1]}`, line: schedule[2] ?? row.line } : row;
}

export function mirrorGroups(
  result: TaxCalculationResult,
  input?: TaxReturnInput,
  lines = buildFilingTransferSheet(result),
  options?: { includeForm8949?: boolean },
) {
  const includeForm8949 = options?.includeForm8949 ?? true;
  const stateForms = new Set((result.stateReturns?.length ? result.stateReturns : [result.state]).map((state) => state.formName));
  const rows = new Map<string, FilingLine>();
  const transferred = lines.map(normalize);
  for (const [formLine, scheduleLine, label] of [
    ["20", "8", "Nonrefundable credits"],
    ["31", "15", "Other payments and refundable credits"],
  ] as const) {
    const row = lines.find((entry) => entry.form === "Form 1040" && entry.line === formLine);
    if (row && row.amountCents !== 0) transferred.push({ form: "Schedule 3", line: scheduleLine, label, amountCents: row.amountCents });
  }
  const capitalActivity = Boolean(
    input?.capitalLots.length ||
      result.federal.scheduleD.combinedCapitalGainLossCents ||
      result.federal.scheduleD.netShortTermGainLossCents ||
      result.federal.scheduleD.netLongTermGainLossCents ||
      result.federal.scheduleD.capitalLossCarryforwardCents ||
      result.federal.scheduleD.capitalGainDistributionsCents,
  );
  for (const row of [...transferred, ...supplementalRows(result, input, includeForm8949)]) {
    if (
      (row.form === "Schedule D" && !capitalActivity) ||
      (row.form === "Schedule B" && result.federal.taxableInterestCents === 0 && result.federal.ordinaryDividendsCents === 0)
    )
      continue;
    const key = mirrorRowKey(row);
    if (!rows.has(key)) rows.set(key, row);
  }
  const groups = new Map<string, FilingLine[]>();
  for (const row of rows.values()) {
    const group = groups.get(row.form) ?? [];
    group.push(row);
    groups.set(row.form, group);
  }
  if (!includeForm8949 && input && scheduleDForm8949Lots(input, result.federal).length > 0 && !groups.has("Form 8949")) {
    groups.set("Form 8949", []);
  }
  const priorityIndex = (form: string) => DISPLAY_PRIORITY.indexOf(form);
  const bucket = (form: string): number => {
    if (priorityIndex(form) >= 0) return 0;
    if (form === MULTI_STATE_SUMMARY_FORM) return 3;
    if (stateForms.has(form)) return 2;
    return 1;
  };
  return [...groups]
    .sort(([a], [b]) => {
      const bucketDiff = bucket(a) - bucket(b);
      if (bucketDiff !== 0) return bucketDiff;
      if (bucket(a) === 0) return priorityIndex(a) - priorityIndex(b);
      return a.localeCompare(b, "en", { numeric: true });
    })
    .map(([form, entries]) => ({
      form,
      state: stateForms.has(form) || form === MULTI_STATE_SUMMARY_FORM,
      entries: entries.sort((a, b) => a.line.localeCompare(b.line, "en", { numeric: true })),
    }));
}

function normalizeTraceRow(row: FilingLine): { form: string; line: string } {
  const normalized = normalize(row);
  if (normalized.line) return { form: normalized.form, line: normalized.line };
  if (normalized.form === "Schedule C") return { form: "Schedule C", line: "31" };
  if (normalized.form === "Schedule E") return { form: "Schedule E", line: "41" };
  if (normalized.form === "Schedule SE") return { form: "Schedule SE", line: normalized.label.startsWith("Deductible") ? "13" : "12" };
  return { form: normalized.form, line: normalized.label };
}

function stateTraceKey(label: string) {
  if (/\btaxable income$/i.test(label)) return "taxable-income";
  if (!/^federal\b/i.test(label) && /\badjusted gross income$/i.test(label)) return "agi";
  if (/\btax before credits$/i.test(label)) return "tax-before-credits";
  if (/\btotal tax$/i.test(label) || /^NC income tax \(/i.test(label)) return "total-tax";
  if (/\btotal payments$/i.test(label) || /^NC withholding & estimated payments$/i.test(label)) return "payments";
  if (/\bincome tax withheld$/i.test(label)) return "withholding";
  if (/\bamount owed$/i.test(label)) return "owed";
  if (/\brefund$/i.test(label) || /^NC overpayment before optional fund contributions$/i.test(label)) return "refund";
  return undefined;
}

export interface TraceIndex {
  byTraceKey: Map<string, LineProvenance>;
  byRawLine: Map<string, LineProvenance>;
  byFormLine: Map<string, LineProvenance>;
}

const traceIndexKey = (form: string, amountCents: number, lineKey: string) => `${form}\0${amountCents}\0${lineKey}`;
const formLineKey = (form: string, lineKey: string) => `${form}\0${lineKey}`;

export function buildTraceIndex(lines: readonly LineProvenance[]): TraceIndex {
  const byTraceKey = new Map<string, LineProvenance>();
  const byRawLine = new Map<string, LineProvenance>();
  const byFormLine = new Map<string, LineProvenance>();
  for (const line of lines) {
    const normalizedLine = traceKey(line.line);
    const tk = traceIndexKey(line.form, line.amountCents, normalizedLine);
    if (!byTraceKey.has(tk)) byTraceKey.set(tk, line);
    const rk = traceIndexKey(line.form, line.amountCents, line.line);
    if (!byRawLine.has(rk)) byRawLine.set(rk, line);
    const fl = formLineKey(line.form, normalizedLine);
    if (!byFormLine.has(fl)) byFormLine.set(fl, line);
  }
  return { byTraceKey, byRawLine, byFormLine };
}

export function traceForRow(row: FilingLine, linesOrIndex: readonly LineProvenance[] | TraceIndex) {
  const index = "byTraceKey" in linesOrIndex ? linesOrIndex : buildTraceIndex(linesOrIndex);
  const { form, line } = normalizeTraceRow(row);
  const primary = index.byTraceKey.get(traceIndexKey(form, row.amountCents, traceKey(line)));
  if (primary) return primary;
  const stateKey = stateTraceKey(row.label);
  return stateKey ? index.byRawLine.get(traceIndexKey(form, row.amountCents, stateKey)) : undefined;
}

export function traceForFormLine(form: string, line: string, linesOrIndex: readonly LineProvenance[] | TraceIndex) {
  const index = "byTraceKey" in linesOrIndex ? linesOrIndex : buildTraceIndex(linesOrIndex);
  return index.byFormLine.get(formLineKey(form, traceKey(line)));
}

export function mirrorTrace(input: TaxReturnInput, result: TaxCalculationResult) {
  const provenance = getCachedReturnProvenance(input, result);
  return [...provenance.federal, ...Object.values(provenance.states).flat()];
}

function comparableCapitalLots(current: TaxReturnInput, prior: TaxReturnInput): boolean {
  const lots = current.capitalLots;
  if (lots.length !== prior.capitalLots.length || new Set(lots.map((lot) => lot.id)).size !== lots.length) return false;
  return lots.every((lot, index) => {
    const previous = prior.capitalLots[index];
    return previous?.id === lot.id && form8949Box(previous) === form8949Box(lot);
  });
}

export function mirrorPreviousValues(
  taxYear: number,
  current: TaxReturnInput | undefined,
  previousResult: TaxCalculationResult | null | undefined,
  previous: TaxReturnInput | undefined,
  options?: { includeForm8949?: boolean },
) {
  const map = new Map<string, number>();
  if (!previousResult || previousResult.federal.taxYear !== taxYear) return map;
  const includeForm8949 = options?.includeForm8949 ?? true;
  const comparable = includeForm8949 && Boolean(current && previous && comparableCapitalLots(current, previous));
  for (const group of mirrorGroups(previousResult, comparable ? previous : undefined, undefined, { includeForm8949: comparable })) {
    if (group.form === "Form 8949" && !comparable) continue;
    for (const row of group.entries) map.set(mirrorRowKey(row), row.amountCents);
  }
  return map;
}
