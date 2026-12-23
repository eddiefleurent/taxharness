import { type NormalizedPage, normalizePageToCents } from "./native-pdf-money.js";
import { NativePageExtractionSchema } from "./native-pdf-schema.js";

type NativePatch = Record<string, unknown>;

const PatchWireSchema = NativePageExtractionSchema.partial().strict();

function stripFences(text: string): string {
  return text.trim().replace(/^```(?:json)?\s*|\s*```$/gi, "");
}

export function parseNativePatch(text: string, flaggedKeys: readonly string[]): NativePatch {
  const raw: unknown = JSON.parse(stripFences(text));
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) throw new SyntaxError("Patch is not an object");
  const keys = Object.keys(raw);
  const flagged = new Set(flaggedKeys);
  if (keys.some((key) => !flagged.has(key)) || flaggedKeys.some((key) => !keys.includes(key))) {
    throw new SyntaxError("Patch keys differ from the flagged keys");
  }
  const wire = PatchWireSchema.parse(raw);
  const envelope = { pageKind: "tax_form", legibility: "clear", taxYear: null } as const;
  const normalized = normalizePageToCents({ ...envelope, ...wire });
  const issues = normalized.issues.map((issue) => ({ path: issue.path, code: issue.reason }));
  if (issues.length > 0) throw Object.assign(new Error("Invalid printed amount"), { name: "ZodError", issues });
  const page: Record<string, unknown> = normalized.page;
  const patch: NativePatch = {};
  for (const key of flaggedKeys) {
    const value = key === "taxYear" ? (wire.taxYear ?? null) : page[key];
    if (value !== undefined) patch[key] = value;
  }
  return patch;
}

export function applyNativePatch(base: NormalizedPage, patch: NativePatch, flaggedKeys: readonly string[]): NormalizedPage {
  const flagged = new Set(flaggedKeys);
  if (Object.keys(patch).some((key) => !flagged.has(key))) throw new SyntaxError("Patch touches an unflagged key");
  const merged: NormalizedPage = { ...base };
  const fields: Record<string, unknown> = merged;
  for (const key of flaggedKeys) {
    if (key === "taxYear") merged.taxYear = typeof patch.taxYear === "number" ? patch.taxYear : null;
    else if (patch[key] === undefined) delete fields[key];
    else fields[key] = patch[key];
  }
  if (flagged.has("taxYear") && merged.taxYear === null && merged.legibility === "clear") merged.legibility = "degraded";
  return merged;
}
