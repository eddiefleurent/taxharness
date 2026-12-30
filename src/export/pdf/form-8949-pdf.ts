import type { PDFDocument } from "pdf-lib";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { Form8949SheetPair } from "../federal/f8949-fields.js";
import { type FormFieldValues, mapForm8949Sheets } from "../federal/irs-field-maps.js";
import { reconcileOfficialPdfFields } from "../reconcile/runtime-reconcile.js";
import {
  appendDocumentPages,
  fillTemplateDocument,
  type PdfFillDiagnostic,
  prepareTemplateDocument,
  UNYIELDING_PDF_SAVE,
} from "./pdf-merge.js";
import { createDeterministicPdfDocument, stampDeterministicPdfMetadata } from "./pdf-metadata.js";

export const MAX_FORM_8949_PDF_SHEETS = 50;

export class Form8949SheetLimitError extends Error {
  readonly sheetCount: number;
  readonly maxSheets: number;

  constructor(sheetCount: number, maxSheets = MAX_FORM_8949_PDF_SHEETS) {
    super(`Form 8949 requires ${sheetCount} PDF sheets (limit ${maxSheets}). Export TXF or the transfer sheet instead.`);
    this.name = "Form8949SheetLimitError";
    this.sheetCount = sheetCount;
    this.maxSheets = maxSheets;
  }
}

export interface AssembledForm8949Result {
  doc: PDFDocument;
  fieldCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
}

export async function buildForm8949(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  template: Uint8Array,
  options: { flatten: boolean; strict: boolean; merged?: PDFDocument; includeForms: boolean },
): Promise<{
  doc?: PDFDocument;
  savedBytes?: Uint8Array;
  mergedPageIndices?: number[];
  fieldCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
}> {
  const { flatten, strict, merged, includeForms } = options;
  const mergedStart = merged?.getPageCount() ?? 0;
  const mergedPageIndices = () =>
    merged ? { mergedPageIndices: Array.from({ length: merged.getPageCount() - mergedStart }, (_, index) => mergedStart + index) } : {};
  const plan = mapForm8949Sheets(input, result);
  if (plan.sheets.length > MAX_FORM_8949_PDF_SHEETS) {
    throw new Form8949SheetLimitError(plan.sheets.length, MAX_FORM_8949_PDF_SHEETS);
  }
  const warnings = [...plan.warnings];
  const diagnostics: PdfFillDiagnostic[] = [];
  if (plan.sheets.length === 0) {
    warnings.push("Form 8949: no capital lots to populate.");
    const filled = await fillTemplateDocument(
      template,
      "Form 8949",
      { text: {}, checkboxes: {}, warnings: [] },
      flatten,
      strict,
      undefined,
      input.taxYear,
    );
    warnings.push(...filled.warnings);
    diagnostics.push(...filled.diagnostics);
    if (strict) reconcileOfficialPdfFields(input, result, { form8949Sheets: [] });
    const savedBytes =
      merged && includeForms ? await filled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }) : undefined;
    if (merged) await appendDocumentPages(merged, filled.doc, filled.doc.getPageIndices(), { flatten, fieldPrefix: "f8949" });
    return { doc: merged ? undefined : filled.doc, savedBytes, ...mergedPageIndices(), fieldCount: 0, warnings, diagnostics };
  }

  if (merged) stampDeterministicPdfMetadata(merged, input.taxYear);
  const session = await prepareTemplateDocument(template, undefined, input.taxYear);
  let fieldCount = 0;
  const standalone = includeForms ? await createDeterministicPdfDocument(input.taxYear) : undefined;
  const loopTarget = standalone ?? merged;
  let savedBytes: Uint8Array | undefined;
  const readbackSheets: Form8949SheetPair[] = [];
  const prefixPerSheet = !standalone || plan.sheets.length > 1;

  for (let i = 0; i < plan.sheets.length; i++) {
    const sheet = plan.sheets[i];
    if (sheet === undefined) continue;
    const values: FormFieldValues = {
      text: { ...(sheet.part1?.fields.text ?? {}), ...(sheet.part2?.fields.text ?? {}) },
      checkboxes: { ...(sheet.part1?.fields.checkboxes ?? {}), ...(sheet.part2?.fields.checkboxes ?? {}) },
      warnings: [...(sheet.part1?.fields.warnings ?? []), ...(sheet.part2?.fields.warnings ?? [])],
    };
    const pageIndices = [...(sheet.part1 ? [0] : []), ...(sheet.part2 ? [1] : [])];
    const fieldPrefix = prefixPerSheet ? (i === 0 ? "f8949" : `f8949_${i + 1}`) : undefined;
    const filled = session.fillSheet(`Form 8949 (sheet ${i + 1})`, values, { strict, pageIndices });
    warnings.push(...filled.warnings);
    diagnostics.push(...filled.diagnostics);
    fieldCount += filled.appliedCount;
    readbackSheets.push({
      ...(sheet.part1 ? { part1: { box: sheet.part1.box, fields: filled.readback } } : {}),
      ...(sheet.part2 ? { part2: { box: sheet.part2.box, fields: filled.readback } } : {}),
    });
    if (loopTarget) {
      await session.appendCurrentSheetTo(loopTarget, pageIndices, {
        flatten,
        fieldPrefix,
        appearanceUpdateFailed: filled.appearanceUpdateFailed,
        touchedFields: filled.touchedFields,
      });
    }
  }

  if (standalone && merged) {
    savedBytes = await standalone.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
    await appendDocumentPages(merged, standalone, standalone.getPageIndices(), {
      flatten,
      ...(plan.sheets.length === 1 ? { fieldPrefix: "f8949" } : {}),
    });
  }
  if (strict) reconcileOfficialPdfFields(input, result, { form8949Sheets: readbackSheets });
  return { doc: merged ? undefined : standalone, savedBytes, ...mergedPageIndices(), fieldCount, warnings, diagnostics };
}

export async function assembleForm8949Document(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  template: Uint8Array,
  options: { flatten?: boolean; strict?: boolean } = {},
): Promise<AssembledForm8949Result> {
  const { doc, fieldCount, warnings, diagnostics } = await buildForm8949(input, result, template, {
    flatten: options.flatten ?? false,
    strict: options.strict ?? false,
    includeForms: true,
  });
  if (doc === undefined) throw new Error("Form 8949 document was not assembled");
  return { doc, fieldCount, warnings, diagnostics };
}
