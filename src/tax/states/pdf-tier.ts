import { states as MANIFEST_STATES_2025, taxYear as MANIFEST_TAX_YEAR } from "../../../config/forms-2025.manifest.json";
import { states as MANIFEST_STATES_2026, taxYear as MANIFEST_TAX_YEAR_2026 } from "../../../config/forms-2026.manifest.json";
import { hasOfficialAcroFormTemplates } from "../../shared/acroform-years.js";
import type { StateResidency } from "../core/schemas.js";
import type { FilingStateCode } from "./registry.js";

export type PriorityOfficialStateCode = keyof typeof MANIFEST_STATES_2025;
export type StatePdfExportTier = "official" | "worksheet";

interface StateManifestFormLabels {
  readonly fullYear: string;
  readonly partYear: string;
  readonly nonresident: string;
}

const MANIFEST_STATES_BY_YEAR: Readonly<Record<number, Readonly<Record<string, StateManifestFormLabels>>>> = {
  [MANIFEST_TAX_YEAR]: MANIFEST_STATES_2025,
  [MANIFEST_TAX_YEAR_2026]: MANIFEST_STATES_2026,
};

function isManifestStateCode(code: string): code is PriorityOfficialStateCode {
  return Object.hasOwn(MANIFEST_STATES_2025, code);
}

export const PRIORITY_OFFICIAL_STATE_PDF_CODES: readonly PriorityOfficialStateCode[] =
  Object.keys(MANIFEST_STATES_2025).filter(isManifestStateCode);

const PRIORITY_SET: ReadonlySet<FilingStateCode> = new Set(PRIORITY_OFFICIAL_STATE_PDF_CODES);

const OFFICIAL_STATE_CODES_BY_YEAR: Readonly<Record<number, ReadonlySet<string>>> = {
  [MANIFEST_TAX_YEAR]: PRIORITY_SET,
  [MANIFEST_TAX_YEAR_2026]: new Set(Object.keys(MANIFEST_STATES_2026)),
};

export function isPriorityOfficialStateCode(code: FilingStateCode): code is PriorityOfficialStateCode {
  return PRIORITY_SET.has(code);
}

export function statePdfExportTier(
  code: FilingStateCode,
  _residency?: StateResidency["residency"],
  taxYear: number = MANIFEST_TAX_YEAR,
): StatePdfExportTier {
  if (!hasOfficialAcroFormTemplates(taxYear)) return "worksheet";
  const officialStates = OFFICIAL_STATE_CODES_BY_YEAR[taxYear];
  if (!officialStates?.has(code)) return "worksheet";
  return "official";
}

export function statePdfExportLabel(code: FilingStateCode, residency?: StateResidency["residency"], taxYear?: number): string {
  return statePdfExportTier(code, residency, taxYear) === "official" ? "Official PDF" : "Filing worksheet PDF";
}

export function statePdfFormLabel(code: FilingStateCode, residency?: StateResidency["residency"], taxYear?: number): string | null {
  const manifestStates: Readonly<Record<string, StateManifestFormLabels>> | undefined =
    taxYear !== undefined ? MANIFEST_STATES_BY_YEAR[taxYear] : MANIFEST_STATES_2025;
  const labels = manifestStates?.[code] ?? (isPriorityOfficialStateCode(code) ? MANIFEST_STATES_2025[code] : undefined);
  if (!labels) return null;
  if (residency === "part_year") return labels.partYear;
  if (residency === "nonresident") return labels.nonresident;
  return labels.fullYear;
}
