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

export function cellText(cell: Cell | undefined, date1904: boolean): string {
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
      if (Number.isInteger(cell.value) && Math.abs(cell.value) < MAX_SAFE_DOLLARS) return String(cell.value);
      try {
        return centsToDollarText(floatDollarsToCents(cell.value));
      } catch {
        return Math.abs(cell.value) < MAX_SAFE_DOLLARS ? cell.value.toFixed(6) : String(cell.value);
      }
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
