const AGGREGATE_SUMMARY_LABEL = /\b(total|combined\s+summary|consolidated\s+summary|all\s+accounts?\s+summary)\b/i;
const EXCLUDED_SUMMARY_LABEL = /\baccount\s+(summary|total)\b/i;
const SUBTOTAL_LABEL = /\bsub[\s-]?total\b/i;

export function hasExplicitSummaryEvidence(isSummary: boolean | undefined, copyLabel: string | undefined): boolean {
  if (isSummary === false) return false;
  if (isSummary === true) return true;
  return (
    typeof copyLabel === "string" &&
    !EXCLUDED_SUMMARY_LABEL.test(copyLabel) &&
    !SUBTOTAL_LABEL.test(copyLabel) &&
    AGGREGATE_SUMMARY_LABEL.test(copyLabel)
  );
}

export function rowHasExplicitSummaryEvidence(row: Record<string, unknown>): boolean {
  return hasExplicitSummaryEvidence(
    typeof row.isSummary === "boolean" ? row.isSummary : undefined,
    typeof row.copyLabel === "string" ? row.copyLabel : undefined,
  );
}
