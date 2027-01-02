import { isW2Jurisdiction } from "../tax/index.js";
import { parseMoneyCents } from "./amount.js";
import { OPTIONAL_PLACEHOLDER } from "./broker-dialects.js";
import { type Cell, excelSerialToIso, normalizedCellText } from "./workbook.js";

const MAX_SAFE_DOLLARS = Number.MAX_SAFE_INTEGER / 100;
const WHOLE_CENT_DECIMAL_RE = /^-?\d+(?:\.\d{1,2})?$/;
const MAX_WHOLE_CENT_NOISE = 0.05;

export function floatDollarsToCents(value: number, roundFractionalCents = false): number {
  if (!Number.isFinite(value) || Math.abs(value) >= MAX_SAFE_DOLLARS) {
    throw new Error("Dollar amount exceeds the safe cent range");
  }
  if (value === 0) return 0;
  const exactText = formatExactFloat(value);
  if (WHOLE_CENT_DECIMAL_RE.test(exactText)) {
    const parsed = parseMoneyCents(exactText, false);
    if (parsed === null || !Number.isSafeInteger(parsed)) throw new Error("Dollar amount exceeds the safe cent range");
    return parsed === 0 ? 0 : parsed;
  }
  const scaled = value * 100;
  const cents = Math.round(scaled);
  const noise = Math.min(MAX_WHOLE_CENT_NOISE, 1e-6 + Math.abs(scaled) * 1e-13);
  if (Math.abs(scaled - cents) <= noise) {
    if (!Number.isSafeInteger(cents)) throw new Error("Dollar amount exceeds the safe cent range");
    return cents === 0 ? 0 : cents;
  }
  if (!roundFractionalCents) throw new Error("Expected whole cents");
  const result = parseMoneyCents(exactText, true);
  if (result === null || !Number.isSafeInteger(result)) throw new Error("Dollar amount exceeds the safe cent range");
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
          if (cents !== 0 && Math.abs(scaled - cents) <= Math.min(MAX_WHOLE_CENT_NOISE, Math.abs(scaled) * 1e-13)) {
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

export function parseMoneyOrNull(text: string, roundFractionalCents = false): number | null | undefined {
  if (/^(?:--?|—)$/.test(text.trim())) return null;
  try {
    return parseMoneyCents(text, roundFractionalCents);
  } catch {
    return undefined;
  }
}

const NUMERIC_BOX_RE = /^[1-9]\d?$/;
const BARE_BOX_RE = /^\d{1,2}[a-f]?$/;
const STATE_LABEL_ONLY_RE = /^state(?:\s+code)?(?:\s*[12])?\s*:?$/i;

export function normalizeBoxPrefix(label: string): string {
  return label
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^box\s*/, "")
    .replace(/^(\w{1,3})[.:)-]\s*/, "$1 ")
    .trim();
}

function isBareBoxToken(label: string): boolean {
  return BARE_BOX_RE.test(normalizeBoxPrefix(label));
}

type ParsedStateCell = { kind: "empty" } | { kind: "valid"; code: string } | { kind: "invalid" };

export function parseIncomeStateCell(label: string, raw: string): ParsedStateCell {
  const trimmed = raw.trim();
  if (!trimmed || OPTIONAL_PLACEHOLDER.test(trimmed)) return { kind: "empty" };
  if (isBareBoxToken(label) && STATE_LABEL_ONLY_RE.test(trimmed)) return { kind: "empty" };
  const code = trimmed.toUpperCase();
  return isW2Jurisdiction(code) ? { kind: "valid", code } : { kind: "invalid" };
}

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
  if (isBareBoxToken(label)) {
    while (next < row.length && (row[next] ?? "").trim() === "") next++;
    const nextCell = row[next];
    if (nextCell && parseMoneyOrNull(nextCell) === undefined) {
      let hasFollowingValue = false;
      for (let i = next + 1; i < row.length; i++) {
        if ((row[i] ?? "").trim() !== "") {
          hasFollowingValue = true;
          break;
        }
      }
      if (hasFollowingValue) {
        label = `${label} ${nextCell.trim()}`;
        next++;
      }
    }
  }
  for (let c = next; c < row.length; c++) {
    const cell = row[c];
    if (!cell || cell.trim() === "") continue;
    return { label, amount: cell };
  }
  return undefined;
}
