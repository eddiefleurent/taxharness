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

export const isSpace = (b: number | undefined) => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0c || b === 0x0d || b === 0x00;
export const isDelim = (b: number | undefined) => b !== undefined && DELIMITERS.has(b);
export const hexVal = (b: number | undefined) =>
  b === undefined ? -1 : b >= 0x30 && b <= 0x39 ? b - 0x30 : b >= 0x41 && b <= 0x46 ? b - 0x37 : b >= 0x61 && b <= 0x66 ? b - 0x57 : -1;

export function skipComment(bytes: Uint8Array, offset: number, limit: number): number {
  let i = offset + 1;
  while (i < limit && bytes[i] !== 0x0a && bytes[i] !== 0x0d) i += 1;
  return i;
}

export function skipLiteral(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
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

export function skipHex(bytes: Uint8Array, offset: number, limit: number, budget?: ScanBudget): number {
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
