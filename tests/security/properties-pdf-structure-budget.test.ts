import { deflateSync } from "node:zlib";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inspectRawPdfStructure, MAX_ACROFORM_FIELDS } from "../../src/export/pdf/pdf-acroform-structure.js";
import { INGEST_MAX_PDF_PAGE_TREE_NODES } from "../../src/security/pdf-preflight.js";

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function makeStats() {
  return {
    walkBudgetInitial: 0,
    walkBudgetConsumed: 0,
    walkBudgetStopOffset: 0,
    structBudgetInitial: 0,
    structBudgetConsumed: 0,
    structBudgetStopOffset: 0,
  };
}

function buildSharedAcroFormPdf(fieldCount: number, sharedBody: string, fieldTemplate?: (i: number) => string): Uint8Array {
  const lines = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
    `5 0 obj ${sharedBody} endobj`,
  ];
  const refs: string[] = [];
  for (let i = 0; i < fieldCount; i++) {
    const objNum = 6 + i;
    refs.push(`${objNum} 0 R`);
    const body = fieldTemplate ? fieldTemplate(i) : `<< /FT /Tx /T (f${i}) /Kids 5 0 R >>`;
    lines.push(`${objNum} 0 obj ${body} endobj`);
  }
  lines.push(`4 0 obj << /Fields [${refs.join(" ")}] >> endobj`);
  lines.push("trailer << /Root 1 0 R >>");
  lines.push("%%EOF");
  return ascii(`${lines.join("\n")}\n`);
}

function buildSharedPageTreePdf(nodeCount: number, sharedKidsBody: string): Uint8Array {
  const lines = ["%PDF-1.4", "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj", `5 0 obj ${sharedKidsBody} endobj`];
  const refs: string[] = [];
  for (let i = 0; i < nodeCount; i++) {
    const objNum = 6 + i;
    refs.push(`${objNum} 0 R`);
    lines.push(`${objNum} 0 obj << /Type /Pages /Parent 2 0 R /Kids 5 0 R >> endobj`);
  }
  lines.push(`2 0 obj << /Type /Pages /Kids [${refs.join(" ")}] /Count 0 >> endobj`);
  lines.push("trailer << /Root 1 0 R >>");
  lines.push("%%EOF");
  return ascii(`${lines.join("\n")}\n`);
}

function buildCompressedObjStmAcroPdf(objects: ReadonlyArray<{ num: number; body: string }>): Uint8Array {
  let header = "";
  let body = "";
  for (const obj of objects) {
    header += `${obj.num} ${body.length} `;
    body += `${obj.body}\n`;
  }
  const compressed = new Uint8Array(deflateSync(ascii(header + body)));
  const prefix = ascii(
    [
      "%PDF-1.5",
      "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
      `9 0 obj << /Type /ObjStm /N ${objects.length} /First ${header.length} /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    ].join("\n"),
  );
  const suffix = ascii("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
  const out = new Uint8Array(prefix.length + compressed.length + suffix.length);
  out.set(prefix, 0);
  out.set(compressed, prefix.length);
  out.set(suffix, prefix.length + compressed.length);
  return out;
}

describe("Linear PDF structure inspection budgets and indirect memoization", { timeout: 60_000 }, () => {
  it("memoizes shared padded and non-ref AcroForm /Kids arrays with linear scan work", async () => {
    const cases: ReadonlyArray<{ label: string; fieldCount: number; shared: string; expectedFields: number }> = [
      { label: "whitespace-padded empty /Kids", fieldCount: 4_000, shared: `[${" ".repeat(250_000)}]`, expectedFields: 4_000 },
      { label: "comment-padded empty /Kids", fieldCount: 4_000, shared: `[\n%${"a".repeat(250_000)}\n]`, expectedFields: 4_000 },
      { label: "non-ref /Kids", fieldCount: 3_000, shared: `[${"0 ".repeat(6_000)}]`, expectedFields: 3_000 },
      {
        label: "nested padded array /Kids",
        fieldCount: 3_000,
        shared: `[ ${"[".repeat(80)}${" ".repeat(150_000)}${"]".repeat(80)} ]`,
        expectedFields: 3_000,
      },
      {
        label: "padded inline dict /Kids",
        fieldCount: 3_000,
        shared: `[ << /FT /Tx /T (x) ${" ".repeat(200_000)} >> ]`,
        expectedFields: 3_000,
      },
    ];

    for (const testCase of cases) {
      const pdf = buildSharedAcroFormPdf(testCase.fieldCount, testCase.shared);
      expect(pdf.byteLength, testCase.label).toBeLessThan(1_048_576);
      const stats = makeStats();
      const result = await inspectRawPdfStructure(pdf, false, stats);
      expect(result.ok, testCase.label).toBe(true);
      if (result.ok) expect(result.fallback.textFields.size, testCase.label).toBe(testCase.expectedFields);
      expect(stats.structBudgetConsumed, testCase.label).toBeGreaterThan(0);
      expect(stats.structBudgetConsumed, testCase.label).toBeLessThan(pdf.byteLength * 4);
    }
  });

  it("scales structBudgetConsumed linearly across varying AcroForm field counts sharing a padded array", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 100, max: 600 }), fc.integer({ min: 20_000, max: 80_000 }), async (fieldCount, padLen) => {
        const pdf = buildSharedAcroFormPdf(fieldCount, `[${" ".repeat(padLen)}]`);
        const stats = makeStats();
        const result = await inspectRawPdfStructure(pdf, false, stats);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.fallback.textFields.size).toBe(fieldCount);
        expect(stats.structBudgetConsumed).toBeLessThan(padLen * 4 + fieldCount * 256);
        expect(stats.structBudgetConsumed).toBeLessThan(fieldCount * padLen);
      }),
      { numRuns: 10 },
    );
  });

  it("memoizes shared Page Tree /Kids arrays and still rejects duplicate refs with too_complex", async () => {
    const paddedEmpty = buildSharedPageTreePdf(3_000, `[${" ".repeat(200_000)}]`);
    expect(paddedEmpty.byteLength).toBeLessThan(1_048_576);
    const emptyStats = makeStats();
    expect(await inspectRawPdfStructure(paddedEmpty, false, emptyStats)).toEqual({
      ok: true,
      fallback: { text: new Map(), textFields: new Set(), checked: new Set(), checkboxFields: new Set(), prefixes: new Set() },
    });
    expect(emptyStats.structBudgetConsumed).toBeLessThan(paddedEmpty.byteLength * 4);

    const nonRef = buildSharedPageTreePdf(2_000, `[${"0 ".repeat(40_000)}]`);
    expect(nonRef.byteLength).toBeLessThan(1_048_576);
    const nonRefStats = makeStats();
    expect((await inspectRawPdfStructure(nonRef, false, nonRefStats)).ok).toBe(true);
    expect(nonRefStats.structBudgetConsumed).toBeLessThan(nonRef.byteLength * 4);

    const sharedLeaf = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Pages /Parent 2 0 R /Kids 5 0 R >> endobj",
        "4 0 obj << /Type /Pages /Parent 2 0 R /Kids 5 0 R >> endobj",
        "5 0 obj [6 0 R] endobj",
        "6 0 obj << /Type /Page /Parent 4 0 R /MediaBox [0 0 100 100] >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    expect(await inspectRawPdfStructure(sharedLeaf, false)).toEqual({ ok: false, error: "too_complex" });
  });

  it("memoizes shared padded /FT, /V, /Ff, and /AS objects inside compressed ObjStms without name/string collisions", async () => {
    const fieldCount = 4_000;
    const pad = " ".repeat(250_000);
    const objects: Array<{ num: number; body: string }> = [
      { num: 5, body: `${pad}/Yes` },
      { num: 6, body: `${pad}/Btn` },
      { num: 7, body: `${pad}0` },
      { num: 8, body: `${pad}/On` },
    ];
    const refs: string[] = [];
    for (let i = 0; i < fieldCount; i++) {
      const objNum = 10 + i;
      refs.push(`${objNum} 0 R`);
      const body =
        i === 0
          ? "<< /FT 6 0 R /Ff 7 0 R /T 5 0 R /V 5 0 R >>"
          : i % 2 === 0
            ? `<< /FT 6 0 R /Ff 7 0 R /T (c${i}) /V 5 0 R >>`
            : `<< /FT 6 0 R /Ff 7 0 R /T (c${i}) /AS 8 0 R >>`;
      objects.push({ num: objNum, body });
    }
    objects.push({ num: 4, body: `<< /Fields [${refs.join(" ")}] >>` });
    const pdf = buildCompressedObjStmAcroPdf(objects);
    expect(pdf.byteLength).toBeLessThan(65_536);

    const stats = makeStats();
    const result = await inspectRawPdfStructure(pdf, true, stats);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fallback.checkboxFields.size).toBe(fieldCount - 1);
    expect(result.fallback.checked.size).toBe(fieldCount - 1);
    expect(result.fallback.checkboxFields.has("Yes")).toBe(false);
    expect(result.fallback.checked.has("c2")).toBe(true);
    expect(result.fallback.checked.has("c3")).toBe(true);
    expect(stats.structBudgetConsumed).toBeLessThan(1_000_000 + fieldCount * 512);
    expect(stats.structBudgetConsumed).toBeLessThan(fieldCount * 1_000);
  });

  it("fails closed with too_complex when distinct compressed ObjStm objects exhaust structBudget", async () => {
    const pad = " ".repeat(40_000);
    const objects: Array<{ num: number; body: string }> = [];
    const refs: string[] = [];
    let next = 10;
    for (let i = 0; i < 250; i++) {
      const nameObj = next++;
      const fieldObj = next++;
      objects.push({ num: nameObj, body: `${pad}/Tx` });
      objects.push({ num: fieldObj, body: `<< /FT ${nameObj} 0 R /T (f${i}) /V (v) >>` });
      refs.push(`${fieldObj} 0 R`);
    }
    objects.push({ num: 4, body: `<< /Fields [${refs.join(" ")}] >>` });
    const pdf = buildCompressedObjStmAcroPdf(objects);
    expect(pdf.byteLength).toBeLessThan(65_536);

    const stats = makeStats();
    expect(await inspectRawPdfStructure(pdf, true, stats)).toEqual({ ok: false, error: "too_complex" });
    expect(stats.structBudgetConsumed).toBeGreaterThanOrEqual(stats.structBudgetInitial);
  });

  it("preserves exact cached item-limit rejections for shared indirect /Kids arrays", async () => {
    const sharedNonRefs = `[${"0 ".repeat(MAX_ACROFORM_FIELDS - 10)}]`;
    const overLimit = buildSharedAcroFormPdf(12, sharedNonRefs);
    expect(await inspectRawPdfStructure(overLimit, false)).toEqual({ ok: false, error: "too_large" });

    const lines = [
      "%PDF-1.4",
      "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
      `5 0 obj [${"0 ".repeat(INGEST_MAX_PDF_PAGE_TREE_NODES)}] endobj`,
      "2 0 obj << /Type /Pages /Kids [3 0 R 4 0 R] /Count 0 >> endobj",
      "3 0 obj << /Type /Pages /Parent 2 0 R /Kids 5 0 R >> endobj",
      "4 0 obj << /Type /Pages /Parent 2 0 R /Kids 5 0 R >> endobj",
      "trailer << /Root 1 0 R >>",
      "%%EOF",
    ];
    expect(await inspectRawPdfStructure(ascii(`${lines.join("\n")}\n`), false)).toEqual({ ok: false, error: "too_complex" });
  });

  it("extracts a text field /V sharing an indirect string ref with a malformed checkbox /AS", async () => {
    const pdf = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "4 0 obj << /Fields [5 0 R 6 0 R] >> endobj",
        "5 0 obj << /FT /Btn /T (cb) /AS 7 0 R >> endobj",
        "6 0 obj << /FT /Tx /T (name) /V 7 0 R >> endobj",
        "7 0 obj (Hello) endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );
    const result = await inspectRawPdfStructure(pdf, false);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fallback.checkboxFields.has("cb")).toBe(true);
    expect(result.fallback.textFields.has("name")).toBe(true);
    expect(result.fallback.text.get("name")).toBe("Hello");
    expect(result.fallback.checked.size).toBe(0);
  });

  it("memoizes shared padded /Filter arrays across compressed ObjStms", async () => {
    const compressed = new Uint8Array(deflateSync(ascii("9000 0 0\n")));
    const parts: Uint8Array[] = [
      ascii(
        [
          "%PDF-1.5",
          "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
          "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
          "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
          `5 0 obj [${" ".repeat(200_000)}/FlateDecode] endobj`,
          "",
        ].join("\n"),
      ),
    ];
    for (let i = 0; i < 500; i++) {
      parts.push(ascii(`${10 + i} 0 obj << /Type /ObjStm /N 1 /First 7 /Filter 5 0 R /Length ${compressed.length} >>\nstream\n`));
      parts.push(compressed);
      parts.push(ascii("\nendstream\nendobj\n"));
    }
    parts.push(ascii("trailer << /Root 1 0 R >>\n%%EOF\n"));
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
    const pdf = new Uint8Array(total);
    let offset = 0;
    for (const part of parts) {
      pdf.set(part, offset);
      offset += part.byteLength;
    }
    expect(pdf.byteLength).toBeLessThan(1_048_576);
    expect((await inspectRawPdfStructure(pdf, true)).ok).toBe(true);
  });
});
