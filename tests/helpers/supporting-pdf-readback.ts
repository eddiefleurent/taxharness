import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { expect } from "vitest";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
export const HAS_TEMPLATES =
  existsSync(resolve(FORMS_DIR, "f8283.pdf")) &&
  existsSync(resolve(FORMS_DIR, "f8853.pdf")) &&
  existsSync(resolve(FORMS_DIR, "f8915f.pdf")) &&
  existsSync(resolve(FORMS_DIR, "f1040.pdf"));

export const loadTemplate = (key: string): Uint8Array => new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)));
export async function fillAndReadback(
  templateKey: string,
  values: { text: Record<string, string>; checkboxes: Record<string, boolean | string> },
): Promise<{ text: Record<string, string>; checkboxes: Record<string, boolean> }> {
  const doc = await PDFDocument.load(loadTemplate(templateKey));
  const form = doc.getForm();
  for (const [name, val] of Object.entries(values.text)) {
    const field = form.getField(name);
    expect(field instanceof PDFTextField, `${templateKey} text field ${name}`).toBe(true);
    if (field instanceof PDFTextField) field.setText(val);
  }
  for (const [name, checked] of Object.entries(values.checkboxes)) {
    const field = form.getField(name);
    expect(field instanceof PDFCheckBox, `${templateKey} checkbox ${name}`).toBe(true);
    if (field instanceof PDFCheckBox) {
      if (checked) field.check();
      else field.uncheck();
    }
  }
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved);
  const readForm = reloaded.getForm();
  const outText: Record<string, string> = {};
  const outCheck: Record<string, boolean> = {};
  for (const name of Object.keys(values.text)) {
    const field = readForm.getField(name);
    if (field instanceof PDFTextField) outText[name] = field.getText() ?? "";
  }
  for (const name of Object.keys(values.checkboxes)) {
    const field = readForm.getField(name);
    if (field instanceof PDFCheckBox) outCheck[name] = field.isChecked();
  }
  return { text: outText, checkboxes: outCheck };
}
