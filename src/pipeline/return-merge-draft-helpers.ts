import {
  Form2210InputSchema,
  type Form8606Input,
  Form8606InputSchema,
  NonNegativeCentsSchema,
  type TaxReturnInputDraft,
} from "../tax/core/schemas.js";
import type { PageAuditRecord } from "./types.js";

export type Form2210Draft = Partial<NonNullable<TaxReturnInputDraft["form2210"]>>;

export const FORM_8606_FIELDS = [
  "nondeductibleBasisCents",
  "priorBasisCents",
  "yearEndTraditionalIraValueCents",
  "traditionalIraDistributionsCents",
  "rothConversionCents",
] as const satisfies readonly (keyof Form8606Input)[];

function assertForm8606FieldsExhaustive(): void {
  const schemaKeys = Object.keys(Form8606InputSchema.shape).sort((a, b) => a.localeCompare(b));
  const fieldKeys = [...FORM_8606_FIELDS].sort((a, b) => a.localeCompare(b));
  if (schemaKeys.length !== fieldKeys.length || schemaKeys.some((key, index) => key !== fieldKeys[index])) {
    throw new Error("FORM_8606_FIELDS does not match Form8606InputSchema.shape");
  }
}

assertForm8606FieldsExhaustive();

export function parseForm8606(value: unknown): TaxReturnInputDraft["form8606"] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: NonNullable<TaxReturnInputDraft["form8606"]> = {};
  for (const field of FORM_8606_FIELDS) {
    if (!(field in value)) continue;
    const raw: unknown = Reflect.get(value, field);
    if (raw === undefined) continue;
    const parsed = NonNegativeCentsSchema.safeParse(raw);
    if (parsed.success) out[field] = parsed.data;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function mergeFileKeys(
  existing: readonly string[],
  incoming: readonly string[],
): { fileKeys: string[]; uploadMap: number[]; filesAdded: number } {
  const fileKeys = [...existing];
  const at = new Map(existing.map((key, index) => [key, index] as const));
  const uploadMap = incoming.map((key) => {
    const known = at.get(key);
    if (known !== undefined) return known;
    at.set(key, fileKeys.length);
    fileKeys.push(key);
    return fileKeys.length - 1;
  });
  return { fileKeys, uploadMap, filesAdded: fileKeys.length - existing.length };
}

export function parseForm2210(value: unknown): Form2210Draft | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Form2210Draft = {};
  const read = <K extends keyof Form2210Draft>(
    key: K,
    schema: { safeParse(v: unknown): { success: true; data: Form2210Draft[K] } | { success: false } },
  ): void => {
    if (!(key in value)) return;
    const raw: unknown = Reflect.get(value, key);
    if (raw === undefined) return;
    const parsed = schema.safeParse(raw);
    if (parsed.success && parsed.data !== undefined) out[key] = structuredClone(parsed.data);
  };
  const s = Form2210InputSchema.shape;
  read("priorYearTaxCents", s.priorYearTaxCents);
  read("priorYearAgiCents", s.priorYearAgiCents);
  read("priorYearFilingStatus", s.priorYearFilingStatus);
  read("priorYearJointTaxAllocationRatio", s.priorYearJointTaxAllocationRatio);
  read("priorYearSpouseSeparateTaxCents", s.priorYearSpouseSeparateTaxCents);
  read("quarterlyEstimatedPaymentsCents", s.quarterlyEstimatedPaymentsCents);
  read("quarterlyWithholdingCents", s.quarterlyWithholdingCents);
  read("annualizedTaxCents", s.annualizedTaxCents);
  read("quarterlyAnnualizedIncomeCents", s.quarterlyAnnualizedIncomeCents);
  read("scheduleAI", s.scheduleAI);
  read("letIrsCalculatePenalty", s.letIrsCalculatePenalty);
  read("penaltyTiming", s.penaltyTiming);
  return Object.keys(out).length > 0 ? out : undefined;
}

export function dedupeByJson<T>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function auditKey(record: PageAuditRecord): string {
  return JSON.stringify([record.source?.uploadIndex ?? null, record.source?.physicalPage ?? null, record.filename, record.pageIndex]);
}
