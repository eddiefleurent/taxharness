import {
  ParseSpeeds,
  PDFDict,
  PDFDocument,
  type PDFField,
  type PDFFont,
  type PDFForm,
  PDFName,
  type PDFObject,
  PDFObjectCopier,
  PDFRef,
  StandardFonts,
} from "pdf-lib";
import type { FormFieldValues } from "../field-format.js";
import { ExportReconciliationError } from "../reconcile/runtime-reconcile-shared.js";
import { decryptPdfIfEncrypted } from "./pdf-decrypt.js";
import { applyFieldValuesWithIndex, ExportValidationError, stripTemplateCalculations, updateRightAlignedComb } from "./pdf-field-apply.js";
import { stampDeterministicPdfMetadata } from "./pdf-metadata.js";
import {
  appendCopiedPagesWithAcroForm,
  appendFlattenedPagesWithSharedResources,
  prefixRootAcroFields,
  restoreDictEntry,
  type TargetFlattenedCache,
} from "./pdf-page-copy.js";
import { type PdfFillDiagnostic, readFormFieldValues, verifyReadbackMatchesWritten } from "./pdf-readback.js";
import { prepareVisualWidgets } from "./pdf-visual-flatten.js";

interface WidgetSnapshot {
  dict: PDFDict;
  da: PDFObject | undefined;
  ap: PDFObject | undefined;
  as: PDFObject | undefined;
  f: PDFObject | undefined;
}

interface FieldSnapshot {
  v: PDFObject | undefined;
  da: PDFObject | undefined;
  ff: PDFObject | undefined;
  widgets: WidgetSnapshot[];
}

export interface PreparedSheetFillResult {
  appliedCount: number;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  readback: FormFieldValues;
  appearanceUpdateFailed: boolean;
  touchedFields: Set<PDFField>;
}

export class PreparedPdfTemplate {
  readonly doc: PDFDocument;
  readonly form: PDFForm;
  readonly fields: readonly PDFField[];
  readonly fieldsByName: ReadonlyMap<string, PDFField>;
  readonly helvetica: PDFFont;
  private readonly fieldPageIndices: ReadonlyMap<PDFField, ReadonlySet<number>>;
  private readonly widgetDictPageIndex: ReadonlyMap<PDFDict, number>;
  private readonly originalStates = new Map<PDFField, FieldSnapshot>();
  private readonly dirtyFields = new Set<PDFField>();
  private readonly ephemeralRefs = new Set<PDFRef>();
  private readonly flattenedCaches = new WeakMap<PDFDocument, TargetFlattenedCache>();

  constructor(
    doc: PDFDocument,
    form: PDFForm,
    fields: readonly PDFField[],
    fieldsByName: ReadonlyMap<string, PDFField>,
    helvetica: PDFFont,
    fieldPageIndices: ReadonlyMap<PDFField, ReadonlySet<number>>,
    widgetDictPageIndex: ReadonlyMap<PDFDict, number>,
  ) {
    this.doc = doc;
    this.form = form;
    this.fields = fields;
    this.fieldsByName = fieldsByName;
    this.helvetica = helvetica;
    this.fieldPageIndices = fieldPageIndices;
    this.widgetDictPageIndex = widgetDictPageIndex;
  }

  getPageCount(): number {
    return this.doc.getPageCount();
  }

  getPageIndices(): number[] {
    return this.doc.getPageIndices();
  }

  private recordBeforeModify(field: PDFField): void {
    this.dirtyFields.add(field);
    if (this.originalStates.has(field)) return;
    const widgets = field.acroField
      .getWidgets()
      .map((widget) => ({
        dict: widget.dict,
        da: widget.dict.get(PDFName.of("DA")),
        ap: widget.dict.get(PDFName.of("AP")),
        as: widget.dict.get(PDFName.of("AS")),
        f: widget.dict.get(PDFName.of("F")),
      }));
    this.originalStates.set(field, {
      v: field.acroField.dict.get(PDFName.of("V")),
      da: field.acroField.dict.get(PDFName.of("DA")),
      ff: field.acroField.dict.get(PDFName.of("Ff")),
      widgets,
    });
  }

  resetModifiedFields(): void {
    for (const field of this.dirtyFields) {
      const snap = this.originalStates.get(field);
      if (snap) {
        restoreDictEntry(field.acroField.dict, PDFName.of("V"), snap.v);
        restoreDictEntry(field.acroField.dict, PDFName.of("DA"), snap.da);
        restoreDictEntry(field.acroField.dict, PDFName.of("Ff"), snap.ff);
        for (const w of snap.widgets) {
          restoreDictEntry(w.dict, PDFName.of("DA"), w.da);
          restoreDictEntry(w.dict, PDFName.of("AP"), w.ap);
          restoreDictEntry(w.dict, PDFName.of("AS"), w.as);
          restoreDictEntry(w.dict, PDFName.of("F"), w.f);
        }
      }
      this.form.markFieldAsClean(field.ref);
    }
    for (const ref of this.ephemeralRefs) {
      this.doc.context.delete(ref);
    }
    this.dirtyFields.clear();
    this.ephemeralRefs.clear();
  }

  fillSheet(
    formLabel: string,
    values: FormFieldValues,
    options: { strict?: boolean; pageIndices?: readonly number[] } = {},
  ): PreparedSheetFillResult {
    this.resetModifiedFields();
    const strict = options.strict ?? false;
    const touchedFields = new Set<PDFField>();
    const { appliedCount, warnings, diagnostics, expectedText, writtenCheckboxes, writtenRadios } = applyFieldValuesWithIndex(
      this.doc,
      formLabel,
      values,
      this.fieldsByName,
      this.helvetica,
      { strict },
      { onBeforeModify: (field) => this.recordBeforeModify(field), touchedFields },
    );

    const activePages = options.pageIndices ? new Set(options.pageIndices) : undefined;
    let appearanceUpdateFailed = false;
    try {
      for (const field of touchedFields) {
        if (activePages) {
          const pages = this.fieldPageIndices.get(field);
          if (pages && pages.size > 0) {
            let onActive = false;
            for (const pageIdx of pages) {
              if (activePages.has(pageIdx)) {
                onActive = true;
                break;
              }
            }
            if (!onActive) continue;
          }
        }
        if (field.needsAppearancesUpdate()) {
          const origWidgets = this.originalStates.get(field)?.widgets;
          if (!updateRightAlignedComb(field, this.helvetica)) field.defaultUpdateAppearances(this.helvetica);
          const widgets = field.acroField.getWidgets();
          for (let i = 0; i < widgets.length; i++) {
            const widget = widgets[i];
            if (!widget) continue;
            const ap = widget.dict.get(PDFName.of("AP"));
            const origAp = origWidgets?.[i]?.ap;
            if (ap instanceof PDFDict) {
              const normal = ap.get(PDFName.of("N"));
              const origNormal = origAp instanceof PDFDict ? origAp.get(PDFName.of("N")) : undefined;
              if (normal instanceof PDFRef && normal !== origNormal) this.ephemeralRefs.add(normal);
            } else if (ap instanceof PDFRef && ap !== origAp) {
              this.ephemeralRefs.add(ap);
            }
          }
        }
      }
    } catch {
      appearanceUpdateFailed = true;
      const diagnostic: PdfFillDiagnostic = { code: "pdf_field_error", formLabel, fieldName: "" };
      warnings.push(`${formLabel}: failed to update PDF field appearances.`);
      diagnostics.push(diagnostic);
      if (strict) {
        throw new ExportValidationError([diagnostic], "pdf_field_error");
      }
    }

    const readback = readFormFieldValues(this.doc, this.fields);
    const verification = verifyReadbackMatchesWritten(
      this.doc,
      formLabel,
      expectedText,
      writtenCheckboxes,
      readback,
      undefined,
      writtenRadios,
      this.fieldsByName,
    );
    warnings.push(...verification.warnings);
    diagnostics.push(...verification.diagnostics);
    if (strict && verification.issues.length > 0) {
      throw new ExportReconciliationError(verification.issues, "readback_mismatch");
    }

    return { appliedCount, warnings, diagnostics, readback, appearanceUpdateFailed, touchedFields };
  }

  private getTargetFlattenedCache(target: PDFDocument): TargetFlattenedCache {
    let cache = this.flattenedCaches.get(target);
    if (!cache) {
      cache = { copier: PDFObjectCopier.for(this.doc.context, target.context), basePages: new Map() };
      this.flattenedCaches.set(target, cache);
    }
    return cache;
  }

  async appendCurrentSheetTo(
    target: PDFDocument,
    pageIndices: readonly number[],
    options: { flatten: boolean; fieldPrefix?: string; appearanceUpdateFailed?: boolean; touchedFields?: ReadonlySet<PDFField> },
  ): Promise<void> {
    if (pageIndices.length === 0) return;

    if (options.flatten && !options.appearanceUpdateFailed) {
      appendFlattenedPagesWithSharedResources(
        this.doc,
        target,
        this.getTargetFlattenedCache(target),
        pageIndices,
        options.touchedFields ?? new Set<PDFField>(),
        this.widgetDictPageIndex,
      );
      return;
    }

    const savedRootNames = !options.flatten && options.fieldPrefix ? prefixRootAcroFields(this.doc, options.fieldPrefix) : [];
    try {
      await appendCopiedPagesWithAcroForm(target, this.doc, pageIndices, options.flatten);
    } finally {
      for (const [root, original] of savedRootNames) {
        restoreDictEntry(root, PDFName.of("T"), original);
      }
    }
  }
}

export async function prepareTemplateDocument(
  templateBytes: Uint8Array,
  prepareDocument?: (doc: PDFDocument) => void,
  taxYear?: number,
): Promise<PreparedPdfTemplate> {
  const usableBytes = await decryptPdfIfEncrypted(templateBytes, { cache: true });
  const doc = await PDFDocument.load(usableBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  if (taxYear !== undefined) stampDeterministicPdfMetadata(doc, taxYear);
  if (prepareDocument) prepareDocument(doc);
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));
  const form = doc.getForm();
  stripTemplateCalculations(doc, form.getFields());
  prepareVisualWidgets(doc, form.getFields());
  const fields = form.getFields();
  const helvetica = doc.embedStandardFont(StandardFonts.Helvetica);
  await doc.flush();

  const fieldsByName = new Map<string, PDFField>(fields.map((field) => [field.getName(), field]));
  const pages = doc.getPages();
  const pageIndexByRef = new Map<PDFRef, number>();
  const annotRefToPageIndex = new Map<PDFRef, number>();
  for (let pageIdx = 0; pageIdx < pages.length; pageIdx++) {
    const page = pages[pageIdx];
    if (!page) continue;
    pageIndexByRef.set(page.ref, pageIdx);
    const annots = page.node.Annots();
    if (!annots) continue;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (ref instanceof PDFRef) annotRefToPageIndex.set(ref, pageIdx);
    }
  }

  const fieldPageIndices = new Map<PDFField, Set<number>>();
  const widgetDictPageIndex = new Map<PDFDict, number>();
  for (const field of fields) {
    const pageSet = new Set<number>();
    for (const widget of field.acroField.getWidgets()) {
      const pRef = widget.P();
      let pageIdx = pRef ? pageIndexByRef.get(pRef) : undefined;
      if (pageIdx === undefined) {
        const wRef = doc.context.getObjectRef(widget.dict);
        if (wRef) pageIdx = annotRefToPageIndex.get(wRef);
      }
      if (pageIdx !== undefined) {
        pageSet.add(pageIdx);
        widgetDictPageIndex.set(widget.dict, pageIdx);
      }
    }
    fieldPageIndices.set(field, pageSet);
  }

  return new PreparedPdfTemplate(doc, form, fields, fieldsByName, helvetica, fieldPageIndices, widgetDictPageIndex);
}
