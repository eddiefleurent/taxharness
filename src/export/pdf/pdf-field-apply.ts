import {
  defaultTextFieldAppearanceProvider,
  PDFArray,
  PDFCheckBox,
  PDFDict,
  type PDFDocument,
  type PDFField,
  type PDFFont,
  PDFName,
  PDFRadioGroup,
  PDFTextField,
  TextAlignment,
} from "pdf-lib";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import { checkboxExportValues, type PdfFillDiagnostic, type PdfFillDiagnosticCode, selectRadioGroupValue } from "./pdf-readback.js";
import { type FitTextResult, fitTextToWidget, isNumericAmountText, sanitizeTextForPdfFont } from "./pdf-text-fit.js";
import { ensurePopulatedWidgetsVisible } from "./pdf-visual-flatten.js";

export class ExportValidationError extends Error {
  readonly code: PdfFillDiagnosticCode;
  readonly diagnostics: PdfFillDiagnostic[];

  constructor(diagnostics: PdfFillDiagnostic[], code: PdfFillDiagnosticCode = diagnostics[0]?.code ?? "missing_field") {
    super(`Export validation failed (${code}): ${diagnostics.length} diagnostic(s).`);
    this.name = "ExportValidationError";
    this.code = code;
    this.diagnostics = diagnostics;
  }
}

export interface ApplyFieldValuesOptions {
  strict?: boolean;
}

export interface ApplyFieldValuesResult {
  appliedCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  expectedText: Record<string, string>;
  writtenCheckboxes: Record<string, boolean | string>;
  writtenRadios: Record<string, RadioFieldValue>;
}

const BLOCKING_DIAGNOSTIC_CODES = new Set<PdfFillDiagnosticCode>([
  "missing_field",
  "wrong_field_type",
  "numeric_truncation",
  "pdf_field_error",
]);

function stripCalculationActions(dict: PDFDict): void {
  const aa = dict.lookup(PDFName.of("AA"));
  if (aa instanceof PDFDict) aa.delete(PDFName.of("C"));
  const kids = dict.lookup(PDFName.of("Kids"));
  if (kids instanceof PDFArray) {
    for (let i = 0; i < kids.size(); i++) {
      const kid = dict.context.lookup(kids.get(i));
      if (kid instanceof PDFDict) stripCalculationActions(kid);
    }
  }
}

export function stripTemplateCalculations(doc: PDFDocument, fields: readonly PDFField[]): void {
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("CO"));
  for (const field of fields) stripCalculationActions(field.acroField.dict);
}

export function applyFieldValuesWithIndex(
  doc: PDFDocument,
  formLabel: string,
  values: FormFieldValues,
  byName: ReadonlyMap<string, PDFField>,
  helvetica: PDFFont | undefined,
  options?: ApplyFieldValuesOptions,
  hooks?: { onBeforeModify?: (field: PDFField) => void; touchedFields?: Set<PDFField> },
): ApplyFieldValuesResult {
  const warnings = [...values.warnings];
  const diagnostics: PdfFillDiagnostic[] = [];
  const expectedText: Record<string, string> = {};
  const writtenCheckboxes: Record<string, boolean | string> = {};
  const writtenRadios: Record<string, RadioFieldValue> = {};
  let appliedCount = 0;

  for (const [name, text] of Object.entries(values.text)) {
    const field = byName.get(name);
    if (!field) {
      warnings.push(`${formLabel}: missing AcroForm text field "${name}".`);
      diagnostics.push({ code: "missing_field", formLabel, fieldName: name, expectedType: "PDFTextField" });
      continue;
    }
    if (!(field instanceof PDFTextField)) {
      warnings.push(`${formLabel}: field "${name}" is ${field.constructor.name}, expected PDFTextField.`);
      diagnostics.push({
        code: "wrong_field_type",
        formLabel,
        fieldName: name,
        expectedType: "PDFTextField",
        actualType: field.constructor.name,
      });
      continue;
    }
    hooks?.onBeforeModify?.(field);
    let fitResult: FitTextResult;
    try {
      field.disableReadOnly();
      if (helvetica === undefined) throw new Error("Helvetica font was not embedded");
      fitResult = fitTextToWidget(field, text, helvetica);
    } catch {
      warnings.push(`${formLabel}: failed to write PDF text field "${name}".`);
      diagnostics.push({ code: "pdf_field_error", formLabel, fieldName: name });
      continue;
    }
    hooks?.touchedFields?.add(field);
    ensurePopulatedWidgetsVisible(field);
    const { truncated, numericTruncation, replacedUnsupported, zeroSizeWidget } = fitResult;
    if (replacedUnsupported) {
      warnings.push(
        `${formLabel}: replaced non-WinAnsi characters in field "${name}" for PDF rendering (full text preserved in JSON/TXF).`,
      );
      diagnostics.push({ code: "non_winansi_replaced", formLabel, fieldName: name });
    }
    if (zeroSizeWidget) {
      warnings.push(`${formLabel}: field "${name}" has zero-size widget box; skipped shrink-to-fit.`);
      diagnostics.push({ code: "zero_size_widget", formLabel, fieldName: name, numeric: isNumericAmountText(text) });
    }
    if (numericTruncation) {
      warnings.push(`${formLabel}: numeric value in field "${name}" overflows PDF box at minimum font size.`);
      diagnostics.push({ code: "numeric_truncation", formLabel, fieldName: name });
    }
    if (truncated) {
      warnings.push(`${formLabel}: truncated text in field "${name}" to fit PDF box (full text preserved in JSON/TXF).`);
      diagnostics.push({ code: "text_truncation", formLabel, fieldName: name });
    }
    expectedText[name] = truncated ? (field.getText() ?? "") : sanitizeTextForPdfFont(text, helvetica).text;
    appliedCount++;
  }

  for (const [name, checked] of Object.entries(values.checkboxes)) {
    const field = byName.get(name);
    if (!field) {
      warnings.push(`${formLabel}: missing AcroForm checkbox field "${name}".`);
      diagnostics.push({ code: "missing_field", formLabel, fieldName: name, expectedType: "PDFCheckBox" });
      continue;
    }
    if (!(field instanceof PDFCheckBox)) {
      warnings.push(`${formLabel}: field "${name}" is ${field.constructor.name}, expected PDFCheckBox.`);
      diagnostics.push({
        code: "wrong_field_type",
        formLabel,
        fieldName: name,
        expectedType: "PDFCheckBox",
        actualType: field.constructor.name,
      });
      continue;
    }
    hooks?.onBeforeModify?.(field);
    field.disableReadOnly();
    if (typeof checked === "string") {
      const onStates = checkboxExportValues(doc, field);
      if (!onStates.includes(checked)) {
        warnings.push(`${formLabel}: checkbox "${name}" has no export value "${checked}".`);
        diagnostics.push({
          code: "wrong_field_type",
          formLabel,
          fieldName: name,
          expectedType: "PDFCheckBox",
          actualType: `export values ${onStates.join(",")}`,
        });
        continue;
      }
      field.acroField.dict.set(PDFName.of("V"), PDFName.of(checked));
      field.acroField.getWidgets().forEach((widget, index) => {
        widget.dict.set(PDFName.of("AS"), PDFName.of(onStates[index] === checked ? checked : "Off"));
      });
    } else if (checked) {
      field.check();
    } else {
      field.uncheck();
    }
    hooks?.touchedFields?.add(field);
    ensurePopulatedWidgetsVisible(field);
    writtenCheckboxes[name] = checked;
    appliedCount++;
  }

  for (const [name, selection] of Object.entries(values.radios ?? {})) {
    const field = byName.get(name);
    if (!field) {
      warnings.push(`${formLabel}: missing AcroForm radio group "${name}".`);
      diagnostics.push({ code: "missing_field", formLabel, fieldName: name, expectedType: "PDFRadioGroup" });
      continue;
    }
    if (!(field instanceof PDFRadioGroup)) {
      warnings.push(`${formLabel}: field "${name}" is ${field.constructor.name}, expected PDFRadioGroup.`);
      diagnostics.push({
        code: "wrong_field_type",
        formLabel,
        fieldName: name,
        expectedType: "PDFRadioGroup",
        actualType: field.constructor.name,
      });
      continue;
    }
    hooks?.onBeforeModify?.(field);
    let outcome: { ok: true } | { ok: false; reason: string };
    try {
      outcome = selectRadioGroupValue(field, selection);
    } catch {
      outcome = { ok: false, reason: "unexpected error while setting radio group" };
    }
    if (!outcome.ok) {
      warnings.push(`${formLabel}: radio group "${name}" failed (${outcome.reason}).`);
      diagnostics.push({ code: "pdf_field_error", formLabel, fieldName: name, expectedType: "PDFRadioGroup" });
      continue;
    }
    hooks?.touchedFields?.add(field);
    ensurePopulatedWidgetsVisible(field);
    writtenRadios[name] = selection;
    appliedCount++;
  }

  if (options?.strict) {
    const blocking = diagnostics.filter(
      (item) => BLOCKING_DIAGNOSTIC_CODES.has(item.code) || (item.code === "zero_size_widget" && item.numeric),
    );
    if (blocking.length > 0) {
      throw new ExportValidationError(blocking);
    }
  }

  return { appliedCount, warnings, diagnostics, expectedText, writtenCheckboxes, writtenRadios };
}

export function updateRightAlignedComb(field: PDFField, font: PDFFont): boolean {
  if (!(field instanceof PDFTextField) || !field.isCombed() || field.getAlignment() !== TextAlignment.Right) return false;
  const text = field.getText();
  const cells = field.getMaxLength();
  if (!text || !cells || text.length >= cells || !isNumericAmountText(text)) return false;
  const display = PDFTextField.of(field.acroField, field.ref, field.doc);
  display.getText = () => text.padStart(cells);
  field.updateAppearances(font, (_, widget, appearanceFont) => defaultTextFieldAppearanceProvider(display, widget, appearanceFont));
  return true;
}
