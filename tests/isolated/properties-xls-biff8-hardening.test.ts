import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { readCfbStream } from "../../src/parsers/cfb.js";
import { cellText } from "../../src/parsers/excel.js";
import { readWorkbook } from "../../src/parsers/workbook.js";
import { createWorkbookBudget, MAX_CELLS, MAX_FORMAT_CHARS, MAX_SHEETS, WorkbookError } from "../../src/parsers/workbook-core.js";
import { readXls } from "../../src/parsers/xls-biff8.js";
import { makeXls, WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";

const END = 0xfffffffe;
const FREE = 0xffffffff;
const FATSECT = 0xfffffffd;
const CFB_SIG = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

function u16le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function u32le(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function f64le(value: number): number[] {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, value, true);
  return Array.from(new Uint8Array(buf));
}

function biffRecord(type: number, data: number[]): number[] {
  return [...u16le(type), ...u16le(data.length), ...data];
}

function bofData(substream: number): number[] {
  return [...u16le(0x0600), ...u16le(substream), ...u16le(0x0dbb), ...u16le(0x07cc), ...u32le(0), ...u32le(0x0006)];
}

function boundSheetRecord(pos: number, name: string, kind = 0): number[] {
  const chars = Array.from(name, (ch) => ch.charCodeAt(0));
  return biffRecord(0x0085, [...u32le(pos), 0, kind, chars.length, 0, ...chars]);
}

function wrapInCfb(workbook: Uint8Array): Uint8Array {
  const sectorSize = 512;
  const mini = workbook.length < 4096;
  const container = mini ? new Uint8Array(Math.max(64, Math.ceil(workbook.length / 64) * 64)) : workbook;
  if (mini) container.set(workbook);
  const dataStart = mini ? 3 : 2;
  const dataSectors = Math.max(1, Math.ceil(container.length / sectorSize));
  const totalSectors = dataStart + dataSectors;
  const fatSectorsNeeded = Math.ceil(totalSectors / 128);
  const allSectors = totalSectors + (fatSectorsNeeded - 1);
  const out = new Uint8Array(sectorSize * (1 + allSectors));
  const view = new DataView(out.buffer);
  CFB_SIG.forEach((b, idx) => {
    out[idx] = b;
  });
  view.setUint16(0x18, 0x3e, true);
  view.setUint16(0x1a, 3, true);
  view.setUint16(0x1c, 0xfffe, true);
  view.setUint16(0x1e, 9, true);
  view.setUint16(0x20, 6, true);
  view.setUint32(0x2c, fatSectorsNeeded, true);
  view.setUint32(0x30, 1, true);
  view.setUint32(0x38, 4096, true);
  view.setUint32(0x3c, mini ? 2 : END, true);
  view.setUint32(0x40, mini ? 1 : 0, true);
  view.setUint32(0x44, END, true);

  const sectorAt = (id: number) => sectorSize * (id + 1);
  const fatIds = [0];
  for (let f = 1; f < fatSectorsNeeded; f++) fatIds.push(totalSectors + f - 1);
  for (let i = 0; i < 109; i++) view.setUint32(0x4c + i * 4, fatIds[i] ?? FREE, true);

  const fat = Array<number>(fatSectorsNeeded * 128).fill(FREE);
  for (const id of fatIds) fat[id] = FATSECT;
  fat[1] = END;
  if (mini) fat[2] = END;
  for (let i = 0; i < dataSectors; i++) {
    fat[dataStart + i] = i === dataSectors - 1 ? END : dataStart + i + 1;
  }
  fatIds.forEach((id, fIdx) => {
    for (let j = 0; j < 128; j++) {
      view.setUint32(sectorAt(id) + j * 4, fat[fIdx * 128 + j] ?? FREE, true);
    }
  });
  if (mini) {
    const miniCount = container.length / 64;
    for (let i = 0; i < 128; i++) {
      view.setUint32(sectorAt(2) + i * 4, i < miniCount ? (i === miniCount - 1 ? END : i + 1) : FREE, true);
    }
  }
  const writeDir = (index: number, name: string, type: number, start: number, size: number, child = FREE) => {
    const o = sectorAt(1) + index * 128;
    for (let i = 0; i < name.length; i++) view.setUint16(o + i * 2, name.charCodeAt(i), true);
    view.setUint16(o + 0x40, (name.length + 1) * 2, true);
    out[o + 0x42] = type;
    out[o + 0x43] = 1;
    view.setUint32(o + 0x44, FREE, true);
    view.setUint32(o + 0x48, FREE, true);
    view.setUint32(o + 0x4c, child, true);
    view.setUint32(o + 0x74, start, true);
    view.setUint32(o + 0x78, size, true);
  };
  writeDir(0, "Root Entry", 5, mini ? dataStart : END, mini ? container.length : 0, 1);
  writeDir(1, "Workbook", 2, mini ? 0 : dataStart, workbook.length);
  out.set(container, sectorAt(dataStart));
  return out;
}

function buildSingleSheetXls(extraGlobals: number[], sheetRecords: number[]): Uint8Array {
  const bof = biffRecord(0x0809, bofData(0x0005));
  const eof = biffRecord(0x000a, []);
  const placeholder = boundSheetRecord(0, "Sheet1");
  const sheetOffset = bof.length + extraGlobals.length + placeholder.length + eof.length;
  const bound = boundSheetRecord(sheetOffset, "Sheet1");
  const sheetBof = biffRecord(0x0809, bofData(0x0010));
  const stream = Uint8Array.from([...bof, ...extraGlobals, ...bound, ...eof, ...sheetBof, ...sheetRecords, ...eof]);
  return wrapInCfb(stream);
}

function expectWorkbookError(fn: () => unknown, pattern?: RegExp): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(WorkbookError);
  if (pattern && caught instanceof Error) {
    expect(caught.message).toMatch(pattern);
  }
}

describe("XLS BIFF8 and CFB parser hardening", () => {
  it("rejects duplicate worksheet bound.pos offsets to prevent sheet amplification", () => {
    const bof = biffRecord(0x0809, bofData(0x0005));
    const eof = biffRecord(0x000a, []);
    const sampleBound = boundSheetRecord(0, "S00");
    const sheetOffset = bof.length + sampleBound.length * 2 + eof.length;
    const twoDup = Uint8Array.from([
      ...bof,
      ...boundSheetRecord(sheetOffset, "S00"),
      ...boundSheetRecord(sheetOffset, "S01"),
      ...eof,
      ...biffRecord(0x0809, bofData(0x0010)),
      ...biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(42)]),
      ...eof,
    ]);
    expectWorkbookError(() => readXls(wrapInCfb(twoDup)), /duplicate biff8 sheet offset/i);

    const ampCount = MAX_SHEETS;
    const ampOffset = bof.length + boundSheetRecord(0, "S000").length * ampCount + eof.length;
    const ampBounds: number[] = [];
    for (let i = 0; i < ampCount; i++) {
      ampBounds.push(...boundSheetRecord(ampOffset, `S${String(i).padStart(3, "0")}`));
    }
    const ampStream = Uint8Array.from([
      ...bof,
      ...ampBounds,
      ...eof,
      ...biffRecord(0x0809, bofData(0x0010)),
      ...biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(1)]),
      ...eof,
    ]);
    expectWorkbookError(() => readXls(wrapInCfb(ampStream)), /duplicate biff8 sheet offset/i);
  });

  it("rejects more than MAX_SHEETS eagerly inside the globals loop", () => {
    const parts: number[] = [...biffRecord(0x0809, bofData(0x0005))];
    for (let i = 0; i <= MAX_SHEETS; i++) {
      parts.push(...boundSheetRecord(1000 + i * 20, `S${i}`));
    }
    parts.push(...biffRecord(0x000a, []));
    expectWorkbookError(() => readXls(wrapInCfb(Uint8Array.from(parts))), /sheet limit/i);
  });

  it("rejects cumulative multi-SST records exceeding MAX_CELLS", () => {
    const sst1 = biffRecord(0x00fc, [...u32le(1), ...u32le(1), ...u16le(1), 0, 0x41]);
    const sst2 = biffRecord(0x00fc, [...u32le(MAX_CELLS), ...u32le(MAX_CELLS)]);
    const xls = buildSingleSheetXls([...sst1, ...sst2], []);
    expectWorkbookError(() => readXls(xls), /shared string table exceeds the cell limit/i);
  });

  it("rejects truncated CFB headers, oversized numFat, and duplicate FAT sector IDs", () => {
    for (const len of [0, 8, 64, 511]) {
      expectWorkbookError(() => readCfbStream(new Uint8Array(len), ["Workbook"]), /truncated compound file header/i);
    }

    const v4Short = new Uint8Array(512);
    const v4View = new DataView(v4Short.buffer);
    CFB_SIG.forEach((b, i) => {
      v4Short[i] = b;
    });
    v4View.setUint16(0x1c, 0xfffe, true);
    v4View.setUint16(0x1e, 12, true);
    v4View.setUint16(0x20, 6, true);
    expectWorkbookError(() => readCfbStream(v4Short, ["Workbook"]), /truncated compound file header/i);

    const base = makeXls([{ name: "Sheet1", rows: [["hello", 1]] }]);
    const hugeNumFat = base.slice();
    new DataView(hugeNumFat.buffer).setUint32(0x2c, 0xffffffff, true);
    expectWorkbookError(() => readCfbStream(hugeNumFat, ["Workbook"]), /fat exceeds the size limit/i);

    const overSectorCount = base.slice();
    new DataView(overSectorCount.buffer).setUint32(0x2c, 50, true);
    expectWorkbookError(() => readCfbStream(overSectorCount, ["Workbook"]), /fat exceeds the size limit/i);

    const dupHeaderFat = base.slice();
    const dupView = new DataView(dupHeaderFat.buffer);
    dupView.setUint32(0x2c, 2, true);
    dupView.setUint32(0x4c, 0, true);
    dupView.setUint32(0x50, 0, true);
    expectWorkbookError(() => readCfbStream(dupHeaderFat, ["Workbook"]), /duplicate fat/i);

    const v4SectorSize = 4096;
    const v4OverLimit = new Uint8Array(v4SectorSize * 40);
    const v4OverView = new DataView(v4OverLimit.buffer);
    CFB_SIG.forEach((b, i) => {
      v4OverLimit[i] = b;
    });
    v4OverView.setUint16(0x1c, 0xfffe, true);
    v4OverView.setUint16(0x1e, 12, true);
    v4OverView.setUint16(0x20, 6, true);
    v4OverView.setUint32(0x2c, 37, true);
    expectWorkbookError(() => readCfbStream(v4OverLimit, ["Workbook"]), /fat exceeds the size limit/i);

    const difatDup = new Uint8Array(512 * (1 + 111));
    const dv = new DataView(difatDup.buffer);
    CFB_SIG.forEach((b, i) => {
      difatDup[i] = b;
    });
    dv.setUint16(0x1c, 0xfffe, true);
    dv.setUint16(0x1e, 9, true);
    dv.setUint16(0x20, 6, true);
    dv.setUint32(0x2c, 110, true);
    dv.setUint32(0x44, 109, true);
    for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, i, true);
    const difatSectorOffset = 512 * (109 + 1);
    dv.setUint32(difatSectorOffset, 0, true);
    dv.setUint32(difatSectorOffset + 127 * 4, END, true);
    expectWorkbookError(() => readCfbStream(difatDup, ["Workbook"]), /duplicate fat/i);
  });

  it("rejects truncated globals records with WorkbookError instead of RangeError", () => {
    for (const len of [0, 1]) {
      const stream = Uint8Array.from([...biffRecord(0x0809, new Array(len).fill(0)), ...biffRecord(0x000a, [])]);
      expectWorkbookError(() => readXls(wrapInCfb(stream)));
    }

    const globalMinLengths: Array<[number, number]> = [
      [0x0085, 8],
      [0x0022, 2],
      [0x041e, 5],
      [0x00e0, 20],
      [0x00fc, 8],
    ];
    for (const [recType, minLen] of globalMinLengths) {
      for (let len = 0; len < minLen; len++) {
        const xls = buildSingleSheetXls(biffRecord(recType, new Array(len).fill(0)), []);
        expectWorkbookError(() => readXls(xls));
      }
    }

    const truncatedBoundName = buildSingleSheetXls(biffRecord(0x0085, [...u32le(0), 0, 0, 5, 0, 0x41]), []);
    expectWorkbookError(() => readXls(truncatedBoundName), /truncated biff8 string/i);

    const truncatedFormatName = buildSingleSheetXls(biffRecord(0x041e, [...u16le(164), ...u16le(4), 0, 0x6d]), []);
    expectWorkbookError(() => readXls(truncatedFormatName), /truncated biff8 string/i);

    const splitSstHeader = buildSingleSheetXls([...biffRecord(0x00fc, [1, 2, 3]), ...biffRecord(0x003c, [4, 5, 6, 7, 8])], []);
    expectWorkbookError(() => readXls(splitSstHeader), /truncated biff8 sst record/i);

    const splitXfRecord = buildSingleSheetXls(biffRecord(0x00e0, new Array(14).fill(0)), []);
    expectWorkbookError(() => readXls(splitXfRecord), /truncated biff8 xf record/i);
  });

  it("rejects truncated worksheet cell records and accepts 3-byte empty 0x0207 and short metadata records", () => {
    const cellMinLengths: Array<[number, number]> = [
      [0x00fd, 10],
      [0x0204, 9],
      [0x0203, 14],
      [0x027e, 10],
      [0x00bd, 12],
      [0x0205, 8],
      [0x0006, 22],
    ];
    for (const [recType, minLen] of cellMinLengths) {
      for (let len = 0; len < minLen; len++) {
        const xls = buildSingleSheetXls([], biffRecord(recType, new Array(len).fill(0)));
        expectWorkbookError(() => readXls(xls), /truncated biff8 cell record/i);
      }
    }

    const formulaStringHeader = biffRecord(0x0006, [
      ...u16le(0),
      ...u16le(0),
      ...u16le(0),
      0,
      0,
      0,
      0,
      0,
      0,
      0xff,
      0xff,
      ...u16le(0),
      ...u32le(0),
      ...u16le(0),
    ]);
    for (const len of [0, 1, 2]) {
      const xls = buildSingleSheetXls([], [...formulaStringHeader, ...biffRecord(0x0207, new Array(len).fill(0))]);
      expectWorkbookError(() => readXls(xls), /truncated biff8 string/i);
    }

    const truncatedWideFormulaString = buildSingleSheetXls([], [...formulaStringHeader, ...biffRecord(0x0207, [...u16le(1), 1, 0x41])]);
    expectWorkbookError(() => readXls(truncatedWideFormulaString), /truncated biff8 string/i);

    const validEmptyFormulaAndShortMeta = buildSingleSheetXls(
      [],
      [
        ...biffRecord(0x000d, []),
        ...biffRecord(0x007d, [0, 0]),
        ...biffRecord(0x0200, [0, 0, 0, 0]),
        ...formulaStringHeader,
        ...biffRecord(0x0207, [...u16le(0), 0]),
        ...biffRecord(0x0203, [...u16le(1), ...u16le(0), ...u16le(0), ...f64le(123.5)]),
      ],
    );
    const parsed = readXls(validEmptyFormulaAndShortMeta);
    expect(parsed.sheets).toHaveLength(1);
    expect(parsed.sheets[0]!.rows[0]![0]).toEqual({ kind: "string", text: "" });
    expect(parsed.sheets[0]!.rows[1]![0]).toEqual({ kind: "number", value: 123.5, date: false });
  });

  it("rejects out-of-range regular and mini FAT chain IDs before allocation", () => {
    const regularCfb = wrapInCfb(new Uint8Array(5000));
    const regularView = new DataView(regularCfb.buffer);
    regularView.setUint32(0x30, 20, true);
    regularView.setUint32(512 + 20 * 4, END, true);
    expectWorkbookError(() => readCfbStream(regularCfb, ["Workbook"]), /invalid compound file sector chain/i);

    const miniCfb = wrapInCfb(new Uint8Array(100));
    const miniView = new DataView(miniCfb.buffer);
    miniView.setUint32(1024 + 128 + 0x74, 5, true);
    miniView.setUint32(1536 + 5 * 4, END, true);
    expectWorkbookError(() => readCfbStream(miniCfb, ["Workbook"]), /invalid compound file sector chain/i);
  });

  it("never throws non-WorkbookError on fuzzed truncated BIFF8 streams or mutated CFB bytes", () => {
    const handledTypes = [
      0x0809, 0x0085, 0x0022, 0x041e, 0x00e0, 0x00fc, 0x003c, 0x00fd, 0x0204, 0x0203, 0x027e, 0x00bd, 0x0205, 0x0006, 0x0207, 0x000a,
    ];

    fc.assert(
      fc.property(
        fc.array(fc.record({ type: fc.constantFrom(...handledTypes), data: fc.uint8Array({ minLength: 0, maxLength: 20 }) }), {
          minLength: 1,
          maxLength: 12,
        }),
        (recs) => {
          const parts: number[] = [...biffRecord(0x0809, bofData(0x0005))];
          for (const rec of recs) parts.push(...biffRecord(rec.type, Array.from(rec.data)));
          const cfb = wrapInCfb(Uint8Array.from(parts));
          try {
            readXls(cfb);
          } catch (err) {
            expect(err).toBeInstanceOf(WorkbookError);
          }
        },
      ),
      { numRuns: 100 },
    );

    const validCfb = makeXls([{ name: "Sheet1", rows: [["A", 1]] }]);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: validCfb.length - 1 }), fc.integer({ min: 0, max: 255 })), {
          minLength: 1,
          maxLength: 8,
        }),
        (mutations) => {
          const copy = validCfb.slice();
          for (const [idx, val] of mutations) copy[idx] = val;
          try {
            readCfbStream(copy, ["Workbook"]);
          } catch (err) {
            expect(err).toBeInstanceOf(WorkbookError);
          }
        },
      ),
      { numRuns: 100 },
    );
  });

  it("preserves valid mini-stream and regular-sector XLS round-trips", async () => {
    const sheet = {
      name: "Lots",
      rows: [
        WEALTHFRONT_HEADER,
        [
          "10 ACME CORP",
          { date: "2024-01-15" },
          { date: "2025-02-20" },
          { rkCents: 150025 },
          { formulaNumber: 1000 },
          { formulaText: "" },
          0,
          500.25,
          { label: "Long-term" },
        ],
      ],
    };

    const miniBytes = makeXls([sheet], { date1904: false });
    const regularBytes = makeXls([sheet], { minStreamBytes: 6000, date1904: true });

    const miniBook = await readWorkbook(miniBytes);
    const regularBook = readXls(regularBytes);

    expect(miniBook.format).toBe("xls");
    expect(miniBook.date1904).toBe(false);
    expect(miniBook.sheets).toHaveLength(1);
    expect(miniBook.sheets[0]!.name).toBe("Lots");
    expect(miniBook.sheets[0]!.rows[1]![5]).toEqual({ kind: "string", text: "" });
    expect(miniBook.sheets[0]!.rows[1]![8]).toEqual({ kind: "string", text: "Long-term" });

    expect(regularBook.format).toBe("xls");
    expect(regularBook.date1904).toBe(true);
    expect(regularBook.sheets).toHaveLength(1);
    expect(regularBook.sheets[0]!.rows[1]![3]).toEqual({ kind: "number", value: 1500.25, date: false });
  });

  it("rejects the 7 KB consecutive-BOF XLS amplification fixture and overlapping BoundSheet ranges", () => {
    const bof = biffRecord(0x0809, bofData(0x0005));
    const sheetBof = biffRecord(0x0809, bofData(0x0010));
    const eof = biffRecord(0x000a, []);
    const sheetCount = 50;
    const sampleBound = boundSheetRecord(0, "S00");
    const firstBofOffset = bof.length + sampleBound.length * sheetCount + eof.length;
    const bounds: number[] = [];
    const consecutiveBofs: number[] = [];
    for (let i = 0; i < sheetCount; i++) {
      bounds.push(...boundSheetRecord(firstBofOffset + i * sheetBof.length, `S${String(i).padStart(2, "0")}`));
      consecutiveBofs.push(...sheetBof);
    }
    const cells: number[] = [];
    for (let r = 0; r < 200; r++) {
      cells.push(...biffRecord(0x0203, [...u16le(r), ...u16le(0), ...u16le(0), ...f64le(r + 1)]));
    }
    const consecutiveBofXls = wrapInCfb(Uint8Array.from([...bof, ...bounds, ...eof, ...consecutiveBofs, ...cells, ...eof]));
    expectWorkbookError(() => readXls(consecutiveBofXls), /overlapping biff8 worksheet substream/i);

    const cellA = biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(1)]);
    const cellB = biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(2)]);
    const twoBoundsHeader = bof.length + sampleBound.length * 2 + eof.length;
    const nestedBofOffset = twoBoundsHeader + sheetBof.length + cellA.length;
    const reverseOverlap = wrapInCfb(
      Uint8Array.from([
        ...bof,
        ...boundSheetRecord(nestedBofOffset, "S01"),
        ...boundSheetRecord(twoBoundsHeader, "S00"),
        ...eof,
        ...sheetBof,
        ...cellA,
        ...sheetBof,
        ...cellB,
        ...eof,
      ]),
    );
    expectWorkbookError(() => readXls(reverseOverlap), /overlapping biff8 worksheet substream/i);
  });

  it("preserves worksheet cells around embedded chart substreams and ignores chart data", () => {
    const number = (col: number) => biffRecord(0x0203, [...u16le(0), ...u16le(col), ...u16le(0), ...f64le(col + 1)]);
    const file = buildSingleSheetXls(
      [],
      [...number(0), ...biffRecord(0x0809, bofData(0x0020)), ...number(2), ...biffRecord(0x000a, []), ...number(1)],
    );
    expect(readXls(file).sheets[0]?.rows[0]).toEqual([
      { kind: "number", value: 1, date: false },
      { kind: "number", value: 2, date: false },
    ]);
  });

  it("supports valid out-of-order disjoint BoundSheet offsets", () => {
    const bof = biffRecord(0x0809, bofData(0x0005));
    const sheetBof = biffRecord(0x0809, bofData(0x0010));
    const eof = biffRecord(0x000a, []);
    const sampleBound = boundSheetRecord(0, "S00");
    const cellFirst = biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(11)]);
    const cellSecond = biffRecord(0x0203, [...u16le(0), ...u16le(0), ...u16le(0), ...f64le(22)]);
    const firstOffset = bof.length + sampleBound.length * 2 + eof.length;
    const secondOffset = firstOffset + sheetBof.length + cellFirst.length + eof.length;
    const outOfOrder = wrapInCfb(
      Uint8Array.from([
        ...bof,
        ...boundSheetRecord(secondOffset, "S02"),
        ...boundSheetRecord(firstOffset, "S01"),
        ...eof,
        ...sheetBof,
        ...cellFirst,
        ...eof,
        ...sheetBof,
        ...cellSecond,
        ...eof,
      ]),
    );
    const parsed = readXls(outOfOrder);
    expect(parsed.sheets.map((s) => s.name)).toEqual(["S02", "S01"]);
    expect(parsed.sheets[0]?.rows[0]?.[0]).toEqual({ kind: "number", value: 22, date: false });
    expect(parsed.sheets[1]?.rows[0]?.[0]).toEqual({ kind: "number", value: 11, date: false });
  });

  it("enforces shared workbook cell/char budgets, per-cell string caps, and SST normalization reuse in readXls", () => {
    const multiSheet = makeXls([
      {
        name: "Sheet1",
        rows: [
          ["  Alpha   Corp  ", 1],
          ["  Alpha   Corp  ", 2],
        ],
      },
      {
        name: "Sheet2",
        rows: [
          ["  Alpha   Corp  ", 3],
          ["  Alpha   Corp  ", 4],
        ],
      },
    ]);
    expectWorkbookError(() => readXls(multiSheet, { workbookBudget: createWorkbookBudget(7, 10_000, 64) }), /cell limit/i);
    expectWorkbookError(() => readXls(multiSheet, { workbookBudget: createWorkbookBudget(100, 60, 64) }), /character limit/i);
    expectWorkbookError(
      () => readXls(multiSheet, { workbookBudget: createWorkbookBudget(100, 10_000, 10) }),
      /cell exceeds the character limit/i,
    );

    const parsed = readXls(multiSheet, { workbookBudget: createWorkbookBudget(8, 10_000, 64) });
    const cellA = parsed.sheets[0]?.rows[0]?.[0];
    const cellB = parsed.sheets[1]?.rows[1]?.[0];
    expect(cellA).toBe(cellB);
    const replaceSpy = vi.spyOn(String.prototype, "replace");
    try {
      expect(cellText(cellA, false)).toBe("Alpha Corp");
      expect(cellText(cellB, false)).toBe("Alpha Corp");
      expect(replaceSpy).not.toHaveBeenCalled();
    } finally {
      replaceSpy.mockRestore();
    }

    const labelPayload = Array.from("TOOLONG", (ch) => ch.charCodeAt(0));
    const labelXls = buildSingleSheetXls(
      [],
      biffRecord(0x0204, [...u16le(0), ...u16le(0), ...u16le(0), ...u16le(labelPayload.length), 0, ...labelPayload]),
    );
    expectWorkbookError(
      () => readXls(labelXls, { workbookBudget: createWorkbookBudget(100, 10_000, 4) }),
      /cell exceeds the character limit/i,
    );

    const formulaHeader = biffRecord(0x0006, [
      ...u16le(0),
      ...u16le(0),
      ...u16le(0),
      0,
      0,
      0,
      0,
      0,
      0,
      0xff,
      0xff,
      ...u16le(0),
      ...u32le(0),
      ...u16le(0),
    ]);
    const formulaXls = buildSingleSheetXls(
      [],
      [...formulaHeader, ...biffRecord(0x0207, [...u16le(labelPayload.length), 0, ...labelPayload])],
    );
    expectWorkbookError(
      () => readXls(formulaXls, { workbookBudget: createWorkbookBudget(100, 10_000, 4) }),
      /cell exceeds the character limit/i,
    );
  });

  it("caps BIFF8 Format strings at MAX_FORMAT_CHARS and memoizes date styles across thousands of cells", () => {
    const fmt = (id: number, s: string) => biffRecord(0x041e, [...u16le(id), ...u16le(s.length), 0, ...Buffer.from(s, "latin1")]);
    const xf = (id: number) => biffRecord(0x00e0, [...u16le(0), ...u16le(id), ...new Array(16).fill(0)]);
    expectWorkbookError(() => readXls(buildSingleSheetXls(fmt(164, "m".repeat(MAX_FORMAT_CHARS + 1)), [])), /character limit/i);
    const bigDate = `"${"x".repeat(MAX_FORMAT_CHARS - 12)}"yyyy-mm-dd`;
    const globals = [...xf(164), ...xf(14), ...xf(165), ...fmt(164, bigDate), ...fmt(165, "#,##0.00")];
    const cells: number[] = [];
    for (let r = 0; r < 4_000; r++) cells.push(...biffRecord(0x0203, [...u16le(r), ...u16le(0), ...u16le(r % 4), ...f64le(45000 + r)]));
    const start = performance.now();
    const parsed = readXls(buildSingleSheetXls(globals, cells));
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(parsed.sheets[0]?.rows.slice(0, 4).map((r) => r?.[0]?.kind === "number" && r[0].date)).toEqual([true, true, false, false]);
  });
});
