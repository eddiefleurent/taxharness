import type * as PdfLib from "pdf-lib";
import {
  findTopLevelDictEnd,
  isPdfDelimiter,
  isPdfSpace,
  readPdfName,
  SLASH,
  skipComment,
  skipHexString,
  skipLiteralString,
} from "./pdf-preflight-lexer.js";
import { decodeStreamFilters } from "./pdf-preflight-streams.js";

const INGEST_MAX_PDF_PAGE_CONTENTS_ENTRIES = 256;
const INGEST_MAX_PDF_PAGE_CONTENTS_DUPLICATES = 4;
const INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES = 16 * 1024 * 1024;
const INGEST_MAX_PDF_TOTAL_EFFECTIVE_CONTENT_BYTES = 64 * 1024 * 1024;
const INGEST_MAX_PDF_XOBJECT_DEPTH = 16;
const INGEST_MAX_PDF_PAGE_XOBJECT_CALLS = 4_096;
const INGEST_MAX_PDF_TOTAL_XOBJECT_CALLS = 16_384;

const MAX_PAGE_TREE_NODES = 100_000;
const MAX_PAGE_TREE_DEPTH = 64;
const MAX_STREAM_BYTES = 16 * 1024 * 1024;
const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_FILTER_STAGES = 4;
const MAX_MEMO_VISITS = 65_536;
const UPPER_D = 0x44;
const LOWER_O = 0x6f;
const PERCENT = 0x25;
const LPAREN = 0x28;
const LT = 0x3c;

type ContentBudgetErrorReason = "too_complex" | "too_large" | "unreadable";

interface ScannedStream {
  byteLength: number;
  doCounts: Map<string, number>;
  leadingDo: boolean;
  trailingName: string | null;
  hasTokens: boolean;
}

interface FormCost {
  effectiveBytes: number;
  doCalls: number;
  maxSubtreeDepth: number;
}

type PdfLibModule = typeof PdfLib;

function addDoCount(counts: Map<string, number>, name: string, delta: number): void {
  counts.set(name, (counts.get(name) ?? 0) + delta);
}

function scanContentStreamDoOps(bytes: Uint8Array): ScannedStream {
  const doCounts = new Map<string, number>();
  let lastName: string | null = null;
  let hasTokens = false;
  let leadingDo = false;
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i] ?? 0;
    if (isPdfSpace(b)) {
      i += 1;
      continue;
    }
    if (b === PERCENT) {
      i = skipComment(bytes, i, bytes.length);
      continue;
    }
    if (b === LPAREN) {
      hasTokens = true;
      lastName = null;
      const next = skipLiteralString(bytes, i, bytes.length);
      i = next < 0 ? bytes.length : next;
      continue;
    }
    if (b === LT) {
      hasTokens = true;
      lastName = null;
      if (bytes[i + 1] === LT) {
        const next = findTopLevelDictEnd(bytes, i, bytes.length);
        i = next < 0 ? i + 2 : next;
      } else {
        const next = skipHexString(bytes, i, bytes.length);
        i = next < 0 ? i + 1 : next;
      }
      continue;
    }
    if (b === SLASH) {
      hasTokens = true;
      const parsed = readPdfName(bytes, i, bytes.length);
      lastName = parsed ? parsed.name : null;
      i = parsed ? parsed.end : i + 1;
      continue;
    }
    if (isPdfDelimiter(b)) {
      hasTokens = true;
      lastName = null;
      i += 1;
      continue;
    }
    const start = i;
    while (i < bytes.length) {
      const ch = bytes[i] ?? 0;
      if (isPdfSpace(ch) || isPdfDelimiter(ch)) break;
      i += 1;
    }
    const isDo = i - start === 2 && bytes[start] === UPPER_D && bytes[start + 1] === LOWER_O;
    if (!hasTokens && isDo) leadingDo = true;
    hasTokens = true;
    if (isDo && lastName !== null) addDoCount(doCounts, lastName, 1);
    lastName = null;
  }
  return { byteLength: bytes.byteLength, doCounts, leadingDo, trailingName: lastName, hasTokens };
}

function readStreamFilters(pdfLib: PdfLibModule, stm: PdfLib.PDFRawStream, maxStages: number, onTooComplex: () => never): string[] {
  const { PDFArray, PDFName } = pdfLib;
  const filter = stm.dict.lookup(PDFName.of("Filter"));
  if (filter === undefined) return [];
  if (filter instanceof PDFName) return [filter.decodeText()];
  if (filter instanceof PDFArray) {
    if (filter.size() > maxStages) onTooComplex();
    const out: string[] = [];
    for (let i = 0; i < filter.size(); i++) {
      const entry = filter.lookup(i);
      if (!(entry instanceof PDFName)) onTooComplex();
      out.push(entry.decodeText());
    }
    return out;
  }
  onTooComplex();
}

function lookupXObjectDict(
  pdfLib: PdfLibModule,
  resources: PdfLib.PDFDict | undefined,
  onTooComplex: () => never,
): PdfLib.PDFDict | undefined {
  if (!resources) return undefined;
  const xObject = resources.lookup(pdfLib.PDFName.of("XObject"));
  if (xObject === undefined || xObject === pdfLib.PDFNull) return undefined;
  if (!(xObject instanceof pdfLib.PDFDict)) onTooComplex();
  return xObject;
}

function lookupResourcesDict(
  pdfLib: PdfLibModule,
  dict: PdfLib.PDFDict,
  fallback: PdfLib.PDFDict | undefined,
  onTooComplex: () => never,
): PdfLib.PDFDict | undefined {
  const raw = dict.lookup(pdfLib.PDFName.of("Resources"));
  if (raw === undefined || raw === pdfLib.PDFNull) return fallback;
  if (!(raw instanceof pdfLib.PDFDict)) onTooComplex();
  return raw;
}

function resolveFormXObject(
  pdfLib: PdfLibModule,
  xObjects: PdfLib.PDFDict,
  name: string,
  onTooComplex: () => never,
): PdfLib.PDFRawStream | null {
  const entry = xObjects.lookup(pdfLib.PDFName.of(name));
  if (entry === undefined || entry === pdfLib.PDFNull) return null;
  if (entry instanceof pdfLib.PDFRef) onTooComplex();
  if (!(entry instanceof pdfLib.PDFRawStream)) return null;
  const subtype = entry.dict.lookup(pdfLib.PDFName.of("Subtype"));
  if (subtype instanceof pdfLib.PDFName && subtype.decodeText() === "Form") return entry;
  return null;
}

function collectPageContentStreams(
  pdfLib: PdfLibModule,
  page: PdfLib.PDFDict,
  onTooComplex: () => never,
  onTooLarge: () => never,
): PdfLib.PDFRawStream[] {
  const { PDFArray, PDFName, PDFNull, PDFRawStream } = pdfLib;
  const contents = page.lookup(PDFName.of("Contents"));
  if (contents === undefined || contents === PDFNull) return [];
  if (contents instanceof PDFRawStream) return [contents];
  if (!(contents instanceof PDFArray)) onTooComplex();
  if (contents.size() > INGEST_MAX_PDF_PAGE_CONTENTS_ENTRIES) onTooLarge();
  const streams: PdfLib.PDFRawStream[] = [];
  const counts = new Map<PdfLib.PDFRawStream, number>();
  for (let i = 0; i < contents.size(); i++) {
    const entry = contents.lookup(i);
    if (entry === undefined || entry === PDFNull) continue;
    if (!(entry instanceof PDFRawStream)) onTooComplex();
    const next = (counts.get(entry) ?? 0) + 1;
    if (next > INGEST_MAX_PDF_PAGE_CONTENTS_DUPLICATES) onTooLarge();
    counts.set(entry, next);
    streams.push(entry);
  }
  return streams;
}

function addBounded(current: number, delta: number, limit: number, onTooLarge: () => never): number {
  const next = current + delta;
  if (!Number.isSafeInteger(next) || next > limit) onTooLarge();
  return next;
}

function mulBounded(a: number, b: number, limit: number, onTooLarge: () => never): number {
  const prod = a * b;
  if (!Number.isSafeInteger(prod) || prod > limit) onTooLarge();
  return prod;
}

export async function validatePdfContextContentBudget(
  pdfLib: PdfLibModule,
  context: PdfLib.PDFContext,
  onError: (reason: ContentBudgetErrorReason) => never,
): Promise<void> {
  const onTooComplex: () => never = () => onError("too_complex");
  const onTooLarge: () => never = () => onError("too_large");
  const onUnreadable: () => never = () => onError("unreadable");
  const { PDFArray, PDFDict, PDFName } = pdfLib;
  if (context.trailerInfo.Encrypt !== undefined) return;
  const catalog = context.lookup(context.trailerInfo.Root);
  if (!(catalog instanceof PDFDict)) return;
  const pagesRoot = catalog.lookup(PDFName.of("Pages"));
  if (pagesRoot === undefined) return;

  const scannedCache = new Map<PdfLib.PDFRawStream, ScannedStream>();
  const formCostCache = new Map<PdfLib.PDFRawStream, Map<PdfLib.PDFDict | undefined, FormCost>>();
  const activeForms = new Set<PdfLib.PDFRawStream>();
  let remainingDecodeBudget = MAX_INFLATED_BYTES;
  let memoVisits = 0;

  const scanStream = async (stm: PdfLib.PDFRawStream): Promise<ScannedStream> => {
    const cached = scannedCache.get(stm);
    if (cached) return cached;
    const filters = readStreamFilters(pdfLib, stm, MAX_FILTER_STAGES, onTooComplex);
    const decoded = await decodeStreamFilters("Stream", stm.contents, filters, MAX_STREAM_BYTES, remainingDecodeBudget, true);
    if (decoded.kind !== "ok" || !decoded.output) {
      if (decoded.kind === "too_large") onTooLarge();
      if (decoded.kind === "too_complex") onTooComplex();
      onUnreadable();
    }
    remainingDecodeBudget -= decoded.bytes;
    if (remainingDecodeBudget < 0) onTooLarge();
    const scanned = scanContentStreamDoOps(decoded.output);
    scannedCache.set(stm, scanned);
    return scanned;
  };

  const evaluateForm = async (form: PdfLib.PDFRawStream, callerResources: PdfLib.PDFDict | undefined, depth: number): Promise<FormCost> => {
    if (activeForms.has(form)) onTooComplex();
    if (depth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
    const effectiveResources = lookupResourcesDict(pdfLib, form.dict, callerResources, onTooComplex);
    const byRes = formCostCache.get(form);
    const cached = byRes?.get(effectiveResources);
    if (cached) {
      if (depth - 1 + cached.maxSubtreeDepth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
      return cached;
    }
    memoVisits += 1;
    if (memoVisits > MAX_MEMO_VISITS) onTooComplex();

    activeForms.add(form);
    try {
      const scanned = await scanStream(form);
      let effectiveBytes = addBounded(0, scanned.byteLength, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
      let doCalls = 0;
      let maxSubtreeDepth = 1;
      const xObjects = lookupXObjectDict(pdfLib, effectiveResources, onTooComplex);
      if (xObjects && scanned.doCounts.size > 0) {
        for (const [name, count] of scanned.doCounts) {
          const child = resolveFormXObject(pdfLib, xObjects, name, onTooComplex);
          if (!child) continue;
          const childCost = await evaluateForm(child, effectiveResources, depth + 1);
          const childCallsPerInvoke = addBounded(1, childCost.doCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
          const addedCalls = mulBounded(count, childCallsPerInvoke, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
          doCalls = addBounded(doCalls, addedCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
          const addedBytes = mulBounded(count, childCost.effectiveBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
          effectiveBytes = addBounded(effectiveBytes, addedBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
          if (1 + childCost.maxSubtreeDepth > maxSubtreeDepth) maxSubtreeDepth = 1 + childCost.maxSubtreeDepth;
        }
      }
      const cost: FormCost = { effectiveBytes, doCalls, maxSubtreeDepth };
      let resMap = formCostCache.get(form);
      if (!resMap) {
        resMap = new Map();
        formCostCache.set(form, resMap);
      }
      resMap.set(effectiveResources, cost);
      return cost;
    } finally {
      activeForms.delete(form);
    }
  };

  const parentKey = PDFName.of("Parent");
  const typeKey = PDFName.of("Type");
  const pageName = PDFName.of("Page");
  const pagesName = PDFName.of("Pages");
  const kidsKey = PDFName.of("Kids");
  const stack: Array<{ node: unknown; parent: PdfLib.PDFDict | undefined; depth: number; inheritedResources: PdfLib.PDFDict | undefined }> =
    [{ node: pagesRoot, parent: undefined, depth: 1, inheritedResources: undefined }];
  const seenNodes = new WeakSet<object>();
  let visitedNodes = 0;
  let totalEffectiveBytes = 0;
  let totalDoCalls = 0;

  while (stack.length > 0) {
    const frame = stack.pop();
    if (!frame) continue;
    const { node, parent, depth, inheritedResources } = frame;
    if (depth > MAX_PAGE_TREE_DEPTH) onTooComplex();
    if (!(node instanceof PDFDict)) onUnreadable();
    if (seenNodes.has(node)) onTooComplex();
    seenNodes.add(node);
    const resolvedParent = node.lookup(parentKey);
    if (parent === undefined ? node.has(parentKey) : resolvedParent !== undefined && resolvedParent !== parent) {
      onTooComplex();
    }
    visitedNodes += 1;
    if (visitedNodes > MAX_PAGE_TREE_NODES) onTooComplex();

    const resources = lookupResourcesDict(pdfLib, node, inheritedResources, onTooComplex);
    const type = node.lookup(typeKey);
    if (type === pagesName) {
      const kids = node.lookup(kidsKey);
      if (!(kids instanceof PDFArray)) onTooComplex();
      if (kids.size() > MAX_PAGE_TREE_NODES - visitedNodes) onTooComplex();
      for (let i = kids.size() - 1; i >= 0; i--) {
        const kid = kids.get(i);
        if (kid !== undefined) stack.push({ node: context.lookup(kid), parent: node, depth: depth + 1, inheritedResources: resources });
      }
      continue;
    }
    if (type !== pageName) onUnreadable();

    const streams = collectPageContentStreams(pdfLib, node, onTooComplex, onTooLarge);
    if (streams.length === 0) continue;

    let pageEffectiveBytes = 0;
    let pageDoCalls = 0;
    const pageDoCounts = new Map<string, number>();
    let carryName: string | null = null;
    for (const stm of streams) {
      const scanned = await scanStream(stm);
      pageEffectiveBytes = addBounded(pageEffectiveBytes, scanned.byteLength, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
      if (carryName !== null && scanned.leadingDo) addDoCount(pageDoCounts, carryName, 1);
      for (const [name, count] of scanned.doCounts) addDoCount(pageDoCounts, name, count);
      if (scanned.hasTokens) carryName = scanned.trailingName;
    }

    const xObjects = lookupXObjectDict(pdfLib, resources, onTooComplex);
    if (xObjects && pageDoCounts.size > 0) {
      for (const [name, count] of pageDoCounts) {
        const form = resolveFormXObject(pdfLib, xObjects, name, onTooComplex);
        if (!form) continue;
        const formCost = await evaluateForm(form, resources, 1);
        const callsPerInvoke = addBounded(1, formCost.doCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        const addedCalls = mulBounded(count, callsPerInvoke, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        pageDoCalls = addBounded(pageDoCalls, addedCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        const addedBytes = mulBounded(count, formCost.effectiveBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
        pageEffectiveBytes = addBounded(pageEffectiveBytes, addedBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
      }
    }

    totalEffectiveBytes = addBounded(totalEffectiveBytes, pageEffectiveBytes, INGEST_MAX_PDF_TOTAL_EFFECTIVE_CONTENT_BYTES, onTooLarge);
    totalDoCalls = addBounded(totalDoCalls, pageDoCalls, INGEST_MAX_PDF_TOTAL_XOBJECT_CALLS, onTooLarge);
  }
}

export async function validatePdfContentBudget(bytes: Uint8Array, onError: (reason: ContentBudgetErrorReason) => never): Promise<void> {
  const pdfLib = await import("pdf-lib");
  let doc: PdfLib.PDFDocument;
  try {
    doc = await pdfLib.PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      capNumbers: true,
      parseSpeed: pdfLib.ParseSpeeds.Fastest,
    });
  } catch {
    return;
  }
  if (doc.isEncrypted) return;
  await validatePdfContextContentBudget(pdfLib, doc.context, onError);
}
