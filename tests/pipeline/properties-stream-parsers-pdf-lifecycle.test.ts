import { deflateRawSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import type { IncomeIdentities } from "../../src/parsers/income-identity.js";
import { IngestRowLimitError, type RowBudget } from "../../src/parsers/row-limit.js";
import { WorkbookError } from "../../src/parsers/workbook.js";
import { readXlsx, streamXlsx } from "../../src/parsers/xlsx.js";
import { createZipBudget } from "../../src/parsers/zip.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { prepareAndRunPages } from "../../src/pipeline/stream-stage.js";
import { contentDigest } from "../../src/pipeline/structured-import.js";
import { toBase64, toBase64Chunked } from "../../src/redaction/encoding.js";
import { renderPageImageFromTriageImages } from "../../src/server/ingest/triage-images.js";
import { CapitalLotSchema } from "../../src/tax/core/schemas.js";

function buildTestZip(entries: [string, string][]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  const crcTable = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crcTable[i] = c >>> 0;
  }
  const crc32 = (b: Buffer): number => {
    let c = 0xffffffff;
    for (let i = 0; i < b.length; i++) c = (crcTable[(c ^ (b[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const raw = Buffer.from(data, "utf8");
    const comp = deflateRawSync(raw);
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    parts.push(lh, nameBuf, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cd, eocd]));
}

function buildMultiSheetXlsx(): Uint8Array {
  return buildTestZip([
    [
      "xl/workbook.xml",
      '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/><sheet name="1099-B" sheetId="2" r:id="rId2"/></sheets></workbook>',
    ],
    [
      "xl/_rels/workbook.xml.rels",
      '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
    ],
    [
      "xl/sharedStrings.xml",
      '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="4" uniqueCount="4"><si><t>Description</t></si><si><t>10 sh ACME</t></si><si><t>Long-Term</t></si><si><t>Account 12345678</t></si></sst>',
    ],
    [
      "xl/worksheets/sheet1.xml",
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>3</v></c></row></sheetData></worksheet>',
    ],
    [
      "xl/worksheets/sheet2.xml",
      '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="inlineStr"><is><t>Date Acquired</t></is></c><c r="C1" t="inlineStr"><is><t>Date Sold</t></is></c><c r="D1" t="inlineStr"><is><t>Proceeds</t></is></c><c r="E1" t="inlineStr"><is><t>Cost Basis</t></is></c><c r="F1" t="inlineStr"><is><t>Term</t></is></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>1</v></c><c r="B2" t="inlineStr"><is><t>01/15/2023</t></is></c><c r="C2" t="inlineStr"><is><t>06/20/2025</t></is></c><c r="D2"><v>1500.50</v></c><c r="E2"><v>1000.25</v></c><c r="F2" t="s"><v>2</v></c></row>' +
        "</sheetData></worksheet>",
    ],
  ]);
}

describe("toBase64 and toBase64Chunked", () => {
  it("matches Buffer.toString('base64') across edge sizes and non-zero byteOffset views", () => {
    for (const size of [0, 1, 2, 3, 4, 15, 16, 17, 16383, 16384, 16385, 65537]) {
      const bytes = new Uint8Array(size);
      for (let i = 0; i < size; i++) bytes[i] = (i * 73 + 19) & 0xff;
      const expected = Buffer.from(bytes).toString("base64");
      expect(toBase64(bytes)).toBe(expected);
      expect(toBase64Chunked(bytes)).toBe(expected);
    }
    const backing = new Uint8Array(1024);
    for (let i = 0; i < backing.length; i++) backing[i] = i & 0xff;
    const slice = backing.subarray(13, 517);
    const expectedSlice = Buffer.from(backing.buffer, slice.byteOffset, slice.byteLength).toString("base64");
    expect(toBase64(slice)).toBe(expectedSlice);
    expect(toBase64Chunked(slice)).toBe(expectedSlice);
  });

  it("matches Buffer.toString('base64') on a 1 MB buffer", () => {
    const buf = new Uint8Array(1024 * 1024);
    for (let i = 0; i < buf.length; i += 997) buf[i] = (i >> 4) & 0xff;
    expect(toBase64(buf)).toBe(Buffer.from(buf).toString("base64"));
  });
});

describe("contentDigest", () => {
  it("normalizes UTF-8 BOM and CRLF line endings and hashes subarray views accurately", async () => {
    const lf = await contentDigest("a,b\n1,2\n");
    const crlf = await contentDigest("a,b\r\n1,2\r\n");
    const bomCrlf = await contentDigest("\ufeffa,b\r\n1,2\r\n");
    expect(crlf).toBe(lf);
    expect(bomCrlf).toBe(lf);
    expect(lf.startsWith("8:")).toBe(true);

    const backing = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7]);
    const view = backing.subarray(2, 6);
    const copy = new Uint8Array([2, 3, 4, 5]);
    expect(await contentDigest(view)).toBe(await contentDigest(copy));
    expect(await contentDigest(view)).not.toBe(await contentDigest(backing));
  });
});

describe("streaming XLSX reader and parser", () => {
  it("matches readXlsx sheet-by-sheet and parses lots via streaming", async () => {
    const xlsx = buildMultiSheetXlsx();
    const materialized = await readXlsx(xlsx);
    const streamed: Array<{ name: string; rows: Array<Array<unknown>> }> = [];
    let active: { name: string; rows: Array<Array<unknown>> } | undefined;
    await streamXlsx(
      xlsx,
      {},
      {
        onSheetStart({ name }) {
          active = { name, rows: [] };
          streamed.push(active);
        },
        onRow(rowIndex, cells) {
          if (active) active.rows[rowIndex] = [...cells];
        },
      },
    );
    expect(streamed.map((s) => s.name)).toEqual(materialized.sheets.map((s) => s.name));
    for (let i = 0; i < materialized.sheets.length; i++) {
      expect(streamed[i]?.rows).toEqual(materialized.sheets[i]?.rows);
    }

    const parsed = await parseExcel1099(xlsx, { broker: "Acme", filename: "multi.xlsx" });
    expect(parsed.capitalLots.length).toBe(1);
    expect(parsed.capitalLots[0]?.description).toBe("10 sh ACME");
    expect(parsed.capitalLots[0]?.proceedsCents).toBe(150050);
    expect(parsed.capitalLots[0]?.costBasisCents).toBe(100025);
    expect(parsed.capitalLots[0]?.term).toBe("long");
  });

  it("enforces ZIP budgets during streaming XLSX open", async () => {
    const xlsx = buildMultiSheetXlsx();
    const tightBudget = createZipBudget(10, 64);
    await expect(parseExcel1099(xlsx, { broker: "Acme", filename: "multi.xlsx", zipBudget: tightBudget })).rejects.toThrow(WorkbookError);
  });
});

describe("streaming CSV parser and direct lot validation", () => {
  it("matches parseCapitalRows output and CapitalLotSchema validation across 500 lots", () => {
    const lines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term"];
    for (let i = 0; i < 500; i++) {
      lines.push(
        `10 sh WIDGET ${i},01/10/2024,05/12/2025,${(1000 + i).toFixed(2)},${(800 + i).toFixed(2)},${i % 10 === 0 ? "12.50" : "0.00"},${i % 2 === 0 ? "Long-Term" : "Short-Term"}`,
      );
    }
    const csv = lines.join("\n");
    const streamed = parseCapitalCsv(csv, "TestBroker", "lots.csv");
    const rows = lines.map((line) => line.split(","));
    const materialized = parseCapitalRows(rows, "TestBroker", "lots.csv");
    expect(streamed.capitalLots).toEqual(materialized.capitalLots);
    expect(streamed.warnings).toEqual(materialized.warnings);
    for (const lot of streamed.capitalLots) {
      expect(CapitalLotSchema.parse(lot)).toEqual(lot);
    }
  });

  it("matches parseCapitalRows when a consolidated 1099-DIV section appears after >32 1099-B rows", () => {
    const lines = ["1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term"];
    for (let i = 0; i < 40; i++) {
      lines.push(`1099-B,10 sh ACME ${i},01/10/2024,05/12/2025,${(500 + i).toFixed(2)},${(400 + i).toFixed(2)},Long-Term`);
    }
    lines.push("1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV");
    lines.push("1099-DIV,TestBroker,250.00,150.00");
    const csv = lines.join("\n");
    const streamed = parseCapitalCsv(csv, "TestBroker", "consolidated.csv");
    const materialized = parseCapitalRows(readCsv(csv), "TestBroker", "consolidated.csv");
    expect(streamed).toEqual(materialized);
    expect(streamed.capitalLots.length).toBe(40);
    expect(streamed.form1099Divs?.length).toBe(1);
    expect(streamed.form1099Divs?.[0]?.box1aOrdinaryDividendsCents).toBe(25000);
  });

  it("matches parseCapitalRows when blank-box rows precede a 1099-DA box after row 32", () => {
    const lines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Form 8949 Box"];
    lines.push("0.5 BTC,01/10/2024,05/12/2025,,1000.00,Long-Term,");
    for (let i = 0; i < 35; i++) {
      lines.push(`0.1 ETH ${i},01/10/2024,05/12/2025,200.00,,Long-Term,`);
    }
    lines.push("1.0 SOL,01/10/2024,05/12/2025,300.00,150.00,Long-Term,J");
    const csv = lines.join("\n");
    const streamed = parseCapitalCsv(csv, "Broker", "mixed.csv");
    const materialized = parseCapitalRows(readCsv(csv), "Broker", "mixed.csv");
    expect(streamed).toEqual(materialized);
    expect(streamed.capitalLots.every((lot) => lot.source === "crypto")).toBe(true);
  });

  it("preserves quoted multiline fields, UTF-8 BOM, CRLF, and trailing rows without final newline", () => {
    const lines = [
      "\ufeffDescription,Date Acquired,Date Sold,Proceeds,Cost Basis,Term",
      '"10 sh ""ACME""\r\nSeries A",01/10/2024,05/12/2025,1200.00,1000.00,Long-Term',
    ];
    for (let i = 0; i < 35; i++) {
      lines.push(`5 sh BETA ${i},02/01/2024,06/01/2025,500.00,400.00,Long-Term`);
    }
    const csv = lines.join("\r\n");
    const streamed = parseCapitalCsv(csv, "TestBroker", "multiline.csv");
    const materialized = parseCapitalRows(readCsv(csv), "TestBroker", "multiline.csv");
    expect(streamed).toEqual(materialized);
    expect(streamed.capitalLots[0]?.description).toBe('10 sh "ACME"\r\nSeries A');
    expect(streamed.capitalLots.length).toBe(36);
  });

  it("matches parseCapitalRows for large IBKR multi-section CSVs with exact warning order and rowBudget", () => {
    const lines = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers LLC",
      'Statement,Data,Period,"January 1, 2025 - December 31, 2025"',
      "Account Information,Header,Field Name,Field Value",
      "Account Information,Data,Account,U7654321",
      "Trades,Header,DataDiscriminator,Asset Category,Currency,Symbol,Date/Time,Quantity,T. Price,C. Price,Proceeds,Comm/Fee,Basis,Realized P/L,MTM P/L,Code",
    ];
    for (let i = 0; i < 200; i++) {
      const proceeds = (1000 + i).toFixed(2);
      const basis = i === 0 ? "-800.00" : (800 + i).toFixed(2);
      const pl = i === 0 ? (1000 - 1 - 800).toFixed(2) : "199.00";
      lines.push(`Trades,Data,Order,Stocks,USD,AAPL,"2025-06-15, 10:30:00",-10,100.00,101.00,${proceeds},-1.00,${basis},${pl},0.00,C`);
    }
    lines.push('Trades,Data,Order,Stocks,EUR,SAP,"2025-07-01, 09:00:00",-5,100.00,101.00,500.00,-1.00,400.00,99.00,0.00,C');
    lines.push("Trades,Total,Stocks,USD,,,,,,,200000.00,-200.00,160000.00,39800.00,0.00,");
    lines.push("Dividends,Header,Currency,Date,Description,Amount");
    lines.push("Dividends,Data,USD,2025-03-15,AAPL Cash Dividend,325.50");
    lines.push("Interest,Header,Currency,Date,Description,Amount");
    lines.push("Interest,Data,USD,2025-04-05,USD Credit Interest,42.25");
    lines.push("Withholding Tax,Header,Currency,Date,Description,Amount,Code");
    lines.push("Withholding Tax,Data,USD,2025-03-15,AAPL Cash Dividend - US Tax,-32.55,");

    const csv = lines.join("\n");
    const streamIdentities: IncomeIdentities = new WeakMap();
    const rowIdentities: IncomeIdentities = new WeakMap();
    const exactBudget: RowBudget = { max: lines.length, used: 0 };
    const streamed = parseCapitalCsv(csv, "Interactive Brokers", "ibkr-large.csv", {
      incomeIdentities: streamIdentities,
      rowBudget: exactBudget,
    });
    const materialized = parseCapitalRows(readCsv(csv), "Interactive Brokers", "ibkr-large.csv", { incomeIdentities: rowIdentities });

    expect(streamed).toEqual(materialized);
    expect(exactBudget.used).toBe(lines.length);
    expect(streamed.capitalLots.length).toBe(200);
    expect(streamed.warnings[0]).toContain("negative cost basis");
    expect(streamed.warnings[streamed.warnings.length - 1]).toContain("non-USD (EUR)");
    const div = streamed.form1099Divs?.[0];
    const matDiv = materialized.form1099Divs?.[0];
    expect(div ? streamIdentities.get(div) : undefined).toEqual(matDiv ? rowIdentities.get(matDiv) : undefined);

    const tightBudget: RowBudget = { max: lines.length - 1, used: 0 };
    expect(() => parseCapitalCsv(csv, "Interactive Brokers", "ibkr-large.csv", { rowBudget: tightBudget })).toThrow(IngestRowLimitError);
  });

  it("matches parseCapitalRows for Consolidated 1099 with late 1099-DIV, repeated 1099-B headers, warning order, and rowBudget", () => {
    const lines = ["1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered"];
    for (let i = 0; i < 60; i++) {
      lines.push(`1099-B,10 sh ACME ${i},01/10/2024,05/12/2025,${(500 + i).toFixed(2)},${(400 + i).toFixed(2)},Long-Term,Yes`);
    }
    lines.push("1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Covered");
    lines.push("1099-B,Total,,,30000.00,24000.00,,");
    for (let i = 60; i < 120; i++) {
      lines.push(`1099-B,10 sh ACME ${i},01/10/2024,05/12/2025,${(500 + i).toFixed(2)},${(400 + i).toFixed(2)},Long-Term,Yes`);
    }
    lines.push("1099-DIV,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,ORDINARY DIV,QUALIFIED DIV,NON DIVIDEND DIST");
    lines.push("1099-DIV,2025,TestBroker,99887766,250.00,150.00,12.00");
    lines.push("1099-INT,TAX YEAR,PAYER NAME 1,ACCOUNT NUMBER,INT INCOME");
    lines.push("1099-INT,2025,TestBroker,99887766,75.00");

    const csv = lines.join("\n");
    const streamIdentities: IncomeIdentities = new WeakMap();
    const rowIdentities: IncomeIdentities = new WeakMap();
    const exactBudget: RowBudget = { max: lines.length, used: 0 };
    const streamed = parseCapitalCsv(csv, "TestBroker", "consolidated-late.csv", {
      incomeIdentities: streamIdentities,
      rowBudget: exactBudget,
    });
    const materialized = parseCapitalRows(readCsv(csv), "TestBroker", "consolidated-late.csv", { incomeIdentities: rowIdentities });

    expect(streamed).toEqual(materialized);
    expect(exactBudget.used).toBe(lines.length);
    expect(streamed.capitalLots.length).toBe(120);
    expect(streamed.warnings[0]).toContain('unsupported 1099-DIV column "NON DIVIDEND DIST"');
    expect(streamed.warnings[1]).toContain("skipped a total row");
    const div = streamed.form1099Divs?.[0];
    const matDiv = materialized.form1099Divs?.[0];
    expect(div ? streamIdentities.get(div) : undefined).toEqual(matDiv ? rowIdentities.get(matDiv) : undefined);

    const tightBudget: RowBudget = { max: lines.length - 1, used: 0 };
    expect(() => parseCapitalCsv(csv, "TestBroker", "consolidated-late.csv", { rowBudget: tightBudget })).toThrow(IngestRowLimitError);
  });

  it("enforces rowBudget without double counting on late 1099-DA blank-box fallbacks across standard, IBKR, and Consolidated CSVs", () => {
    const standardLines = ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Form 8949 Box"];
    standardLines.push("0.5 BTC,01/10/2024,05/12/2025,,1000.00,Long-Term,");
    for (let i = 0; i < 40; i++) standardLines.push(`0.1 ETH ${i},01/10/2024,05/12/2025,200.00,,Long-Term,`);
    standardLines.push("1.0 SOL,01/10/2024,05/12/2025,300.00,150.00,Long-Term,J");
    const standardCsv = standardLines.join("\n");
    const standardBudget: RowBudget = { max: standardLines.length, used: 0 };
    const standardStreamed = parseCapitalCsv(standardCsv, "Broker", "late-da.csv", { rowBudget: standardBudget });
    expect(standardStreamed).toEqual(parseCapitalRows(readCsv(standardCsv), "Broker", "late-da.csv"));
    expect(standardBudget.used).toBe(standardLines.length);
    expect(standardStreamed.capitalLots.every((lot) => lot.source === "crypto")).toBe(true);

    const ibkrLines = [
      "Statement,Header,Field Name,Field Value",
      "Statement,Data,BrokerName,Interactive Brokers LLC",
      "Trades,Header,Currency,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Form 8949 Box",
      "Trades,Data,USD,0.5 BTC,01/10/2024,05/12/2025,,1000.00,Long-Term,",
    ];
    for (let i = 0; i < 40; i++) ibkrLines.push(`Trades,Data,USD,0.1 ETH ${i},01/10/2024,05/12/2025,200.00,,Long-Term,`);
    ibkrLines.push("Trades,Data,USD,1.0 SOL,01/10/2024,05/12/2025,300.00,150.00,Long-Term,J");
    const ibkrCsv = ibkrLines.join("\n");
    const ibkrBudget: RowBudget = { max: ibkrLines.length, used: 0 };
    const ibkrStreamed = parseCapitalCsv(ibkrCsv, "Interactive Brokers", "ibkr-da.csv", { rowBudget: ibkrBudget });
    expect(ibkrStreamed).toEqual(parseCapitalRows(readCsv(ibkrCsv), "Interactive Brokers", "ibkr-da.csv"));
    expect(ibkrBudget.used).toBe(ibkrLines.length);
    expect(ibkrStreamed.capitalLots.every((lot) => lot.source === "crypto")).toBe(true);

    const consLines = [
      "1099-DIV,PAYER NAME 1,ORDINARY DIV,QUALIFIED DIV",
      "1099-DIV,Broker,100.00,50.00",
      "1099-B,Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Form 8949 Box",
      "1099-B,0.5 BTC,01/10/2024,05/12/2025,,1000.00,Long-Term,",
    ];
    for (let i = 0; i < 40; i++) consLines.push(`1099-B,0.1 ETH ${i},01/10/2024,05/12/2025,200.00,,Long-Term,`);
    consLines.push("1099-B,1.0 SOL,01/10/2024,05/12/2025,300.00,150.00,Long-Term,J");
    const consCsv = consLines.join("\n");
    const consBudget: RowBudget = { max: consLines.length, used: 0 };
    const consStreamed = parseCapitalCsv(consCsv, "Broker", "cons-da.csv", { rowBudget: consBudget });
    expect(consStreamed).toEqual(parseCapitalRows(readCsv(consCsv), "Broker", "cons-da.csv"));
    expect(consBudget.used).toBe(consLines.length);
    expect(consStreamed.capitalLots.every((lot) => lot.source === "crypto")).toBe(true);
  });
});

describe("bounded native PDF lifecycle and index-keyed triage images", () => {
  it("releases PDF handles on close and after prepareAndRunPages completion", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]).drawText("Page 1", { x: 20, y: 150, size: 12 });
    doc.addPage([200, 200]).drawText("Page 2", { x: 20, y: 150, size: 12 });
    const bytes = await doc.save();

    const handle = await openNativePdf(bytes, 10);
    expect(handle.pageCount).toBe(2);
    const firstPageUrl = await handle.pageUrl(0);
    expect(firstPageUrl.startsWith("data:application/pdf;base64,")).toBe(true);
    handle.close?.();
    await expect(handle.pageUrl(0)).rejects.toThrow("pdf_page_count_unreadable");

    const fetchImpl: typeof fetch = async () =>
      Response.json({
        choices: [
          { finish_reason: "stop", message: { content: JSON.stringify({ pageKind: "noise", taxYear: 2025, legibility: "clear" }) } },
        ],
        usage: { cost: 0 },
      });
    const config = {
      apiKey: "stub",

      fetchImpl,
    };
    const ran = await prepareAndRunPages({
      documents: [{ filename: "two.pdf", mimeType: "application/pdf", content: bytes, uploadIndex: 0 }],
      caseId: "case-lifecycle",
      taxYear: 2025,
      deps: { concurrency: 2, decisionsConfig: config, extractorConfig: config },
      structured: {
        capitalLots: [],
        structured1099Ints: [],
        structured1099Divs: [],
        txfRecordCounts: new Map(),
        duplicatesDropped: 0,
        importWarnings: [],
      },
    });
    expect(ran.work.length).toBe(2);
    for (const item of ran.work) expect(item.nativePdf).toBeUndefined();
  });

  it("looks up triage images by document index without retaining raw PDF bytes", async () => {
    const triageImages = new Map<number, Map<number, string>>([
      [
        0,
        new Map([
          [0, "data:image/png;base64,AAA"],
          [1, "data:image/png;base64,BBB"],
        ]),
      ],
      [2, new Map([[0, "data:image/png;base64,CCC"]])],
    ]);
    const render = renderPageImageFromTriageImages(triageImages);
    expect(await render(0, 0)).toBe("data:image/png;base64,AAA");
    expect(await render(0, 1)).toBe("data:image/png;base64,BBB");
    expect(await render(2, 0)).toBe("data:image/png;base64,CCC");
    expect(await render(1, 0)).toBeNull();
  });
});

describe("broker stream routing and totals", () => {
  it.each([0, 31, 65])("prioritizes consolidated records after %i unrelated rows", (n) => {
    const lines = [
      "Interest,Header,Currency,Amount",
      "Interest,Data,USD,bad",
      ...Array(n).fill("note"),
      "1099-INT,Account Number,Payer,Int Income",
      "1099-INT,TEST12345,Example,10.04",
    ];
    const identities: IncomeIdentities = new WeakMap();
    const result = parseCapitalCsv(lines.join("\n"), "Example", "", { incomeIdentities: identities });
    const income = result.form1099Ints?.[0];
    expect(income?.box1InterestCents).toBe(1004);
    expect(income && identities.get(income)).toMatchObject({ account: "test12345", payer: "example" });
    expect(result.warnings).toEqual([]);
  });

  it.each([1, 10000])("nets %i IBKR credits with offsetting dividend withholding", (n) => {
    const lines = [
      "Interest,Header,Currency,Amount",
      ...Array(n).fill("Interest,Data,USD,0.01"),
      "Withholding Tax,Header,Description,Amount",
      "Withholding Tax,Data,Dividend,-3.01",
      "Withholding Tax,Data,Dividend,3.01",
      "Withholding Tax,Data,Other,-1.02",
    ];
    const result = parseCapitalCsv(lines.join("\n"), "Example");
    expect(result.form1099Ints?.[0]?.box1InterestCents).toBe(n);
    expect(result.form1099Divs?.[0]?.box4FedWithheldCents).toBe(102);
  });

  it.each(["Trades,Header,", "1099-B,", ""])("resolves a digital box before a blank basis under %s", (prefix) => {
    const data = prefix.replace("Header", "Data");
    const lines = [
      `${prefix}Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term,Form 8949 Box`,
      `${data}SOL,01/10/2024,05/12/2025,300.00,150.00,Long-Term,J`,
      `${data}ETH,01/10/2024,05/12/2025,200.00,,Long-Term,`,
    ];
    if (prefix === "1099-B,") lines.push("1099-INT,Account Number,Payer,Int Income");
    const result = parseCapitalCsv(lines.join("\n"), "Example");
    expect(result.capitalLots.map((lot) => lot.source)).toEqual(["crypto", "crypto"]);
    expect(() => parseCapitalCsv([...lines.slice(0, 2), `${data}ETH`, ...lines.slice(3)].join("\n"), "Example")).toThrow(
      "CSV record 3: unexpected column count",
    );
  });
});
