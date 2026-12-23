import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";

export type Owner = "primary" | "spouse";

export function withField<T extends object, K extends keyof T>(record: T, field: K, value: T[K] | undefined): T {
  const next: T = { ...record, [field]: value };
  if (value === undefined) Reflect.deleteProperty(next, field);
  return next;
}

export function pruned<T extends object>(record: T): T | undefined {
  return Object.keys(record).length > 0 ? record : undefined;
}

export function replaceAt<T>(items: readonly T[], index: number, next: T): T[] {
  return items.map((item, position) => (position === index ? next : item));
}

export function removeAt<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, position) => position !== index);
}

export function listOrUndefined<T>(items: readonly T[]): T[] | undefined {
  return items.length > 0 ? [...items] : undefined;
}

export function newRecordId(prefix: string, count: number): string {
  return `${prefix}-${count + 1}-${Date.now().toString(36)}`;
}

export function isJoint(input: TaxReturnInputDraft): boolean {
  return input.filingStatus === "mfj";
}

export function setReturnField<F extends keyof TaxReturnInputDraft>(
  input: TaxReturnInputDraft,
  field: F,
  value: TaxReturnInputDraft[F] | undefined,
): TaxReturnInputDraft {
  return withField(input, field, value);
}
