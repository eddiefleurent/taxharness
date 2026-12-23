import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFName, PDFTextField } from "pdf-lib";
import { fillOfficialIrsForms } from "../../src/export/acroform-filler.js";
import type { OfficialStateTemplateKey } from "../../src/export/acroform-manifest.js";
import {
  type FilledStateSpecResult,
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  type PlannedStatePdfExport,
  planStatePdfExports,
} from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInput } from "../../src/tax/core/schemas.js";
import type { TaxCalculationResult } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const STATE_FORM_DIR = resolve(FORM_DIR, "states");
const templateBytes = new Map<string, Uint8Array>();

export function stateTemplate(key: OfficialStateTemplateKey): Uint8Array {
  const cached = templateBytes.get(key);
  if (cached) return cached;
  const bytes = new Uint8Array(readFileSync(resolve(STATE_FORM_DIR, `${key}.pdf`)));
  templateBytes.set(key, bytes);
  return bytes;
}

export interface StateOnlyFill {
  plan: PlannedStatePdfExport;
  keys: OfficialStateTemplateKey[];
  entries: FilledStateSpecResult[];
  unmappedFields: string[];
  warnings: string[];
  stateExports: { code: string; tier: string; templateKeys: OfficialStateTemplateKey[]; fallback?: true }[];
  text: (key: OfficialStateTemplateKey) => Record<string, string>;
  checks: (key: OfficialStateTemplateKey) => Record<string, boolean | string>;
  prefixedText: () => Record<string, string>;
  checked: (key: OfficialStateTemplateKey, name: string) => boolean;
}

export async function fillStateOnly(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  code: string = input.state,
  strict = false,
): Promise<StateOnlyFill> {
  const plans = planStatePdfExports(input, result);
  const plan = plans.find((candidate) => candidate.code === code) ?? (plans.length === 1 ? plans[0] : undefined);
  if (!plan) throw new Error(`no ${code} state plan`);
  const templates: OfficialStateTemplates = Object.fromEntries(plan.specs.map((spec) => [spec.key, stateTemplate(spec.key)]));
  const { entries, unmappedFields } = await fillStatePlanSpecs(plan, input, result, templates, {
    includeForms: false,
    flatten: false,
    strict,
  });
  const entry = (key: OfficialStateTemplateKey) => {
    const found = entries.find((candidate) => candidate.key === key);
    if (!found) throw new Error(`no filled ${key}`);
    return found;
  };
  return {
    plan,
    keys: plan.specs.map((spec) => spec.key),
    entries,
    unmappedFields,
    warnings: entries.flatMap((candidate) => candidate.warnings),
    stateExports: [
      unmappedFields.length === 0 && plan.tier === "official"
        ? { code: plan.code, tier: "official", templateKeys: plan.specs.map((spec) => spec.key) }
        : { code: plan.code, tier: "worksheet", templateKeys: [], fallback: true },
    ],
    text: (key) => Object.fromEntries(textEntries("", entry(key).doc.getForm().getFields())),
    checks: (key) =>
      Object.fromEntries(
        entry(key)
          .doc.getForm()
          .getFields()
          .flatMap((field) => (field instanceof PDFCheckBox ? [[field.getName(), readCheckBoxValue(field)]] : [])),
      ),
    prefixedText: () =>
      Object.fromEntries(entries.flatMap((candidate) => textEntries(`${candidate.key}.`, candidate.doc.getForm().getFields()))),
    checked: (key, name) => {
      const field = entry(key).doc.getForm().getFieldMaybe(name);
      return field instanceof PDFCheckBox ? field.isChecked() : false;
    },
  };
}

function readCheckBoxValue(field: PDFCheckBox): boolean | string {
  const exported = field.acroField.dict.get(PDFName.of("V"))?.toString().slice(1);
  const onValue = field.acroField.getOnValue()?.toString().slice(1) ?? "";
  const multiWidget = field.acroField.getWidgets().length > 1;
  if (!exported || exported === "Off") return false;
  return !multiWidget && exported === onValue ? true : exported;
}

function readableText(field: PDFTextField): string | undefined {
  try {
    return field.getText() ?? "";
  } catch {
    return undefined;
  }
}

const textEntries = (prefix: string, fields: readonly unknown[]): [string, string][] =>
  fields.flatMap((field) => {
    if (!(field instanceof PDFTextField)) return [];
    const text = readableText(field);
    return text === undefined ? [] : [[`${prefix}${field.getName()}`, text]];
  });

const FEDERAL_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949"] as const;

export interface StateFieldValues {
  warnings: string[];
  stateExports: { code: string; tier: string; templateKeys: readonly string[]; fallback?: boolean }[];
  keys: string[];
  textValues: Record<string, string>;
  checkValues: Record<string, boolean | string>;
}

export async function stateFieldValues(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  code: string,
  endToEnd: boolean,
): Promise<StateFieldValues> {
  const checkValues: Record<string, boolean | string> = {};
  if (!endToEnd) {
    const filled = await fillStateOnly(input, result, code);
    for (const entry of filled.entries) {
      for (const field of entry.doc.getForm().getFields()) {
        if (field instanceof PDFCheckBox) checkValues[`${entry.key}.${field.getName()}`] = readCheckBoxValue(field);
      }
    }
    return {
      warnings: filled.warnings,
      stateExports: filled.stateExports,
      keys: filled.keys,
      textValues: filled.prefixedText(),
      checkValues,
    };
  }
  const plan = planStatePdfExports(input, result).find((candidate) => candidate.code === code);
  const stateTemplates: OfficialStateTemplates = Object.fromEntries((plan?.specs ?? []).map((spec) => [spec.key, stateTemplate(spec.key)]));
  const federal = Object.fromEntries(FEDERAL_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)))]));
  const filled = await fillOfficialIrsForms(input, result, { ...federal, stateTemplates });
  const doc = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
  const textValues: Record<string, string> = {};
  for (const field of doc.getForm().getFields()) {
    if (field instanceof PDFTextField) textValues[field.getName()] = field.getText() ?? "";
    else if (field instanceof PDFCheckBox) checkValues[field.getName()] = readCheckBoxValue(field);
  }
  const keys = Object.entries(filled.stateForms ?? {}).flatMap(([key, bytes]) => (bytes instanceof Uint8Array ? [key] : []));
  return { warnings: filled.warnings, stateExports: filled.stateExports ?? [], keys, textValues, checkValues };
}
