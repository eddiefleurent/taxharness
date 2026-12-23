import { states as MANIFEST_STATES, taxYear as MANIFEST_TAX_YEAR } from "../../../config/forms-2025.manifest.json";
import type { StateResidency } from "../core/schemas.js";
import type { FilingStateCode } from "./registry.js";

export type PriorityOfficialStateCode = keyof typeof MANIFEST_STATES;
export type StatePdfExportTier = "official" | "worksheet";

function isManifestStateCode(code: string): code is PriorityOfficialStateCode {
  return Object.hasOwn(MANIFEST_STATES, code);
}

export const PRIORITY_OFFICIAL_STATE_PDF_CODES: readonly PriorityOfficialStateCode[] =
  Object.keys(MANIFEST_STATES).filter(isManifestStateCode);

const PRIORITY_SET: ReadonlySet<FilingStateCode> = new Set(PRIORITY_OFFICIAL_STATE_PDF_CODES);

export function isPriorityOfficialStateCode(code: FilingStateCode): code is PriorityOfficialStateCode {
  return PRIORITY_SET.has(code);
}

export function statePdfExportTier(
  code: FilingStateCode,
  _residency?: StateResidency["residency"],
  taxYear: number = MANIFEST_TAX_YEAR,
): StatePdfExportTier {
  if (taxYear !== MANIFEST_TAX_YEAR || !PRIORITY_SET.has(code)) return "worksheet";
  return "official";
}

export function statePdfExportLabel(code: FilingStateCode, residency?: StateResidency["residency"], taxYear?: number): string {
  return statePdfExportTier(code, residency, taxYear) === "official" ? "Official PDF" : "Filing worksheet PDF";
}

export function statePdfFormLabel(code: FilingStateCode, residency?: StateResidency["residency"]): string | null {
  if (!isPriorityOfficialStateCode(code)) return null;
  const labels = MANIFEST_STATES[code];
  if (residency === "part_year") return labels.partYear;
  if (residency === "nonresident") return labels.nonresident;
  return labels.fullYear;
}
