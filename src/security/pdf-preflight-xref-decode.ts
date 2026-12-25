import {
  findTopLevelDictEnd,
  isPdfDelimiter,
  isPdfSpace,
  type ParsedDictInfo,
  readPdfName,
  type ScanBudget,
  skipPdfValue,
  skipWsAndComments,
} from "./pdf-preflight-lexer.js";

const LBRACKET = 0x5b;
const LT = 0x3c;

interface XrefDecodeParms {
  predictor: number;
  columns: number;
  colors: number;
  bitsPerComponent: number;
}

interface XrefAuxDict {
  prev: number | null;
  xrefStm: number | null;
  decodeParms: XrefDecodeParms | null;
  invalid: boolean;
}

function isDigit(b: number | undefined): boolean {
  return b !== undefined && b >= 0x30 && b <= 0x39;
}

export function readUnsignedInt(
  bytes: Uint8Array,
  offset: number,
  limit: number,
  scanBudget?: ScanBudget,
): { value: number; end: number } | null {
  let i = offset;
  if (i >= limit || !isDigit(bytes[i])) return null;
  const cap = scanBudget ? Math.min(limit, offset + Math.max(0, scanBudget.remaining)) : limit;
  let value = 0;
  while (i < cap && isDigit(bytes[i])) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) {
      if (scanBudget) scanBudget.remaining -= i - offset + 1;
      return null;
    }
    i += 1;
  }
  if (scanBudget) {
    scanBudget.remaining -= i - offset;
    if (scanBudget.remaining <= 0 && i < limit && isDigit(bytes[i])) return null;
  }
  const after = i < limit ? bytes[i] : undefined;
  if (after !== undefined && !isPdfSpace(after) && !isPdfDelimiter(after)) return null;
  return { value, end: i };
}

export function validateXRefDictInfo(
  info: ParsedDictInfo,
  maxEntries: number,
  maxWidth: number,
  onTooComplex: () => never,
  onUnreadable: () => never,
): void {
  if (info.invalid || info.xrefInvalid) onTooComplex();
  if (info.size === null && info.index === null) onUnreadable();
  if (info.size !== null && (info.size < 0 || info.size > maxEntries)) onTooComplex();
  let entries = info.size ?? 0;
  if (info.index !== null) {
    if (info.index.length === 0 || info.index.length % 2 !== 0) onTooComplex();
    let sum = 0;
    for (let i = 0; i < info.index.length; i += 2) {
      const [startObj, count] = [info.index[i], info.index[i + 1]];
      if (startObj === undefined || count === undefined || startObj < 0 || count < 0 || count > maxEntries) onTooComplex();
      sum += count;
      if (sum > maxEntries) onTooComplex();
    }
    entries = sum;
  }
  if (info.w !== null) {
    if (info.w.length !== 3) onTooComplex();
    let widthSum = 0;
    for (const width of info.w) {
      if (width < 0 || width > maxWidth) onTooComplex();
      widthSum += width;
    }
    if (widthSum === 0 && entries > 0) onTooComplex();
  }
}

function parseDecodeParmsDict(bytes: Uint8Array, start: number, end: number): XrefDecodeParms {
  const parms: XrefDecodeParms = { predictor: 1, columns: 1, colors: 1, bitsPerComponent: 8 };
  let i = start + 2;
  const limit = end - 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const key = readPdfName(bytes, i, limit);
    if (!key) break;
    const valStart = skipWsAndComments(bytes, key.end, limit);
    if (valStart >= limit) break;
    if (key.name === "Predictor" || key.name === "Columns" || key.name === "Colors" || key.name === "BitsPerComponent") {
      const num = readUnsignedInt(bytes, valStart, limit);
      if (num) {
        if (key.name === "Predictor") parms.predictor = num.value;
        else if (key.name === "Columns") parms.columns = num.value;
        else if (key.name === "Colors") parms.colors = num.value;
        else parms.bitsPerComponent = num.value;
        i = num.end;
        continue;
      }
    }
    const next = skipPdfValue(bytes, valStart, limit);
    if (next < 0) break;
    i = next;
  }
  return parms;
}

export function parseXrefAuxDict(bytes: Uint8Array, start: number, end: number): XrefAuxDict {
  const result: XrefAuxDict = { prev: null, xrefStm: null, decodeParms: null, invalid: false };
  let i = start + 2;
  const limit = end - 2;
  while (i < limit) {
    i = skipWsAndComments(bytes, i, limit);
    if (i >= limit) break;
    const key = readPdfName(bytes, i, limit);
    if (!key) break;
    const valStart = skipWsAndComments(bytes, key.end, limit);
    if (valStart >= limit) break;
    if (key.name === "Prev" || key.name === "XRefStm") {
      const num = readUnsignedInt(bytes, valStart, limit);
      if (!num) {
        result.invalid = true;
        break;
      }
      if (key.name === "Prev") result.prev = num.value;
      else result.xrefStm = num.value;
      i = num.end;
      continue;
    }
    if (key.name === "DecodeParms") {
      if (bytes[valStart] === LT && bytes[valStart + 1] === LT) {
        const subEnd = findTopLevelDictEnd(bytes, valStart, limit);
        if (subEnd > 0) {
          result.decodeParms = parseDecodeParmsDict(bytes, valStart, subEnd);
          i = subEnd;
          continue;
        }
      } else if (bytes[valStart] === LBRACKET) {
        const arrEnd = skipPdfValue(bytes, valStart, limit);
        if (arrEnd > 0) {
          const firstVal = skipWsAndComments(bytes, valStart + 1, arrEnd - 1);
          if (bytes[firstVal] === LT && bytes[firstVal + 1] === LT) {
            const subEnd = findTopLevelDictEnd(bytes, firstVal, arrEnd - 1);
            if (subEnd > 0) result.decodeParms = parseDecodeParmsDict(bytes, firstVal, subEnd);
          }
          i = arrEnd;
          continue;
        }
      }
    }
    const next = skipPdfValue(bytes, valStart, limit);
    if (next < 0) break;
    i = next;
  }
  return result;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

export function unpredictXrefStream(data: Uint8Array, parms: XrefDecodeParms): Uint8Array | null {
  if (parms.predictor <= 1) return data;
  if (parms.columns <= 0 || parms.colors <= 0 || parms.bitsPerComponent <= 0) return null;
  const rowBytes = Math.ceil((parms.columns * parms.colors * parms.bitsPerComponent) / 8);
  const bpp = Math.max(1, Math.ceil((parms.colors * parms.bitsPerComponent) / 8));
  if (rowBytes <= 0 || !Number.isSafeInteger(rowBytes)) return null;
  if (parms.predictor === 2) {
    if (parms.bitsPerComponent !== 8) return null;
    const out = new Uint8Array(data);
    for (let rowStart = 0; rowStart + rowBytes <= out.length; rowStart += rowBytes) {
      for (let j = bpp; j < rowBytes; j++) {
        out[rowStart + j] = ((out[rowStart + j] ?? 0) + (out[rowStart + j - bpp] ?? 0)) & 0xff;
      }
    }
    return out;
  }
  if (parms.predictor < 10 || parms.predictor > 15) return null;
  const stride = rowBytes + 1;
  const rowCount = Math.floor(data.length / stride);
  const out = new Uint8Array(rowCount * rowBytes);
  for (let row = 0; row < rowCount; row++) {
    const srcStart = row * stride;
    const filterType = data[srcStart] ?? 0;
    const dstStart = row * rowBytes;
    const prevStart = (row - 1) * rowBytes;
    for (let j = 0; j < rowBytes; j++) {
      const raw = data[srcStart + 1 + j] ?? 0;
      const left = j >= bpp ? (out[dstStart + j - bpp] ?? 0) : 0;
      const up = row > 0 ? (out[prevStart + j] ?? 0) : 0;
      const upLeft = row > 0 && j >= bpp ? (out[prevStart + j - bpp] ?? 0) : 0;
      let val = raw;
      if (filterType === 1) val = (raw + left) & 0xff;
      else if (filterType === 2) val = (raw + up) & 0xff;
      else if (filterType === 3) val = (raw + ((left + up) >>> 1)) & 0xff;
      else if (filterType === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xff;
      else if (filterType !== 0) return null;
      out[dstStart + j] = val;
    }
  }
  return out;
}
