import type * as PdfLib from "pdf-lib";
import { canonicalPdfName, scanContentDoCalls } from "./pdf-preflight-content-scan.js";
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
const LINE_FEED = 0x0a;

type ContentBudgetErrorReason = "too_complex" | "too_large" | "unreadable" | "encrypted";

export interface PdfContentBudgetStats {
  visitedNodes: number;
  formEvaluations: number;
  inflatedBytes: number;
}

interface FormCost {
  effectiveBytes: number;
  doCalls: number;
  maxSubtreeDepth: number;
}

type PdfLibModule = typeof PdfLib;

function lookupPlainKey(pdfLib: PdfLibModule, dict: PdfLib.PDFDict, name: string, onTooComplex: () => never): PdfLib.PDFObject | undefined {
  const plain = pdfLib.PDFName.of(name);
  for (const key of dict.keys()) if (key !== plain && canonicalPdfName(key.decodeText()) === name) onTooComplex();
  const value = dict.lookup(plain);
  return value === pdfLib.PDFNull ? undefined : value;
}

function assertNoPredictor(pdfLib: PdfLibModule, parms: unknown, onTooComplex: () => never): void {
  if (parms === undefined || parms === pdfLib.PDFNull) return;
  if (!(parms instanceof pdfLib.PDFDict)) onTooComplex();
  const predictor = lookupPlainKey(pdfLib, parms, "Predictor", onTooComplex);
  if (predictor !== undefined && !(predictor instanceof pdfLib.PDFNumber && predictor.asNumber() === 1)) onTooComplex();
}

function readStreamFilters(pdfLib: PdfLibModule, stm: PdfLib.PDFRawStream, maxStages: number, onTooComplex: () => never): string[] {
  const { PDFArray, PDFName } = pdfLib;
  for (const alias of ["F", "DP"]) if (lookupPlainKey(pdfLib, stm.dict, alias, onTooComplex) !== undefined) onTooComplex();
  const filter = lookupPlainKey(pdfLib, stm.dict, "Filter", onTooComplex);
  if (filter === undefined) return [];
  const parms = lookupPlainKey(pdfLib, stm.dict, "DecodeParms", onTooComplex);
  if (parms instanceof PDFArray) {
    if (parms.size() > maxStages) onTooComplex();
    for (let i = 0; i < parms.size(); i++) assertNoPredictor(pdfLib, parms.lookup(i), onTooComplex);
  } else assertNoPredictor(pdfLib, parms, onTooComplex);
  if (filter instanceof PDFName) return [canonicalPdfName(filter.decodeText())];
  if (!(filter instanceof PDFArray) || filter.size() > maxStages) onTooComplex();
  return Array.from({ length: filter.size() }, (_, i) => {
    const entry = filter.lookup(i);
    if (!(entry instanceof PDFName)) onTooComplex();
    return canonicalPdfName(entry.decodeText());
  });
}

function lookupResourcesDict(
  pdfLib: PdfLibModule,
  dict: PdfLib.PDFDict,
  fallback: PdfLib.PDFDict | undefined,
  onTooComplex: () => never,
): PdfLib.PDFDict | undefined {
  const raw = lookupPlainKey(pdfLib, dict, "Resources", onTooComplex);
  if (raw === undefined) return fallback;
  if (!(raw instanceof pdfLib.PDFDict)) onTooComplex();
  return raw;
}

function indexFormXObjects(pdfLib: PdfLibModule, resources: PdfLib.PDFDict, onTooComplex: () => never): Map<string, PdfLib.PDFRawStream[]> {
  const forms = new Map<string, PdfLib.PDFRawStream[]>();
  const xObjects = lookupPlainKey(pdfLib, resources, "XObject", onTooComplex);
  if (xObjects === undefined) return forms;
  if (!(xObjects instanceof pdfLib.PDFDict)) onTooComplex();
  for (const key of xObjects.keys()) {
    const entry = xObjects.lookup(key);
    if (entry instanceof pdfLib.PDFRef) onTooComplex();
    if (!(entry instanceof pdfLib.PDFRawStream)) continue;
    const subtype = lookupPlainKey(pdfLib, entry.dict, "Subtype", onTooComplex);
    if (!(subtype instanceof pdfLib.PDFName) || canonicalPdfName(subtype.decodeText()) !== "Form") continue;
    const name = canonicalPdfName(key.decodeText());
    const sameName = forms.get(name);
    if (sameName) sameName.push(entry);
    else forms.set(name, [entry]);
  }
  return forms;
}

function hasRenderableNode(pdfLib: PdfLibModule, context: PdfLib.PDFContext): boolean {
  const pageKeys = new Set(["Pages", "Kids", "Contents"]);
  return context
    .enumerateIndirectObjects()
    .some(([, value]) => value instanceof pdfLib.PDFDict && value.keys().some((key) => pageKeys.has(canonicalPdfName(key.decodeText()))));
}

function joinStreams(parts: readonly Uint8Array[]): Uint8Array {
  const [only] = parts;
  if (parts.length === 1 && only) return only;
  const joined = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength + 1, 0)).fill(LINE_FEED);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.byteLength + 1;
  }
  return joined;
}

function collectPageContentStreams(
  pdfLib: PdfLibModule,
  page: PdfLib.PDFDict,
  onTooComplex: () => never,
  onTooLarge: () => never,
): PdfLib.PDFRawStream[] {
  const { PDFArray, PDFNull, PDFRawStream } = pdfLib;
  const contents = lookupPlainKey(pdfLib, page, "Contents", onTooComplex);
  if (contents === undefined) return [];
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
  stats?: PdfContentBudgetStats,
): Promise<void> {
  const onTooComplex: () => never = () => onError("too_complex");
  const onTooLarge: () => never = () => onError("too_large");
  const onUnreadable: () => never = () => onError("unreadable");
  const { PDFArray, PDFDict, PDFName } = pdfLib;
  if (context.trailerInfo.Encrypt !== undefined) onUnreadable();
  const catalog = context.lookup(context.trailerInfo.Root);
  const pagesRoot = catalog instanceof PDFDict ? lookupPlainKey(pdfLib, catalog, "Pages", onTooComplex) : undefined;
  if (pagesRoot === undefined) {
    if (hasRenderableNode(pdfLib, context)) onUnreadable();
    return;
  }

  const decodedCache = new Map<PdfLib.PDFRawStream, Uint8Array>();
  const callsCache = new Map<PdfLib.PDFRawStream, Map<string, number>>();
  const formIndexCache = new Map<PdfLib.PDFDict, Map<string, PdfLib.PDFRawStream[]>>();
  const formCostCache = new Map<PdfLib.PDFRawStream, Map<PdfLib.PDFDict | undefined, FormCost>>();
  const activeForms = new Set<PdfLib.PDFRawStream>();
  let remainingDecodeBudget = MAX_INFLATED_BYTES;
  let memoVisits = 0;

  const decodeStream = async (stm: PdfLib.PDFRawStream): Promise<Uint8Array> => {
    const cached = decodedCache.get(stm);
    if (cached) return cached;
    const filters = readStreamFilters(pdfLib, stm, MAX_FILTER_STAGES, onTooComplex);
    const decoded = await decodeStreamFilters("Stream", stm.contents, filters, MAX_STREAM_BYTES, remainingDecodeBudget, true);
    if (decoded.kind !== "ok" || !decoded.output) {
      if (decoded.kind === "too_large") onTooLarge();
      if (decoded.kind === "too_complex") onTooComplex();
      onUnreadable();
    }
    remainingDecodeBudget -= decoded.bytes;
    if (stats) stats.inflatedBytes += decoded.bytes;
    if (remainingDecodeBudget < 0) onTooLarge();
    decodedCache.set(stm, decoded.output);
    return decoded.output;
  };

  type AuxiliaryStream = [PdfLib.PDFRawStream, PdfLib.PDFDict | undefined];
  const resourceStreams = new Map<PdfLib.PDFDict, AuxiliaryStream[]>();
  const auxiliaryStreams = (resources: PdfLib.PDFDict | undefined, page?: PdfLib.PDFDict) => {
    const result: AuxiliaryStream[] = [];
    const get = (value: unknown, key: string) => (value instanceof PDFDict ? lookupPlainKey(pdfLib, value, key, onTooComplex) : undefined);
    const each = (dict: unknown, visit: (value: unknown) => void) => {
      if (!(dict instanceof PDFDict)) return;
      for (const key of dict.keys()) {
        if (++memoVisits > MAX_MEMO_VISITS) onTooComplex();
        visit(dict.lookup(key));
      }
    };
    const add = (value: unknown, scope = resources) => {
      if (value instanceof pdfLib.PDFRawStream) result.push([value, scope]);
    };
    const annots = get(page, "Annots");
    if (annots instanceof PDFArray) {
      for (let i = 0; i < annots.size(); i++) {
        if (++memoVisits > MAX_MEMO_VISITS) onTooComplex();
        const ap = get(annots.lookup(i), "AP");
        for (const key of ["N", "R", "D"]) {
          const appearance = get(ap, key);
          if (appearance instanceof PDFDict) each(appearance, add);
          else add(appearance);
        }
      }
    }
    if (!resources) return result;
    const cached = resourceStreams.get(resources);
    if (cached) {
      memoVisits += cached.length;
      if (memoVisits > MAX_MEMO_VISITS) onTooComplex();
      return result.concat(cached);
    }
    const appearanceCount = result.length;
    each(get(resources, "Pattern"), (pattern) => {
      if (!(pattern instanceof pdfLib.PDFRawStream)) return;
      const type = get(pattern.dict, "PatternType");
      if (type instanceof pdfLib.PDFNumber && type.asNumber() === 1) add(pattern);
    });
    each(get(resources, "Font"), (font) => {
      if (!(font instanceof PDFDict) || get(font, "Subtype") !== PDFName.of("Type3")) return;
      const scope = lookupResourcesDict(pdfLib, font, resources, onTooComplex);
      each(get(font, "CharProcs"), (glyph) => add(glyph, scope));
    });
    each(get(resources, "ExtGState"), (state) => add(get(get(state, "SMask"), "G")));
    resourceStreams.set(resources, result.slice(appearanceCount));
    return result;
  };

  const evaluateContent = async (
    streams: readonly PdfLib.PDFRawStream[],
    resources: PdfLib.PDFDict | undefined,
    depth: number,
    page?: PdfLib.PDFDict,
    inherited?: PdfLib.PDFDict,
  ): Promise<FormCost> => {
    const parts: Uint8Array[] = [];
    let effectiveBytes = 0;
    for (const stm of streams) {
      const decoded = await decodeStream(stm);
      effectiveBytes = addBounded(effectiveBytes, decoded.byteLength, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
      parts.push(decoded);
    }
    const cost: FormCost = { effectiveBytes, doCalls: 0, maxSubtreeDepth: 1 };
    if (page || resources !== inherited) {
      for (const [stream, scope] of auxiliaryStreams(resources, page)) {
        const child = await evaluateForm(stream, scope, depth + 1);
        cost.effectiveBytes = addBounded(
          cost.effectiveBytes,
          child.effectiveBytes,
          INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES,
          onTooLarge,
        );
        cost.doCalls = addBounded(cost.doCalls, child.doCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        cost.maxSubtreeDepth = Math.max(cost.maxSubtreeDepth, 1 + child.maxSubtreeDepth);
      }
    }
    if (!resources || !streams.length) return cost;
    let forms = formIndexCache.get(resources);
    if (!forms) {
      forms = indexFormXObjects(pdfLib, resources, onTooComplex);
      formIndexCache.set(resources, forms);
    }
    if (forms.size === 0) return cost;
    const only = streams.length === 1 ? streams[0] : undefined;
    let calls = only && callsCache.get(only);
    if (!calls) {
      calls = scanContentDoCalls(joinStreams(parts), onTooComplex);
      if (only) callsCache.set(only, calls);
    }
    for (const [name, count] of calls) {
      for (const child of forms.get(name) ?? []) {
        const childCost = await evaluateForm(child, resources, depth + 1);
        const callsPerInvoke = addBounded(1, childCost.doCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        const addedCalls = mulBounded(count, callsPerInvoke, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        cost.doCalls = addBounded(cost.doCalls, addedCalls, INGEST_MAX_PDF_PAGE_XOBJECT_CALLS, onTooLarge);
        const addedBytes = mulBounded(count, childCost.effectiveBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
        cost.effectiveBytes = addBounded(cost.effectiveBytes, addedBytes, INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, onTooLarge);
        cost.maxSubtreeDepth = Math.max(cost.maxSubtreeDepth, 1 + childCost.maxSubtreeDepth);
      }
    }
    return cost;
  };

  const evaluateForm = async (form: PdfLib.PDFRawStream, callerResources: PdfLib.PDFDict | undefined, depth: number): Promise<FormCost> => {
    if (stats) stats.formEvaluations += 1;
    if (activeForms.has(form)) onTooComplex();
    if (depth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
    const effectiveResources = lookupResourcesDict(pdfLib, form.dict, callerResources, onTooComplex);
    const byRes = formCostCache.get(form);
    const cached = byRes?.get(callerResources);
    if (cached) {
      if (depth - 1 + cached.maxSubtreeDepth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
      return cached;
    }
    memoVisits += 1;
    if (memoVisits > MAX_MEMO_VISITS) onTooComplex();

    activeForms.add(form);
    try {
      const cost = await evaluateContent([form], effectiveResources, depth, undefined, callerResources);
      let resMap = formCostCache.get(form);
      if (!resMap) {
        resMap = new Map();
        formCostCache.set(form, resMap);
      }
      resMap.set(callerResources, cost);
      return cost;
    } finally {
      activeForms.delete(form);
    }
  };

  const parentKey = PDFName.of("Parent");
  const pageName = PDFName.of("Page");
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
    if (stats) stats.visitedNodes = visitedNodes;
    if (visitedNodes > MAX_PAGE_TREE_NODES) onTooComplex();

    const resources = lookupResourcesDict(pdfLib, node, inheritedResources, onTooComplex);
    const kids = lookupPlainKey(pdfLib, node, "Kids", onTooComplex);
    const isTypedPage = lookupPlainKey(pdfLib, node, "Type", onTooComplex) === pageName;
    if (kids !== undefined && (parent === undefined || !isTypedPage)) {
      if (!(kids instanceof PDFArray)) onTooComplex();
      if (kids.size() > MAX_PAGE_TREE_NODES - visitedNodes) onTooComplex();
      for (let i = kids.size() - 1; i >= 0; i--) {
        const kid = kids.get(i);
        if (kid !== undefined) stack.push({ node: context.lookup(kid), parent: node, depth: depth + 1, inheritedResources: resources });
      }
      continue;
    }

    const streams = collectPageContentStreams(pdfLib, node, onTooComplex, onTooLarge);

    const page = await evaluateContent(streams, resources, 0, node);
    totalEffectiveBytes = addBounded(totalEffectiveBytes, page.effectiveBytes, INGEST_MAX_PDF_TOTAL_EFFECTIVE_CONTENT_BYTES, onTooLarge);
    totalDoCalls = addBounded(totalDoCalls, page.doCalls, INGEST_MAX_PDF_TOTAL_XOBJECT_CALLS, onTooLarge);
  }
}

export async function validatePdfContentBudget(
  pdfLib: PdfLibModule,
  bytes: Uint8Array,
  onError: (reason: ContentBudgetErrorReason) => never,
  stats?: PdfContentBudgetStats,
): Promise<void> {
  let doc: PdfLib.PDFDocument;
  try {
    doc = await pdfLib.PDFDocument.load(bytes, {
      ignoreEncryption: true,
      updateMetadata: false,
      capNumbers: true,
      parseSpeed: pdfLib.ParseSpeeds.Fastest,
    });
  } catch {
    onError("unreadable");
  }
  if (doc.isEncrypted) onError("encrypted");
  await validatePdfContextContentBudget(pdfLib, doc.context, onError, stats);
}
