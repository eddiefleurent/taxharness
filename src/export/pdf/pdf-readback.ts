import { PDFCheckBox, PDFDict, type PDFDocument, type PDFField, PDFName, PDFRadioGroup, PDFRef, PDFTextField } from "pdf-lib";
import type { FormFieldValues, RadioFieldValue } from "../field-format.js";
import type { ExportReconciliationIssue, ReconciliationScope } from "../reconcile/runtime-reconcile-shared.js";

export type PdfFillDiagnosticCode =
  | "missing_field"
  | "wrong_field_type"
  | "numeric_truncation"
  | "text_truncation"
  | "non_winansi_replaced"
  | "zero_size_widget"
  | "pdf_field_error";

export interface PdfFillDiagnostic {
  code: PdfFillDiagnosticCode;
  formLabel: string;
  fieldName: string;
  expectedType?: "PDFTextField" | "PDFCheckBox" | "PDFRadioGroup";
  actualType?: string;
  numeric?: boolean;
}

export function selectRadioGroupValue(field: PDFRadioGroup, value: RadioFieldValue): { ok: true } | { ok: false; reason: string } {
  const widgets = field.acroField.getWidgets();
  let targetIndex = -1;
  if (typeof value === "number") {
    if (!Number.isInteger(value) || value < 0 || value >= widgets.length) {
      return { ok: false, reason: `widget index ${value} out of range (0..${Math.max(0, widgets.length - 1)})` };
    }
    targetIndex = value;
  } else {
    const options = field.getOptions();
    const matches: number[] = [];
    for (let idx = 0; idx < options.length; idx++) {
      if (options[idx] === value) matches.push(idx);
    }
    if (matches.length === 0) return { ok: false, reason: `invalid option "${value}" (valid: ${options.join(", ")})` };
    if (matches.length > 1) return { ok: false, reason: `ambiguous duplicate option "${value}"; specify a widget index instead` };
    targetIndex = matches[0] ?? -1;
  }
  const targetWidget = widgets[targetIndex];
  const onValue = targetWidget?.getOnValue();
  if (!targetWidget || !onValue) {
    return { ok: false, reason: `widget ${targetIndex} has no on-state export value` };
  }
  field.disableReadOnly();
  field.clear();
  field.acroField.dict.set(PDFName.of("V"), onValue);
  targetWidget.setAppearanceState(onValue);
  return { ok: true };
}

function scopeForFormLabel(formLabel: string): ReconciliationScope {
  if (formLabel === "Form 1040") return "f1040";
  if (formLabel === "Form 1040-X") return "f1040x";
  if (formLabel === "Schedule B") return "f1040sb";
  if (formLabel === "Schedule D") return "f1040sd";
  if (formLabel === "Schedule 8812") return "f1040s8";
  if (formLabel === "Form 8949" || formLabel.startsWith("Form 8949 ")) return "f8949";
  if (formLabel === "Form 1040-V" || formLabel === "Form 4868" || formLabel === "Form 1040-ES") return "voucher";
  if (/^[A-Z]{2}\s/.test(formLabel) || /^[A-Z]{2}-\d/.test(formLabel)) return "state";
  return "supporting";
}

export function checkboxExportValues(doc: PDFDocument, field: PDFCheckBox): string[] {
  const lookup = (obj: unknown) => (obj instanceof PDFRef ? doc.context.lookup(obj) : obj);
  return field.acroField.getWidgets().map((widget) => {
    const ap = lookup(widget.dict.get(PDFName.of("AP")));
    const normal = ap instanceof PDFDict ? lookup(ap.get(PDFName.of("N"))) : undefined;
    const onState =
      normal instanceof PDFDict
        ? normal
            .entries()
            .map(([key]) => key.toString())
            .find((key) => key !== "/Off")
        : undefined;
    return onState?.slice(1) ?? "";
  });
}

export function readFormFieldValues(doc: PDFDocument, fields?: readonly PDFField[]): FormFieldValues {
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean | string> = {};
  const radios: Record<string, RadioFieldValue> = {};
  for (const field of fields ?? doc.getForm().getFields()) {
    const name = field.getName();
    if (field instanceof PDFTextField) {
      const value = field.acroField.getValue()?.decodeText();
      if (value !== undefined && value !== "") text[name] = value;
      continue;
    }
    if (field instanceof PDFCheckBox) {
      const rawValue = field.acroField.dict.lookup(PDFName.of("V"));
      checkboxes[name] =
        !(rawValue instanceof PDFName) || rawValue.toString() === "/Off"
          ? false
          : new Set(checkboxExportValues(doc, field).filter(Boolean)).size > 1 || !field.isChecked()
            ? rawValue.toString().slice(1)
            : true;
      continue;
    }
    if (field instanceof PDFRadioGroup) {
      const rawValue = field.acroField.getValue();
      if (!rawValue || rawValue === PDFName.of("Off")) continue;
      const widgets = field.acroField.getWidgets();
      const selectedIndex = widgets.findIndex((widget) => widget.getAppearanceState() === rawValue && widget.getOnValue() === rawValue);
      const options = field.getOptions();
      const hasDuplicateOptions = new Set(options).size !== options.length;
      const selectedOption = field.getSelected();
      if (!hasDuplicateOptions && selectedOption !== undefined) radios[name] = selectedOption;
      else if (selectedIndex >= 0) radios[name] = selectedIndex;
      else if (selectedOption !== undefined) radios[name] = selectedOption;
    }
  }
  return { text, checkboxes, radios, warnings: [] };
}

interface ReadbackVerificationResult {
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  issues: ExportReconciliationIssue[];
}

export function verifyReadbackMatchesWritten(
  doc: PDFDocument,
  formLabel: string,
  expectedText: Readonly<Record<string, string>>,
  writtenCheckboxes: Readonly<Record<string, boolean | string>>,
  readback: FormFieldValues,
  scope: ReconciliationScope = scopeForFormLabel(formLabel),
  writtenRadios: Readonly<Record<string, RadioFieldValue>> = {},
  fieldsByName?: ReadonlyMap<string, PDFField>,
): ReadbackVerificationResult {
  const warnings: string[] = [];
  const diagnostics: PdfFillDiagnostic[] = [];
  const issues: ExportReconciliationIssue[] = [];

  const recordMismatch = (kind: string, name: string, expectedType?: PdfFillDiagnostic["expectedType"]) => {
    warnings.push(`${formLabel}: readback mismatch on ${kind} "${name}".`);
    diagnostics.push({ code: "pdf_field_error", formLabel, fieldName: name, ...(expectedType ? { expectedType } : {}) });
    issues.push({ scope, code: "readback_mismatch", field: name });
  };

  for (const [name, expected] of Object.entries(expectedText)) {
    const actual = readback.text[name] ?? "";
    if (actual !== expected) recordMismatch("text field", name);
  }

  let byName: ReadonlyMap<string, PDFField> | undefined = fieldsByName;
  const getFieldByName = (name: string): PDFField | undefined => {
    if (byName === undefined) {
      byName = new Map(
        doc
          .getForm()
          .getFields()
          .map((field) => [field.getName(), field]),
      );
    }
    return byName.get(name);
  };
  for (const [name, expected] of Object.entries(writtenCheckboxes)) {
    const actual = readback.checkboxes[name];
    let matched: boolean;
    if (typeof expected === "string") {
      const field = getFieldByName(name);
      const rawValue = field instanceof PDFCheckBox ? field.acroField.dict.lookup(PDFName.of("V")) : undefined;
      matched = rawValue instanceof PDFName && rawValue.toString().slice(1) === expected;
    } else {
      matched = expected ? actual === true : actual === false;
    }
    if (!matched) recordMismatch("checkbox field", name);
  }

  for (const [name, expected] of Object.entries(writtenRadios)) {
    const field = getFieldByName(name);
    let matched = false;
    if (field instanceof PDFRadioGroup) {
      const rawValue = field.acroField.getValue();
      const widgets = field.acroField.getWidgets();
      if (typeof expected === "number") {
        const targetWidget = widgets[expected];
        const expectedOn = targetWidget?.getOnValue();
        matched =
          targetWidget !== undefined &&
          expectedOn !== undefined &&
          rawValue === expectedOn &&
          targetWidget.getAppearanceState() === expectedOn &&
          widgets.every((widget, idx) => idx === expected || widget.getAppearanceState() === PDFName.of("Off"));
      } else {
        const options = field.getOptions();
        const uniqueMatch = options.filter((opt) => opt === expected).length === 1;
        const targetIndex = options.indexOf(expected);
        const targetWidget = targetIndex >= 0 ? widgets[targetIndex] : undefined;
        const expectedOn = targetWidget?.getOnValue();
        matched =
          uniqueMatch &&
          expectedOn !== undefined &&
          rawValue === expectedOn &&
          targetWidget?.getAppearanceState() === expectedOn &&
          readback.radios?.[name] === expected &&
          field.getSelected() === expected;
      }
    }
    if (!matched) recordMismatch("radio group", name, "PDFRadioGroup");
  }

  return { warnings, diagnostics, issues };
}

export type PdfTreeReadError = "flat_or_non_acroform" | "invalid_or_encrypted_pdf" | "too_large" | "too_complex";
