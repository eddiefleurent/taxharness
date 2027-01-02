import { z } from "zod";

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
