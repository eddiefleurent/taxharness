import { ParseSpeeds, PDFDocument, type PDFField, PDFName, StandardFonts } from "pdf-lib";
import type { FormFieldValues } from "../field-format.js";
import { ExportReconciliationError } from "../reconcile/runtime-reconcile-shared.js";
import { decryptPdfIfEncrypted } from "./pdf-decrypt.js";
import {
  type ApplyFieldValuesOptions,
  type ApplyFieldValuesResult,
  applyFieldValuesWithIndex,
  ExportValidationError,
  stripTemplateCalculations,
  updateRightAlignedComb,
} from "./pdf-field-apply.js";
import { createDeterministicPdfDocument, stampDeterministicPdfMetadata } from "./pdf-metadata.js";
import { appendCopiedPagesWithAcroForm, prefixRootAcroFields } from "./pdf-page-copy.js";
import { type PdfFillDiagnostic, readFormFieldValues, verifyReadbackMatchesWritten } from "./pdf-readback.js";
import { flattenDocumentForm, prepareVisualWidgets } from "./pdf-visual-flatten.js";

export type { ApplyFieldValuesOptions, ApplyFieldValuesResult } from "./pdf-field-apply.js";
export { ExportValidationError } from "./pdf-field-apply.js";
export type { PdfFillDiagnostic, PdfFillDiagnosticCode } from "./pdf-readback.js";
export { readFormFieldValues } from "./pdf-readback.js";
export { PreparedPdfTemplate, type PreparedSheetFillResult, prepareTemplateDocument } from "./pdf-template-session.js";

export const UNYIELDING_PDF_SAVE = { objectsPerTick: Number.POSITIVE_INFINITY } as const;

export function applyFieldValuesToDocument(
  doc: PDFDocument,
  formLabel: string,
  values: FormFieldValues,
  options?: ApplyFieldValuesOptions,
): ApplyFieldValuesResult {
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));
  const form = doc.getForm();
  stripTemplateCalculations(doc, form.getFields());
  prepareVisualWidgets(doc, form.getFields());
  const fields = form.getFields();
  const byName = new Map<string, PDFField>(fields.map((field) => [field.getName(), field]));
  const helvetica = Object.keys(values.text).length > 0 ? doc.embedStandardFont(StandardFonts.Helvetica) : undefined;
  return applyFieldValuesWithIndex(doc, formLabel, values, byName, helvetica, options);
}

export async function appendDocumentPages(
  target: PDFDocument,
  source: PDFDocument,
  pageIndices: number[],
  options: { flatten: boolean; fieldPrefix?: string },
): Promise<void> {
  if (pageIndices.length === 0) return;
  if (!options.flatten && options.fieldPrefix) {
    prefixRootAcroFields(source, options.fieldPrefix);
  }
  await appendCopiedPagesWithAcroForm(target, source, pageIndices, options.flatten);
}

export async function extractDocumentPages(
  source: PDFDocument,
  pageIndices: readonly number[],
  taxYear: number,
  flatten: boolean,
): Promise<Uint8Array> {
  const target = await createDeterministicPdfDocument(taxYear);
  await appendDocumentPages(target, source, [...pageIndices], { flatten });
  return target.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
}

export async function extractPdfPages(
  bytes: Uint8Array,
  pageIndices: readonly number[],
  taxYear: number,
  flatten: boolean,
): Promise<Uint8Array> {
  const source = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
  return extractDocumentPages(source, pageIndices, taxYear, flatten);
}

export async function fillTemplateDocument(
  templateBytes: Uint8Array,
  formLabel: string,
  values: FormFieldValues,
  flatten: boolean,
  strict = false,
  prepareDocument?: (doc: PDFDocument) => void,
  taxYear?: number,
): Promise<{ doc: PDFDocument; appliedCount: number; warnings: string[]; diagnostics: PdfFillDiagnostic[]; readback: FormFieldValues }> {
  const usableBytes = await decryptPdfIfEncrypted(templateBytes, { cache: true });
  const doc = await PDFDocument.load(usableBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  if (taxYear !== undefined) stampDeterministicPdfMetadata(doc, taxYear);
  if (prepareDocument) prepareDocument(doc);
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));
  const form = doc.getForm();
  stripTemplateCalculations(doc, form.getFields());
  prepareVisualWidgets(doc, form.getFields());
  const fields = form.getFields();
  const byName = new Map<string, PDFField>(fields.map((field) => [field.getName(), field]));
  const helvetica = Object.keys(values.text).length > 0 ? doc.embedStandardFont(StandardFonts.Helvetica) : undefined;
  const { appliedCount, warnings, diagnostics, expectedText, writtenCheckboxes, writtenRadios } = applyFieldValuesWithIndex(
    doc,
    formLabel,
    values,
    byName,
    helvetica,
    { strict },
  );
  let appearanceUpdateFailed = false;
  try {
    if (helvetica) {
      for (const name of Object.keys(expectedText)) {
        const field = byName.get(name);
        if (field) updateRightAlignedComb(field, helvetica);
      }
    }
    form.updateFieldAppearances();
  } catch {
    appearanceUpdateFailed = true;
    const diagnostic: PdfFillDiagnostic = { code: "pdf_field_error", formLabel, fieldName: "" };
    warnings.push(`${formLabel}: failed to update PDF field appearances.`);
    diagnostics.push(diagnostic);
    if (strict) {
      throw new ExportValidationError([diagnostic], "pdf_field_error");
    }
  }
  const readback = readFormFieldValues(doc, fields);
  const verification = verifyReadbackMatchesWritten(
    doc,
    formLabel,
    expectedText,
    writtenCheckboxes,
    readback,
    undefined,
    writtenRadios,
    byName,
  );
  warnings.push(...verification.warnings);
  diagnostics.push(...verification.diagnostics);
  if (strict && verification.issues.length > 0) {
    throw new ExportReconciliationError(verification.issues, "readback_mismatch");
  }
  if (flatten) {
    if (appearanceUpdateFailed) {
      warnings.push(`${formLabel}: skipped flattening PDF form fields after appearance update failure.`);
    } else {
      try {
        flattenDocumentForm(doc);
      } catch {
        const diagnostic: PdfFillDiagnostic = { code: "pdf_field_error", formLabel, fieldName: "" };
        warnings.push(`${formLabel}: failed to flatten PDF form fields.`);
        diagnostics.push(diagnostic);
        if (strict) {
          throw new ExportValidationError([diagnostic], "pdf_field_error");
        }
      }
    }
  }
  return { doc, appliedCount, warnings, diagnostics, readback };
}

export async function fillSingleTemplate(
  templateBytes: Uint8Array,
  formLabel: string,
  values: FormFieldValues,
  flatten: boolean,
  strict = false,
  prepareDocument?: (doc: PDFDocument) => void,
  taxYear?: number,
): Promise<{
  doc: PDFDocument;
  savedBytes: Uint8Array;
  appliedCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  readback: FormFieldValues;
}> {
  const filled = await fillTemplateDocument(templateBytes, formLabel, values, flatten, strict, prepareDocument, taxYear);
  const savedBytes = await filled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
  return { ...filled, savedBytes };
}
