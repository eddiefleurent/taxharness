import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import type { OfficialStateTemplates } from "../../src/export/states/state-acroform-registry.js";
export type PyNrTemplateState = "AR" | "ME" | "VT" | "RI" | "ND" | "MS";

const STATE_TEMPLATE_KEYS: Record<PyNrTemplateState, readonly OfficialStateTemplateKey[]> = {
  AR: ["ar_ar1000nr"],
  ME: ["me_1040me", "me_1040me_nr"],
  VT: ["vt_in111", "vt_in113"],
  RI: ["ri_1040nr"],
  ND: ["nd_nd1", "nd_1nr"],
  MS: ["ms_80205"],
};

const PYNR_TEMPLATE_KEYS: readonly OfficialStateTemplateKey[] = Object.values(STATE_TEMPLATE_KEYS).flat();

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
export const hasStateTemplates = (state: PyNrTemplateState): boolean =>
  STATE_TEMPLATE_KEYS[state].every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

export function loadAvailablePyNrTemplates(): OfficialStateTemplates {
  const templates: OfficialStateTemplates = {};
  for (const key of PYNR_TEMPLATE_KEYS) {
    const file = resolve(FORMS_DIR, `${key}.pdf`);
    if (existsSync(file)) {
      templates[key] = readFileSync(file);
    }
  }
  return templates;
}
