import { PDFDict, type PDFDocument, PDFName, PDFRef } from "pdf-lib";
import type { FormFieldValues } from "../field-format.js";
import type { AmendmentPageManifest, OfficialAmendedFormEntry } from "./state-amendment-verify.js";

export const STATE_AMENDMENT_PAGE_MANIFESTS = {
  la_it540: { corePages: [1, 2, 3, 4], mandatoryAmendmentPages: [], conditionalSchedulePages: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16] },
  al_40: {
    corePages: [0, 1],
    mandatoryAmendmentPages: [],
    conditionalSchedulePages: [
      2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
      37, 38, 39, 40, 41,
    ],
  },
  id_40: { corePages: [0, 1, 2], mandatoryAmendmentPages: [], conditionalSchedulePages: [] },
  hi_n11: { corePages: [0, 1, 2, 3], mandatoryAmendmentPages: [], conditionalSchedulePages: [4, 5, 6, 7, 8] },
  mt_form2: { corePages: [0, 1], mandatoryAmendmentPages: [8], conditionalSchedulePages: [2, 5, 6, 7, 9] },
  mo_1040: {
    corePages: [0, 1, 2, 3, 4],
    mandatoryAmendmentPages: [],
    conditionalSchedulePages: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 27, 30],
  },
  ok_511: { corePages: [41, 42, 43], mandatoryAmendmentPages: [48], conditionalSchedulePages: [44, 45, 46, 47, 49, 50] },
} as const satisfies Record<string, AmendmentPageManifest>;

export function ok511AmendmentPagesForYear(taxYear: number): AmendmentPageManifest {
  return taxYear >= 2026
    ? { corePages: [0, 1, 2], mandatoryAmendmentPages: [7], conditionalSchedulePages: [3, 4, 5, 6] }
    : STATE_AMENDMENT_PAGE_MANIFESTS.ok_511;
}

export function mandatoryPagesOf(manifest: AmendmentPageManifest): readonly number[] {
  return [...new Set([...manifest.corePages, ...manifest.mandatoryAmendmentPages])].sort((a, b) => a - b);
}

function isPopulatedTextValue(value: string | undefined): boolean {
  if (value === undefined) return false;
  const trimmed = value.trim();
  return trimmed !== "" && !/^-?0+(?:\.0+)?$/.test(trimmed);
}

function isPopulatedCheckboxValue(value: boolean | string | undefined): boolean {
  return value === true || (typeof value === "string" && value.trim() !== "" && value !== "Off");
}

function isPopulatedRadioValue(value: string | number | undefined): boolean {
  return typeof value === "number" || (typeof value === "string" && value.trim() !== "" && value !== "Off");
}

function collectPopulatedFieldNames(values: FormFieldValues): Set<string> {
  const populated = new Set<string>();
  for (const [name, value] of Object.entries(values.text)) {
    if (isPopulatedTextValue(value)) populated.add(name);
  }
  for (const [name, value] of Object.entries(values.checkboxes)) {
    if (isPopulatedCheckboxValue(value)) populated.add(name);
  }
  for (const [name, value] of Object.entries(values.radios ?? {})) {
    if (isPopulatedRadioValue(value)) populated.add(name);
  }
  return populated;
}

function collectReconciledFieldNames(entry: OfficialAmendedFormEntry): Set<string> {
  const required = new Set<string>();
  for (const [name] of entry.reconcileFields) required.add(name);
  for (const name of entry.reconcileCheckboxes ?? []) required.add(name);
  for (const [name] of entry.reconcileRadios ?? []) required.add(name);
  for (const check of entry.reconcileLineSums ?? []) {
    for (const term of [...check.left, ...check.right]) {
      required.add(term.field);
      if (term.negField) required.add(term.negField);
      if (term.centsField) required.add(term.centsField);
    }
  }
  return required;
}

function buildFieldPageIndexMap(doc: PDFDocument): Map<string, number[]> {
  const byRef = new Map(
    doc
      .getForm()
      .getFields()
      .map((field) => [field.ref.toString(), field.getName()]),
  );
  const pagesByField = new Map<string, Set<number>>();
  doc.getPages().forEach((page, pageIndex) => {
    const annots = page.node.Annots();
    if (!annots) return;
    for (let i = 0; i < annots.size(); i++) {
      const ref = annots.get(i);
      if (!(ref instanceof PDFRef)) continue;
      let curRef: PDFRef = ref;
      let dict = doc.context.lookup(ref);
      let matchedName = byRef.get(curRef.toString());
      while (!matchedName && dict instanceof PDFDict && dict.has(PDFName.of("Parent"))) {
        const parent = dict.get(PDFName.of("Parent"));
        if (!(parent instanceof PDFRef)) break;
        curRef = parent;
        matchedName = byRef.get(curRef.toString());
        dict = doc.context.lookup(parent);
      }
      if (!matchedName) continue;
      let pages = pagesByField.get(matchedName);
      if (!pages) {
        pages = new Set<number>();
        pagesByField.set(matchedName, pages);
      }
      pages.add(pageIndex);
    }
  });
  const result = new Map<string, number[]>();
  for (const [name, pages] of pagesByField) {
    result.set(
      name,
      [...pages].sort((a, b) => a - b),
    );
  }
  return result;
}

function findInvalidPageIndex(indices: readonly number[], pageCount: number): number | undefined {
  return indices.find((idx) => !Number.isInteger(idx) || idx < 0 || idx >= pageCount);
}

export function resolveSelectedAmendmentPages(
  doc: PDFDocument,
  entry: OfficialAmendedFormEntry,
): { ok: true; pageIndices: number[] } | { ok: false; reason: string } {
  const pageCount = doc.getPageCount();
  const fieldPages = buildFieldPageIndexMap(doc);
  const populatedFields = collectPopulatedFieldNames(entry.values);
  const reconciledFields = collectReconciledFieldNames(entry);

  let selectedIndices: number[];
  if (entry.pageManifest) {
    const { corePages, mandatoryAmendmentPages, conditionalSchedulePages } = entry.pageManifest;
    const allManifestPages = [...corePages, ...mandatoryAmendmentPages, ...conditionalSchedulePages];
    const invalidIndex = findInvalidPageIndex(allManifestPages, pageCount);
    if (invalidIndex !== undefined) {
      return { ok: false, reason: `page manifest index ${invalidIndex} out of bounds (pageCount=${pageCount})` };
    }
    const mandatorySet = new Set<number>([...corePages, ...mandatoryAmendmentPages]);
    if (mandatorySet.size === 0) {
      return { ok: false, reason: `page manifest has no mandatory pages (pageCount=${pageCount})` };
    }
    const allowlistSet = new Set<number>(conditionalSchedulePages);
    const selectedSet = new Set<number>(mandatorySet);
    for (const fieldName of populatedFields) {
      const pages = fieldPages.get(fieldName);
      if (!pages || pages.length === 0) continue;
      if (pages.some((p) => mandatorySet.has(p))) continue;
      for (const p of pages) {
        if (allowlistSet.has(p)) selectedSet.add(p);
      }
    }
    selectedIndices = [...selectedSet].sort((a, b) => a - b);
  } else {
    if (entry.pageIndices.length === 0) {
      return { ok: false, reason: `page slice is empty (pageCount=${pageCount})` };
    }
    const invalidIndex = findInvalidPageIndex(entry.pageIndices, pageCount);
    if (invalidIndex !== undefined) {
      return { ok: false, reason: `page slice index ${invalidIndex} out of bounds (pageCount=${pageCount})` };
    }
    selectedIndices = [...entry.pageIndices];
  }

  const selectedSet = new Set<number>(selectedIndices);
  for (const fieldName of populatedFields) {
    const pages = fieldPages.get(fieldName);
    if (pages && pages.length > 0 && !pages.some((p) => selectedSet.has(p))) {
      return { ok: false, reason: `populated field "${fieldName}" lies on omitted page(s) [${pages.join(", ")}]` };
    }
  }
  for (const fieldName of reconciledFields) {
    const pages = fieldPages.get(fieldName);
    if (pages && pages.length > 0 && !pages.some((p) => selectedSet.has(p))) {
      return { ok: false, reason: `reconciled field "${fieldName}" lies on omitted page(s) [${pages.join(", ")}]` };
    }
  }

  return { ok: true, pageIndices: selectedIndices };
}
