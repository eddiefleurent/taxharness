import { type OfficialIrsTemplates, fillOfficialIrsForms } from "../../../src/export/acroform-filler.js";
import { planStatePdfExports } from "../../../src/export/states/state-acroform-registry.js";
import { TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import type { CheckboxBag, FieldBag } from "./shared.js";
import { checkStatePdfIdentities } from "./state-pdf-identities.js";
import type { StatePdfVector } from "./state-pdf-vectors-a.js";
import { PDFCheckBox, PDFDocument, PDFName, PDFTextField, ParseSpeeds } from "pdf-lib";

export async function proveStatePdfVector(vector: StatePdfVector, templates: OfficialIrsTemplates): Promise<number> {
  const input = TaxReturnInputSchema.parse(vector.draft);
  const result = calculateReturn(input);
  const filled = await fillOfficialIrsForms(input, result, templates);
  const badWarnings = filled.warnings.filter((w) => w.includes("missing AcroForm") || w.includes("falling back"));
  if (badWarnings.length > 0) throw new Error(`${vector.label}: ${badWarnings.join("; ")}`);
  const exp = (filled.stateExports ?? []).find((item) => item.code === vector.state);
  if (!exp || exp.tier !== "official" || exp.fallback) {
    throw new Error(`${vector.label}: expected official state export, got ${JSON.stringify(exp)}`);
  }
  if (exp.templateKeys.join(",") !== vector.expectedTemplates.join(",")) {
    throw new Error(`${vector.label}: templates ${exp.templateKeys.join(",")} !== ${vector.expectedTemplates.join(",")}`);
  }
  for (const key of vector.expectedTemplates) {
    if (!(filled.stateForms?.[key] instanceof Uint8Array)) {
      throw new Error(`${vector.label}: missing stateForms.${key}`);
    }
  }
  const merged = await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest });
  const form = merged.getForm();
  const bag: FieldBag = {};
  const checkboxes: CheckboxBag = {};
  for (const field of form.getFields()) {
    if (field instanceof PDFTextField && !field.isRichFormatted()) bag[field.getName()] = field.getText() ?? "";
    else if (field instanceof PDFCheckBox) {
      const exported = field.acroField.dict.get(PDFName.of("V"))?.toString().slice(1);
      const onValue = field.acroField.getOnValue()?.toString().slice(1) ?? "";
      const multiWidget = field.acroField.getWidgets().length > 1;
      if (!exported || exported === "Off") checkboxes[field.getName()] = false;
      else checkboxes[field.getName()] = !multiWidget && exported === onValue ? true : exported;
    }
  }
  let checkedFields = 0;
  for (const plan of planStatePdfExports(input, result)) {
    if (plan.code !== vector.state) continue;
    for (const spec of plan.specs) {
      const mapped = spec.mapFields(input, plan.stateReturn, result, plan.residency);
      for (const [name, expectedVal] of Object.entries(mapped.text)) {
        const fullName = `${spec.key}.${name}`;
        const actual = bag[fullName];
        if (actual !== expectedVal) {
          throw new Error(`${vector.label} ${fullName}: "${actual}" !== "${expectedVal}"`);
        }
        checkedFields++;
      }
      for (const [name, expectedChecked] of Object.entries(mapped.checkboxes)) {
        const fullName = `${spec.key}.${name}`;
        const actual = checkboxes[fullName];
        if (actual !== expectedChecked) {
          throw new Error(`${vector.label} ${fullName}: ${String(actual)} !== ${String(expectedChecked)}`);
        }
        checkedFields++;
      }
    }
    checkStatePdfIdentities(vector, bag, plan, result);
  }
  if (checkedFields === 0) throw new Error(`${vector.label}: zero state fields verified`);
  return checkedFields;
}

