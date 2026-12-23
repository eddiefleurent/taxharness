export class IngestRowLimitError extends Error {
  constructor(readonly maxRows: number) {
    super("too_many_rows");
  }
}

export class ParserLimitError extends Error {
  override name = "ParserLimitError";
}

export interface RowBudget {
  readonly max: number;
  used: number;
}

export interface ParserBounds {
  readonly maxRows: number;
  readonly maxCols: number;
  readonly maxCells: number;
  readonly maxFieldChars: number;
  readonly maxInputBytes: number;
  readonly maxTxfRecords: number;
  readonly maxTxfFieldsPerRecord: number;
}

export const DEFAULT_PARSER_BOUNDS: ParserBounds = {
  maxRows: 100_000,
  maxCols: 512,
  maxCells: 2_000_000,
  maxFieldChars: 65_536,
  maxInputBytes: 64 * 1024 * 1024,
  maxTxfRecords: 100_000,
  maxTxfFieldsPerRecord: 64,
};

export function resolveParserBounds(bounds?: Partial<ParserBounds>): ParserBounds {
  if (!bounds) return DEFAULT_PARSER_BOUNDS;
  return {
    maxRows: bounds.maxRows ?? DEFAULT_PARSER_BOUNDS.maxRows,
    maxCols: bounds.maxCols ?? DEFAULT_PARSER_BOUNDS.maxCols,
    maxCells: bounds.maxCells ?? DEFAULT_PARSER_BOUNDS.maxCells,
    maxFieldChars: bounds.maxFieldChars ?? DEFAULT_PARSER_BOUNDS.maxFieldChars,
    maxInputBytes: bounds.maxInputBytes ?? DEFAULT_PARSER_BOUNDS.maxInputBytes,
    maxTxfRecords: bounds.maxTxfRecords ?? DEFAULT_PARSER_BOUNDS.maxTxfRecords,
    maxTxfFieldsPerRecord: bounds.maxTxfFieldsPerRecord ?? DEFAULT_PARSER_BOUNDS.maxTxfFieldsPerRecord,
  };
}

export function createRowBudget(max = DEFAULT_PARSER_BOUNDS.maxRows): RowBudget {
  return { max, used: 0 };
}

export function exceedsUtf8Bytes(text: string, maxBytes: number): boolean {
  if (text.length > maxBytes) return true;
  if (text.length * 3 <= maxBytes) return false;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > maxBytes) return true;
  }
  return false;
}

export function enforceRowsBounds(rows: readonly (readonly string[])[], bounds: ParserBounds, rowBudget?: RowBudget): void {
  let totalCells = 0;
  for (let r = 0; r < rows.length; r++) {
    if (r >= bounds.maxRows) throw new ParserLimitError("Input exceeds the row limit");
    if (rowBudget) spendRows(rowBudget, 1);
    const row = rows[r] ?? [];
    if (row.length > bounds.maxCols) throw new ParserLimitError("Input exceeds the column limit");
    for (let c = 0; c < row.length; c++) {
      if (totalCells >= bounds.maxCells) throw new ParserLimitError("Input exceeds the cell limit");
      totalCells++;
      if ((row[c] ?? "").length > bounds.maxFieldChars) throw new ParserLimitError("Input field exceeds the character limit");
    }
  }
}

export function spendRows(budget: RowBudget, rows: number): void {
  budget.used += rows;
  if (budget.used > budget.max) throw new IngestRowLimitError(budget.max);
}

export function countLines(text: string): number {
  if (text.length === 0) return 0;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x0a || (code === 0x0d && text.charCodeAt(i + 1) !== 0x0a)) lines++;
  }
  const last = text.charCodeAt(text.length - 1);
  return last === 0x0a || last === 0x0d ? lines - 1 : lines;
}
