import { EXTRACTION_FAILURE_REASONS, type ExtractionFailureReason } from "../tax/core/schemas.js";

export function extractionFailureReason(label: string): ExtractionFailureReason {
  if (/^http_\d{3}$/.test(label)) return "http_status";
  return EXTRACTION_FAILURE_REASONS.find((reason) => reason === label) ?? "error";
}
