const MAX_SAFE_CENTS = Number.MAX_SAFE_INTEGER;

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function cleanNonNegativeCents(value: unknown, fallback = 0): number {
  const numeric = finiteNumber(value);
  if (numeric === undefined) return fallback;
  const rounded = Math.round(numeric);
  const clamped = Math.min(MAX_SAFE_CENTS, Math.max(0, rounded));
  return clamped === 0 ? 0 : clamped;
}
