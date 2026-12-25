import { readCfbStream } from "./cfb.js";
import type { RowBudget } from "./row-limit.js";
import {
  type Cell,
  createSharedStringCell,
  createWorkbookBudget,
  DateStyleTable,
  Grid,
  MAX_CELLS,
  MAX_FORMAT_CHARS,
  MAX_ROWS,
  MAX_SHEETS,
  type Sheet,
  type Workbook,
  type WorkbookBudget,
  WorkbookError,
} from "./workbook-core.js";

const CP1252_HIGH = [
  0x20ac, 0x81, 0x201a, 0x192, 0x201e, 0x2026, 0x2020, 0x2021, 0x2c6, 0x2030, 0x160, 0x2039, 0x152, 0x8d, 0x17d, 0x8f, 0x90, 0x2018, 0x2019,
  0x201c, 0x201d, 0x2022, 0x2013, 0x2014, 0x2dc, 0x2122, 0x161, 0x203a, 0x153, 0x9d, 0x17e, 0x178,
];
function byteAt(data: Uint8Array, index: number): number {
  const byte = data[index];
  if (byte === undefined) throw new WorkbookError("Truncated BIFF8 record");
  return byte;
}

function u16At(data: Uint8Array, index: number): number {
  return byteAt(data, index) | (byteAt(data, index + 1) << 8);
}

const byteChar = (b: number): string => {
  if (b < 0x80 || b > 0x9f) return String.fromCharCode(b);
  const mapped = CP1252_HIGH[b - 0x80];
  if (mapped === undefined) throw new WorkbookError("Truncated BIFF8 string data");
  return String.fromCharCode(mapped);
};

class SegmentReader {
  private seg = 0;
  private off = 0;
  constructor(private readonly segments: Uint8Array[]) {}
  private ensure(): Uint8Array {
    while (this.seg < this.segments.length) {
      const current = this.segments[this.seg];
      if (current === undefined) throw new WorkbookError("Truncated BIFF8 string data");
      if (this.off < current.length) break;
      this.seg++;
      this.off = 0;
    }
    const s = this.segments[this.seg];
    if (!s) throw new WorkbookError("Truncated BIFF8 string data");
    return s;
  }
  u8(): number {
    const s = this.ensure();
    const byte = byteAt(s, this.off);
    this.off++;
    return byte;
  }
  u16(): number {
    return this.u8() | (this.u8() << 8);
  }
  u32(): number {
    return (this.u16() | (this.u16() << 16)) >>> 0;
  }
  skip(n: number): void {
    for (let i = 0; i < n; i++) this.u8();
  }
  chars(count: number, wide: boolean, maxChars?: number): string {
    if (maxChars !== undefined && count > maxChars) throw new WorkbookError("Spreadsheet cell exceeds the character limit");
    let out = "";
    let remaining = count;
    while (remaining > 0) {
      let s = this.segments[this.seg];
      if (!s || this.off >= s.length) {
        this.seg++;
        this.off = 0;
        s = this.segments[this.seg];
        if (!s || s.length === 0) throw new WorkbookError("Truncated BIFF8 string data");
        const flag = byteAt(s, this.off);
        this.off++;
        wide = (flag & 1) === 1;
        if (this.off >= s.length) continue;
      }
      if (wide) {
        if (this.off + 2 > s.length) throw new WorkbookError("Truncated BIFF8 string data");
        out += String.fromCharCode(u16At(s, this.off));
        this.off += 2;
      } else {
        const byte = byteAt(s, this.off);
        this.off++;
        out += byteChar(byte);
      }
      remaining--;
    }
    return out;
  }
  richString(maxChars?: number): string {
    const count = this.u16();
    const flags = this.u8();
    const runs = flags & 0x08 ? this.u16() : 0;
    const ext = flags & 0x04 ? this.u32() : 0;
    const text = this.chars(count, (flags & 1) === 1, maxChars);
    this.skip(runs * 4 + ext);
    return text;
  }
}

function shortString(data: Uint8Array, offset: number, lengthBytes: 1 | 2, maxChars?: number): string {
  if (offset + lengthBytes + 1 > data.length) throw new WorkbookError("Truncated BIFF8 string data");
  const count = lengthBytes === 1 ? byteAt(data, offset) : u16At(data, offset);
  const flags = byteAt(data, offset + lengthBytes);
  return new SegmentReader([data.subarray(offset + lengthBytes + 1)]).chars(count, (flags & 1) === 1, maxChars);
}

function decodeRk(rk: number): number {
  const div100 = rk & 1;
  let value: number;
  if (rk & 2) {
    value = rk >> 2;
  } else {
    const buf = new DataView(new ArrayBuffer(8));
    buf.setUint32(4, rk & 0xfffffffc, true);
    value = buf.getFloat64(0, true);
  }
  return div100 ? value / 100 : value;
}

const MAX_BIFF_RECORDS = MAX_CELLS + MAX_ROWS * 2 + MAX_SHEETS * 16;
const MAX_BIFF_CONTINUE_SEGMENTS = 100_000;

interface BiffTable {
  count: number;
  typeAt(index: number): number;
  dataAt(index: number): Uint8Array;
  indexAtOffset(offset: number): number;
}

function biffRecords(stream: Uint8Array): BiffTable {
  let count = 0;
  for (let o = 0; o + 4 <= stream.length; ) {
    const length = u16At(stream, o + 2);
    if (o + 4 + length > stream.length) throw new WorkbookError("Truncated BIFF8 record");
    if (++count > MAX_BIFF_RECORDS) throw new WorkbookError("Workbook exceeds the record limit");
    o += 4 + length;
  }
  const types = new Uint16Array(count);
  const starts = new Uint32Array(count);
  const lengths = new Uint16Array(count);
  let index = 0;
  for (let o = 0; o + 4 <= stream.length; ) {
    const type = u16At(stream, o);
    const length = u16At(stream, o + 2);
    types[index] = type;
    starts[index] = o + 4;
    lengths[index] = length;
    index++;
    o += 4 + length;
  }
  return {
    count,
    typeAt: (i) => {
      const type = types[i];
      if (type === undefined) throw new WorkbookError("Truncated BIFF8 record");
      return type;
    },
    dataAt: (i) => {
      const start = starts[i];
      const length = lengths[i];
      if (start === undefined || length === undefined) throw new WorkbookError("Truncated BIFF8 record");
      return stream.subarray(start, start + length);
    },
    indexAtOffset: (offset) => {
      let lo = 0;
      let hi = count - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const start = starts[mid];
        if (start === undefined) throw new WorkbookError("Truncated BIFF8 record");
        const recOffset = start - 4;
        if (recOffset === offset) return mid;
        if (recOffset < offset) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    },
  };
}

const CELL_RECORD_MIN_LENGTH = new Map<number, number>([
  [0x00fd, 10],
  [0x0204, 9],
  [0x0203, 14],
  [0x027e, 10],
  [0x00bd, 12],
  [0x0205, 8],
  [0x0006, 22],
]);

export function readXls(bytes: Uint8Array, options: { rowBudget?: RowBudget; workbookBudget?: WorkbookBudget } = {}): Workbook {
  const workbookBudget = options.workbookBudget ?? createWorkbookBudget();
  const stream = readCfbStream(bytes, ["Workbook", "Book"]);
  const records = biffRecords(stream);
  if (records.count === 0 || records.typeAt(0) !== 0x0809) throw new WorkbookError("Missing BIFF8 BOF record");
  const first = records.dataAt(0);
  if (first.length < 2) throw new WorkbookError("Truncated BIFF8 BOF record");
  const version = u16At(first, 0);
  if (version !== 0x0600) throw new WorkbookError("Only BIFF8 (Excel 97-2003) .xls files are supported");

  const sst: Array<Extract<Cell, { kind: "string" }>> = [];
  const styles = new DateStyleTable();
  const boundSheets: Array<{ name: string; pos: number; kind: number }> = [];
  let date1904 = false;

  const readContinuationSegments = (startIndex: number, firstData: Uint8Array): { segments: Uint8Array[]; lastIndex: number } => {
    const segments = [firstData];
    let index = startIndex;
    while (index + 1 < records.count && records.typeAt(index + 1) === 0x003c) {
      if (segments.length >= MAX_BIFF_CONTINUE_SEGMENTS) throw new WorkbookError("BIFF8 continuation segments exceed the limit");
      segments.push(records.dataAt(++index));
    }
    return { segments, lastIndex: index };
  };

  let i = 1;
  for (; i < records.count && records.typeAt(i) !== 0x000a; i++) {
    const type = records.typeAt(i);
    const data = records.dataAt(i);
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (type === 0x0085) {
      if (data.length < 8) throw new WorkbookError("Truncated BIFF8 BoundSheet record");
      if (boundSheets.length >= MAX_SHEETS) throw new WorkbookError("Workbook exceeds the sheet limit");
      boundSheets.push({ pos: dv.getUint32(0, true), kind: byteAt(data, 5), name: shortString(data, 6, 1) });
    } else if (type === 0x0022) {
      if (data.length < 2) throw new WorkbookError("Truncated BIFF8 Date1904 record");
      date1904 = dv.getUint16(0, true) === 1;
    } else if (type === 0x041e) {
      if (data.length < 5) throw new WorkbookError("Truncated BIFF8 Format record");
      if (u16At(data, 2) > MAX_FORMAT_CHARS) throw new WorkbookError("Spreadsheet number format exceeds the character limit");
      styles.addFormat(dv.getUint16(0, true), shortString(data, 2, 2, MAX_FORMAT_CHARS));
    } else if (type === 0x00e0) {
      if (data.length < 20) throw new WorkbookError("Truncated BIFF8 XF record");
      styles.addStyle(dv.getUint16(2, true));
    } else if (type === 0x00fc) {
      if (data.length < 8) throw new WorkbookError("Truncated BIFF8 SST record");
      const { segments, lastIndex } = readContinuationSegments(i, data);
      i = lastIndex;
      const reader = new SegmentReader(segments);
      reader.skip(4);
      const unique = reader.u32();
      if (sst.length + unique > MAX_CELLS) throw new WorkbookError("Shared string table exceeds the cell limit");
      for (let s = 0; s < unique; s++) sst.push(createSharedStringCell(reader.richString(workbookBudget.maxCellChars)));
    }
  }
  const globalsEnd = i < records.count ? i : records.count - 1;

  const isDate = styles.build();
  const numberCell = (value: number, xf: number): Cell => ({ kind: "number", value, date: isDate(xf) });

  const chartEnds = new Map<number, number>();
  const sheetRanges: Array<{ name: string; start: number; end: number }> = [];
  const claimedRanges: Array<{ start: number; end: number }> = [{ start: 0, end: globalsEnd }];
  const seenSheetOffsets = new Set<number>();
  for (const bound of boundSheets) {
    if (bound.kind !== 0) continue;
    if (seenSheetOffsets.has(bound.pos)) {
      throw new WorkbookError("Duplicate BIFF8 sheet offset");
    }
    seenSheetOffsets.add(bound.pos);
    const start = records.indexAtOffset(bound.pos);
    if (start < 0 || records.typeAt(start) !== 0x0809) {
      throw new WorkbookError("Invalid BIFF8 sheet offset");
    }
    if (start <= globalsEnd || u16At(records.dataAt(start), 2) !== 0x0010) {
      throw new WorkbookError("Invalid BIFF8 worksheet BOF");
    }
    let end = records.count - 1;
    for (let r = start + 1; r < records.count; r++) {
      const type = records.typeAt(r);
      if (type === 0x000a) {
        end = r;
        break;
      }
      if (type === 0x0809) {
        if (u16At(records.dataAt(r), 2) !== 0x0020) {
          throw new WorkbookError("Overlapping BIFF8 worksheet substream");
        }
        const chartStart = r;
        while (++r < records.count && records.typeAt(r) !== 0x000a) {
          if (records.typeAt(r) === 0x0809) throw new WorkbookError("Overlapping BIFF8 chart substream");
        }
        if (r >= records.count) throw new WorkbookError("Unterminated BIFF8 chart substream");
        chartEnds.set(chartStart, r);
      }
    }
    if (claimedRanges.some((range) => start <= range.end && range.start <= end)) {
      throw new WorkbookError("Overlapping BIFF8 worksheet substream");
    }
    claimedRanges.push({ start, end });
    sheetRanges.push({ name: bound.name, start, end });
  }

  const sheets: Sheet[] = [];
  for (const { name, start, end } of sheetRanges) {
    const grid = new Grid(options.rowBudget, workbookBudget);
    let pendingFormula: { row: number; col: number } | undefined;
    for (let r = start + 1; r <= end && records.typeAt(r) !== 0x000a; r++) {
      const type = records.typeAt(r);
      const data = records.dataAt(r);
      if (type === 0x0809) {
        r = chartEnds.get(r) ?? r;
        continue;
      }
      if (type === 0x0207) {
        if (pendingFormula) {
          const { segments, lastIndex } = readContinuationSegments(r, data);
          r = lastIndex;
          grid.set(pendingFormula.row, pendingFormula.col, {
            kind: "string",
            text: new SegmentReader(segments).richString(workbookBudget.maxCellChars),
          });
          pendingFormula = undefined;
        }
        continue;
      }
      const minLength = CELL_RECORD_MIN_LENGTH.get(type);
      if (minLength === undefined) continue;
      if (data.length < minLength) throw new WorkbookError("Truncated BIFF8 cell record");
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      const row = dv.getUint16(0, true);
      const col = dv.getUint16(2, true);
      switch (type) {
        case 0x00fd: {
          const cell = sst[dv.getUint32(6, true)];
          if (cell === undefined) throw new WorkbookError("Invalid shared string index");
          grid.set(row, col, cell);
          break;
        }
        case 0x0204:
          grid.set(row, col, { kind: "string", text: shortString(data, 6, 2, workbookBudget.maxCellChars) });
          break;
        case 0x0203:
          grid.set(row, col, numberCell(dv.getFloat64(6, true), dv.getUint16(4, true)));
          break;
        case 0x027e:
          grid.set(row, col, numberCell(decodeRk(dv.getUint32(6, true)), dv.getUint16(4, true)));
          break;
        case 0x00bd: {
          const last = dv.getUint16(data.length - 2, true);
          for (let c = col, o = 4; c <= last && o + 6 <= data.length - 2; c++, o += 6) {
            grid.set(row, c, numberCell(decodeRk(dv.getUint32(o + 2, true)), dv.getUint16(o, true)));
          }
          break;
        }
        case 0x0205:
          grid.set(row, col, data[7] ? { kind: "error" } : { kind: "bool", value: data[6] === 1 });
          break;
        case 0x0006: {
          if (data[12] === 0xff && data[13] === 0xff) {
            const kind = data[6];
            if (kind === 0) pendingFormula = { row, col };
            else if (kind === 1) grid.set(row, col, { kind: "bool", value: data[8] === 1 });
            else if (kind === 2) grid.set(row, col, { kind: "error" });
          } else {
            grid.set(row, col, numberCell(dv.getFloat64(6, true), dv.getUint16(4, true)));
          }
          break;
        }
      }
    }
    sheets.push({ name, rows: grid.rows });
  }
  return { format: "xls", date1904, sheets };
}
