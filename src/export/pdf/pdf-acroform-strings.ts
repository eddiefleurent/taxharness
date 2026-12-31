import { type ScanBudget, SLASH, skipWsBounded } from "./pdf-raw-lex.js";
import {
  type FieldArrayItem,
  type ParsedFieldArray,
  type PdfSlice,
  type RefKey,
  readDict,
  readFieldArrayMeasured,
  readInt,
  readName,
  readRef,
} from "./pdf-raw-objects.js";
import { decodeBoundedPdfString } from "./pdf-raw-strings.js";

const MIN_ACROFORM_STRING_BUDGET = 64 * 1024;
const MAX_ACROFORM_STRING_BUDGET = 8 * 1024 * 1024;
const MIN_ACROFORM_STRUCT_BUDGET = 256 * 1024;
const MAX_ACROFORM_STRUCT_BUDGET = 8 * 1024 * 1024;

type PdfStringCache = Map<string, string | null | undefined>;
export interface PdfStructCache {
  arrays: Map<RefKey, ParsedFieldArray | null>;
  inlineArrays: WeakMap<PdfSlice, ParsedFieldArray | null>;
  inlineDicts: WeakMap<FieldArrayItem, Map<string, PdfSlice> | null>;
  names: Map<RefKey, string | undefined>;
  ints: Map<RefKey, number | null>;
}

type FieldStringResult = { ok: true; value: string | undefined } | { ok: false; error: "too_large" | "too_complex" };
type FieldValueResult =
  { ok: true; present: boolean; value: string | undefined; isName: boolean } | { ok: false; error: "too_large" | "too_complex" };
type StructResult<T> = { ok: true; value: T } | { ok: false; error: "too_complex" };
type ArrayLookupResult = { ok: true; value: ParsedFieldArray | null; missing: boolean } | { ok: false; error: "too_complex" };

export function createAcroFormStringBudget(contentBytes: number): ScanBudget {
  return { remaining: Math.max(MIN_ACROFORM_STRING_BUDGET, Math.min(contentBytes * 4, MAX_ACROFORM_STRING_BUDGET)), stopOffset: 0 };
}

export function createAcroFormStructBudget(contentBytes: number): ScanBudget {
  return { remaining: Math.max(MIN_ACROFORM_STRUCT_BUDGET, Math.min(contentBytes * 4, MAX_ACROFORM_STRUCT_BUDGET)), stopOffset: 0 };
}

export function createPdfStructCache(): PdfStructCache {
  return { arrays: new Map(), inlineArrays: new WeakMap(), inlineDicts: new WeakMap(), names: new Map(), ints: new Map() };
}

function readMemoizedName(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  cache: PdfStructCache,
  structBudget: ScanBudget,
): StructResult<string | undefined> {
  if (!rawSlice) return { ok: true, value: undefined };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  if (ref && cache.names.has(ref)) return { ok: true, value: cache.names.get(ref) };
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, value: undefined };
  const start = skipWsBounded(slice.buf, slice.start, slice.end, structBudget);
  if (start < 0) return { ok: false, error: "too_complex" };
  const name = readName(slice.buf, start, slice.end)?.name;
  if (ref) cache.names.set(ref, name);
  return { ok: true, value: name };
}

function readMemoizedInt(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  cache: PdfStructCache,
  structBudget: ScanBudget,
): StructResult<number | null> {
  if (!rawSlice) return { ok: true, value: null };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  if (ref && cache.ints.has(ref)) return { ok: true, value: cache.ints.get(ref) ?? null };
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, value: null };
  const value = readInt(slice, structBudget);
  if (structBudget.remaining <= 0) return { ok: false, error: "too_complex" };
  if (ref) cache.ints.set(ref, value);
  return { ok: true, value };
}

export function readMemoizedArray(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  maxItems: number,
  cache: PdfStructCache,
  structBudget: ScanBudget,
): ArrayLookupResult {
  if (!rawSlice) return { ok: true, value: null, missing: true };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  if (ref && cache.arrays.has(ref)) {
    const cached = cache.arrays.get(ref) ?? null;
    return { ok: true, value: cached && cached.totalItems <= maxItems ? cached : null, missing: false };
  }
  if (!ref && cache.inlineArrays.has(rawSlice)) {
    const cached = cache.inlineArrays.get(rawSlice) ?? null;
    return { ok: true, value: cached && cached.totalItems <= maxItems ? cached : null, missing: false };
  }
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, value: null, missing: true };
  const parsed = readFieldArrayMeasured(slice, maxItems, structBudget);
  if (structBudget.remaining <= 0) return { ok: false, error: "too_complex" };
  if (ref) cache.arrays.set(ref, parsed);
  else cache.inlineArrays.set(rawSlice, parsed);
  return { ok: true, value: parsed, missing: false };
}

function readMemoizedItemDict(
  objects: Map<RefKey, PdfSlice>,
  item: FieldArrayItem,
  cache: PdfStructCache,
  structBudget: ScanBudget,
): StructResult<Map<string, PdfSlice> | null> {
  if (item.kind === "inline" && cache.inlineDicts.has(item)) {
    return { ok: true, value: cache.inlineDicts.get(item) ?? null };
  }
  const slice = item.kind === "ref" ? objects.get(item.ref) : item.slice;
  if (!slice) return { ok: true, value: null };
  const dict = readDict(slice, structBudget);
  if (structBudget.remaining <= 0) return { ok: false, error: "too_complex" };
  if (item.kind === "inline") cache.inlineDicts.set(item, dict);
  return { ok: true, value: dict };
}

function decodeCached(
  ref: RefKey | undefined,
  maxChars: number,
  budget: ScanBudget,
  cache: PdfStringCache,
  decode: () => string | null | undefined,
): FieldStringResult {
  const key = ref ? `${ref}:${maxChars}` : undefined;
  if (key && cache.has(key)) {
    const cached = cache.get(key);
    return cached === null ? { ok: false, error: "too_large" } : { ok: true, value: cached };
  }
  const decoded = decode();
  if (budget.remaining <= 0) return { ok: false, error: "too_complex" };
  if (key) cache.set(key, decoded);
  return decoded === null ? { ok: false, error: "too_large" } : { ok: true, value: decoded };
}

function decodeMemoizedFieldString(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  maxChars: number,
  budget: ScanBudget,
  cache: PdfStringCache,
  structBudget?: ScanBudget,
): FieldStringResult {
  if (!rawSlice) return { ok: true, value: undefined };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  const key = ref ? `${ref}:${maxChars}` : undefined;
  if (key && cache.has(key)) {
    const cached = cache.get(key);
    return cached === null ? { ok: false, error: "too_large" } : { ok: true, value: cached };
  }
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, value: undefined };
  const start = skipWsBounded(slice.buf, slice.start, slice.end, structBudget);
  if (start < 0) return { ok: false, error: "too_complex" };
  return decodeCached(ref, maxChars, budget, cache, () => decodeBoundedPdfString(slice.buf, start, slice.end, maxChars, budget));
}

function decodeMemoizedFieldValue(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  maxChars: number,
  budget: ScanBudget,
  cache: PdfStringCache,
  structBudget?: ScanBudget,
  structCache?: PdfStructCache,
): FieldValueResult {
  if (!rawSlice) return { ok: true, present: false, value: undefined, isName: false };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  if (ref) {
    const cachedName = structCache?.names.get(ref);
    if (cachedName !== undefined) return { ok: true, present: true, value: cachedName, isName: true };
  }
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, present: false, value: undefined, isName: false };
  const key = ref ? `${ref}:${maxChars}` : undefined;
  if (key && cache.has(key)) {
    const cached = cache.get(key);
    return cached === null ? { ok: false, error: "too_large" } : { ok: true, present: true, value: cached, isName: false };
  }
  const start = skipWsBounded(slice.buf, slice.start, slice.end, structBudget);
  if (start < 0) return { ok: false, error: "too_complex" };
  if (slice.buf[start] === SLASH) {
    const name = readName(slice.buf, start, slice.end)?.name;
    if (ref && structCache) structCache.names.set(ref, name);
    return { ok: true, present: true, value: name, isName: true };
  }
  const decoded = decodeCached(ref, maxChars, budget, cache, () => decodeBoundedPdfString(slice.buf, start, slice.end, maxChars, budget));
  return decoded.ok ? { ok: true, present: true, value: decoded.value, isName: false } : decoded;
}

interface AcroFormLimits {
  maxFields: number;
  maxDepth: number;
  maxNameLength: number;
  maxValueLength: number;
  maxTotalTextChars: number;
}

export interface AcroFormFallbackIndex {
  text: Map<string, string>;
  textFields: Set<string>;
  checked: Set<string>;
  checkboxFields: Set<string>;
  prefixes: Set<string>;
}

const ACRO_BUTTON_PUSH = 1 << 16;
const ACRO_BUTTON_RADIO = 1 << 15;

type RawFieldFrame = {
  item: FieldArrayItem;
  prefix: string;
  depth: number;
  ft: string | undefined;
  ff: number;
  v: string | undefined;
  vIsName: boolean;
};

export function emptyAcroFormIndex(): AcroFormFallbackIndex {
  return { text: new Map(), textFields: new Set(), checked: new Set(), checkboxFields: new Set(), prefixes: new Set() };
}

export function inspectAcroFormTree(
  objects: Map<RefKey, PdfSlice>,
  acroDict: Map<string, PdfSlice>,
  walkBudget: ScanBudget,
  structBudget: ScanBudget,
  structCache: PdfStructCache,
  limits: AcroFormLimits,
): { ok: true; fallback: AcroFormFallbackIndex } | { ok: false; error: "invalid_or_encrypted_pdf" | "too_large" | "too_complex" } {
  const fallback = emptyAcroFormIndex();
  if (!acroDict.has("Fields")) return { ok: true, fallback };
  const rootRes = readMemoizedArray(objects, acroDict.get("Fields"), limits.maxFields, structCache, structBudget);
  if (!rootRes.ok) return rootRes;
  if (rootRes.missing) return { ok: false, error: "invalid_or_encrypted_pdf" };
  if (rootRes.value === null) return { ok: false, error: "too_large" };
  const rootItems = rootRes.value.items;

  const seenRefs = new Set<RefKey>();
  const stringCache: PdfStringCache = new Map();
  const stack: RawFieldFrame[] = [];
  for (let i = rootItems.length - 1; i >= 0; i--) {
    const item = rootItems[i];
    if (item) stack.push({ item, prefix: "", depth: 1, ft: undefined, ff: 0, v: undefined, vIsName: false });
  }

  let visited = 0;
  let totalTextChars = 0;
  const addChars = (len: number) => {
    totalTextChars += len;
    return totalTextChars <= limits.maxTotalTextChars;
  };

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) continue;
    if (frame.depth > limits.maxDepth) return { ok: false, error: "too_complex" };
    if (frame.item.kind === "ref") {
      if (seenRefs.has(frame.item.ref)) return { ok: false, error: "too_complex" };
      seenRefs.add(frame.item.ref);
    }
    if (++visited > limits.maxFields) return { ok: false, error: "too_large" };

    const dictRes = readMemoizedItemDict(objects, frame.item, structCache, structBudget);
    if (!dictRes.ok) return dictRes;
    const dict = dictRes.value;
    if (!dict) return { ok: false, error: "invalid_or_encrypted_pdf" };

    const partialRes = decodeMemoizedFieldString(objects, dict.get("T"), limits.maxNameLength, walkBudget, stringCache, structBudget);
    if (!partialRes.ok) return partialRes;
    const partial = partialRes.value;
    const name = partial !== undefined && partial !== "" ? (frame.prefix ? `${frame.prefix}.${partial}` : partial) : frame.prefix;
    if (name.length > limits.maxNameLength) return { ok: false, error: "too_large" };

    const ftRes = readMemoizedName(objects, dict.get("FT"), structCache, structBudget);
    if (!ftRes.ok) return ftRes;
    const ft = ftRes.value ?? frame.ft;
    const ffRes = readMemoizedInt(objects, dict.get("Ff"), structCache, structBudget);
    if (!ffRes.ok) return ffRes;
    const ff = ffRes.value ?? frame.ff;

    let v = frame.v;
    let vIsName = frame.vIsName;
    const decodedV = decodeMemoizedFieldValue(
      objects,
      dict.get("V"),
      limits.maxValueLength,
      walkBudget,
      stringCache,
      structBudget,
      structCache,
    );
    if (!decodedV.ok) return decodedV;
    if (decodedV.present) {
      v = decodedV.value;
      vIsName = decodedV.isName;
    }

    if (dict.has("Kids")) {
      const kidsRes = readMemoizedArray(objects, dict.get("Kids"), limits.maxFields - visited - stack.length, structCache, structBudget);
      if (!kidsRes.ok) return kidsRes;
      if (kidsRes.missing) return { ok: false, error: "invalid_or_encrypted_pdf" };
      if (kidsRes.value === null) return { ok: false, error: "too_large" };
      const kids = kidsRes.value.items;
      if (kids.length > 0) {
        for (let i = kids.length - 1; i >= 0; i--) {
          const kid = kids[i];
          if (kid) {
            if (kid.kind === "ref" && seenRefs.has(kid.ref)) return { ok: false, error: "too_complex" };
            stack.push({ item: kid, prefix: name, depth: frame.depth + 1, ft, ff, v, vIsName });
          }
        }
        continue;
      }
    }

    if (name === "") continue;
    const dot = name.indexOf(".");
    if (dot > 0) fallback.prefixes.add(name.slice(0, dot));
    if (ft === "Tx") {
      if (!fallback.textFields.has(name)) {
        if (!addChars(name.length)) return { ok: false, error: "too_large" };
        fallback.textFields.add(name);
      }
      if (!vIsName && typeof v === "string" && v.trim() !== "" && !fallback.text.has(name)) {
        if (!addChars(v.length)) return { ok: false, error: "too_large" };
        fallback.text.set(name, v);
      }
    } else if (ft === "Btn" && (ff & (ACRO_BUTTON_PUSH | ACRO_BUTTON_RADIO)) === 0) {
      if (!fallback.checkboxFields.has(name)) {
        if (!addChars(name.length)) return { ok: false, error: "too_large" };
        fallback.checkboxFields.add(name);
      }
      let state = v;
      if (state === undefined) {
        const asRes = readMemoizedName(objects, dict.get("AS"), structCache, structBudget);
        if (!asRes.ok) return asRes;
        state = asRes.value;
      }
      if (state !== undefined && state !== "" && state !== "Off") fallback.checked.add(name);
    }
  }

  return { ok: true, fallback };
}
