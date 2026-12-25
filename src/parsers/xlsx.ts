import { type RowBudget, spendRows } from "./row-limit.js";
import {
  type Cell,
  createDateStyleLookup,
  createSharedStringCell,
  createWorkbookBudget,
  MAX_COLS,
  MAX_FORMAT_CHARS,
  MAX_ROWS,
  MAX_SHEETS,
  type Sheet,
  type Workbook,
  type WorkbookBudget,
  WorkbookError,
} from "./workbook-core.js";
import { attr, cellRef, createXmlScanner, decodeXmlText, MAX_SHARED_STRINGS, RichTextCollector, resolvePath, scanXml } from "./xlsx-xml.js";
import { openZipReader, type ZipArchiveReader, type ZipBudget, ZipSafetyError } from "./zip.js";

export { decodeXmlText } from "./xlsx-xml.js";

export interface XlsxReadOptions {
  rowBudget?: RowBudget;
  zipBudget?: ZipBudget;
  workbookBudget?: WorkbookBudget;
}

export interface XlsxStreamHandlers {
  onSheetStart: (sheet: { name: string; sheetIndex: number; date1904: boolean }) => void;
  onRow: (rowIndex: number, row: Array<Cell | undefined>) => void;
  onSheetEnd?: () => void;
}

function parseWorkbookPart(workbookXml: string): {
  date1904: boolean;
  sheetEntries: Array<{ name: string; rid?: string }>;
  seenSheetRids: Set<string>;
} {
  let date1904 = false;
  const sheetEntries: Array<{ name: string; rid?: string }> = [];
  const seenSheetRids = new Set<string>();
  scanXml(workbookXml, {
    onOpen(local, attrs) {
      if (local === "workbookPr") {
        const raw = attr(attrs, "date1904");
        if (raw !== undefined && /^(?:1|true)$/i.test(raw.trim())) date1904 = true;
      } else if (local === "sheet") {
        if (sheetEntries.length >= MAX_SHEETS) throw new WorkbookError("Workbook exceeds the sheet limit");
        const rid = attr(attrs, "r:id") ?? attr(attrs, "id");
        if (rid) {
          if (seenSheetRids.has(rid)) throw new WorkbookError("Workbook contains duplicate sheet relationship IDs");
          seenSheetRids.add(rid);
        }
        sheetEntries.push({ name: attr(attrs, "name") ?? "", rid });
      }
    },
  });
  return { date1904, sheetEntries, seenSheetRids };
}

function parseRelsPart(relsXml: string, seenSheetRids: ReadonlySet<string>, reader: ZipArchiveReader): Map<string, string> {
  const rels = new Map<string, string>();
  scanXml(relsXml, {
    onOpen(local, attrs) {
      if (local !== "Relationship") return;
      const id = attr(attrs, "Id");
      const target = attr(attrs, "Target");
      if (!id || !seenSheetRids.has(id)) return;
      if (rels.has(id)) throw new WorkbookError("Workbook contains duplicate relationship IDs");
      if (!target || attr(attrs, "TargetMode") === "External") throw new WorkbookError("Invalid worksheet relationship");
      const path = resolvePath("xl/workbook.xml", target);
      const fallback = /^xl\/xl\//i.test(path) && !reader.has(path);
      rels.set(id, fallback ? path.slice(3) : path);
    },
  });
  return rels;
}

function parseSharedStringsPart(sharedXml: string, maxCellChars: number): Array<Extract<Cell, { kind: "string" }>> {
  const shared: Array<Extract<Cell, { kind: "string" }>> = [];
  const rich = new RichTextCollector(maxCellChars);
  scanXml(sharedXml, {
    onOpen(local, _attrs, selfClosing) {
      if (local === "si") {
        if (rich.active) throw new WorkbookError("Malformed .xlsx XML: nested <si> element");
        if (shared.length >= MAX_SHARED_STRINGS) throw new WorkbookError("Workbook exceeds the shared strings limit");
        if (selfClosing) shared.push(createSharedStringCell(""));
        else rich.start();
      } else {
        rich.onOpen(local, selfClosing);
      }
    },
    onText: (chunk, isCdata) => rich.onText(chunk, isCdata),
    onClose(local) {
      if (local === "si" && rich.active) {
        shared.push(createSharedStringCell(rich.text));
        rich.reset();
      } else {
        rich.onClose(local);
      }
    },
  });
  return shared;
}

function parseStylesPart(stylesXml: string): (style: number) => boolean {
  const numFmts = new Map<number, string>();
  const xfFormat: number[] = [];
  let inCellXfs = false;
  let seenCellXfs = false;
  scanXml(stylesXml, {
    onOpen(local, attrs, selfClosing) {
      if (local === "numFmt") {
        const id = Number(attr(attrs, "numFmtId"));
        const code = attr(attrs, "formatCode");
        if (code !== undefined && code.length > MAX_FORMAT_CHARS)
          throw new WorkbookError("Spreadsheet number format exceeds the character limit");
        if (Number.isInteger(id) && code !== undefined) numFmts.set(id, code);
      } else if (local === "cellXfs" && !seenCellXfs) {
        seenCellXfs = true;
        if (!selfClosing) inCellXfs = true;
      } else if (local === "xf" && inCellXfs) {
        xfFormat.push(Number(attr(attrs, "numFmtId") ?? 0));
      }
    },
    onClose(local) {
      if (local === "cellXfs") inCellXfs = false;
    },
  });
  return createDateStyleLookup(xfFormat, numFmts);
}

async function scanWorksheetXmlStream(
  stream: AsyncIterable<Uint8Array>,
  shared: readonly Extract<Cell, { kind: "string" }>[],
  isDate: (style: number) => boolean,
  workbookBudget: WorkbookBudget,
  rowBudget: RowBudget | undefined,
  onRow: (rowIndex: number, row: Array<Cell | undefined>) => void,
): Promise<void> {
  const inlineRich = new RichTextCollector(workbookBudget.maxCellChars);
  let chargedRows = 0;
  let lastEmittedRow = -1;
  let currentRow: Array<Cell | undefined> = [];
  let outOfOrder: Map<number, Array<Cell | undefined>> | undefined;
  let inRow = false;
  let rowIndex = -1;
  let colIndex = -1;
  let inCell = false;
  let cellPos: [number, number] | undefined;
  let cellType = "n";
  let cellStyle = 0;
  let inV = false;
  let hasV = false;
  let hasInline = false;
  let vChunks = 0;
  let vText = "";

  const touchRow = (row: number) => {
    if (!Number.isInteger(row) || row < 0 || row >= MAX_ROWS) {
      throw new WorkbookError("Spreadsheet cell is outside the supported range");
    }
    if (rowBudget && row + 1 > chargedRows) {
      spendRows(rowBudget, row + 1 - chargedRows);
      chargedRows = row + 1;
    }
  };

  const storeOutOfOrder = (row: number, col: number, cell: Cell) => {
    if (!outOfOrder) {
      outOfOrder = new Map();
      if (currentRow.length > 0 && rowIndex >= 0) {
        outOfOrder.set(rowIndex, currentRow);
        currentRow = [];
      }
    }
    let cells = outOfOrder.get(row);
    if (!cells) {
      cells = [];
      outOfOrder.set(row, cells);
    }
    cells[col] = cell;
  };

  const recordCell = (row: number, col: number, cell: Cell) => {
    if (!Number.isInteger(row) || !Number.isInteger(col) || row < 0 || col < 0 || row >= MAX_ROWS || col >= MAX_COLS) {
      throw new WorkbookError("Spreadsheet cell is outside the supported range");
    }
    touchRow(row);
    if (++workbookBudget.cells > workbookBudget.maxCells) throw new WorkbookError("Spreadsheet exceeds the cell limit");
    if (cell.kind === "string") {
      if (cell.text.length > workbookBudget.maxCellChars) throw new WorkbookError("Spreadsheet cell exceeds the character limit");
      workbookBudget.chars += cell.text.length;
      if (workbookBudget.chars > workbookBudget.maxChars) throw new WorkbookError("Spreadsheet exceeds the character limit");
    }
    if (!outOfOrder && row === rowIndex && row > lastEmittedRow) {
      currentRow[col] = cell;
    } else {
      storeOutOfOrder(row, col, cell);
    }
  };

  const finalizeCell = () => {
    if (!cellPos) return;
    const v = hasV ? vText : undefined;
    let cell: Cell | undefined;
    if (cellType === "s") {
      const sharedCell = v === undefined ? undefined : shared[Number(v)];
      if (v !== undefined && sharedCell === undefined) throw new WorkbookError("Invalid shared string index");
      if (sharedCell !== undefined) cell = sharedCell;
    } else if (cellType === "inlineStr") {
      cell = { kind: "string", text: inlineRich.text };
    } else if (cellType === "str") {
      if (v !== undefined) cell = { kind: "string", text: v };
    } else if (cellType === "b") {
      if (v !== undefined) cell = { kind: "bool", value: v.trim() === "1" };
    } else if (cellType === "e") {
      cell = { kind: "error" };
    } else if (cellType === "d") {
      if (v !== undefined) cell = { kind: "string", text: v.slice(0, 10) };
    } else if (v !== undefined && v.trim() !== "") {
      const raw = v.trim();
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new WorkbookError("Invalid .xlsx number");
      cell = { kind: "number", value, raw, date: isDate(cellStyle) };
    }
    if (cell) recordCell(cellPos[0], cellPos[1], cell);
  };

  const scanner = createXmlScanner({
    onOpen(local, attrs, selfClosing) {
      if (local === "row") {
        if (inRow) throw new WorkbookError("Malformed .xlsx XML: nested <row> element");
        const r = attr(attrs, "r");
        rowIndex = r ? Number(r) - 1 : rowIndex + 1;
        touchRow(rowIndex);
        colIndex = -1;
        currentRow = [];
        if (!selfClosing) inRow = true;
      } else if (local === "c" && inRow) {
        if (inCell) throw new WorkbookError("Malformed .xlsx XML: nested <c> element");
        const ref = attr(attrs, "r");
        const pos: [number, number] | undefined = ref ? cellRef(ref) : [rowIndex, colIndex + 1];
        if (!pos) throw new WorkbookError("Invalid .xlsx cell reference");
        colIndex = pos[1];
        cellPos = pos;
        cellType = attr(attrs, "t") ?? "n";
        cellStyle = Number(attr(attrs, "s") ?? 0);
        inV = false;
        hasV = false;
        hasInline = false;
        vChunks = 0;
        vText = "";
        inlineRich.reset();
        if (selfClosing) {
          finalizeCell();
          cellPos = undefined;
        } else inCell = true;
      } else if (inCell) {
        if (inV) throw new WorkbookError("Malformed .xlsx XML: element nested inside <v>");
        if (local === "v" && !selfClosing && !inlineRich.active) {
          if (hasV) throw new WorkbookError("Malformed .xlsx XML: duplicate <v> element in cell");
          inV = true;
          hasV = true;
          vChunks = 0;
          vText = "";
        } else if (local === "is" && !selfClosing) {
          if (hasInline) throw new WorkbookError("Malformed .xlsx XML: duplicate <is> element in cell");
          hasInline = true;
          inlineRich.start();
        } else inlineRich.onOpen(local, selfClosing);
      }
    },
    onText(chunk, isCdata, continued) {
      if (inV) {
        if (!continued && vChunks++ > 0) throw new WorkbookError("Malformed .xlsx XML: split <v> text content");
        const decoded = isCdata ? chunk : decodeXmlText(chunk);
        if (vText.length + decoded.length > workbookBudget.maxCellChars) {
          throw new WorkbookError("Spreadsheet cell exceeds the character limit");
        }
        vText += decoded;
      } else inlineRich.onText(chunk, isCdata);
    },
    onClose(local) {
      if (local === "v") inV = false;
      else if (local === "is") inlineRich.stop();
      else if (local === "c" && inCell) {
        finalizeCell();
        inCell = false;
        cellPos = undefined;
        inV = false;
        hasInline = false;
        inlineRich.reset();
      } else if (local === "row") {
        inRow = false;
        if (!outOfOrder && rowIndex > lastEmittedRow) {
          if (currentRow.length > 0) onRow(rowIndex, currentRow);
          lastEmittedRow = rowIndex;
        }
        currentRow = [];
      } else inlineRich.onClose(local);
    },
  });

  const decoder = new TextDecoder("utf-8");
  try {
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      if (text.length > 0) scanner.write(text);
    }
    const tail = decoder.decode();
    if (tail.length > 0) scanner.write(tail);
  } catch (error) {
    if (error instanceof ZipSafetyError) throw new WorkbookError(`Invalid .xlsx container: ${error.message}`);
    throw error;
  }
  scanner.finish();

  if (outOfOrder) {
    const sorted = [...outOfOrder.keys()].sort((a, b) => a - b);
    for (const r of sorted) {
      const cells = outOfOrder.get(r);
      if (cells && cells.length > 0) onRow(r, cells);
    }
  }
}

export async function streamXlsx(
  bytes: Uint8Array,
  options: XlsxReadOptions,
  handlers: XlsxStreamHandlers,
): Promise<{ date1904: boolean }> {
  const workbookBudget = options.workbookBudget ?? createWorkbookBudget();
  let reader: ZipArchiveReader;
  try {
    reader = openZipReader(bytes, {}, (name) => /\.(?:xml|rels)$/i.test(name), false, options.zipBudget);
  } catch (error) {
    if (error instanceof ZipSafetyError) throw new WorkbookError(`Invalid .xlsx container: ${error.message}`);
    throw error;
  }
  const decoder = new TextDecoder("utf-8");
  const readText = async (name: string): Promise<string | undefined> => {
    try {
      const content = await reader.read(name);
      return content ? decoder.decode(content) : undefined;
    } catch (error) {
      if (error instanceof ZipSafetyError) throw new WorkbookError(`Invalid .xlsx container: ${error.message}`);
      throw error;
    }
  };

  const workbookXml = await readText("xl/workbook.xml");
  if (!workbookXml) throw new WorkbookError("The .xlsx file has no workbook part");
  const { date1904, sheetEntries, seenSheetRids } = parseWorkbookPart(workbookXml);

  const relsXml = await readText("xl/_rels/workbook.xml.rels");
  const rels = relsXml ? parseRelsPart(relsXml, seenSheetRids, reader) : new Map<string, string>();

  const sharedXml = await readText("xl/sharedStrings.xml");
  const shared = sharedXml ? parseSharedStringsPart(sharedXml, workbookBudget.maxCellChars) : [];

  const stylesXml = await readText("xl/styles.xml");
  const isDate = stylesXml ? parseStylesPart(stylesXml) : () => false;

  const seenTargets = new Set<string>();
  for (let sheetIndex = 0; sheetIndex < sheetEntries.length; sheetIndex++) {
    const entry = sheetEntries[sheetIndex];
    if (!entry) continue;
    const path = entry.rid ? rels.get(entry.rid) : undefined;
    if (!path) throw new WorkbookError("Missing worksheet relationship");
    const normalizedTarget = path.toLowerCase();
    if (seenTargets.has(normalizedTarget)) throw new WorkbookError("Workbook contains duplicate worksheet targets");
    seenTargets.add(normalizedTarget);
    const stream = reader.stream(path);
    if (!stream) throw new WorkbookError("Missing worksheet part");
    handlers.onSheetStart({ name: entry.name, sheetIndex, date1904 });
    await scanWorksheetXmlStream(stream, shared, isDate, workbookBudget, options.rowBudget, handlers.onRow);
    handlers.onSheetEnd?.();
  }
  return { date1904 };
}

export async function readXlsx(bytes: Uint8Array, options: XlsxReadOptions = {}): Promise<Workbook> {
  const sheets: Sheet[] = [];
  let currentRows: Array<Array<Cell | undefined>> = [];
  const { date1904 } = await streamXlsx(bytes, options, {
    onSheetStart({ name }) {
      currentRows = [];
      sheets.push({ name, rows: currentRows });
    },
    onRow(rowIndex, row) {
      currentRows[rowIndex] = row;
    },
  });
  return { format: "xlsx", date1904, sheets };
}
