import { isRecord } from "./core/guards.js";

const FORBIDDEN_MERGE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);
const EXPLICIT_ALLOCATION_KEYS = ["totalCents", "taxpayerCents", "spouseCents"] as const;

function hasExplicitAllocationKey(value: Record<string, unknown>): boolean {
  return EXPLICIT_ALLOCATION_KEYS.some((key) => Object.hasOwn(value, key));
}

function isForm8958AllocationVariantSwitch(
  path: readonly string[],
  existing: Record<string, unknown>,
  patch: Record<string, unknown>,
): boolean {
  if (path.length !== 3 || path[0] !== "form8958") return false;
  if (path[1] !== "stateWithholding" && path[1] !== "stateEstimatedPayments") return false;
  return (
    (hasExplicitAllocationKey(patch) && Object.hasOwn(existing, "ownershipItems")) ||
    (Object.hasOwn(patch, "ownershipItems") && hasExplicitAllocationKey(existing))
  );
}

export function mergeCustomPatch(
  base: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: readonly string[] = [],
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_MERGE_KEYS.has(key)) continue;
    const existing = out[key];
    const nextPath = [...path, key];
    out[key] =
      isRecord(value) && isRecord(existing) && !isForm8958AllocationVariantSwitch(nextPath, existing, value)
        ? mergeCustomPatch(existing, value, nextPath)
        : value;
  }
  return out;
}
