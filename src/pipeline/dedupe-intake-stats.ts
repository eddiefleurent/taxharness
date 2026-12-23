export type FileIntakeSourceKind = "deterministic" | "ai_pdf" | "skipped" | "error";

export interface FileIntakeTelemetry {
  filename: string;
  sourceKind: FileIntakeSourceKind;
  pageCount: number;
  extractedPages: number;
  recordCount: number;
  duplicateSuppressedCount: number;
  unreadPages: number[];
  forms: string[];
  estimatedCostUsd?: number;
  model?: string;
  errorCode?: string;
  errorMessage?: string;
  retryable?: boolean;
}

export interface StructuredFileIntakeStats {
  filename: string;
  recordCount: number;
  duplicateSuppressedCount: number;
  forms: Set<string>;
}

export function recordStructuredFileIntake(
  map: Map<string, StructuredFileIntakeStats> | undefined,
  filename: string,
  delta: { recordCount?: number; duplicateSuppressedCount?: number; forms?: readonly string[] },
): void {
  if (!map) return;
  let entry = map.get(filename);
  if (!entry) {
    entry = { filename, recordCount: 0, duplicateSuppressedCount: 0, forms: new Set<string>() };
    map.set(filename, entry);
  }
  if (delta.recordCount) entry.recordCount += delta.recordCount;
  if (delta.duplicateSuppressedCount) entry.duplicateSuppressedCount += delta.duplicateSuppressedCount;
  if (delta.forms) for (const form of delta.forms) entry.forms.add(form);
}
