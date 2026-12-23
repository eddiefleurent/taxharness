import { z } from "zod";
import { MONEY_KEYS, PER_SHARE_MONEY_KEYS } from "../../ai/index.js";

const MONEY_BASES = new Set<string>([...MONEY_KEYS, ...PER_SHARE_MONEY_KEYS]);
const PER_SHARE_BASES = new Set<string>(PER_SHARE_MONEY_KEYS);

const CENTS_ALIASES: Readonly<Record<string, string>> = {
  costBasisCents: "basis",
  washSaleDisallowedCents: "washSale",
  socialSecurityTaxWithheldCents: "box4SsWithheld",
  box10DependentCareBenefitsCents: "box10DependentCare",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatCentsAsMoney(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function formatMicrosAsMoney(micros: number): string {
  const sign = micros < 0 ? "-" : "";
  const abs = Math.abs(micros);
  return `${sign}${Math.floor(abs / 1_000_000)}.${String(abs % 1_000_000).padStart(6, "0")}`;
}

function convertNode(node: unknown, stripEvidence: boolean): unknown {
  if (Array.isArray(node)) return node.map((item) => convertNode(item, false));
  if (!isPlainObject(node)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (stripEvidence && key === "evidence") continue;
    if (key.endsWith("Cents") && typeof value === "number" && Number.isSafeInteger(value)) {
      const base = key.slice(0, -5);
      const target = CENTS_ALIASES[key] ?? (MONEY_BASES.has(base) ? base : undefined);
      if (target !== undefined) {
        if (node[target] === undefined && out[target] === undefined) {
          out[target] = formatCentsAsMoney(value);
        }
        continue;
      }
    }
    if (key.endsWith("Micros") && typeof value === "number" && Number.isSafeInteger(value)) {
      const base = key.slice(0, -6);
      if (PER_SHARE_BASES.has(base)) {
        if (node[base] === undefined && out[base] === undefined) {
          out[base] = formatMicrosAsMoney(value);
        }
        continue;
      }
    }
    out[key] = convertNode(value, false);
  }
  return out;
}

export function centsToNativeRow(row: Record<string, unknown>): Record<string, unknown> {
  const converted = convertNode(row, true);
  if (!isPlainObject(converted)) throw new TypeError("Invalid money row.");
  return converted;
}

export function strictSchema(schema: unknown): z.ZodTypeAny {
  if (!(schema instanceof z.ZodType)) throw new TypeError("Invalid extraction schema.");
  if (schema instanceof z.ZodObject) {
    const shape: Record<string, z.ZodTypeAny> = {};
    for (const [key, child] of Object.entries(schema.shape)) {
      shape[key] = strictSchema(child);
    }
    return z.strictObject(shape);
  }
  if (schema instanceof z.ZodArray) {
    const checks = schema._zod.def.checks;
    let arr = z.array(strictSchema(schema.element));
    for (const check of checks ?? []) {
      const checkDef = check._zod?.def;
      if (checkDef?.check === "max_length" && "maximum" in checkDef && typeof checkDef.maximum === "number")
        arr = arr.max(checkDef.maximum);
      if (checkDef?.check === "min_length" && "minimum" in checkDef && typeof checkDef.minimum === "number")
        arr = arr.min(checkDef.minimum);
    }
    return arr;
  }
  if (schema instanceof z.ZodOptional) {
    return strictSchema(schema.unwrap()).optional();
  }
  if (schema instanceof z.ZodNullable) {
    return strictSchema(schema.unwrap()).nullable();
  }
  return schema;
}
