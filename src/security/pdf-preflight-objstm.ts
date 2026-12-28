import {
  createIndirectObjectResolver,
  type IndirectObjectResolver,
  readIndirectRef,
  scanPhysicalObjectHeaders,
} from "./pdf-preflight-indirect.js";
import {
  findTopLevelDictEnd,
  isPdfDelimiter,
  isPdfSpace,
  matchesAt,
  type ParsedDictInfo,
  parseTopLevelDict,
  readPdfName,
  type ScanBudget,
  skipPdfValue,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";
import { decodeStreamFilters, hasStreamKeywordAfter, streamBodyAfter, validateStreamFilters } from "./pdf-preflight-streams.js";
import { parseXrefAuxDict, readUnsignedInt, resolveXrefStageDecodeParms } from "./pdf-preflight-xref-decode.js";

const LT = 0x3c;
const GT = 0x3e;
const DEFAULT_MAX_OBJECT_STREAMS = 1024;
const DEFAULT_MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_FILTER_STAGES = 4;
const NULL_WORD = Uint8Array.from("null", (c) => c.charCodeAt(0));

export interface CompressedXrefEntry {
  objStmNum: number;
  index: number;
}

interface ReconcileObjectRevisionsOptions {
  bytes: Uint8Array;
  streams: readonly { start: number; end: number }[];
  sections: ReadonlySet<number>;
  entrySectionOffsets: ReadonlyMap<number, number>;
  liveOffsets: ReadonlyMap<number, number>;
  liveCompressed: ReadonlyMap<number, CompressedXrefEntry>;
  maxEntries: number;
  maxStreamBytes: number;
  maxObjectStreams?: number;
  maxInflatedBytes?: number;
  skipObjStmDecode?: boolean;
  scanBudget: ScanBudget;
  rowBudget: ScanBudget;
  resolveDeclaredLength: (dictInfo: ParsedDictInfo, maxLen: number) => number | null;
  onTooComplex: () => never;
  onTooLarge: () => never;
  onUnreadable?: () => never;
}

interface ObjStmCandidate {
  objNum: number;
  offset: number;
  dictStart: number;
  dictEnd: number;
  dictInfo: ParsedDictInfo;
}

interface ObjStmDictFields {
  n: number | null;
  nRef: string | null;
  first: number | null;
  firstRef: string | null;
  extendsObjNum: number | null;
  invalid: boolean;
}

interface DecodedObjStm {
  objNum: number;
  offset: number;
  extendsObjNum: number | null;
  entries: readonly number[];
}

type ObjectDefSource = { kind: "physical"; offset: number } | { kind: "objstm"; objStmNum: number; objStmOffset: number; index: number };

function isNullToken(bytes: Uint8Array, offset: number, limit: number): boolean {
  if (offset + NULL_WORD.length > limit || !matchesAt(bytes, offset, NULL_WORD)) return false;
  const after = offset + NULL_WORD.length < limit ? bytes[offset + NULL_WORD.length] : undefined;
  return after === undefined || isPdfSpace(after) || isPdfDelimiter(after);
}

function readIntOrIndirectRef(
  bytes: Uint8Array,
  offset: number,
  limit: number,
): { value: number | null; ref: string | null; end: number } | null {
  const ref = readIndirectRef(bytes, offset, limit);
  if (ref) return { value: null, ref: ref.ref, end: ref.end };
  const num = readUnsignedInt(bytes, offset, limit);
  if (!num) return null;
  return { value: num.value, ref: null, end: num.end };
}

function parseObjStmDictFields(bytes: Uint8Array, start: number, end: number): ObjStmDictFields {
  const result: ObjStmDictFields = { n: null, nRef: null, first: null, firstRef: null, extendsObjNum: null, invalid: false };
  if (start < 0 || end > bytes.length || end - start < 4) return { ...result, invalid: true };
  if (bytes[start] !== LT || bytes[start + 1] !== LT || bytes[end - 2] !== GT || bytes[end - 1] !== GT) {
    return { ...result, invalid: true };
  }
  const seen = new Set<string>();
  let i = start + 2;
  const limit = end - 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const key = readPdfName(bytes, i, limit);
    if (!key) return { ...result, invalid: true };
    const valStart = skipWsAndComments(bytes, key.end, limit);
    if (valStart >= limit) return { ...result, invalid: true };
    if (key.name === "N" || key.name === "First" || key.name === "Extends") {
      if (seen.has(key.name)) return { ...result, invalid: true };
      seen.add(key.name);
      if (key.name === "Extends") {
        if (isNullToken(bytes, valStart, limit)) {
          i = valStart + NULL_WORD.length;
          continue;
        }
        const ref = readIndirectRef(bytes, valStart, limit);
        if (!ref) return { ...result, invalid: true };
        const [objStr, genStr] = ref.ref.split(" ");
        const objNum = Number(objStr);
        const gen = Number(genStr);
        if (!Number.isSafeInteger(objNum) || objNum <= 0 || gen !== 0) return { ...result, invalid: true };
        result.extendsObjNum = objNum;
        i = ref.end;
        continue;
      }
      const parsed = readIntOrIndirectRef(bytes, valStart, limit);
      if (!parsed) return { ...result, invalid: true };
      if (key.name === "N") [result.n, result.nRef] = [parsed.value, parsed.ref];
      else [result.first, result.firstRef] = [parsed.value, parsed.ref];
      i = parsed.end;
      continue;
    }
    const next = skipPdfValue(bytes, valStart, limit);
    if (next < 0) return { ...result, invalid: true };
    i = next;
  }
  return result;
}

function parseObjStmHeaderTable(
  decoded: Uint8Array,
  n: number,
  first: number,
  scanBudget: ScanBudget,
  rowBudget: ScanBudget,
  onTooComplex: () => never,
  onDuplicate: () => never,
): number[] {
  if (n < 0 || first < 0 || first > decoded.length) onTooComplex();
  if (n > 0 && first === 0) onTooComplex();
  const entries: number[] = [];
  const seen = new Set<number>();
  let cursor = 0;
  for (let idx = 0; idx < n; idx++) {
    if (--rowBudget.remaining < 0) onTooComplex();
    cursor = skipWsAndComments(decoded, cursor, first, scanBudget);
    if (scanBudget.remaining <= 0) onTooComplex();
    const objNum = readUnsignedInt(decoded, cursor, first, scanBudget);
    if (scanBudget.remaining <= 0 || !objNum || objNum.value <= 0) onTooComplex();
    cursor = skipWsAndComments(decoded, objNum.end, first, scanBudget);
    if (scanBudget.remaining <= 0) onTooComplex();
    const relOffset = readUnsignedInt(decoded, cursor, first, scanBudget);
    if (scanBudget.remaining <= 0 || !relOffset || relOffset.value < 0) onTooComplex();
    if (first + relOffset.value >= decoded.length) onTooComplex();
    if (seen.has(objNum.value)) onDuplicate();
    seen.add(objNum.value);
    entries.push(objNum.value);
    cursor = relOffset.end;
  }
  cursor = skipWsAndComments(decoded, cursor, first, scanBudget);
  if (scanBudget.remaining <= 0 || cursor < first) onTooComplex();
  return entries;
}

function skipWsBounded(bytes: Uint8Array, offset: number, scanBudget: ScanBudget, onTooComplex: () => never): number {
  const next = skipWsAndComments(bytes, offset, bytes.length, scanBudget);
  if (scanBudget.remaining <= 0) onTooComplex();
  return next;
}

async function decodeObjStmCandidate(
  candidate: ObjStmCandidate,
  options: ReconcileObjectRevisionsOptions,
  resolveIndirectInt: (ref: string) => number,
  remainingInflated: { bytes: number },
): Promise<DecodedObjStm> {
  const { bytes, maxEntries, maxStreamBytes, scanBudget, rowBudget, onTooComplex, onTooLarge } = options;
  const { dictStart, dictEnd, dictInfo } = candidate;
  if (dictInfo.invalid || dictInfo.typeInvalid || dictInfo.lengthInvalid) onTooComplex();
  const fields = parseObjStmDictFields(bytes, dictStart, dictEnd);
  if (fields.invalid) onTooComplex();
  const n = fields.nRef !== null ? resolveIndirectInt(fields.nRef) : fields.n;
  const first = fields.firstRef !== null ? resolveIndirectInt(fields.firstRef) : fields.first;
  if (n === null || first === null || n < 0 || first < 0 || n > maxEntries) return onTooComplex();
  const filters = validateStreamFilters("ObjStm", dictInfo, MAX_FILTER_STAGES, onTooComplex);
  const aux = parseXrefAuxDict(bytes, dictStart, dictEnd);
  const stageDecodeParms = resolveXrefStageDecodeParms(aux, filters.length, dictInfo.filterIsArray);
  if (!stageDecodeParms) return onTooComplex();
  if (options.skipObjStmDecode) {
    return { objNum: candidate.objNum, offset: candidate.offset, extendsObjNum: fields.extendsObjNum, entries: [] };
  }
  const span = streamBodyAfter(
    bytes,
    dictEnd,
    options.resolveDeclaredLength(dictInfo, maxStreamBytes),
    maxStreamBytes,
    scanBudget,
    onTooComplex,
    onTooLarge,
  );
  if (scanBudget.remaining <= 0 || !span) return onTooComplex();
  const decodedRes = await decodeStreamFilters(
    "ObjStm",
    bytes.subarray(span.start, span.end),
    filters,
    maxStreamBytes,
    Math.min(maxStreamBytes, remainingInflated.bytes),
    true,
    stageDecodeParms,
  );
  if (decodedRes.kind === "too_large") return onTooLarge();
  if (decodedRes.kind === "unreadable") return (options.onUnreadable ?? onTooComplex)();
  if (decodedRes.kind !== "ok" || !decodedRes.output) return onTooComplex();
  remainingInflated.bytes -= decodedRes.bytes;
  if (remainingInflated.bytes < 0) return onTooLarge();
  const entries = parseObjStmHeaderTable(decodedRes.output, n, first, scanBudget, rowBudget, onTooComplex, onTooLarge);
  return { objNum: candidate.objNum, offset: candidate.offset, extendsObjNum: fields.extendsObjNum, entries };
}

export async function reconcilePdfObjectRevisions(options: ReconcileObjectRevisionsOptions): Promise<void> {
  const { bytes, streams, sections, entrySectionOffsets, liveOffsets, liveCompressed, maxEntries, scanBudget, onTooComplex, onTooLarge } =
    options;
  const maxObjectStreams = options.maxObjectStreams ?? DEFAULT_MAX_OBJECT_STREAMS;
  const remainingInflated = { bytes: options.maxInflatedBytes ?? DEFAULT_MAX_INFLATED_BYTES };
  const physicalNums: number[] = [];
  const physicalOffsets: number[] = [];
  const objStmCandidates: ObjStmCandidate[] = [];

  scanPhysicalObjectHeaders(
    bytes,
    streams,
    (number, offset, afterObj) => {
      physicalNums.push(number);
      physicalOffsets.push(offset);
      const dictStart = skipWsBounded(bytes, afterObj, scanBudget, onTooComplex);
      if (bytes[dictStart] !== LT || bytes[dictStart + 1] !== LT) return;
      const dictEnd = findTopLevelDictEnd(bytes, dictStart, bytes.length, undefined, scanBudget);
      if (scanBudget.remaining <= 0 || dictEnd < 0) return;
      if (!hasStreamKeywordAfter(bytes, dictEnd, scanBudget)) return;
      if (scanBudget.remaining <= 0) onTooComplex();
      const dictInfo = parseTopLevelDict(bytes, dictStart, dictEnd);
      if (dictInfo.type === "ObjStm") {
        if (objStmCandidates.length >= maxObjectStreams) onTooLarge();
        objStmCandidates.push({ objNum: number, offset, dictStart, dictEnd, dictInfo });
      }
    },
    onTooLarge,
  );

  let resolver: IndirectObjectResolver | null = null;
  const resolveIndirectInt = (ref: string): number => {
    resolver ??= createIndirectObjectResolver(bytes, maxEntries);
    const resolved = resolver.resolveInteger(ref);
    if (resolved.kind !== "ok") return onTooComplex();
    return resolved.value;
  };

  const objStmByOffset = new Map<number, DecodedObjStm>();
  for (const candidate of objStmCandidates) {
    const decoded = await decodeObjStmCandidate(candidate, options, resolveIndirectInt, remainingInflated);
    objStmByOffset.set(candidate.offset, decoded);
  }

  for (const stm of objStmByOffset.values()) {
    if (stm.extendsObjNum === null) continue;
    if (stm.extendsObjNum === stm.objNum) return onTooComplex();
    if (liveOffsets.get(stm.objNum) !== stm.offset) continue;
    const visited = new Set<number>([stm.objNum]);
    let targetNum: number | null = stm.extendsObjNum;
    while (targetNum !== null) {
      if (visited.has(targetNum)) return onTooComplex();
      visited.add(targetNum);
      const targetOffset = liveOffsets.get(targetNum);
      if (targetOffset === undefined) return onTooComplex();
      const targetStm = objStmByOffset.get(targetOffset);
      if (!targetStm || targetStm.objNum !== targetNum) return onTooComplex();
      targetNum = targetStm.extendsObjNum;
    }
  }

  for (const [objNum, entry] of liveCompressed) {
    const stmOffset = liveOffsets.get(entry.objStmNum);
    if (stmOffset === undefined) return onTooComplex();
    const stm = objStmByOffset.get(stmOffset);
    if (!stm || stm.objNum !== entry.objStmNum) return onTooComplex();
    if (!options.skipObjStmDecode) {
      if (entry.index < 0 || entry.index >= stm.entries.length || stm.entries[entry.index] !== objNum) return onTooComplex();
    }
  }

  const boundaries = [...sections].sort((a, b) => a - b);
  const sectionRev = new Map<number, number>();
  for (let idx = 0; idx < boundaries.length; idx++) {
    const boundary = boundaries[idx];
    if (boundary !== undefined) sectionRev.set(boundary, idx);
  }
  const maxRev = Math.max(0, boundaries.length - 1);
  const seenRevision = new Map<number, number>();
  const repeated = new Set<number>();
  const finalDef = new Map<number, ObjectDefSource>();
  let revision = 0;

  const recordDef = (objNum: number, rev: number, source: ObjectDefSource): void => {
    const prior = seenRevision.get(objNum);
    if (prior !== undefined) {
      if (prior === rev) onTooLarge();
      repeated.add(objNum);
    }
    seenRevision.set(objNum, rev);
    finalDef.set(objNum, source);
  };

  for (let i = 0; i < physicalNums.length; i++) {
    const num = physicalNums[i];
    const offset = physicalOffsets[i];
    if (num === undefined || offset === undefined) continue;
    while (revision < maxRev && (boundaries[revision] ?? Infinity) < offset) revision++;
    recordDef(num, revision, { kind: "physical", offset });
    if (!options.skipObjStmDecode) {
      const stm = objStmByOffset.get(offset);
      if (stm) {
        for (let idx = 0; idx < stm.entries.length; idx++) {
          const entryObjNum = stm.entries[idx];
          if (entryObjNum !== undefined) {
            recordDef(entryObjNum, revision, { kind: "objstm", objStmNum: stm.objNum, objStmOffset: offset, index: idx });
          }
        }
      }
    }
  }

  const clearRepeated = (objNum: number): void => {
    if (!repeated.has(objNum)) return;
    const defRev = seenRevision.get(objNum);
    const entryPos = entrySectionOffsets.get(objNum);
    const entryRev = entryPos !== undefined ? sectionRev.get(entryPos) : undefined;
    if (defRev === undefined || entryRev === undefined || defRev > entryRev) onTooLarge();
    repeated.delete(objNum);
  };

  for (const [objNum, targetOffset] of liveOffsets) {
    const def = finalDef.get(objNum);
    if (def !== undefined && (def.kind !== "physical" || def.offset !== targetOffset)) onTooLarge();
    clearRepeated(objNum);
  }

  if (!options.skipObjStmDecode) {
    for (const [objNum, entry] of liveCompressed) {
      const stmOffset = liveOffsets.get(entry.objStmNum);
      const def = finalDef.get(objNum);
      if (
        stmOffset === undefined ||
        def?.kind !== "objstm" ||
        def.objStmNum !== entry.objStmNum ||
        def.objStmOffset !== stmOffset ||
        def.index !== entry.index
      ) {
        onTooLarge();
      }
      clearRepeated(objNum);
    }
  }

  for (const [objNum, freeSectionPos] of entrySectionOffsets) {
    if (liveOffsets.has(objNum) || liveCompressed.has(objNum)) continue;
    const defRev = seenRevision.get(objNum);
    if (defRev === undefined) continue;
    const freeRev = sectionRev.get(freeSectionPos);
    if (freeRev === undefined || defRev >= freeRev) onTooLarge();
    repeated.delete(objNum);
  }

  if (repeated.size > 0) onTooLarge();
}
