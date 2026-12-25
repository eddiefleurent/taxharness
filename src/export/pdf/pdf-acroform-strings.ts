import { type ScanBudget, SLASH } from "./pdf-raw-lex.js";
import { decodeBoundedString, type PdfSlice, type RefKey, readName, readRef, skipWs } from "./pdf-raw-objects.js";
import { decodeBoundedPdfString } from "./pdf-raw-strings.js";

const MIN_ACROFORM_STRING_BUDGET = 64 * 1024;
const MAX_ACROFORM_STRING_BUDGET = 8 * 1024 * 1024;

export type PdfStringCache = Map<string, string | null | undefined>;
type FieldStringResult = { ok: true; value: string | undefined } | { ok: false; error: "too_large" | "too_complex" };
type FieldValueResult =
  { ok: true; present: boolean; value: string | undefined; isName: boolean } | { ok: false; error: "too_large" | "too_complex" };

export function createAcroFormStringBudget(pdfByteLength: number): ScanBudget {
  return { remaining: Math.max(MIN_ACROFORM_STRING_BUDGET, Math.min(pdfByteLength * 4, MAX_ACROFORM_STRING_BUDGET)), stopOffset: 0 };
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

export function decodeMemoizedFieldString(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  maxChars: number,
  budget: ScanBudget,
  cache: PdfStringCache,
): FieldStringResult {
  if (!rawSlice) return { ok: true, value: undefined };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, value: undefined };
  return decodeCached(ref, maxChars, budget, cache, () => decodeBoundedString(slice, maxChars, budget));
}

export function decodeMemoizedFieldValue(
  objects: Map<RefKey, PdfSlice>,
  rawSlice: PdfSlice | undefined,
  maxChars: number,
  budget: ScanBudget,
  cache: PdfStringCache,
): FieldValueResult {
  if (!rawSlice) return { ok: true, present: false, value: undefined, isName: false };
  const ref = readRef(rawSlice.buf, rawSlice.start, rawSlice.end)?.ref;
  const slice = ref ? objects.get(ref) : rawSlice;
  if (!slice) return { ok: true, present: false, value: undefined, isName: false };
  const key = ref ? `${ref}:${maxChars}` : undefined;
  if (key && cache.has(key)) {
    const cached = cache.get(key);
    return cached === null ? { ok: false, error: "too_large" } : { ok: true, present: true, value: cached, isName: false };
  }
  const start = skipWs(slice.buf, slice.start, slice.end);
  if (slice.buf[start] === SLASH) {
    return { ok: true, present: true, value: readName(slice.buf, start, slice.end)?.name, isName: true };
  }
  const decoded = decodeCached(ref, maxChars, budget, cache, () => decodeBoundedPdfString(slice.buf, start, slice.end, maxChars, budget));
  return decoded.ok ? { ok: true, present: true, value: decoded.value, isName: false } : decoded;
}
