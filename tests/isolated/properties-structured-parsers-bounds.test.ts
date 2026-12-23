import * as fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { parseCapitalRows } from "../../src/parsers/broker-csv.js";
import { cellText, parseExcel1099 } from "../../src/parsers/excel.js";
import {
  DEFAULT_PARSER_BOUNDS,
  DocumentImportError,
  IngestRowLimitError,
  ParserLimitError,
  parseCapitalCsv,
  parseTxf,
  readCsv,
  validateBrokerCsv,
  validateBrokerRows,
  validateBrokerTxf,
} from "../../src/parsers/index.js";
import { createWorkbookBudget, MAX_CELL_CHARS, WorkbookError } from "../../src/parsers/workbook-core.js";
import { readXlsx } from "../../src/parsers/xlsx.js";
import { importStructuredDocument, type StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";

function makeAliasedXlsx(sheetsXml: string, relsXml: string, sheetParts: Array<{ name: string; xml: string }>): Uint8Array {
  return makeZip([
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetsXml}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relsXml}</Relationships>`,
    },
    ...sheetParts.map((part) => ({ name: part.name, content: part.xml })),
  ]);
}

const SIMPLE_SHEET_XML =
  '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Hello</t></is></c></row></sheetData></worksheet>';

function buildIbkrMultiSectionRows(sectionCount: number, rowsPerSection: number): string[][] {
  const rows: string[][] = [];
  for (let s = 0; s < sectionCount; s++) {
    const sectionName = `Trades ${s}`;
    rows.push([sectionName, "Header", "Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Term", "Covered"]);
    for (let r = 0; r < rowsPerSection; r++) {
      rows.push([sectionName, "Data", `SYM${s}_${r}`, "2024-01-10", "2025-06-15", "1200.00", "1000.00", "Long-Term", "Covered"]);
    }
  }
  return rows;
}

function emptySink(): StructuredImportSink {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
}

describe("structured parser bounds, XLSX deduplication, and IBKR linear indexing", () => {
  it("rejects XLSX archives with duplicate sheet r:id attributes", async () => {
    const archive = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId1"/>',
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
      [{ name: "xl/worksheets/sheet1.xml", xml: SIMPLE_SHEET_XML }],
    );
    await expect(readXlsx(archive)).rejects.toThrow(WorkbookError);
    await expect(readXlsx(archive)).rejects.toThrow(/duplicate sheet relationship/i);
  });

  it("rejects XLSX archives with duplicate worksheet target paths including mixed case", async () => {
    const exactDuplicate = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId2"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet1.xml"/>',
      [{ name: "xl/worksheets/sheet1.xml", xml: SIMPLE_SHEET_XML }],
    );
    await expect(readXlsx(exactDuplicate)).rejects.toThrow(WorkbookError);
    await expect(readXlsx(exactDuplicate)).rejects.toThrow(/duplicate worksheet targets/i);

    const mixedCaseDuplicate = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId2"/>',
      '<Relationship Id="rId1" Target="worksheets/Sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet1.XML"/>',
      [{ name: "xl/worksheets/Sheet1.xml", xml: SIMPLE_SHEET_XML }],
    );
    await expect(readXlsx(mixedCaseDuplicate)).rejects.toThrow(WorkbookError);
    await expect(readXlsx(mixedCaseDuplicate)).rejects.toThrow(/duplicate worksheet targets/i);

    const distinctSheets = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/><sheet name="S2" sheetId="2" r:id="rId2"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/>',
      [
        { name: "xl/worksheets/sheet1.xml", xml: SIMPLE_SHEET_XML },
        { name: "xl/worksheets/sheet2.xml", xml: SIMPLE_SHEET_XML },
      ],
    );
    const workbook = await readXlsx(distinctSheets);
    expect(workbook.sheets).toHaveLength(2);
  });

  it.each(["../xl/worksheets/sheet1.xml", "xl/worksheets/sheet1.xml", "/xl/sub/../worksheets/sheet1.xml"])(
    "rejects equivalent worksheet targets via %s",
    async (alias) => {
      const archive = makeAliasedXlsx(
        '<sheet name="One" r:id="a"/><sheet name="Two" r:id="b"/>',
        `<Relationship Id="a" Target="worksheets/sheet1.xml"/><Relationship Id="b" Target="${alias}"/>`,
        [{ name: "xl/worksheets/sheet1.xml", xml: SIMPLE_SHEET_XML }],
      );
      await expect(readXlsx(archive)).rejects.toThrow(/duplicate worksheet targets/i);
    },
  );

  it.each([
    "",
    '<Relationship Id="b" Target="missing.xml"/>',
    '<Relationship Id="a" Target="worksheets/sheet1.xml"/>',
    '<Relationship Id="b" TargetMode="External" Target="worksheets/sheet1.xml"/>',
  ])("fails instead of returning a partial workbook for invalid relationships %s", async (extra) => {
    const archive = makeAliasedXlsx(
      '<sheet name="One" r:id="a"/><sheet name="Two" r:id="b"/>',
      `<Relationship Id="a" Target="worksheets/sheet1.xml"/>${extra}`,
      [{ name: "xl/worksheets/sheet1.xml", xml: SIMPLE_SHEET_XML }],
    );
    await expect(readXlsx(archive)).rejects.toThrow(WorkbookError);
  });

  it("reads IBKR rows a bounded number of times and preserves multi-section outputs", () => {
    let reads = 0;
    const rows = new Proxy(buildIbkrMultiSectionRows(2500, 1), {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads++;
        return Reflect.get(target, key, receiver);
      },
    });
    const result = parseCapitalRows(rows, "Interactive Brokers", "ibkr-large.csv");
    expect(result.dialect).toBe("ibkr");
    expect(result.capitalLots).toHaveLength(2500);
    expect(reads).toBeLessThan(20 * rows.length);

    const interleaved = [
      ["Trades", "Header", "Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
      ["Crypto", "Header", "Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Box"],
      ["Trades", "Data", "AAPL", "2024-01-02", "2025-05-01", "1500.00", "1000.00", "Box D"],
      ["Crypto", "Data", "BTC", "2024-01-02", "2025-05-01", "2500.00", "2000.00", "Box J"],
      ["Trades", "Total", "Total", "", "", "1500.00", "1000.00", ""],
      ["Trades", "Header", "Symbol", "Short-Term Gain/Loss", "Long-Term Gain/Loss", "Proceeds", "Cost Basis"],
      ["Trades", "Data", "IGNORED", "100.00", "0.00", "500.00", "400.00"],
    ];
    const parsedInterleaved = parseCapitalRows(interleaved, "Interactive Brokers", "ibkr-mixed.csv");
    expect(parsedInterleaved.capitalLots).toHaveLength(2);
    const repeated = parseCapitalRows([...interleaved, interleaved[0]!, interleaved[2]!], "Interactive Brokers");
    expect(repeated.capitalLots.map((lot) => lot.source)).toEqual(["1099-b", "crypto", "1099-b"]);
    expect(new Set(repeated.capitalLots.map((lot) => lot.id)).size).toBe(3);
    expect(parsedInterleaved.capitalLots[0]?.source).toBe("1099-b");
    expect(parsedInterleaved.capitalLots[1]?.source).toBe("crypto");
    expect(parsedInterleaved.warnings.some((w) => w.includes("skipped a total row"))).toBe(true);
  });

  it("enforces CSV row, column, cell, field-length, byte, and rowBudget limits incrementally", () => {
    expect(() => readCsv("a,b\n1,2\n3,4", { bounds: { maxRows: 2 } })).toThrow(ParserLimitError);
    expect(() => readCsv("a,b,c", { bounds: { maxCols: 2 } })).toThrow(ParserLimitError);
    expect(() => readCsv("a,b\nc,d", { bounds: { maxCells: 3 } })).toThrow(ParserLimitError);
    expect(() => readCsv("abcdef", { bounds: { maxFieldChars: 5 } })).toThrow(ParserLimitError);
    expect(() => readCsv("a,b\nc,d", { bounds: { maxInputBytes: 4 } })).toThrow(ParserLimitError);

    const budget = { max: 2, used: 0 };
    expect(() => readCsv("a\nb\nc", { rowBudget: budget })).toThrow(IngestRowLimitError);
    expect(budget.used).toBe(3);

    const okBudget = { max: 2, used: 0 };
    expect(readCsv("a,b\nc,d", { bounds: { maxRows: 2, maxCols: 2, maxCells: 4, maxFieldChars: 2 }, rowBudget: okBudget })).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
    expect(okBudget.used).toBe(2);
  });

  it("fuzzes readCsv bounds invariants with fast-check", () => {
    const safeCell = fc.string({ unit: fc.constantFrom("a", "b", "1", "2", " "), minLength: 1, maxLength: 6 }).map((s) => s.trim() || "x");
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 6 }),
        fc.integer({ min: 1, max: 6 }),
        fc.array(fc.array(safeCell, { minLength: 1, maxLength: 6 }), { minLength: 1, maxLength: 8 }),
        (maxRows, maxCols, matrix) => {
          const csv = matrix.map((r) => r.join(",")).join("\n");
          const exceedsRow = matrix.length > maxRows;
          const exceedsCol = matrix.some((r) => r.length > maxCols);
          if (exceedsRow || exceedsCol) {
            expect(() => readCsv(csv, { bounds: { maxRows, maxCols } })).toThrow(ParserLimitError);
          } else {
            const parsed = readCsv(csv, { bounds: { maxRows, maxCols } });
            expect(parsed).toEqual(matrix);
          }
        },
      ),
      { numRuns: 60 },
    );
  });

  it("enforces TXF byte, record, field-count, and rowBudget limits incrementally", () => {
    const rec = txfRecord(321, ["PAAPL", "D01/05/2025", "D06/10/2025", "$100.00", "$150.00"]);
    const twoRecords = txfFile([rec, rec]);
    expect(parseTxf(txfFile([rec], "\r\n"), { bounds: { maxRows: 1 } }).capitalLots).toHaveLength(1);
    expect(() => parseTxf(twoRecords, { bounds: { maxRows: 1 } })).toThrow(ParserLimitError);

    expect(() => parseTxf(twoRecords, { bounds: { maxTxfRecords: 1 } })).toThrow(ParserLimitError);
    expect(() => parseTxf(twoRecords, { bounds: { maxInputBytes: 20 } })).toThrow(ParserLimitError);

    expect(() => parseTxf(twoRecords.replace("ATest Brokerage", "A".repeat(33)), { bounds: { maxFieldChars: 32 } })).toThrow(
      ParserLimitError,
    );
    expect(() => parseTxf(txfFile([rec, rec, rec, rec]), { bounds: { maxRows: 3 } })).toThrow(ParserLimitError);

    const bloatedRecord = txfFile([
      txfRecord(
        321,
        Array.from({ length: 12 }, (_, i) => `PItem ${i}`),
      ),
    ]);
    expect(() => parseTxf(bloatedRecord, { bounds: { maxTxfFieldsPerRecord: 8 } })).toThrow(ParserLimitError);

    const budget = { max: 1, used: 0 };
    expect(() => parseTxf(twoRecords, { rowBudget: budget })).toThrow(IngestRowLimitError);
    expect(budget.used).toBe(2);

    const okBudget = { max: 2, used: 0 };
    const parsed = parseTxf(twoRecords, { bounds: { maxTxfRecords: 2 }, rowBudget: okBudget });
    expect(parsed.capitalLots).toHaveLength(2);
    expect(okBudget.used).toBe(2);
  });

  it("fuzzes parseTxf record and rowBudget caps with fast-check", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 10 }), (recordCount, cap) => {
        const txf = txfFile(
          Array.from({ length: recordCount }, (_, i) => txfRecord(321, [`PLOT${i}`, "D01/10/2025", "D08/10/2025", "$100.00", "$120.00"])),
        );
        if (recordCount > cap) {
          expect(() => parseTxf(txf, { bounds: { maxTxfRecords: cap } })).toThrow(ParserLimitError);
          expect(() => parseTxf(txf, { rowBudget: { max: cap, used: 0 } })).toThrow(IngestRowLimitError);
        } else {
          const budget = { max: cap, used: 0 };
          const res = parseTxf(txf, { bounds: { maxTxfRecords: cap }, rowBudget: budget });
          expect(res.capitalLots).toHaveLength(recordCount);
          expect(budget.used).toBe(recordCount);
        }
      }),
      { numRuns: 40 },
    );
  });

  it("returns parse_failed from validateBrokerCsv, validateBrokerTxf, and validateBrokerRows on oversized or malformed inputs", () => {
    const csv =
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nAAPL,2025-01-01,2025-06-01,150,100\nMSFT,2025-01-02,2025-06-02,250,200";
    const csvOver = validateBrokerCsv(csv, "fidelity", "fidelity.csv", { bounds: { maxRows: 2 } });
    expect(csvOver.ok).toBe(false);
    expect(csvOver.issues.map((i) => i.code)).toEqual(["parse_failed"]);

    const csvBadQuote = validateBrokerCsv('Description,Proceeds,Cost Basis\n"unclosed,100,50', "fidelity", "fidelity.csv");
    expect(csvBadQuote.ok).toBe(false);
    expect(csvBadQuote.issues.map((i) => i.code)).toEqual(["parse_failed"]);

    const rows = [
      ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis"],
      ["AAPL", "2025-01-01", "2025-06-01", "150", "100"],
      ["MSFT", "2025-01-02", "2025-06-02", "250", "200"],
    ];
    const rowsOver = validateBrokerRows(rows, "fidelity", "csv", "fidelity.csv", { bounds: { maxRows: 2 } });
    expect(rowsOver.ok).toBe(false);
    expect(rowsOver.issues.map((i) => i.code)).toEqual(["parse_failed"]);

    const rowsOverBudget = validateBrokerRows(rows, "fidelity", "xlsx", "fidelity.xlsx", { rowBudget: { max: 1, used: 0 } });
    expect(rowsOverBudget.ok).toBe(false);
    expect(rowsOverBudget.issues.map((i) => i.code)).toEqual(["parse_failed"]);

    const txf = txfFile([
      txfRecord(321, ["PAAPL", "D01/05/2025", "D06/10/2025", "$100.00", "$150.00"]),
      txfRecord(321, ["PMSFT", "D01/05/2025", "D06/10/2025", "$200.00", "$250.00"]),
    ]);
    const txfOver = validateBrokerTxf(txf, "vanguard", { bounds: { maxTxfRecords: 1 } });
    expect(txfOver.ok).toBe(false);
    expect(txfOver.issues.map((i) => i.code)).toEqual(["parse_failed"]);
  });

  it("charges physical lines once for both original and duplicate multiline CSV imports", async () => {
    const doc = {
      filename: "fidelity.csv",
      mimeType: "text/csv" as const,
      content: 'Description,Date Acquired,Date Sold,Proceeds,Cost Basis\n"AAPL\nStock",2025-01-01,2025-06-01,150,100',
    };
    const sink = emptySink();
    const budget = { max: 6, used: 0 };
    await importStructuredDocument(doc, 0, sink, budget);
    expect(budget.used).toBe(3);
    await importStructuredDocument(doc, 1, sink, budget);
    expect(budget.used).toBe(6);
    expect(sink.duplicatesDropped).toBe(1);
    await expect(importStructuredDocument(doc, 0, emptySink(), { max: 2, used: 0 })).rejects.toThrow(IngestRowLimitError);
  });

  it("wires rowBudget through importStructuredDocument for CSV and TXF and rethrows IngestRowLimitError directly", async () => {
    const csv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
      "AAPL,2025-01-01,2025-06-01,150.00,100.00",
      "MSFT,2025-01-02,2025-06-02,250.00,200.00",
    ].join("\n");
    const csvBudget = { max: 2, used: 0 };
    await expect(
      importStructuredDocument({ filename: "unknown-broker.csv", mimeType: "text/csv", content: csv }, 0, emptySink(), csvBudget),
    ).rejects.toBeInstanceOf(IngestRowLimitError);

    const exactCsvBudget = { max: 3, used: 0 };
    const sink = emptySink();
    const imported = await importStructuredDocument(
      { filename: "unknown-broker.csv", mimeType: "text/csv", content: csv },
      0,
      sink,
      exactCsvBudget,
    );
    expect(imported).toBe(true);
    expect(sink.capitalLots).toHaveLength(2);
    expect(exactCsvBudget.used).toBe(3);

    const txf = txfFile([
      txfRecord(321, ["PAAPL", "D01/05/2025", "D06/10/2025", "$100.00", "$150.00"]),
      txfRecord(321, ["PMSFT", "D01/05/2025", "D06/10/2025", "$200.00", "$250.00"]),
    ]);
    await expect(
      importStructuredDocument({ filename: "broker.txf", mimeType: "application/x-txf", content: txf }, 0, emptySink(), {
        max: 1,
        used: 0,
      }),
    ).rejects.toBeInstanceOf(IngestRowLimitError);

    expect(parseCapitalCsv(csv, "Broker", "test.csv", { rowBudget: { max: 3, used: 0 } }).capitalLots).toHaveLength(2);
    expect(DEFAULT_PARSER_BOUNDS.maxRows).toBe(100_000);
    expect(DEFAULT_PARSER_BOUNDS.maxCols).toBe(512);
    expect(DEFAULT_PARSER_BOUNDS.maxCells).toBe(2_000_000);
    expect(DEFAULT_PARSER_BOUNDS.maxInputBytes).toBe(64 * 1024 * 1024);
  });

  it("rejects the 110 KB STORE-mode XLSX shared-string amplification fixture before materializing 100M chars", async () => {
    const sharedText = "A".repeat(50_000);
    const rowsXml = Array.from({ length: 2_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="s"><v>0</v></c></row>`).join("");
    const archive = makeZip([
      {
        name: "xl/workbook.xml",
        content:
          '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        method: 0,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
        method: 0,
      },
      {
        name: "xl/sharedStrings.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>${sharedText}</t></si></sst>`,
        method: 0,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
        method: 0,
      },
    ]);

    const start = performance.now();
    await expect(readXlsx(archive)).rejects.toThrow(WorkbookError);
    await expect(parseExcel1099(archive)).rejects.toThrow(WorkbookError);
    expect(performance.now() - start).toBeLessThan(500);

    await expect(
      importStructuredDocument(
        { filename: "amp.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", content: archive },
        0,
        emptySink(),
      ),
    ).rejects.toBeInstanceOf(DocumentImportError);
  });

  it("enforces per-cell character caps across XLSX shared strings, inline strings, and formula strings", async () => {
    const oversized = "X".repeat(MAX_CELL_CHARS + 1);
    const sharedOver = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
      [
        { name: "xl/sharedStrings.xml", xml: `<?xml version="1.0" encoding="UTF-8"?><sst><si><t>${oversized}</t></si></sst>` },
        {
          name: "xl/worksheets/sheet1.xml",
          xml: '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>',
        },
      ],
    );
    await expect(readXlsx(sharedOver)).rejects.toThrow(WorkbookError);

    const inlineOver = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
      [
        {
          name: "xl/worksheets/sheet1.xml",
          xml: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${oversized}</t></is></c></row></sheetData></worksheet>`,
        },
      ],
    );
    await expect(readXlsx(inlineOver)).rejects.toThrow(WorkbookError);

    const formulaOver = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
      [
        {
          name: "xl/worksheets/sheet1.xml",
          xml: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="str"><v>${oversized}</v></c></row></sheetData></worksheet>`,
        },
      ],
    );
    await expect(readXlsx(formulaOver)).rejects.toThrow(WorkbookError);
  });

  it("enforces shared workbook cell and character budgets across multiple XLSX sheets", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 2, max: 4 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 1, max: 12 }),
        async (sheetCount, cellsPerSheet, maxCells) => {
          const sheetsXml = Array.from(
            { length: sheetCount },
            (_, i) => `<sheet name="S${i + 1}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`,
          ).join("");
          const relsXml = Array.from(
            { length: sheetCount },
            (_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`,
          ).join("");
          const rowCells = Array.from(
            { length: cellsPerSheet },
            (_, c) => `<c r="${String.fromCharCode(65 + c)}1" t="s"><v>0</v></c>`,
          ).join("");
          const parts = [
            { name: "xl/sharedStrings.xml", xml: '<?xml version="1.0" encoding="UTF-8"?><sst><si><t>ABCD</t></si></sst>' },
            ...Array.from({ length: sheetCount }, (_, i) => ({
              name: `xl/worksheets/sheet${i + 1}.xml`,
              xml: `<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1">${rowCells}</row></sheetData></worksheet>`,
            })),
          ];
          const archive = makeAliasedXlsx(sheetsXml, relsXml, parts);
          const totalCells = sheetCount * cellsPerSheet;
          if (totalCells > maxCells) {
            await expect(readXlsx(archive, { workbookBudget: createWorkbookBudget(maxCells, 10_000, 64) })).rejects.toThrow(WorkbookError);
          } else {
            const budget = createWorkbookBudget(maxCells, 10_000, 64);
            const wb = await readXlsx(archive, { workbookBudget: budget });
            expect(wb.sheets).toHaveLength(sheetCount);
            expect(budget.cells).toBe(totalCells);
            expect(budget.chars).toBe(totalCells * 4);
            await expect(readXlsx(archive, { workbookBudget: createWorkbookBudget(maxCells, totalCells * 4 - 1, 64) })).rejects.toThrow(
              WorkbookError,
            );
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("reuses pre-normalized shared strings in cellText without rerunning regex replacement", async () => {
    const archive = makeAliasedXlsx(
      '<sheet name="S1" sheetId="1" r:id="rId1"/>',
      '<Relationship Id="rId1" Target="worksheets/sheet1.xml"/>',
      [
        { name: "xl/sharedStrings.xml", xml: '<?xml version="1.0" encoding="UTF-8"?><sst><si><t>  Alpha   Fund\nInc  </t></si></sst>' },
        {
          name: "xl/worksheets/sheet1.xml",
          xml: '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>0</v></c></row></sheetData></worksheet>',
        },
      ],
    );
    const wb = await readXlsx(archive);
    const cellA = wb.sheets[0]?.rows[0]?.[0];
    const cellB = wb.sheets[0]?.rows[0]?.[1];
    expect(cellA).toBe(cellB);
    const replaceSpy = vi.spyOn(String.prototype, "replace");
    try {
      expect(cellText(cellA, false)).toBe("Alpha Fund Inc");
      expect(cellText(cellB, false)).toBe("Alpha Fund Inc");
      expect(replaceSpy).not.toHaveBeenCalled();
    } finally {
      replaceSpy.mockRestore();
    }
  });
});
