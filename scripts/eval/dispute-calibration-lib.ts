import { FORM_TYPE_LABELS, RECORD_ARRAY_KEYS } from "../../src/ai/index.js";

export interface TraceTelemetry {
  stage?: string;
  model?: string;
  estimatedCostUsd?: number;
  costUsd?: number;
  shadowDisagreements?: number;
  disputeKeys?: string[];
}

export interface PageTraceRecord {
  pageId?: string;
  id?: string;
  filename?: string;
  pageIndex?: number;
  pageNumber?: number;
  formType?: string;
  formTypes?: string[];
  disputes?: string[];
  disputeKeys?: string[];
  disagreements?: unknown[];
  escalated?: boolean;
  judgeInvoked?: boolean;
  modelUsed?: string | null;
  telemetry?: TraceTelemetry[];
  totalCostUsd?: number;
  costUsd?: number;
  recordsExtracted?: number;
  extractedRecords?: number;
  recordCount?: number;
  recordsExpected?: number;
  expectedRecords?: number;
  judgeValues?: Record<string, unknown>;
  finalValues?: Record<string, unknown>;
  finalPage?: Record<string, unknown>;
  page?: Record<string, unknown>;
  audit?: Record<string, unknown>;
  triage?: { formType?: string };
  [key: string]: unknown;
}

export interface GroundTruthField {
  field: string;
  correctValue?: unknown;
  expectedValue?: unknown;
  groundTruthValue?: unknown;
  value?: unknown;
  judgeValue?: unknown;
  judgePick?: unknown;
  pickedValue?: unknown;
  finalValue?: unknown;
}

export interface GroundTruthLabel {
  pageId?: string;
  id?: string;
  filename?: string;
  pageIndex?: number;
  pageNumber?: number;
  formType?: string;
  recordsExpected?: number;
  expectedRecords?: number;
  disputedFields?: GroundTruthField[];
  fields?: GroundTruthField[];
  [key: string]: unknown;
}

export interface CalibrationMetrics {
  formType: string;
  pages: number;
  agreedPages: number;
  escalatedPages: number;
  disputedFields: number;
  agreementRate: number;
  disputedFieldsPerPage: number;
  escalationRate: number;
  judgeCorrect: number;
  judgeWrong: number;
  judgeAccuracy: number;
  recordsExpected: number;
  recordsExtracted: number;
  recordsLost: number;
  totalCostUsd: number;
  usdPerPage: number;
}

export interface CalibrationReport {
  mode: string;
  overall: CalibrationMetrics;
  byFormType: CalibrationMetrics[];
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function asRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = asRecord(value);
  if (record)
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}

export { parseJsonl } from "./dispute-calibration-schema.js";
export function disputedFieldCount(trace: PageTraceRecord): number {
  if (Array.isArray(trace.disputes)) return trace.disputes.length;
  const telemetry = trace.telemetry ?? [];
  const shadow = telemetry.map((call) => call.shadowDisagreements).filter((value): value is number => typeof value === "number");
  const shadowMax = shadow.length > 0 ? Math.max(...shadow) : 0;
  if (shadowMax > 0) return shadowMax;
  if (Array.isArray(trace.disputeKeys) && trace.disputeKeys.length > 0) return trace.disputeKeys.length;
  if (Array.isArray(trace.disagreements) && trace.disagreements.length > 0) return trace.disagreements.length;
  const nested = telemetry.flatMap((call) => call.disputeKeys ?? []);
  return nested.length;
}

export function traceEscalated(trace: PageTraceRecord): boolean {
  if (typeof trace.escalated === "boolean") return trace.escalated;
  if (typeof trace.judgeInvoked === "boolean") return trace.judgeInvoked;
  if ((trace.telemetry ?? []).some((call) => call.stage === "escalation")) return true;
  const audit = asRecord(trace.audit);
  return typeof audit?.escalated === "boolean" ? audit.escalated : false;
}

export function traceCostUsd(trace: PageTraceRecord): number {
  const direct = num(trace.totalCostUsd) ?? num(trace.costUsd);
  if (direct !== undefined) return direct;
  const auditCost = num(asRecord(trace.audit)?.totalCostUsd);
  if (auditCost !== undefined) return auditCost;
  return (trace.telemetry ?? []).reduce((sum, call) => sum + (num(call.estimatedCostUsd) ?? num(call.costUsd) ?? 0), 0);
}

export function countPageRecords(page: unknown): number {
  const record = asRecord(page);
  return record ? RECORD_ARRAY_KEYS.reduce((sum, key) => sum + (Array.isArray(record[key]) ? record[key].length : 0), 0) : 0;
}

function resolvePath(root: unknown, path: string): unknown {
  let current: unknown = root;
  for (const part of path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter(Boolean)) {
    const record = asRecord(current);
    if (Array.isArray(current)) current = current[Number(part)];
    else if (record) current = record[part];
    else return undefined;
  }
  return current;
}

function judgePick(trace: PageTraceRecord, field: GroundTruthField): unknown {
  const labeled = field.judgeValue ?? field.judgePick ?? field.pickedValue ?? field.finalValue;
  if (labeled !== undefined) return labeled;
  if (trace.judgeValues && field.field in trace.judgeValues) return trace.judgeValues[field.field];
  if (trace.finalValues && field.field in trace.finalValues) return trace.finalValues[field.field];
  for (const root of [trace.finalPage, trace.page]) {
    const resolved = root ? resolvePath(root, field.field) : undefined;
    if (resolved !== undefined) return resolved;
  }
  return undefined;
}

function expectedFieldValue(field: GroundTruthField): unknown {
  for (const key of ["correctValue", "expectedValue", "groundTruthValue", "value"] as const) {
    if (field[key] !== undefined) return field[key];
  }
  return undefined;
}

function formTypeOf(trace: PageTraceRecord, label: GroundTruthLabel | undefined): string {
  if (trace.formType) return trace.formType;
  if (trace.formTypes?.[0]) return trace.formTypes[0];
  if (label?.formType) return label.formType;
  const page = asRecord(trace.finalPage) ?? asRecord(trace.page);
  const declared = page?.formTypes;
  if (Array.isArray(declared) && typeof declared[0] === "string") return declared[0];
  if (page) {
    for (const key of RECORD_ARRAY_KEYS) if (Array.isArray(page[key]) && page[key].length > 0) return FORM_TYPE_LABELS[key];
  }
  const keySource = [...(trace.disputeKeys ?? []), ...(trace.disputes ?? [])].join(" ");
  for (const key of RECORD_ARRAY_KEYS) if (keySource.includes(key)) return FORM_TYPE_LABELS[key];
  const triageForm = trace.triage?.formType;
  return triageForm && triageForm !== "tax_data" && triageForm !== "noise" ? triageForm : "unknown";
}

function pageKeyCandidates(record: { pageId?: string; id?: string; filename?: string; pageIndex?: number; pageNumber?: number }): string[] {
  const keys = [record.pageId, record.id].filter((key): key is string => Boolean(key));
  if (!record.filename) return keys;
  const oneBased = record.pageNumber ?? (typeof record.pageIndex === "number" ? record.pageIndex + 1 : undefined);
  if (oneBased !== undefined) keys.push(`${record.filename}#${oneBased}`, `${record.filename}:${oneBased}`);
  if (typeof record.pageIndex === "number") keys.push(`${record.filename}@idx:${record.pageIndex}`);
  return keys;
}

function labelMap(labels: readonly GroundTruthLabel[]): Map<string, GroundTruthLabel> {
  const map = new Map<string, GroundTruthLabel>();
  for (const label of labels) for (const key of pageKeyCandidates(label)) if (!map.has(key)) map.set(key, label);
  return map;
}

function blankMetrics(formType: string): CalibrationMetrics {
  return {
    formType,
    pages: 0,
    agreedPages: 0,
    escalatedPages: 0,
    disputedFields: 0,
    agreementRate: 0,
    disputedFieldsPerPage: 0,
    escalationRate: 0,
    judgeCorrect: 0,
    judgeWrong: 0,
    judgeAccuracy: 0,
    recordsExpected: 0,
    recordsExtracted: 0,
    recordsLost: 0,
    totalCostUsd: 0,
    usdPerPage: 0,
  };
}
function finalize(metrics: CalibrationMetrics): CalibrationMetrics {
  const judged = metrics.judgeCorrect + metrics.judgeWrong;
  return {
    ...metrics,
    agreementRate: metrics.pages > 0 ? metrics.agreedPages / metrics.pages : 0,
    disputedFieldsPerPage: metrics.pages > 0 ? metrics.disputedFields / metrics.pages : 0,
    escalationRate: metrics.pages > 0 ? metrics.escalatedPages / metrics.pages : 0,
    judgeAccuracy: judged > 0 ? metrics.judgeCorrect / judged : 0,
    usdPerPage: metrics.pages > 0 ? metrics.totalCostUsd / metrics.pages : 0,
  };
}

export function computeCalibration(
  traces: readonly PageTraceRecord[],
  labels: readonly GroundTruthLabel[] = [],
  mode = "offline",
): CalibrationReport {
  const byKey = labelMap(labels);
  const groups = new Map<string, CalibrationMetrics>();
  const overall = blankMetrics("ALL");
  const apply = (metrics: CalibrationMetrics, trace: PageTraceRecord, label: GroundTruthLabel | undefined) => {
    const disputed = disputedFieldCount(trace);
    const escalated = traceEscalated(trace);
    metrics.pages += 1;
    if (disputed === 0) metrics.agreedPages += 1;
    if (escalated) metrics.escalatedPages += 1;
    metrics.disputedFields += disputed;
    for (const field of label?.disputedFields ?? label?.fields ?? []) {
      const expectedValue = expectedFieldValue(field);
      if (expectedValue === undefined) continue;
      const pick = judgePick(trace, field);
      if (pick !== undefined && canonical(pick) === canonical(expectedValue)) metrics.judgeCorrect += 1;
      else metrics.judgeWrong += 1;
    }
    const expected = num(label?.recordsExpected) ?? num(label?.expectedRecords) ?? num(trace.recordsExpected) ?? num(trace.expectedRecords);
    const extracted =
      num(trace.recordsExtracted) ??
      num(trace.extractedRecords) ??
      num(trace.recordCount) ??
      (trace.finalPage || trace.page ? countPageRecords(trace.finalPage ?? trace.page) : undefined);
    if (expected !== undefined) metrics.recordsExpected += expected;
    if (extracted !== undefined) metrics.recordsExtracted += extracted;
    if (expected !== undefined && extracted !== undefined) metrics.recordsLost += Math.max(0, expected - extracted);
    metrics.totalCostUsd += traceCostUsd(trace);
  };
  for (const trace of traces) {
    const label = pageKeyCandidates(trace)
      .map((key) => byKey.get(key))
      .find(Boolean);
    const formType = formTypeOf(trace, label);
    if (!groups.has(formType)) groups.set(formType, blankMetrics(formType));
    apply(overall, trace, label);
    const metrics = groups.get(formType);
    if (metrics !== undefined) apply(metrics, trace, label);
  }
  return {
    mode,
    overall: finalize(overall),
    byFormType: [...groups.values()].sort((a, b) => a.formType.localeCompare(b.formType)).map(finalize),
  };
}

export function formatCalibrationTable(report: CalibrationReport): string {
  const header =
    "| Form | Pages | Agreement | Disputed/Page | Escalation | Judge Correct | Judge Wrong | Judge Acc | Records Exp | Records Ext | Records Lost | Cost USD | USD/Page |";
  const sep = "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |";
  const row = (m: CalibrationMetrics) =>
    `| ${m.formType} | ${m.pages} | ${m.agreementRate.toFixed(4)} | ${m.disputedFieldsPerPage.toFixed(4)} | ${m.escalationRate.toFixed(4)} | ${m.judgeCorrect} | ${m.judgeWrong} | ${m.judgeAccuracy.toFixed(4)} | ${m.recordsExpected} | ${m.recordsExtracted} | ${m.recordsLost} | ${m.totalCostUsd.toFixed(6)} | ${m.usdPerPage.toFixed(6)} |`;
  return [header, sep, ...report.byFormType.map(row), row(report.overall)].join("\n");
}
