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

export function isDateFormat(formatId: number, code: string | undefined): boolean {
  if (code === undefined) return BUILTIN_DATE_FORMATS.has(formatId);
  if (code.length > MAX_FORMAT_CHARS) throw new WorkbookError("Spreadsheet number format exceeds the character limit");
  const bare = code.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "").split(";")[0] ?? "";
  return /[dmyhs]/i.test(bare) && !/^general$/i.test(bare.trim()) && !/[0#?]/.test(bare.replace(/s+\.0+/gi, ""));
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
