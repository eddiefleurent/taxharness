import { z } from "zod";

const str = z.string().optional(),
  num = z.number().optional(),
  strings = z.array(z.string()).optional(),
  record = z.record(z.string(), z.unknown()).optional();
const base = {
  pageId: str,
  id: str,
  filename: str,
  pageIndex: num,
  pageNumber: num,
  formType: str,
  recordsExpected: num,
  expectedRecords: num,
};
const fields = z.array(z.looseObject({ field: z.string() })).optional();
export const labelSchema = z.looseObject({ ...base, disputedFields: fields, fields });
export const traceSchema = z.looseObject({
  ...base,
  formTypes: strings,
  disputes: strings,
  disputeKeys: strings,
  disagreements: z.array(z.unknown()).optional(),
  escalated: z.boolean().optional(),
  judgeInvoked: z.boolean().optional(),
  modelUsed: z.string().nullish(),
  telemetry: z
    .array(z.looseObject({ stage: str, model: str, estimatedCostUsd: num, costUsd: num, shadowDisagreements: num, disputeKeys: strings }))
    .optional(),
  totalCostUsd: num,
  costUsd: num,
  recordsExtracted: num,
  extractedRecords: num,
  recordCount: num,
  judgeValues: record,
  finalValues: record,
  finalPage: record,
  page: record,
  audit: record,
  triage: z.looseObject({ formType: str }).optional(),
});

const jsonRecord = z.record(z.string(), z.unknown());
export function parseJsonl<T>(text: string, decode: (value: unknown) => T): T[];
export function parseJsonl<T extends Record<string, unknown> = Record<string, unknown>>(
  text: string,
): Array<Partial<Record<keyof T, unknown>>>;
export function parseJsonl(text: string, decode?: (value: unknown) => unknown): unknown[] {
  const rows: unknown[] = [];
  for (const [index, row] of text.split(/\r?\n/).entries()) {
    const line = row.trim();
    if (!line) continue;
    try {
      const raw = jsonRecord.parse(JSON.parse(line));

      rows.push(decode ? decode(raw) : raw);
    } catch {
      throw new Error(`invalid JSONL at line ${index + 1}`);
    }
  }
  return rows;
}
