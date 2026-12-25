import { describe, expect, it } from "vitest";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import {
  createDateStyleLookup,
  DateStyleTable,
  isDateFormat,
  MAX_CELL_STYLES,
  MAX_FORMAT_CHARS,
  MAX_NUMBER_FORMATS,
  WorkbookError,
} from "../../src/parsers/workbook-core.js";
import { readXls } from "../../src/parsers/xls-biff8.js";
import { readXlsx } from "../../src/parsers/xlsx.js";
import { createXmlScanner, MAX_TAG_CHARS, scanXml } from "../../src/parsers/xlsx-xml.js";
import { type FixtureSheet, makeXls, makeXlsx, WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

const SIMPLE_WORKSHEET_XML =
  '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1"><v>45000</v></c></row></sheetData></worksheet>';

function buildXlsxArchive(stylesXml: string, worksheetXml = SIMPLE_WORKSHEET_XML): Uint8Array {
  return makeZip([
    { name: "[Content_Types].xml", content: "<Types/>", method: 0 },
    {
      name: "xl/workbook.xml",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>',
      method: 0,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content:
        '<?xml version="1.0" encoding="UTF-8"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      method: 0,
    },
    { name: "xl/styles.xml", content: `<?xml version="1.0" encoding="UTF-8"?><styleSheet>${stylesXml}</styleSheet>`, method: 0 },
    { name: "xl/worksheets/sheet1.xml", content: worksheetXml, method: 0 },
  ]);
}

function biffChunk(type: number, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(4 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, type, true);
  view.setUint16(2, payload.length, true);
  out.set(payload, 4);
  return out;
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

function biffBof(kind: number): Uint8Array {
  const buf = new Uint8Array(16);
  const view = new DataView(buf.buffer);
  view.setUint16(0, 0x0600, true);
  view.setUint16(2, kind, true);
  view.setUint16(4, 0x0dbb, true);
  view.setUint16(6, 0x07cc, true);
  view.setUint32(12, 0x0006, true);
  return biffChunk(0x0809, buf);
}

function biffFormat(id: number, text: string): Uint8Array {
  const buf = new Uint8Array(5 + text.length);
  const view = new DataView(buf.buffer);
  view.setUint16(0, id, true);
  view.setUint16(2, text.length, true);
  buf[4] = 0;
  for (let i = 0; i < text.length; i++) buf[5 + i] = text.charCodeAt(i) & 0xff;
  return biffChunk(0x041e, buf);
}

function biffXf(formatId: number): Uint8Array {
  const buf = new Uint8Array(20);
  new DataView(buf.buffer).setUint16(2, formatId, true);
  return biffChunk(0x00e0, buf);
}

function biffNumber(row: number, col: number, xf: number, value: number): Uint8Array {
  const buf = new Uint8Array(14);
  const view = new DataView(buf.buffer);
  view.setUint16(0, row, true);
  view.setUint16(2, col, true);
  view.setUint16(4, xf, true);
  view.setFloat64(6, value, true);
  return biffChunk(0x0203, buf);
}

function packCfbStream(workbook: Uint8Array): Uint8Array {
  const sector = 512;
  const dataSectors = Math.max(1, Math.ceil(workbook.length / sector));
  const initialTotal = 2 + dataSectors;
  const fatCount = Math.ceil(initialTotal / 128);
  const totalSectors = initialTotal + (fatCount - 1);
  const finalFatCount = Math.ceil(totalSectors / 128);
  const allocSectors = 2 + dataSectors + (finalFatCount - 1);
  const out = new Uint8Array(sector * (1 + allocSectors));
  const dv = new DataView(out.buffer);
  out.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  dv.setUint16(0x18, 0x3e, true);
  dv.setUint16(0x1a, 3, true);
  dv.setUint16(0x1c, 0xfffe, true);
  dv.setUint16(0x1e, 9, true);
  dv.setUint16(0x20, 6, true);
  dv.setUint32(0x2c, finalFatCount, true);
  dv.setUint32(0x30, 1, true);
  dv.setUint32(0x38, 0, true);
  dv.setUint32(0x3c, 0xfffffffe, true);
  dv.setUint32(0x40, 0, true);
  dv.setUint32(0x44, 0xfffffffe, true);
  const fatIds = [0];
  for (let i = 1; i < finalFatCount; i++) fatIds.push(2 + dataSectors + i - 1);
  for (let i = 0; i < 109; i++) dv.setUint32(0x4c + i * 4, fatIds[i] ?? 0xffffffff, true);
  const fat = new Uint32Array(finalFatCount * 128).fill(0xffffffff);
  for (const id of fatIds) fat[id] = 0xfffffffd;
  fat[1] = 0xfffffffe;
  for (let i = 0; i < dataSectors; i++) fat[2 + i] = i === dataSectors - 1 ? 0xfffffffe : 2 + i + 1;
  for (let f = 0; f < fatIds.length; f++) {
    const base = (fatIds[f]! + 1) * sector;
    for (let j = 0; j < 128; j++) dv.setUint32(base + j * 4, fat[f * 128 + j] ?? 0xffffffff, true);
  }
  const writeEntry = (slot: number, name: string, type: number, start: number, size: number, child: number) => {
    const base = 2 * sector + slot * 128;
    for (let i = 0; i < name.length; i++) dv.setUint16(base + i * 2, name.charCodeAt(i), true);
    dv.setUint16(base + 0x40, (name.length + 1) * 2, true);
    out[base + 0x42] = type;
    out[base + 0x43] = 1;
    dv.setUint32(base + 0x44, 0xffffffff, true);
    dv.setUint32(base + 0x48, 0xffffffff, true);
    dv.setUint32(base + 0x4c, child, true);
    dv.setUint32(base + 0x74, start, true);
    dv.setUint32(base + 0x78, size, true);
  };
  writeEntry(0, "Root Entry", 5, 0xfffffffe, 0, 1);
  writeEntry(1, "Workbook", 2, 2, workbook.length, 0xffffffff);
  out.set(workbook, 3 * sector);
  return out;
}

function buildSingleSheetXls(globalChunks: readonly Uint8Array[], cellChunks: readonly Uint8Array[]): Uint8Array {
  const sheetName = "S1";
  const boundPayload = new Uint8Array(8 + sheetName.length);
  boundPayload[6] = sheetName.length;
  for (let i = 0; i < sheetName.length; i++) boundPayload[8 + i] = sheetName.charCodeAt(i);
  const head = concatBytes([biffBof(0x0005), ...globalChunks]);
  const eof = biffChunk(0x000a, new Uint8Array(0));
  const sheetOffset = head.length + 4 + boundPayload.length + eof.length;
  new DataView(boundPayload.buffer).setUint32(0, sheetOffset, true);
  const stream = concatBytes([head, biffChunk(0x0085, boundPayload), eof, biffBof(0x0010), ...cellChunks, eof]);
  return packCfbStream(stream);
}

const ORACLE_BUILTIN_DATE_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
const SAMPLE_CUSTOM_CODES: ReadonlyArray<{ code: string; isDate: boolean }> = [
  { code: "yyyy-mm-dd", isDate: true },
  { code: "mm/dd/yyyy", isDate: true },
  { code: "[$-409]d-mmm-yy;@", isDate: true },
  { code: '"Date: "yyyy-mm-dd hh:mm:ss.00', isDate: true },
  { code: '"$"#,##0.00', isDate: false },
  { code: "0.00%", isDate: false },
  { code: "General", isDate: false },
  { code: '"yyyy-mm-dd"0.00', isDate: false },
];

describe("property: spreadsheet date-format memoization, style caps, and XML tag limits", () => {
  it("matches an independent date-style oracle across randomized format tables, edge syntax, and table caps", () => {
    const edgeCases: ReadonlyArray<[string, boolean]> = [
      ["yyyy-mm-dd", true],
      ["hh:mm:ss.000", true],
      ["s.0s.00", true],
      ["ss.00#", false],
      ["ss.00.0", false],
      ["0.00s", false],
      ['"0"yyyy-mm-dd', true],
      ['"a;b"yyyy-mm-dd;0.00', true],
      ["0.00;yyyy-mm-dd", false],
      ["yyyy\\0mm", true],
      ['\\"yyyy"', true],
      ['["a]yyyy', true],
      ['"[a"yyyy', true],
      ["[0]yyyy-mm-dd", true],
      ["[".repeat(MAX_FORMAT_CHARS), false],
      [`${"[".repeat(MAX_FORMAT_CHARS - 10)}yyyy-mm-dd`, true],
      [`${"[".repeat(MAX_FORMAT_CHARS - 1)}0`, false],
      [`"${"a".repeat(MAX_FORMAT_CHARS - 1)}`, false],
      ["s".repeat(MAX_FORMAT_CHARS), true],
      [`"${"x".repeat(MAX_FORMAT_CHARS - 12)}"yyyy-mm-dd`, true],
      ["General", false],
      ["  GENERAL  ", false],
    ];
    for (const [code, expected] of edgeCases) {
      expect(isDateFormat(164, code), code.slice(0, 32)).toBe(expected);
    }
    expect(() => isDateFormat(164, "m".repeat(MAX_FORMAT_CHARS + 1))).toThrow(WorkbookError);
    expect(() => createDateStyleLookup(new Array(MAX_CELL_STYLES + 1).fill(0), new Map())).toThrow(WorkbookError);

    const tooManyFormats = new Map<number, string>();
    for (let id = 0; id <= MAX_NUMBER_FORMATS; id++) tooManyFormats.set(id, "0.00");
    expect(() => createDateStyleLookup([0], tooManyFormats)).toThrow(WorkbookError);

    runProperty({
      name: "date-style-table-oracle-parity",
      runs: 50,
      baseSeed: 0xda7e_0001,
      generate: (rng) => {
        const customEntries: Array<{ id: number; code: string; expectedDate: boolean }> = [];
        const customCount = rng.int(0, 12);
        for (let i = 0; i < customCount; i++) {
          const sample = rng.pick(SAMPLE_CUSTOM_CODES);
          const id = rng.pick([14, 15, 22, 164, 165, 166, 200, 300]);
          customEntries.push({ id, code: sample.code, expectedDate: sample.isDate });
        }
        const styleCount = rng.int(1, 25);
        const xfFormat: number[] = [];
        for (let i = 0; i < styleCount; i++) {
          xfFormat.push(rng.pick([0, 2, 4, 14, 15, 22, 47, 164, 165, 166, 200, 300, Number.NaN]));
        }
        return { customEntries, xfFormat };
      },
      check: ({ customEntries, xfFormat }) => {
        const expectedById = new Map<number, boolean>();
        const stringMap = new Map<number, string>();
        const table = new DateStyleTable();
        for (const entry of customEntries) {
          expectedById.set(entry.id, entry.expectedDate);
          stringMap.set(entry.id, entry.code);
          table.addFormat(entry.id, entry.code);
        }
        for (const id of xfFormat) table.addStyle(id);

        const fromLookup = createDateStyleLookup(xfFormat, stringMap);
        const fromTable = table.build();
        const probeStyles = [-2, -1, 0, 1, 2, xfFormat.length - 1, xfFormat.length, xfFormat.length + 5, 1.5, Number.NaN];
        for (const style of probeStyles) {
          const id = Number.isInteger(style) && style >= 0 ? xfFormat[style] : undefined;
          const expected =
            id !== undefined && Number.isInteger(id)
              ? expectedById.has(id)
                ? expectedById.get(id) === true
                : ORACLE_BUILTIN_DATE_IDS.has(id)
              : false;
          expect(fromLookup(style)).toBe(expected);
          expect(fromTable(style)).toBe(expected);
        }
      },
    });
  });

  it("enforces MAX_TAG_CHARS consistently across single-chunk and arbitrary multi-chunk XML splits", () => {
    const exactSelfClosing = `<a x="${"a".repeat(MAX_TAG_CHARS - 9)}"/>`;
    const overSelfClosing = `<a x="${"a".repeat(MAX_TAG_CHARS - 8)}"/>`;
    const exactOpenClose = `<a x="${"b".repeat(MAX_TAG_CHARS - 8)}"></a>`;
    const overOpenClose = `<a x="${"b".repeat(MAX_TAG_CHARS - 7)}"></a>`;
    const exactClosing = `<a></a${" ".repeat(MAX_TAG_CHARS - 4)}>`;
    const overClosing = `<a></a${" ".repeat(MAX_TAG_CHARS - 3)}>`;
    const overTagName = `<${"n".repeat(MAX_TAG_CHARS)}>`;
    const overUnclosedQuote = `<a x="${"q".repeat(MAX_TAG_CHARS)}`;

    const scanInChunks = (xml: string, splitAt: readonly number[]) => {
      const opened: string[] = [];
      const closed: string[] = [];
      const scanner = createXmlScanner({ onOpen: (local) => opened.push(local), onClose: (local) => closed.push(local) });
      let cursor = 0;
      for (const cut of splitAt) {
        if (cut > cursor && cut < xml.length) {
          scanner.write(xml.slice(cursor, cut));
          cursor = cut;
        }
      }
      scanner.write(xml.slice(cursor));
      scanner.finish();
      return { opened, closed };
    };

    const splitSchedules: ReadonlyArray<readonly number[]> = [
      [],
      [16_384, 65_536, MAX_TAG_CHARS - 1],
      [1, 2, MAX_TAG_CHARS - 10, MAX_TAG_CHARS - 2],
      [MAX_TAG_CHARS - 1],
    ];

    for (const cuts of splitSchedules) {
      expect(scanInChunks(exactSelfClosing, cuts)).toEqual({ opened: ["a"], closed: [] });
      expect(scanInChunks(exactOpenClose, cuts)).toEqual({ opened: ["a"], closed: ["a"] });
      expect(scanInChunks(exactClosing, cuts)).toEqual({ opened: ["a"], closed: ["a"] });

      expect(() => scanInChunks(overSelfClosing, cuts)).toThrow(WorkbookError);
      expect(() => scanInChunks(overOpenClose, cuts)).toThrow(WorkbookError);
      expect(() => scanInChunks(overClosing, cuts)).toThrow(WorkbookError);
      expect(() => scanInChunks(overTagName, cuts)).toThrow(WorkbookError);
      expect(() => scanInChunks(overUnclosedQuote, cuts)).toThrow(WorkbookError);
    }

    expect(() => scanXml(exactSelfClosing, {})).not.toThrow();
    expect(() => scanXml(overSelfClosing, {})).toThrow(/tag exceeds the character limit/i);
    expect(() => scanXml(overClosing, {})).toThrow(/closing tag exceeds the character limit/i);
  });

  it("caps XLSX format length, format count, and style count while parsing adversarial unmatched-bracket formats cleanly", async () => {
    const overFormatCode = `<numFmts><numFmt numFmtId="164" formatCode='"${"x".repeat(MAX_FORMAT_CHARS - 1)}"'/></numFmts>`;
    await expect(readXlsx(buildXlsxArchive(overFormatCode))).rejects.toThrow(/number format exceeds the character limit/i);

    const repeatedFormats = Array.from({ length: MAX_NUMBER_FORMATS + 1 }, () => '<numFmt numFmtId="164" formatCode="0.00"/>').join("");
    await expect(readXlsx(buildXlsxArchive(`<numFmts>${repeatedFormats}</numFmts>`))).rejects.toThrow(/number format limit/i);

    const tooManyXfs = Array.from({ length: MAX_CELL_STYLES + 1 }, () => '<xf numFmtId="0"/>').join("");
    await expect(readXlsx(buildXlsxArchive(`<cellXfs>${tooManyXfs}</cellXfs>`))).rejects.toThrow(/cell style limit/i);

    const unmatchedBrackets = "[".repeat(MAX_FORMAT_CHARS);
    const repeatedSeconds = "s".repeat(MAX_FORMAT_CHARS);
    const numFmtTags: string[] = [
      `<numFmt numFmtId="164" formatCode='"${"x".repeat(MAX_FORMAT_CHARS - 12)}"yyyy-mm-dd'/>`,
      '<numFmt numFmtId="165" formatCode="#,##0.00"/>',
      `<numFmt numFmtId="166" formatCode="${unmatchedBrackets}"/>`,
      `<numFmt numFmtId="167" formatCode="${repeatedSeconds}"/>`,
    ];
    for (let i = 4; i < MAX_NUMBER_FORMATS; i++) {
      numFmtTags.push(`<numFmt numFmtId="${1000 + i}" formatCode="${unmatchedBrackets}"/>`);
    }

    const styles = ["0", "1", "2", "3", "4", "99", "-1", "bad"];
    const expectedFlags = [true, true, false, false, true, false, false, false];
    const rows: string[] = [];
    for (let i = 0; i < 4_000; i++) {
      rows.push(`<row r="${i + 1}"><c r="A${i + 1}" s="${styles[i % styles.length]}"><v>${45000 + i}</v></c></row>`);
    }
    const validStyles =
      '<cellXfs><xf numFmtId="164"/><xf numFmtId="14"/><xf numFmtId="165"/><xf numFmtId="166"/><xf numFmtId="167"/></cellXfs>' +
      `<numFmts>${numFmtTags.join("")}</numFmts>`;
    const archive = buildXlsxArchive(
      validStyles,
      `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>${rows.join("")}</sheetData></worksheet>`,
    );

    const wb = await readXlsx(archive);
    expect(wb.sheets[0]?.rows).toHaveLength(4_000);
    for (let i = 0; i < 4_000; i++) {
      expect(wb.sheets[0]?.rows[i]?.[0]).toEqual({
        kind: "number",
        value: 45000 + i,
        raw: String(45000 + i),
        date: expectedFlags[i % expectedFlags.length],
      });
    }
  });

  it("caps legacy BIFF8 XLS format length, format count, and style count while parsing adversarial unmatched-bracket formats cleanly", () => {
    const overLen = buildSingleSheetXls([biffFormat(164, "m".repeat(MAX_FORMAT_CHARS + 1))], []);
    expect(() => readXls(overLen)).toThrow(/number format exceeds the character limit/i);

    const manyFormats = Array.from({ length: MAX_NUMBER_FORMATS + 1 }, () => biffFormat(164, "0.00"));
    expect(() => readXls(buildSingleSheetXls(manyFormats, []))).toThrow(/number format limit/i);

    const manyXfs = Array.from({ length: MAX_CELL_STYLES + 1 }, () => biffXf(0));
    expect(() => readXls(buildSingleSheetXls(manyXfs, []))).toThrow(/cell style limit/i);

    const bigDate = `"${"x".repeat(MAX_FORMAT_CHARS - 12)}"yyyy-mm-dd`;
    const unmatchedFull = "[".repeat(MAX_FORMAT_CHARS);
    const unmatchedFiller = "[".repeat(1024);
    const globals: Uint8Array[] = [
      biffXf(164),
      biffXf(14),
      biffXf(165),
      biffXf(166),
      biffXf(167),
      biffFormat(164, bigDate),
      biffFormat(165, "#,##0.00"),
      biffFormat(166, unmatchedFull),
      biffFormat(167, "s".repeat(MAX_FORMAT_CHARS)),
    ];
    for (let i = 4; i < MAX_NUMBER_FORMATS; i++) {
      globals.push(biffFormat(1000 + i, unmatchedFiller));
    }
    const expectedFlags = [true, true, false, false, true, false];
    const cells: Uint8Array[] = [];
    for (let r = 0; r < 4_000; r++) cells.push(biffNumber(r, 0, r % expectedFlags.length, 45000 + r));
    const xls = buildSingleSheetXls(globals, cells);

    const parsed = readXls(xls);
    expect(parsed.sheets[0]?.rows).toHaveLength(4_000);
    for (let r = 0; r < 4_000; r++) {
      expect(parsed.sheets[0]?.rows[r]?.[0]).toEqual({ kind: "number", value: 45000 + r, date: expectedFlags[r % expectedFlags.length] });
    }
  });

  it("parses large real-world multi-sheet broker XLSX and XLS exports cleanly under tag and style bounds", async () => {
    const makeBrokerSheets = (lotCount: number): FixtureSheet[] => {
      const lotRows: FixtureSheet["rows"] = [["Form 1099-B Realized Gains and Losses"], ["Short-Term Covered (Box A)"], WEALTHFRONT_HEADER];
      for (let i = 0; i < lotCount; i++) {
        const proceeds = 1000 + (i % 500);
        const basis = 800 + (i % 400);
        lotRows.push([
          `10 sh VTI Lot ${i + 1}`,
          { date: "2025-01-15" },
          { date: "2025-08-20" },
          proceeds,
          basis,
          "",
          0,
          proceeds - basis,
          "Short-Term",
        ]);
      }
      return [
        { name: "1099-B", rows: lotRows },
        {
          name: "1099-DIV",
          rows: [
            ["Payer Name", "Wealthfront Brokerage LLC"],
            ["1a Ordinary Dividends", 1234.56],
            ["1b Qualified Dividends", 987.65],
            ["4 Federal Income Tax Withheld", 100.0],
          ],
        },
        {
          name: "1099-INT",
          rows: [
            ["Payer Name", "Wealthfront Brokerage LLC"],
            ["1 Interest Income", 456.78],
            ["3 US Treasury Interest", 123.45],
          ],
        },
      ];
    };

    const xlsxResult = await parseExcel1099(makeXlsx(makeBrokerSheets(2_000)), { broker: "Wealthfront" });
    expect(xlsxResult.capitalLots).toHaveLength(2_000);
    expect(xlsxResult.capitalLots[0]?.dateAcquired).toBe("01/15/2025");
    expect(xlsxResult.capitalLots[0]?.dateSold).toBe("08/20/2025");
    expect(xlsxResult.capitalLots[1999]?.proceedsCents).toBe(149900);
    expect(xlsxResult.form1099Divs).toHaveLength(1);
    expect(xlsxResult.form1099Divs[0]?.box1aOrdinaryDividendsCents).toBe(123456);
    expect(xlsxResult.form1099Ints).toHaveLength(1);
    expect(xlsxResult.form1099Ints[0]?.box1InterestCents).toBe(45678);

    const xlsResult = await parseExcel1099(makeXls(makeBrokerSheets(250)), { broker: "Wealthfront" });
    expect(xlsResult.capitalLots).toHaveLength(250);
    expect(xlsResult.capitalLots[0]?.dateAcquired).toBe("01/15/2025");
    expect(xlsResult.capitalLots[249]?.dateSold).toBe("08/20/2025");
    expect(xlsResult.form1099Divs).toHaveLength(1);
    expect(xlsResult.form1099Divs[0]?.box1bQualifiedDividendsCents).toBe(98765);
    expect(xlsResult.form1099Ints).toHaveLength(1);
    expect(xlsResult.form1099Ints[0]?.box3UsTreasuryInterestCents).toBe(12345);
  });
});
