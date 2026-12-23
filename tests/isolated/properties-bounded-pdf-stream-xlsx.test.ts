import { deflateRawSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { WorkbookError } from "../../src/parsers/workbook-core.js";
import { readXlsx, streamXlsx } from "../../src/parsers/xlsx.js";
import { createXmlScanner, decodeXmlText, MAX_XML_DEPTH, scanXml } from "../../src/parsers/xlsx-xml.js";
import { openZipReader, ZipSafetyError } from "../../src/parsers/zip.js";
import { crc32 } from "../../src/parsers/zip-inflate.js";
import * as nativePdfPages from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { prepareAndRunPages } from "../../src/pipeline/stream-stage.js";
import { runProperty } from "../helpers/property-harness.js";

interface ZipBuildEntry {
  name: string;
  data: Uint8Array;
  method?: 0 | 8;
  crcOverride?: number;
  sizeOverride?: number;
}

function buildZip(entries: readonly ZipBuildEntry[]): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const method = entry.method ?? 8;
    const nameBuf = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data);
    const payload = method === 0 ? raw : deflateRawSync(raw);
    const crc = entry.crcOverride ?? crc32(raw);
    const declaredSize = entry.sizeOverride ?? raw.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(payload.length, 18);
    lh.writeUInt32LE(declaredSize, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    parts.push(lh, nameBuf, payload);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(payload.length, 20);
    ch.writeUInt32LE(declaredSize, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    central.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + payload.length;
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

function buildXlsxWithSheetXml(
  sheetXml: string | Uint8Array,
  overrides: { method?: 0 | 8; crcOverride?: number; sizeOverride?: number } = {},
): Uint8Array {
  const sheetBytes = typeof sheetXml === "string" ? Buffer.from(sheetXml, "utf8") : sheetXml;
  return buildZip([
    {
      name: "xl/workbook.xml",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>',
        "utf8",
      ),
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      data: Buffer.from(
        '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
        "utf8",
      ),
    },
    { name: "xl/worksheets/sheet1.xml", data: sheetBytes, ...overrides },
  ]);
}

async function buildSamplePdf(pages: number, label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    doc.addPage([200, 200]).drawText(`${label} page ${i + 1}`, { x: 20, y: 150, size: 12 });
  }
  return doc.save();
}

function emptyStructuredSink() {
  return {
    capitalLots: [],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map<string, number>(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
}

describe("bounded open PDF handles and immediate per-document release", () => {
  it("caps simultaneously open PDF handles across an 8-PDF batch while preserving concurrent extraction and deterministic span order", async () => {
    const pdfBytes = await Promise.all(Array.from({ length: 8 }, (_, idx) => buildSamplePdf(2, `Doc ${idx + 1}`)));
    const events: string[] = [];
    let openCount = 0;
    let peakOpen = 0;
    let openSeq = 0;
    const origOpen = nativePdfPages.openNativePdf;
    const spy = vi.spyOn(nativePdfPages, "openNativePdf").mockImplementation(async (...args) => {
      const id = ++openSeq;
      const handle = await origOpen(...args);
      openCount++;
      peakOpen = Math.max(peakOpen, openCount);
      events.push(`open:${id}`);
      const origClose = handle.close;
      let closed = false;
      return {
        ...handle,
        close: () => {
          if (closed) return;
          closed = true;
          openCount--;
          events.push(`close:${id}`);
          origClose?.();
        },
      };
    });

    let inFlight = 0;
    let maxInFlight = 0;
    const pageSpans: string[] = [];
    const fetchImpl: typeof fetch = async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight--;
      return Response.json({
        choices: [
          { finish_reason: "stop", message: { content: JSON.stringify({ pageKind: "noise", taxYear: 2025, legibility: "clear" }) } },
        ],
        usage: { cost: 0 },
      });
    };
    const config = { apiKey: "stub", fetchImpl };

    try {
      const ran = await prepareAndRunPages({
        documents: pdfBytes.map((content, uploadIndex) => ({
          filename: `statement-${uploadIndex + 1}.pdf`,
          mimeType: "application/pdf" as const,
          content,
          uploadIndex,
        })),
        caseId: "bounded-8-pdf",
        taxYear: 2025,
        deps: {
          concurrency: 4,
          maxOpenPdfDocuments: 2,
          decisionsConfig: config,
          extractorConfig: config,
          trace: (span) => {
            if (span.name === "page" && span.pageKey) pageSpans.push(span.pageKey);
          },
        },
        structured: emptyStructuredSink(),
      });

      expect(ran.work).toHaveLength(16);
      expect(ran.results).toHaveLength(16);
      expect(peakOpen).toBe(2);
      expect(openCount).toBe(0);
      expect(maxInFlight).toBeGreaterThan(1);

      let runningOpen = 0;
      for (const event of events) {
        if (event.startsWith("open:")) runningOpen++;
        else runningOpen--;
        expect(runningOpen).toBeLessThanOrEqual(2);
      }
      const open3Idx = events.indexOf("open:3");
      const firstCloseIdx = events.findIndex((e) => e.startsWith("close:"));
      expect(firstCloseIdx).toBeGreaterThanOrEqual(0);
      expect(firstCloseIdx).toBeLessThan(open3Idx);

      const expectedKeys = Array.from({ length: 8 }, (_, d) => [`${d + 1}:0`, `${d + 1}:1`]).flat();
      expect(pageSpans).toEqual(expectedKeys);
      for (const item of ran.work) expect(item.nativePdf).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it("closes all open PDF handles on abort or mid-batch failure", async () => {
    const pdfBytes = await Promise.all(Array.from({ length: 4 }, (_, idx) => buildSamplePdf(2, `Abort ${idx + 1}`)));
    let openCount = 0;
    const origOpen = nativePdfPages.openNativePdf;
    const spy = vi.spyOn(nativePdfPages, "openNativePdf").mockImplementation(async (...args) => {
      const handle = await origOpen(...args);
      openCount++;
      const origClose = handle.close;
      let closed = false;
      return {
        ...handle,
        close: () => {
          if (closed) return;
          closed = true;
          openCount--;
          origClose?.();
        },
      };
    });

    const controller = new AbortController();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls++;
      if (calls === 2) controller.abort(new Error("user_cancelled"));
      await new Promise((resolve) => setTimeout(resolve, 15));
      return Response.json({
        choices: [
          { finish_reason: "stop", message: { content: JSON.stringify({ pageKind: "noise", taxYear: 2025, legibility: "clear" }) } },
        ],
        usage: { cost: 0 },
      });
    };
    const config = { apiKey: "stub", fetchImpl };

    try {
      await expect(
        prepareAndRunPages({
          documents: pdfBytes.map((content, uploadIndex) => ({
            filename: `abort-${uploadIndex + 1}.pdf`,
            mimeType: "application/pdf" as const,
            content,
            uploadIndex,
          })),
          caseId: "abort-cleanup",
          taxYear: 2025,
          deps: { concurrency: 2, maxOpenPdfDocuments: 2, signal: controller.signal, decisionsConfig: config, extractorConfig: config },
          structured: emptyStructuredSink(),
        }),
      ).rejects.toThrow("user_cancelled");
      expect(openCount).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("incremental XML scanner chunk-boundary invariance", () => {
  it("produces identical events across arbitrary random chunk splits including 1-char splits", () => {
    const sampleXml =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      "<!-- leading comment with > and -- inside -->" +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      "<sheetData>" +
      '<row r="1">' +
      '<c r="A1" t="inlineStr" custom="a>b\'c"><is><t>Hello &amp; &lt;world&gt; &#x1F600; &#65; line1_x000A_line2_x000A_x000B_x000C_end</t></is></c>' +
      '<c r="B1" t="str"><v><![CDATA[raw <tag> &amp; ] ]> text]]></v></c>' +
      '<c r="C1" s="1"/>' +
      "</row>" +
      "</sheetData>" +
      "</worksheet>";

    const collect = (chunks: readonly string[]) => {
      const events: string[] = [];
      let textBuf = "";
      let textCdata = false;
      const flushText = () => {
        if (textBuf.length > 0) {
          events.push(`${textCdata ? "C" : "T"}:${textBuf}`);
          textBuf = "";
        }
      };
      const scanner = createXmlScanner({
        onOpen(local, attrs, selfClosing) {
          flushText();
          events.push(`O:${local}:${attrs}:${selfClosing}`);
        },
        onText(text, isCdata, continued) {
          if (!continued) flushText();
          textCdata = isCdata;
          textBuf += isCdata ? text : decodeXmlText(text);
        },
        onClose(local) {
          flushText();
          events.push(`E:${local}`);
        },
      });
      for (const chunk of chunks) scanner.write(chunk);
      scanner.finish();
      flushText();
      return events;
    };

    const baseline = collect([sampleXml]);
    expect(collect([...sampleXml])).toEqual(baseline);
    for (let cut = 1; cut < sampleXml.length; cut++) {
      expect(collect([sampleXml.slice(0, cut), sampleXml.slice(cut)])).toEqual(baseline);
    }

    runProperty({
      name: "incremental XML scanner random chunk splits",
      runs: 60,
      baseSeed: 0x786d_6c01,
      generate: (rng) => {
        const chunks: string[] = [];
        let pos = 0;
        while (pos < sampleXml.length) {
          const step = rng.int(1, 17);
          chunks.push(sampleXml.slice(pos, pos + step));
          pos += step;
        }
        return chunks;
      },
      check: (chunks) => {
        expect(collect(chunks)).toEqual(baseline);
      },
    });
  });

  it("preserves all malformed XML and depth-limit errors across chunk boundaries", () => {
    const deep = `${"<a>".repeat(MAX_XML_DEPTH + 1)}${"</a>".repeat(MAX_XML_DEPTH + 1)}`;
    const malformedCases: Array<[string, RegExp]> = [
      ["<a><", /truncated tag/],
      ["<a><!-- unclosed", /unclosed comment/],
      ["<a><![CDATA[unclosed", /unclosed CDATA/],
      ["<a><?pi unclosed", /unclosed processing instruction/],
      ["<a><!DOCTYPE html></a>", /unsupported declaration/],
      ["<a></a", /invalid closing tag/],
      ["<a></b>", /mismatched closing tag/],
      ["<a<b></a>", /unexpected '<' in tag/],
      ["< >", /empty tag name/],
      ['<a x="unclosed></a>', /unclosed attribute quote/],
      ["<a x='1'", /unclosed tag/],
      ["<a><b></a>", /mismatched closing tag/],
      ["<a>", /unclosed element/],
      [deep, /element nesting limit exceeded/],
    ];

    for (const [xml, pattern] of malformedCases) {
      expect(() => scanXml(xml, {})).toThrow(pattern);
      expect(() => {
        const scanner = createXmlScanner({});
        for (let i = 0; i < xml.length; i += 2) scanner.write(xml.slice(i, i + 2));
        scanner.finish();
      }).toThrow(pattern);
    }
  });
});

describe("streaming ZIP entries and streaming XLSX worksheets", () => {
  it("streams deflated and stored entries identically via DecompressionStream and node:zlib createInflateRaw fallback", async () => {
    const lines: string[] = [];
    for (let i = 0; i < 3000; i++) {
      lines.push(`row-${i}-${((i * 2654435761) >>> 0).toString(36)}-🚀-€-é`);
    }
    const payload = Buffer.from(lines.join("\n"), "utf8");
    const zip = buildZip([
      { name: "deflated.xml", data: payload, method: 8 },
      { name: "stored.xml", data: payload, method: 0 },
    ]);

    const readStreamed = async (name: string) => {
      const reader = openZipReader(zip, {}, () => true);
      const stream = reader.stream(name);
      expect(stream).not.toBeUndefined();
      const chunks: Uint8Array[] = [];
      if (stream) {
        for await (const chunk of stream) chunks.push(chunk);
      }
      return { chunkCount: chunks.length, bytes: Buffer.concat(chunks) };
    };

    const deflatedNative = await readStreamed("deflated.xml");
    expect(deflatedNative.chunkCount).toBeGreaterThan(1);
    expect(deflatedNative.bytes.equals(payload)).toBe(true);

    const stored = await readStreamed("stored.xml");
    expect(stored.chunkCount).toBeGreaterThan(1);
    expect(stored.bytes.equals(payload)).toBe(true);

    const origDecompressionStream = globalThis.DecompressionStream;
    try {
      Object.defineProperty(globalThis, "DecompressionStream", { value: undefined, configurable: true, writable: true });
      const deflatedFallback = await readStreamed("deflated.xml");
      expect(deflatedFallback.chunkCount).toBeGreaterThan(1);
      expect(deflatedFallback.bytes.equals(payload)).toBe(true);
    } finally {
      Object.defineProperty(globalThis, "DecompressionStream", { value: origDecompressionStream, configurable: true, writable: true });
    }
  });

  it("throws ZipSafetyError / WorkbookError on CRC32 and declared size mismatches during streaming", async () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData></worksheet>';
    const badCrcXlsx = buildXlsxWithSheetXml(xml, { crcOverride: 0x12345678 });
    const reader = openZipReader(badCrcXlsx, {}, () => true);
    const stream = reader.stream("xl/worksheets/sheet1.xml");
    expect(stream).not.toBeUndefined();
    await expect(async () => {
      if (stream) {
        for await (const chunk of stream) void chunk;
      }
    }).rejects.toThrow(ZipSafetyError);
    const noop = (): void => undefined;
    await expect(streamXlsx(badCrcXlsx, {}, { onSheetStart: noop, onRow: noop })).rejects.toThrow(WorkbookError);

    const badSizeXlsx = buildXlsxWithSheetXml(xml, { sizeOverride: Buffer.byteLength(xml, "utf8") + 5 });
    await expect(streamXlsx(badSizeXlsx, {}, { onSheetStart: noop, onRow: noop })).rejects.toThrow(WorkbookError);

    const truncatedSizeXlsx = buildXlsxWithSheetXml(xml, { sizeOverride: Math.max(1, Buffer.byteLength(xml, "utf8") - 10) });
    await expect(streamXlsx(truncatedSizeXlsx, {}, { onSheetStart: noop, onRow: noop })).rejects.toThrow(WorkbookError);
  });

  it("preserves UTF-8 multi-byte characters, split entities, and CDATA across 16 KiB stream boundaries and rejects split <v> nodes", async () => {
    const pad = "A".repeat(16_300);
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>' +
      `<row r="1"><c r="A1" t="inlineStr"><is><t>${pad}café € 🚀 &amp; &lt;ok&gt; _x000A_end</t></is></c></row>` +
      '<row r="2"><c r="A2" t="str"><v><![CDATA[cdata-🚀-€-value]]></v></c></row>' +
      "</sheetData></worksheet>";

    const wb = await readXlsx(buildXlsxWithSheetXml(xml, { method: 0 }));
    expect(wb.sheets[0]?.rows[0]?.[0]).toEqual({ kind: "string", text: `${pad}café € 🚀 & <ok> \nend` });
    expect(wb.sheets[0]?.rows[1]?.[0]).toEqual({ kind: "string", text: "cdata-🚀-€-value" });

    const splitCommentV = buildXlsxWithSheetXml(
      '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData><row r="1"><c r="A1"><v>12<!--split-->34</v></c></row></sheetData></worksheet>',
    );
    await expect(readXlsx(splitCommentV)).rejects.toThrow(/split <v> text content/);
  });

  it("streams a 25,000-row XLSX fixture incrementally with exact row fidelity", async () => {
    const rowCount = 25_000;
    const parts: string[] = ['<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>'];
    for (let r = 1; r <= rowCount; r++) {
      parts.push(`<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Item &amp; ${r}</t></is></c><c r="B${r}"><v>${r}.25</v></c></row>`);
    }
    parts.push("</sheetData></worksheet>");
    const xlsx = buildXlsxWithSheetXml(parts.join(""));

    let seenRows = 0;
    let firstRow: unknown;
    let midRow: unknown;
    let lastRow: unknown;
    await streamXlsx(
      xlsx,
      {},
      {
        onSheetStart: () => undefined,
        onRow(rowIndex, row) {
          seenRows++;
          if (rowIndex === 0) firstRow = [...row];
          if (rowIndex === 12_499) midRow = [...row];
          if (rowIndex === rowCount - 1) lastRow = [...row];
        },
      },
    );
    expect(seenRows).toBe(rowCount);
    expect(firstRow).toEqual([
      { kind: "string", text: "Item & 1" },
      { kind: "number", value: 1.25, raw: "1.25", date: false },
    ]);
    expect(midRow).toEqual([
      { kind: "string", text: "Item & 12500" },
      { kind: "number", value: 12500.25, raw: "12500.25", date: false },
    ]);
    expect(lastRow).toEqual([
      { kind: "string", text: "Item & 25000" },
      { kind: "number", value: 25000.25, raw: "25000.25", date: false },
    ]);
  }, 15_000);
});
