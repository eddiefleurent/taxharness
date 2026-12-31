export type ScanBudget = { remaining: number; stopOffset: number };

export function chargeBudget(budget: ScanBudget | undefined, amount: number, pos: number): boolean {
  if (!budget) return true;
  budget.remaining -= amount;
  if (budget.remaining > 0) return true;
  budget.stopOffset = pos;
  return false;
}

export const SLASH = 0x2f;
const DELIMITERS = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, SLASH, 0x25]);

export const isDigit = (b: number | undefined) => b !== undefined && b >= 0x30 && b <= 0x39;
export const isSpace = (b: number | undefined) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x00;
export const isDelim = (b: number | undefined) => b !== undefined && DELIMITERS.has(b);
export const hexVal = (b: number | undefined) =>
  b === undefined ? -1 : b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

export function skipComment(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset + 1;
  while (i < limit && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
  return i;
}

export function skipWsBounded(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
  let i = offset;
  while (i < limit) {
    if (budget && budget.remaining <= 0) {
      budget.stopOffset = i;
      return -1;
    }
    if (isSpace(bytes[i])) {
      if (!chargeBudget(budget, 1, i)) return -1;
      i += 1;
    } else if (bytes[i] === 0x25) {
      const cap = budget ? Math.min(limit, i + 1 + budget.remaining) : limit;
      const next = skipComment(bytes, i, cap);
      if (!chargeBudget(budget, next - i, next)) return -1;
      i = next;
    } else break;
  }
  return i;
}

export function skipWs(bytes: Uint8Array, offset: number, limit: number): number {
  return skipWsBounded(bytes, offset, limit);
}

export function readName(bytes: Uint8Array, offset: number, limit: number): { name: string; end: number } | null {
  if (bytes[offset] !== SLASH) return null;
  let i = offset + 1;
  let name = "";
  while (i < limit && name.length < 128) {
    const b = bytes[i];
    if (b === undefined || isSpace(b) || isDelim(b)) break;
    if (b === 0x23 && i + 2 < limit) {
      const hi = hexVal(bytes[i + 1]);
      const lo = hexVal(bytes[i + 2]);
      if (hi >= 0 && lo >= 0) {
        name += String.fromCharCode((hi << 4) | lo);
        i += 3;
        continue;
      }
    }
    name += String.fromCharCode(b);
    i += 1;
  }
  return { name, end: i };
}

export function readUnsigned(bytes: Uint8Array, offset: number, limit: number): { value: number; end: number } | null {
  let i = offset;
  let value = 0;
  while (i < limit && isDigit(bytes[i])) {
    value = value * 10 + ((bytes[i] ?? 0) - 0x30);
    if (!Number.isSafeInteger(value)) return null;
    i += 1;
  }
  return i === offset ? null : { value, end: i };
}

export function readRef(bytes: Uint8Array, offset: number, limit: number): { ref: string; end: number } | null {
  const objNum = readUnsigned(bytes, skipWs(bytes, offset, limit), limit);
  const genNum = objNum ? readUnsigned(bytes, skipWs(bytes, objNum.end, limit), limit) : null;
  if (!objNum || !genNum) return null;
  const rPos = skipWs(bytes, genNum.end, limit);
  const after = bytes[rPos + 1];
  if (rPos >= limit || bytes[rPos] !== 0x52 || (after !== undefined && !isSpace(after) && !isDelim(after))) return null;
  return { ref: `${objNum.value} ${genNum.value}`, end: rPos + 1 };
}

export function findBalancedEnd(bytes: Uint8Array, start: number, limit: number, mode: "dict" | "array", budget?: ScanBudget): number {
  const isDict = mode === "dict";
  if (isDict ? bytes[start] !== 0x3c || bytes[start + 1] !== 0x3c : bytes[start] !== 0x5b) return -1;
  let depth = 1;
  let i = start + (isDict ? 2 : 1);
  while (i < limit) {
    if (!chargeBudget(budget, 1, i)) return -1;
    const b = bytes[i];
    if (b === 0x25) {
      const cap = budget ? Math.min(limit, i + 1 + Math.max(0, budget.remaining)) : limit;
      const next = skipComment(bytes, i, cap);
      if (!chargeBudget(budget, next - i - 1, next)) return -1;
      i = next;
    } else if (b === 0x28) {
      i = skipLiteral(bytes, i, limit, budget);
      if (i < 0) return -1;
    } else if (b === 0x3c) {
      if (i + 1 < limit && bytes[i + 1] === 0x3c) {
        if (isDict) depth += 1;
        i += 2;
      } else {
        i = skipHex(bytes, i, limit, budget);
        if (i < 0) return -1;
      }
    } else if (isDict && b === 0x3e && i + 1 < limit && bytes[i + 1] === 0x3e) {
      i += 2;
      if (--depth === 0) return i;
    } else if (!isDict && (b === 0x5b || b === 0x5d)) {
      i += 1;
      depth += b === 0x5b ? 1 : -1;
      if (depth === 0) return i;
    } else i += 1;
  }
  if (budget) budget.stopOffset = limit;
  return -1;
}

export function skipValue(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
  const i = skipWsBounded(bytes, offset, limit, budget);
  if (i < 0) return -1;
  if (i >= limit) return limit;
  const b = bytes[i];
  if (b === 0x28) return skipLiteral(bytes, i, limit, budget);
  if (b === 0x3c) return bytes[i + 1] === 0x3c ? findBalancedEnd(bytes, i, limit, "dict", budget) : skipHex(bytes, i, limit, budget);
  if (b === 0x5b) return findBalancedEnd(bytes, i, limit, "array", budget);
  let end = b === SLASH ? (readName(bytes, i, limit)?.end ?? i + 1) : (readRef(bytes, i, limit)?.end ?? i);
  if (end === i) {
    while (end < limit && !isSpace(bytes[end]) && !isDelim(bytes[end])) end += 1;
  }
  return chargeBudget(budget, end - i, end) ? end : -1;
}

function skipLiteral(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
  let depth = 1;
  for (let i = offset + 1; i < limit; i++) {
    if (!chargeBudget(budget, 1, i)) return -1;
    const b = bytes[i];
    if (b === 0x5c) {
      i += 1;
      if (i < limit && !chargeBudget(budget, 1, i)) return -1;
    } else if (b === 0x28) depth += 1;
    else if (b === 0x29 && --depth === 0) return i + 1;
  }
  if (budget) budget.stopOffset = limit;
  return -1;
}

function skipHex(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
  for (let i = offset + 1; i < limit; i++) {
    if (!chargeBudget(budget, 1, i)) return -1;
    const b = bytes[i];
    if (b === 0x3e) return i + 1;
    if (hexVal(b) < 0 && !isSpace(b)) {
      if (budget) budget.stopOffset = i + 1;
      return -1;
    }
  }
  if (budget) budget.stopOffset = limit;
  return -1;
}
