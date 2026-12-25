import { DEFAULT_PARSER_BOUNDS, type RowBudget, spendRows } from "./row-limit.js";

export type Cell =
  | { kind: "string"; text: string }
  | { kind: "number"; value: number; raw?: string; date: boolean }
  | { kind: "bool"; value: boolean }
  | { kind: "error" };

export interface Sheet {
  name: string;
  rows: Array<Array<Cell | undefined>>;
}

export interface Workbook {
  format: "xls" | "xlsx";
  date1904: boolean;
  sheets: Sheet[];
}

export class WorkbookError extends Error {
  override name = "WorkbookError";
}

export const MAX_ROWS = 100_000;
export const MAX_COLS = 512;
export const MAX_CELLS = 2_000_000;
export const MAX_SHEETS = 256;
export const MAX_STREAM_BYTES = 64 * 1024 * 1024;
export const MAX_CELL_CHARS = DEFAULT_PARSER_BOUNDS.maxFieldChars;
export const MAX_FORMAT_CHARS = 4096;
export const MAX_NUMBER_FORMATS = 4096;
export const MAX_CELL_STYLES = 65_536;
export const MAX_WORKBOOK_CHARS = 16 * 1024 * 1024;

export interface WorkbookBudget {
  readonly maxCells: number;
  readonly maxChars: number;
  readonly maxCellChars: number;
  cells: number;
  chars: number;
}

export function createWorkbookBudget(maxCells = MAX_CELLS, maxChars = MAX_WORKBOOK_CHARS, maxCellChars = MAX_CELL_CHARS): WorkbookBudget {
  return { maxCells, maxChars, maxCellChars, cells: 0, chars: 0 };
}

function normalizeCellText(text: string): string {
  const trimmed = text.trim();
  return /\s{2,}|[^\S ]/.test(trimmed) ? trimmed.replace(/\s+/g, " ") : trimmed;
}

const normalizedStringCells = new WeakMap<Cell, string>();

export function createSharedStringCell(text: string): Extract<Cell, { kind: "string" }> {
  const cell: Extract<Cell, { kind: "string" }> = { kind: "string", text };
  normalizedStringCells.set(cell, normalizeCellText(text));
  return cell;
}

export function normalizedCellText(cell: Extract<Cell, { kind: "string" }>): string {
  return normalizedStringCells.get(cell) ?? normalizeCellText(cell.text);
}

export class Grid {
  private chargedRows = 0;
  private readonly budget: WorkbookBudget;
  readonly rows: Array<Array<Cell | undefined>> = [];
  constructor(
    private readonly rowBudget?: RowBudget,
    workbookBudget?: WorkbookBudget,
  ) {
    this.budget = workbookBudget ?? createWorkbookBudget();
  }
  touchRow(row: number): void {
    if (!Number.isInteger(row) || row < 0 || row >= MAX_ROWS) {
      throw new WorkbookError("Spreadsheet cell is outside the supported range");
    }
    if (this.rowBudget && row + 1 > this.chargedRows) {
      spendRows(this.rowBudget, row + 1 - this.chargedRows);
      this.chargedRows = row + 1;
    }
  }
  set(row: number, col: number, cell: Cell): void {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= MAX_ROWS || col >= MAX_COLS) {
      throw new WorkbookError("Spreadsheet cell is outside the supported range");
    }
    this.touchRow(row);
    if (++this.budget.cells > this.budget.maxCells) throw new WorkbookError("Spreadsheet exceeds the cell limit");
    if (cell.kind === "string") {
      if (cell.text.length > this.budget.maxCellChars) throw new WorkbookError("Spreadsheet cell exceeds the character limit");
      this.budget.chars += cell.text.length;
      if (this.budget.chars > this.budget.maxChars) throw new WorkbookError("Spreadsheet exceeds the character limit");
    }
    const cells = this.rows[row] ?? [];
    cells[col] = cell;
    this.rows[row] = cells;
  }
}

export function excelSerialToIso(serial: number, date1904 = false): string | undefined {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return undefined;
  const day = Math.floor(serial);
  if (!date1904 && day === 60) return undefined;
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, day < 60 ? 31 : 30);
  const date = new Date(epoch + day * 86_400_000);
  return date.toISOString().slice(0, 10);
}

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function stripFormatSection(code: string): string {
  const parts: string[] = [];
  let start = 0;
  let noMoreQuotes = false;
  let noMoreCloseBracket = false;
  for (let i = 0; i < code.length; ) {
    const ch = code.charCodeAt(i);
    if (ch === 59) {
      parts.push(code.slice(start, i));
      return parts.join("");
    }
    if (ch === 34 && !noMoreQuotes) {
      const close = code.indexOf('"', i + 1);
      if (close === -1) {
        noMoreQuotes = true;
        i++;
      } else {
        if (i > start) parts.push(code.slice(start, i));
        i = close + 1;
        start = i;
      }
      continue;
    }
    if (ch === 91 && !noMoreCloseBracket) {
      const close = code.indexOf("]", i + 1);
      if (close === -1) {
        noMoreCloseBracket = true;
        i++;
      } else {
        if (i > start) parts.push(code.slice(start, i));
        i = close + 1;
        start = i;
      }
      continue;
    }
    if (ch === 92 && i + 1 < code.length) {
      const next = code.charCodeAt(i + 1);
      if (next !== 10 && next !== 13 && next !== 0x2028 && next !== 0x2029) {
        if (i > start) parts.push(code.slice(start, i));
        i += 2;
        start = i;
        continue;
      }
    }
    i++;
  }
  if (start === 0) return code;
  if (start < code.length) parts.push(code.slice(start));
  return parts.join("");
}

export function isDateFormat(formatId: number, code: string | undefined): boolean {
  if (code === undefined) return BUILTIN_DATE_FORMATS.has(formatId);
  if (code.length > MAX_FORMAT_CHARS) throw new WorkbookError("Spreadsheet number format exceeds the character limit");
  const bare = stripFormatSection(code);
  let hasDateToken = false;
  for (let i = 0; i < bare.length; ) {
    const ch = bare.charCodeAt(i);
    if (ch === 35 || ch === 63) return false;
    if (ch === 115 || ch === 83) {
      hasDateToken = true;
      let k = i + 1;
      while (k < bare.length && (bare.charCodeAt(k) === 115 || bare.charCodeAt(k) === 83)) k++;
      if (k + 1 < bare.length && bare.charCodeAt(k) === 46 && bare.charCodeAt(k + 1) === 48) {
        k += 2;
        while (k < bare.length && bare.charCodeAt(k) === 48) k++;
      }
      i = k;
      continue;
    }
    if (ch === 48) return false;
    const lower = ch | 32;
    if (lower === 100 || lower === 109 || lower === 121 || lower === 104) hasDateToken = true;
    i++;
  }
  return hasDateToken && bare.trim().toLowerCase() !== "general";
}

export function createDateStyleLookup(
  xfFormat: readonly number[],
  customFormats: ReadonlyMap<number, string | boolean>,
): (style: number) => boolean {
  if (xfFormat.length > MAX_CELL_STYLES) throw new WorkbookError("Spreadsheet exceeds the cell style limit");
  if (customFormats.size > MAX_NUMBER_FORMATS) throw new WorkbookError("Spreadsheet exceeds the number format limit");
  const formatIsDate = new Map<number, boolean>();
  const styleIsDate = new Uint8Array(xfFormat.length);
  for (let i = 0; i < xfFormat.length; i++) {
    const id = xfFormat[i];
    if (id === undefined || !Number.isInteger(id)) continue;
    const custom = customFormats.get(id);
    if (custom === undefined) {
      if (BUILTIN_DATE_FORMATS.has(id)) styleIsDate[i] = 1;
      continue;
    }
    if (typeof custom === "boolean") {
      if (custom) styleIsDate[i] = 1;
      continue;
    }
    let isDate = formatIsDate.get(id);
    if (isDate === undefined) {
      isDate = isDateFormat(id, custom);
      formatIsDate.set(id, isDate);
    }
    if (isDate) styleIsDate[i] = 1;
  }
  return (style: number) => styleIsDate[style] === 1;
}

export class DateStyleTable {
  private formatCount = 0;
  private readonly customFormats = new Map<number, boolean>();
  private readonly xfFormat: number[] = [];

  addFormat(id: number, code: string | undefined): void {
    if (++this.formatCount > MAX_NUMBER_FORMATS) {
      throw new WorkbookError("Spreadsheet exceeds the number format limit");
    }
    if (code === undefined) return;
    const isDate = isDateFormat(id, code);
    if (Number.isInteger(id)) this.customFormats.set(id, isDate);
  }

  addStyle(formatId: number): void {
    if (this.xfFormat.length >= MAX_CELL_STYLES) {
      throw new WorkbookError("Spreadsheet exceeds the cell style limit");
    }
    this.xfFormat.push(formatId);
  }

  build(): (style: number) => boolean {
    return createDateStyleLookup(this.xfFormat, this.customFormats);
  }
}
