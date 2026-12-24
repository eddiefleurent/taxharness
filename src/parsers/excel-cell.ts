import { parseMoneyCents } from "./amount.js";
import { type Cell, excelSerialToIso, normalizedCellText } from "./workbook.js";

const MAX_SAFE_DOLLARS = Number.MAX_SAFE_INTEGER / 100;

export function floatDollarsToCents(value: number, roundFractionalCents = false): number {
  if (!Number.isFinite(value) || Math.abs(value) >= MAX_SAFE_DOLLARS) {
    throw new Error("Dollar amount exceeds the safe cent range");
  }
  const scaled = value * 100;
  const cents = Math.round(scaled);
  const noise = 1e-6 + Math.abs(scaled) * 1e-12;
  if (Math.abs(scaled - cents) > noise && !roundFractionalCents) throw new Error("Expected whole cents");
  const result = Math.abs(scaled - cents) > noise ? Math.sign(value) * Math.round(Math.abs(Number(value.toFixed(6))) * 100) : cents;
  if (!Number.isSafeInteger(result)) throw new Error("Dollar amount exceeds the safe cent range");
  return result === 0 ? 0 : result;
}

export function centsToDollarText(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function formatExactFloat(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const text = String(value);
  const sci = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
  if (!sci) return text;
  const sign = sci[1] ?? "";
  const intPart = sci[2] ?? "";
  const fracPart = sci[3] ?? "";
  const exp = Number(sci[4]);
  const digits = intPart + fracPart;
  const decimalPos = intPart.length + exp;
  if (decimalPos <= 0) return `${sign}0.${"0".repeat(-decimalPos)}${digits}`;
  if (decimalPos >= digits.length) return `${sign}${digits}${"0".repeat(decimalPos - digits.length)}`;
  return `${sign}${digits.slice(0, decimalPos)}.${digits.slice(decimalPos)}`;
}

export function cellText(cell: Cell | undefined, date1904: boolean, preserveTinyRaw = true): string {
  if (!cell) return "";
  switch (cell.kind) {
    case "string":
      return normalizedCellText(cell);
    case "bool":
      return cell.value ? "TRUE" : "FALSE";
    case "error":
      return "";
    case "number": {
      if (cell.date) {
        const iso = excelSerialToIso(cell.value, date1904);
        if (!iso) throw new Error("Invalid spreadsheet date");
        const [y, m, d] = iso.split("-");
        return `${m}/${d}/${y}`;
      }
      if (cell.raw !== undefined && /^-?\d+(?:\.\d{1,2})?$/.test(cell.raw)) {
        return cell.raw;
      }
      if (Number.isInteger(cell.value) && Math.abs(cell.value) < MAX_SAFE_DOLLARS) {
        return String(cell.value === 0 ? 0 : cell.value);
      }
      if (Number.isFinite(cell.value) && Math.abs(cell.value) < MAX_SAFE_DOLLARS) {
        const scaled = cell.value * 100;
        const cents = Math.round(scaled);
        const nearZero = cents === 0 && Math.abs(cell.value) < 1e-9;
        if (Number.isSafeInteger(cents)) {
          if (cents !== 0 && Math.abs(scaled - cents) <= Math.abs(scaled) * 1e-12) {
            return centsToDollarText(cents);
          }
          if (nearZero && (!preserveTinyRaw || !(cell.raw !== undefined && /^-?\d+(?:\.\d+)?$/.test(cell.raw)))) {
            return centsToDollarText(cents);
          }
        }
      }
      if (cell.raw !== undefined && /^-?\d+(?:\.\d+)?$/.test(cell.raw)) {
        return cell.raw;
      }
      return formatExactFloat(cell.value);
    }
    default: {
      const exhaustive: never = cell;
      return exhaustive;
    }
  }
}

export function parseMoneyOrNull(text: string): number | null | undefined {
  if (/^(?:--?|—)$/.test(text.trim())) return null;
  try {
    return parseMoneyCents(text);
  } catch {
    return undefined;
  }
}

const NUMERIC_BOX_RE = /^[1-9]\d?$/;
const BOX_TOKEN_RE = /^(?:box\s*)?\d{1,2}[a-f]?$/i;

export function incomeRow(row: string[]): { label: string; amount: string } | undefined {
  const labelIndex = row.findIndex((cell, index) => {
    const trimmed = cell.trim();
    if (trimmed === "") return false;
    if (parseMoneyOrNull(cell) === undefined) return true;
    if (!NUMERIC_BOX_RE.test(trimmed)) return false;
    for (let i = index + 1; i < row.length; i++) {
      if ((row[i] ?? "").trim() !== "") return true;
    }
    return false;
  });
  if (labelIndex < 0) return undefined;
  let label = (row[labelIndex] ?? "").trim();
  let next = labelIndex + 1;
  if (BOX_TOKEN_RE.test(label)) {
    while (next < row.length && (row[next] ?? "").trim() === "") next++;
    const nextCell = row[next];
    if (nextCell && parseMoneyOrNull(nextCell) === undefined) {
      label = `${label} ${nextCell.trim()}`;
      next++;
    }
  }
  for (let c = next; c < row.length; c++) {
    const cell = row[c];
    if (!cell || cell.trim() === "") continue;
    return parseMoneyOrNull(cell) === undefined ? undefined : { label, amount: cell };
  }
  return undefined;
}
