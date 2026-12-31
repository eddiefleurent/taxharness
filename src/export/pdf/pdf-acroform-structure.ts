import {
  hasEncryptDictionary,
  INGEST_MAX_PAGES,
  INGEST_MAX_PDF_PAGE_TREE_DEPTH,
  INGEST_MAX_PDF_PAGE_TREE_NODES,
} from "../../security/pdf-preflight.js";
import { isRecord } from "../../tax/core/guards.js";
import {
  type AcroFormFallbackIndex,
  createAcroFormStringBudget,
  createAcroFormStructBudget,
  createPdfStructCache,
  emptyAcroFormIndex,
  inspectAcroFormTree,
  type PdfStructCache,
  readMemoizedArray,
} from "./pdf-acroform-strings.js";
import type { ScanBudget } from "./pdf-raw-lex.js";
import { type PdfSlice, type RefKey, readDict, readName, readRef, resolveSlice, scanPdfObjects, skipWs } from "./pdf-raw-objects.js";

export const MAX_ACROFORM_FIELDS = 10_000;
export const MAX_ACROFORM_DEPTH = 32;
export const MAX_ACROFORM_NAME_LENGTH = 1_024;
export const MAX_ACROFORM_VALUE_LENGTH = 4_096;
export const MAX_ACROFORM_TOTAL_TEXT_CHARS = 1_000_000;

type PdfTreeReadError = "flat_or_non_acroform" | "invalid_or_encrypted_pdf" | "too_large" | "too_complex";

export type BoundedAcroFormIndex = AcroFormFallbackIndex;

interface PdfJsDocumentLike {
  numPages: number;
  getFieldObjects(): Promise<Map<string, ReadonlyArray<object>> | Record<string, ReadonlyArray<object>> | null>;
  getMetadata(): Promise<{ info?: unknown }>;
}

export interface PdfJsLoadingTaskLike {
  promise: Promise<PdfJsDocumentLike>;
  destroy(): Promise<void>;
}

export interface PdfJsModuleLike {
  getDocument(params: {
    data: Uint8Array;
    verbosity?: number;
    isEvalSupported?: boolean;
    maxImageSize?: number;
    useWorkerFetch?: boolean;
    disableFontFace?: boolean;
    useSystemFonts?: boolean;
    useWasm?: boolean;
  }): PdfJsLoadingTaskLike;
}

const emptyIndex = emptyAcroFormIndex;

function readDictName(dict: Map<string, PdfSlice>, key: string): string | undefined {
  const s = dict.get(key);
  return s ? readName(s.buf, skipWs(s.buf, s.start, s.end), s.end)?.name : undefined;
}

function validatePageTree(
  objects: Map<RefKey, PdfSlice>,
  pagesRef: RefKey,
  compressed: boolean,
  structCache: PdfStructCache,
  structBudget: ScanBudget,
): PdfTreeReadError | null {
  const stack: Array<{ ref: RefKey; parent: RefKey | undefined; depth: number }> = [{ ref: pagesRef, parent: undefined, depth: 1 }];
  const seen = new Set<RefKey>();
  let nodes = 0;
  let pages = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) continue;
    if (entry.depth > INGEST_MAX_PDF_PAGE_TREE_DEPTH || seen.has(entry.ref)) return "too_complex";
    seen.add(entry.ref);
    const slice = objects.get(entry.ref);
    if (!slice) {
      if (compressed) continue;
      return null;
    }
    const dict = readDict(slice, structBudget);
    if (structBudget.remaining <= 0) return "too_complex";
    if (!dict) return null;
    const parentSlice = dict.get("Parent");
    const parentRef = parentSlice ? readRef(parentSlice.buf, parentSlice.start, parentSlice.end)?.ref : undefined;
    if (entry.parent === undefined ? parentSlice !== undefined : parentRef !== undefined && parentRef !== entry.parent) {
      return "too_complex";
    }
    if (++nodes > INGEST_MAX_PDF_PAGE_TREE_NODES) return "too_complex";
    const typeName = readDictName(dict, "Type");
    if (typeName === "Page") {
      if (++pages > INGEST_MAX_PAGES) return "too_large";
    } else if (typeName === "Pages") {
      const kidsRes = readMemoizedArray(objects, dict.get("Kids"), INGEST_MAX_PDF_PAGE_TREE_NODES - nodes, structCache, structBudget);
      if (!kidsRes.ok) return kidsRes.error;
      if (kidsRes.missing) continue;
      if (kidsRes.value === null) return "too_complex";
      for (const kid of kidsRes.value.refs) {
        if (seen.has(kid)) return "too_complex";
        stack.push({ ref: kid, parent: entry.ref, depth: entry.depth + 1 });
      }
    }
  }
  return null;
}

export async function inspectRawPdfStructure(
  bytes: Uint8Array,
  compressed: boolean,
  stats?: {
    walkBudgetInitial: number;
    walkBudgetConsumed: number;
    walkBudgetStopOffset: number;
    structBudgetInitial?: number;
    structBudgetConsumed?: number;
    structBudgetStopOffset?: number;
  },
): Promise<{ ok: true; fallback: BoundedAcroFormIndex } | { ok: false; error: PdfTreeReadError }> {
  if (hasEncryptDictionary(bytes)) return { ok: false, error: "invalid_or_encrypted_pdf" };
  const scanned = await scanPdfObjects(bytes);
  if (!scanned.ok) return scanned;
  const structCache = createPdfStructCache();
  const structBudget = createAcroFormStructBudget(scanned.contentBytes);
  const structInitial = structBudget.remaining;
  const recordStructStats = () => {
    if (!stats) return;
    stats.structBudgetInitial = structInitial;
    stats.structBudgetConsumed = structInitial - structBudget.remaining;
    stats.structBudgetStopOffset = structBudget.stopOffset;
  };
  const rootSlice = scanned.rootRef ? scanned.objects.get(scanned.rootRef) : undefined;
  const rootDict = rootSlice ? readDict(rootSlice, structBudget) : null;
  if (structBudget.remaining <= 0) {
    recordStructStats();
    return { ok: false, error: "too_complex" };
  }
  if (!rootDict) {
    recordStructStats();
    return { ok: false, error: "invalid_or_encrypted_pdf" };
  }

  const pagesSlice = rootDict.get("Pages");
  const pagesRef = pagesSlice ? readRef(pagesSlice.buf, pagesSlice.start, pagesSlice.end)?.ref : undefined;
  if (pagesRef) {
    const pageError = validatePageTree(scanned.objects, pagesRef, compressed, structCache, structBudget);
    if (pageError) {
      recordStructStats();
      return { ok: false, error: pageError };
    }
  }

  if (!rootDict.has("AcroForm")) {
    recordStructStats();
    return { ok: true, fallback: emptyIndex() };
  }
  const acroTarget = resolveSlice(scanned.objects, rootDict.get("AcroForm"));
  const acroDict = acroTarget ? readDict(acroTarget, structBudget) : null;
  if (structBudget.remaining <= 0) {
    recordStructStats();
    return { ok: false, error: "too_complex" };
  }
  if (!acroDict) {
    recordStructStats();
    return { ok: false, error: "invalid_or_encrypted_pdf" };
  }
  const walkBudget = createAcroFormStringBudget(scanned.contentBytes);
  const initial = walkBudget.remaining;
  const result = inspectAcroFormTree(scanned.objects, acroDict, walkBudget, structBudget, structCache, {
    maxFields: MAX_ACROFORM_FIELDS,
    maxDepth: MAX_ACROFORM_DEPTH,
    maxNameLength: MAX_ACROFORM_NAME_LENGTH,
    maxValueLength: MAX_ACROFORM_VALUE_LENGTH,
    maxTotalTextChars: MAX_ACROFORM_TOTAL_TEXT_CHARS,
  });
  if (stats) {
    stats.walkBudgetInitial = initial;
    stats.walkBudgetConsumed = initial - walkBudget.remaining;
    stats.walkBudgetStopOffset = walkBudget.stopOffset;
  }
  recordStructStats();
  return result;
}

function extractStringValue(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  if (Array.isArray(raw)) {
    for (const item of raw) if (typeof item === "string" && item.trim() !== "") return item;
  }
  return undefined;
}

function fieldEntries(rawFields: unknown): Array<[string, readonly unknown[]]> | null {
  if (rawFields instanceof Map) {
    const out: Array<[string, readonly unknown[]]> = [];
    for (const [key, value] of rawFields.entries()) if (typeof key === "string" && Array.isArray(value)) out.push([key, value]);
    return out;
  }
  if (isRecord(rawFields)) {
    return Object.entries(rawFields).filter((entry): entry is [string, readonly unknown[]] => Array.isArray(entry[1]));
  }
  return null;
}

export function indexPdfJsFieldObjects(
  rawFields: unknown,
  fallback?: BoundedAcroFormIndex,
): { ok: true; index: BoundedAcroFormIndex } | { ok: false; error: PdfTreeReadError } {
  const entries = fieldEntries(rawFields);
  const index = emptyIndex();
  let fieldCount = 0;
  let totalTextChars = 0;
  const addChars = (len: number) => {
    totalTextChars += len;
    return totalTextChars <= MAX_ACROFORM_TOTAL_TEXT_CHARS;
  };

  if (entries) {
    if (entries.length > MAX_ACROFORM_FIELDS) return { ok: false, error: "too_large" };
    for (const [name, items] of entries) {
      if (name === "") continue;
      if (name.length > MAX_ACROFORM_NAME_LENGTH) return { ok: false, error: "too_large" };
      let isText = false;
      let isCheckbox = false;
      let textValue: string | undefined;
      let isChecked = false;
      for (const item of items) {
        if (!isRecord(item)) continue;
        if (item.type === "text") {
          isText = true;
          const val = extractStringValue(item.value);
          if (val !== undefined) {
            if (val.length > MAX_ACROFORM_VALUE_LENGTH) return { ok: false, error: "too_large" };
            if (val.trim() !== "") textValue = val;
          }
        } else if (item.type === "checkbox") {
          isCheckbox = true;
          const val = extractStringValue(item.value);
          const exportVal = typeof item.exportValues === "string" ? item.exportValues : undefined;
          if (val !== undefined && val !== "" && val !== "Off" && (exportVal === undefined || exportVal === "" || val === exportVal)) {
            isChecked = true;
          }
        }
      }
      if (!isText && !isCheckbox) continue;
      if (++fieldCount > MAX_ACROFORM_FIELDS) return { ok: false, error: "too_large" };
      const dot = name.indexOf(".");
      if (dot > 0) index.prefixes.add(name.slice(0, dot));
      if (isText) {
        if (!addChars(name.length)) return { ok: false, error: "too_large" };
        index.textFields.add(name);
        if (textValue !== undefined) {
          if (!addChars(textValue.length)) return { ok: false, error: "too_large" };
          index.text.set(name, textValue);
        }
      }
      if (isCheckbox) {
        if (!addChars(name.length)) return { ok: false, error: "too_large" };
        index.checkboxFields.add(name);
        if (isChecked) index.checked.add(name);
      }
    }
  }

  if (fallback) {
    for (const name of fallback.textFields) {
      if (index.textFields.has(name)) continue;
      if (++fieldCount > MAX_ACROFORM_FIELDS || !addChars(name.length)) return { ok: false, error: "too_large" };
      index.textFields.add(name);
      const val = fallback.text.get(name);
      if (val !== undefined) {
        if (!addChars(val.length)) return { ok: false, error: "too_large" };
        index.text.set(name, val);
      }
      const dot = name.indexOf(".");
      if (dot > 0) index.prefixes.add(name.slice(0, dot));
    }
    for (const name of fallback.checkboxFields) {
      if (index.checkboxFields.has(name)) continue;
      if (++fieldCount > MAX_ACROFORM_FIELDS || !addChars(name.length)) return { ok: false, error: "too_large" };
      index.checkboxFields.add(name);
      if (fallback.checked.has(name)) index.checked.add(name);
      const dot = name.indexOf(".");
      if (dot > 0) index.prefixes.add(name.slice(0, dot));
    }
  }

  if (index.textFields.size === 0 && index.checkboxFields.size === 0) return { ok: false, error: "flat_or_non_acroform" };
  return { ok: true, index };
}

export function extractPdfJsTitle(metadata: unknown): string {
  if (!isRecord(metadata) || !isRecord(metadata.info)) return "";
  return typeof metadata.info.Title === "string" ? metadata.info.Title : "";
}

let defaultPdfJsPromise: Promise<PdfJsModuleLike> | null = null;

export function loadDefaultPdfJs(): Promise<PdfJsModuleLike> {
  defaultPdfJsPromise ??= (async (): Promise<PdfJsModuleLike> => {
    const specifier = ["pdfjs-dist", "legacy", "build", "pdf.mjs"].join("/");
    const mod: unknown = await import(specifier);
    if (!isRecord(mod) || typeof mod.getDocument !== "function") throw new Error("pdfjs-dist loader unavailable");
    const getDocumentFn = mod.getDocument;
    return { getDocument: (params) => getDocumentFn.call(mod, params) };
  })().catch((error: unknown) => {
    defaultPdfJsPromise = null;
    throw error;
  });
  return defaultPdfJsPromise;
}
