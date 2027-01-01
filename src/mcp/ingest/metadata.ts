import { RECORD_KINDS } from "../../pipeline/return-merge.js";
import { MAX_OWNER_NAMES, parseKnownNames } from "../../redaction/index.js";
import { isRecord } from "../../tax/core/guards.js";

export const MAX_NAMES_CHARS = 8192;
export const OWNER_NAMES_SCHEMA = { type: ["string", "array"], maxLength: MAX_NAMES_CHARS, items: { type: "string" } };

function parseOwnerNameField(
  raw: unknown,
  field: "primaryNames" | "spouseNames",
): { ok: true; names: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, names: [] };
  if (typeof raw === "string") {
    if (raw.length > MAX_NAMES_CHARS)
      return { ok: false, error: `Invalid ${field}: names exceed maximum length (${MAX_NAMES_CHARS} characters).` };
    return { ok: true, names: parseKnownNames(raw) };
  }
  if (Array.isArray(raw)) {
    if (!raw.every((item): item is string => typeof item === "string")) {
      return { ok: false, error: `Invalid ${field}: expected a string or array of strings.` };
    }
    const joined = raw.join("\n");
    if (joined.length > MAX_NAMES_CHARS) {
      return { ok: false, error: `Invalid ${field}: names exceed maximum length (${MAX_NAMES_CHARS} characters).` };
    }
    return { ok: true, names: parseKnownNames(joined) };
  }
  return { ok: false, error: `Invalid ${field}: expected a string or array of strings.` };
}

export function parseOwnerNames(
  rawArgs: Record<string, unknown>,
): { ok: true; primaryNames: string[]; spouseNames: string[] } | { ok: false; error: string } {
  const primary = parseOwnerNameField(rawArgs.primaryNames, "primaryNames");
  if (!primary.ok) return primary;
  const spouse = parseOwnerNameField(rawArgs.spouseNames, "spouseNames");
  if (!spouse.ok) return spouse;
  if (primary.names.length + spouse.names.length > MAX_OWNER_NAMES) {
    return { ok: false, error: `Too many owner names: combined primaryNames and spouseNames cannot exceed ${MAX_OWNER_NAMES}.` };
  }
  return { ok: true, primaryNames: primary.names, spouseNames: spouse.names };
}

const EXTRA_ARRAY_COUNT_FIELDS = ["capitalAcquisitions", "scheduleK1s", "isoExercises", "esppTransfers"] as const;
const EXTRA_OBJECT_COUNT_FIELDS = ["form8962", "acceleratedDeathBenefits", "form982"] as const;

export function formCountsOf(input: Record<string, unknown>): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const field of RECORD_KINDS) counts[field] = Array.isArray(input[field]) ? input[field].length : 0;
  for (const field of EXTRA_ARRAY_COUNT_FIELDS) counts[field] = Array.isArray(input[field]) ? input[field].length : 0;
  const form8863 = input.form8863;
  counts.form8863 = isRecord(form8863) && Array.isArray(form8863.students) ? form8863.students.length : 0;
  for (const field of EXTRA_OBJECT_COUNT_FIELDS) counts[field] = isRecord(input[field]) ? 1 : 0;
  return counts;
}

export function sparseCountsOf(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(counts).filter(([, count]) => count !== 0));
}
