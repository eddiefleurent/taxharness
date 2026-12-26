import { exceedsUtf8Bytes, type ParserBounds, ParserLimitError, type RowBudget, resolveParserBounds, spendRows } from "./row-limit.js";

export interface ReadCsvOptions {
  bounds?: Partial<ParserBounds>;
  rowBudget?: RowBudget;
}

export function streamCsv(input: string, options: ReadCsvOptions, onRow: (row: string[], rowIndex: number) => void): void {
  const bounds = resolveParserBounds(options.bounds);
  if (exceedsUtf8Bytes(input, bounds.maxInputBytes)) {
    throw new ParserLimitError("CSV exceeds the input size limit");
  }

  let row: string[] = [];
  let rowCount = 0;
  let totalCells = 0;
  const len = input.length;
  let i = input.charCodeAt(0) === 0xfeff ? 1 : 0;

  const pushValue = (value: string) => {
    if (value.length > bounds.maxFieldChars) {
      throw new ParserLimitError("CSV field exceeds the character limit");
    }
    if (row.length >= bounds.maxCols) {
      throw new ParserLimitError("CSV exceeds the column limit");
    }
    if (totalCells >= bounds.maxCells) {
      throw new ParserLimitError("CSV exceeds the cell limit");
    }
    totalCells++;
    row.push(value.trim());
  };

  const finishRow = () => {
    if (rowCount >= bounds.maxRows) {
      throw new ParserLimitError("CSV exceeds the row limit");
    }
    if (options.rowBudget) spendRows(options.rowBudget, 1);
    onRow(row, rowCount++);
    row = [];
  };

  let fieldStart = i;
  let field = "";
  let hasField = false;
  let quoted = false;
  let closedQuote = false;

  const appendSlice = (start: number, end: number) => {
    if (end <= start) return;
    if (field.length + (end - start) > bounds.maxFieldChars) {
      throw new ParserLimitError("CSV field exceeds the character limit");
    }
    field += input.slice(start, end);
  };

  while (i < len) {
    const code = input.charCodeAt(i);
    if (quoted) {
      if (code === 34) {
        appendSlice(fieldStart, i);
        if (i + 1 < len && input.charCodeAt(i + 1) === 34) {
          if (field.length >= bounds.maxFieldChars) throw new ParserLimitError("CSV field exceeds the character limit");
          field += '"';
          i += 2;
          fieldStart = i;
        } else {
          quoted = false;
          closedQuote = true;
          i++;
          fieldStart = i;
        }
      } else {
        i++;
      }
      continue;
    }

    if (code === 44 || code === 10 || code === 13) {
      if (!closedQuote) {
        if (field === "") {
          pushValue(input.slice(fieldStart, i));
        } else {
          appendSlice(fieldStart, i);
          pushValue(field);
        }
      } else {
        pushValue(field);
      }
      field = "";
      hasField = false;
      closedQuote = false;
      if (code !== 44) {
        finishRow();
        if (code === 13 && i + 1 < len && input.charCodeAt(i + 1) === 10) i++;
      }
      i++;
      fieldStart = i;
    } else if (closedQuote) {
      if (i - fieldStart >= bounds.maxFieldChars) throw new ParserLimitError("CSV field exceeds the character limit");
      if (code !== 32 && code !== 9) throw new Error("Invalid CSV quoting");
      i++;
    } else if (code === 34) {
      if (i - fieldStart > bounds.maxFieldChars) throw new ParserLimitError("CSV field exceeds the character limit");
      const prefix = field === "" ? input.slice(fieldStart, i) : field + input.slice(fieldStart, i);
      if (prefix.trim() !== "") throw new Error("Invalid CSV quoting");
      field = "";
      hasField = true;
      quoted = true;
      i++;
      fieldStart = i;
    } else {
      hasField = true;
      i++;
    }
  }

  if (quoted) throw new Error("Unclosed CSV quote");
  if (row.length > 0 || hasField || closedQuote || fieldStart < len) {
    if (!closedQuote) {
      if (field === "") pushValue(input.slice(fieldStart, len));
      else {
        appendSlice(fieldStart, len);
        pushValue(field);
      }
    } else {
      pushValue(field);
    }
    finishRow();
  }
}

export function readCsv(input: string, options: ReadCsvOptions = {}): string[][] {
  const rows: string[][] = [];
  streamCsv(input, options, (row) => {
    rows.push(row);
  });
  return rows;
}
