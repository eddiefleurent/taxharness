import type * as PdfLib from "pdf-lib";
import { type ContentScanResult, canonicalPdfName, scanContentOperations } from "./pdf-preflight-content-scan.js";
import { createPdfDictLookup, type PdfDictLookup } from "./pdf-preflight-dict.js";
import { decodeStreamFilters } from "./pdf-preflight-streams.js";
import { addBounded, chargeType3Draws, indexType3Fonts, mulBounded, type Type3Scope } from "./pdf-preflight-type3.js";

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
const MAX_MEMO_VISITS = 250_000;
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

function assertNoPredictor(pdfLib: PdfLibModule, parms: unknown, lookup: PdfDictLookup, onTooComplex: () => never): void {
  if (parms === undefined || parms === pdfLib.PDFNull) return;
  if (!(parms instanceof pdfLib.PDFDict)) onTooComplex();
  const predictor = lookup.lookupPlainKey(parms, "Predictor");
  if (predictor !== undefined && !(predictor instanceof pdfLib.PDFNumber && predictor.asNumber() === 1)) onTooComplex();
}

function readStreamFilters(pdfLib: PdfLibModule, stm: PdfLib.PDFRawStream, lookup: PdfDictLookup, onTooComplex: () => never): string[] {
  const { PDFArray, PDFName } = pdfLib;
  for (const alias of ["F", "DP"]) if (lookup.lookupPlainKey(stm.dict, alias) !== undefined) onTooComplex();
  const filter = lookup.lookupPlainKey(stm.dict, "Filter");
  if (filter === undefined) return [];
  const parms = lookup.lookupPlainKey(stm.dict, "DecodeParms");
  if (parms instanceof PDFArray) {
    if (parms.size() > MAX_FILTER_STAGES) onTooComplex();
    for (let i = 0; i < parms.size(); i++) assertNoPredictor(pdfLib, parms.lookup(i), lookup, onTooComplex);
  } else assertNoPredictor(pdfLib, parms, lookup, onTooComplex);
  if (filter instanceof PDFName) return [canonicalPdfName(filter.decodeText())];
  if (!(filter instanceof PDFArray) || filter.size() > MAX_FILTER_STAGES) onTooComplex();
  return Array.from({ length: filter.size() }, (_, i) => {
    const entry = filter.lookup(i);
    if (!(entry instanceof PDFName)) onTooComplex();
    return canonicalPdfName(entry.decodeText());
  });
}

function indexFormXObjects(
  pdfLib: PdfLibModule,
  resources: PdfLib.PDFDict,
  lookup: PdfDictLookup,
  onVisit: () => void,
  onTooComplex: () => never,
): Map<string, PdfLib.PDFRawStream[]> {
  const forms = new Map<string, PdfLib.PDFRawStream[]>();
  const xObjects = lookup.lookupPlainKey(resources, "XObject");
  if (xObjects === undefined) return forms;
  if (!(xObjects instanceof pdfLib.PDFDict)) onTooComplex();
  for (const key of xObjects.keys()) {
    onVisit();
    const entry = xObjects.lookup(key);
    if (entry instanceof pdfLib.PDFRef) onTooComplex();
    if (!(entry instanceof pdfLib.PDFRawStream)) continue;
    const subtype = lookup.lookupPlainKey(entry.dict, "Subtype");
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
  dictLookup: PdfDictLookup,
  onTooComplex: () => never,
  onTooLarge: () => never,
): PdfLib.PDFRawStream[] {
  const { PDFArray, PDFNull, PDFRawStream } = pdfLib;
  const contents = dictLookup.lookupPlainKey(page, "Contents");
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
  let memoVisits = 0;
  const countVisit = () => {
    if (++memoVisits > MAX_MEMO_VISITS) onTooComplex();
  };
  const dictLookup = createPdfDictLookup(pdfLib, countVisit, onTooComplex);
  const catalog = context.lookup(context.trailerInfo.Root);
  const pagesRoot = catalog instanceof PDFDict ? dictLookup.lookupPlainKey(catalog, "Pages") : undefined;
  if (pagesRoot === undefined) {
    if (hasRenderableNode(pdfLib, context)) onUnreadable();
    return;
  }

  const decodedCache = new Map<PdfLib.PDFRawStream, Uint8Array>();
  const scanCache = new Map<PdfLib.PDFRawStream, ContentScanResult>();
  const formIndexCache = new Map<PdfLib.PDFDict, Map<string, PdfLib.PDFRawStream[]>>();
  const type3IndexCache = new Map<PdfLib.PDFDict, Type3Scope>();
  const formCostCache = new Map<PdfLib.PDFRawStream, Map<PdfLib.PDFDict | undefined, FormCost>>();
  const activeForms = new Set<PdfLib.PDFRawStream>();
  let remainingDecodeBudget = MAX_INFLATED_BYTES;

  const decodeStream = async (stm: PdfLib.PDFRawStream): Promise<Uint8Array> => {
    const cached = decodedCache.get(stm);
    if (cached) return cached;
    const filters = readStreamFilters(pdfLib, stm, dictLookup, onTooComplex);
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
    const get = (value: unknown, key: string) => (value instanceof PDFDict ? dictLookup.lookupPlainKey(value, key) : undefined);
    const each = (dict: unknown, visit: (value: unknown) => void) => {
      if (!(dict instanceof PDFDict)) return;
      for (const key of dict.keys()) {
        countVisit();
        visit(dict.lookup(key));
      }
    };
    const add = (value: unknown, scope = resources) => {
      if (value instanceof pdfLib.PDFRawStream) result.push([value, scope]);
    };
    const annots = get(page, "Annots");
    if (annots instanceof PDFArray) {
      for (let i = 0; i < annots.size(); i++) {
        countVisit();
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
    if (!resources) return cost;
    const forms = formIndexCache.get(resources) ?? indexFormXObjects(pdfLib, resources, dictLookup, countVisit, onTooComplex);
    if (!formIndexCache.has(resources)) formIndexCache.set(resources, forms);
    const type3Scope = type3IndexCache.get(resources) ?? indexType3Fonts(pdfLib, resources, dictLookup, countVisit, onTooComplex);
    if (!type3IndexCache.has(resources)) type3IndexCache.set(resources, type3Scope);
    const hasType3 = type3Scope.fonts.size > 0;
    if (forms.size === 0 && !hasType3) return cost;
    let scan: ContentScanResult | undefined;
    if (streams.length > 0) {
      const only = streams.length === 1 ? streams[0] : undefined;
      scan = only ? scanCache.get(only) : undefined;
      if (!scan) {
        scan = scanContentOperations(joinStreams(parts), onTooComplex);
        if (only) scanCache.set(only, scan);
      }
    }
    if (scan && forms.size > 0) {
      for (const [name, count] of scan.doCalls) {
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
    }
    if (hasType3) {
      await chargeType3Draws(
        type3Scope,
        scan,
        Boolean(page || resources !== inherited),
        depth,
        cost,
        evaluateForm,
        { pageBytes: INGEST_MAX_PDF_PAGE_EFFECTIVE_CONTENT_BYTES, pageCalls: INGEST_MAX_PDF_PAGE_XOBJECT_CALLS },
        onTooComplex,
        onTooLarge,
      );
    }
    return cost;
  };

  const evaluateForm = async (form: PdfLib.PDFRawStream, callerResources: PdfLib.PDFDict | undefined, depth: number): Promise<FormCost> => {
    if (stats) stats.formEvaluations += 1;
    if (activeForms.has(form)) onTooComplex();
    if (depth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
    const effectiveResources = dictLookup.lookupResourcesDict(form.dict, callerResources);
    const byRes = formCostCache.get(form);
    const cached = byRes?.get(callerResources);
    if (cached) {
      if (depth - 1 + cached.maxSubtreeDepth > INGEST_MAX_PDF_XOBJECT_DEPTH) onTooComplex();
      return cached;
    }
    countVisit();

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

    const resources = dictLookup.lookupResourcesDict(node, inheritedResources);
    const kids = dictLookup.lookupPlainKey(node, "Kids");
    const isTypedPage = dictLookup.lookupPlainKey(node, "Type") === pageName;
    if (kids !== undefined && (parent === undefined || !isTypedPage)) {
      if (!(kids instanceof PDFArray)) onTooComplex();
      if (kids.size() > MAX_PAGE_TREE_NODES - visitedNodes) onTooComplex();
      for (let i = kids.size() - 1; i >= 0; i--) {
        const kid = kids.get(i);
        if (kid !== undefined) stack.push({ node: context.lookup(kid), parent: node, depth: depth + 1, inheritedResources: resources });
      }
      continue;
    }

    const streams = collectPageContentStreams(pdfLib, node, dictLookup, onTooComplex, onTooLarge);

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
