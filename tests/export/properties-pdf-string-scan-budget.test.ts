import { deflateSync } from "node:zlib";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { inspectRawPdfStructure, MAX_ACROFORM_FIELDS } from "../../src/export/pdf/pdf-acroform-structure.js";
import type { ScanBudget } from "../../src/export/pdf/pdf-raw-lex.js";
import { decodeBoundedString } from "../../src/export/pdf/pdf-raw-objects.js";
import { decodeBoundedPdfString } from "../../src/export/pdf/pdf-raw-strings.js";

function ascii(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

function encodeLiteralWithFeatures(text: string, mode: "plain" | "octal" | "lf-cont" | "crlf-cont"): string {
  let out = "(";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (mode === "octal") {
      out += `\\${code.toString(8).padStart(3, "0")}`;
    } else if (code === 0x0a) out += "\\n";
    else if (code === 0x0d) out += "\\r";
    else if (code === 0x09) out += "\\t";
    else if (code === 0x08) out += "\\b";
    else if (code === 0x0c) out += "\\f";
    else if (code === 0x5c) out += "\\\\";
    else if (code === 0x28) out += "\\(";
    else if (code === 0x29) out += "\\)";
    else out += text[i];
    if (mode === "lf-cont" && i % 3 === 0) out += "\\\n";
    if (mode === "crlf-cont" && i % 3 === 0) out += "\\\r\n";
  }
  return `${out})`;
}

function encodeHexWithWhitespace(bytes: readonly number[], spacing: string): string {
  const parts = bytes.map((b) => b.toString(16).padStart(2, "0"));
  return `<${parts.join(spacing)}>`;
}

function buildSharedIndirectStringPdf(fieldCount: number, sharedObjBody: string, attachTo: "V" | "T"): Uint8Array {
  const lines: string[] = [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
    `5 0 obj ${sharedObjBody} endobj`,
  ];
  const refs: string[] = [];
  for (let i = 0; i < fieldCount; i++) {
    const objNum = 6 + i;
    refs.push(`${objNum} 0 R`);
    if (attachTo === "V") {
      lines.push(`${objNum} 0 obj << /FT /Tx /T (f${i}) /V 5 0 R >> endobj`);
    } else {
      lines.push(`${objNum} 0 obj << /FT /Tx /T 5 0 R /V (v${i}) >> endobj`);
    }
  }
  lines.push(`4 0 obj << /Fields [${refs.join(" ")}] >> endobj`);
  lines.push("trailer << /Root 1 0 R >>");
  lines.push("%%EOF");
  return ascii(`${lines.join("\n")}\n`);
}

function buildCompressedObjStmPdf(valueBodies: readonly string[]): Uint8Array {
  const objectBodies: Array<{ num: number; body: string }> = [];
  const fieldRefs: string[] = [];
  let nextObj = 10;
  for (const [i, valueBody] of valueBodies.entries()) {
    const strObj = nextObj++;
    const fieldObj = nextObj++;
    objectBodies.push({ num: strObj, body: valueBody });
    objectBodies.push({ num: fieldObj, body: `<< /FT /Tx /T (field_${i}) /V ${strObj} 0 R >>` });
    fieldRefs.push(`${fieldObj} 0 R`);
  }
  objectBodies.push({ num: 4, body: `<< /Fields [${fieldRefs.join(" ")}] >>` });

  let header = "";
  let body = "";
  for (const entry of objectBodies) {
    header += `${entry.num} ${body.length} `;
    body += `${entry.body}\n`;
  }
  const rawStream = ascii(`${header}${body}`);
  const compressed = new Uint8Array(deflateSync(rawStream));

  const prefix = ascii(
    [
      "%PDF-1.5",
      "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
      "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
      "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
      `5 0 obj << /Type /ObjStm /N ${objectBodies.length} /First ${header.length} /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`,
    ].join("\n"),
  );
  const suffix = ascii("\nendstream\nendobj\ntrailer << /Root 1 0 R >>\n%%EOF\n");
  const out = new Uint8Array(prefix.length + compressed.length + suffix.length);
  out.set(prefix, 0);
  out.set(compressed, prefix.length);
  out.set(suffix, prefix.length + compressed.length);
  return out;
}

describe("Bounded PDF raw string scanning, indirect string memoization, and walk budget", { timeout: 60_000 }, () => {
  it("preserves exact decoding for valid literal strings with escapes, octal codes, nested parens, and continuations", () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 0, maxLength: 64 }).filter((s) => [...s].every((ch) => ch.charCodeAt(0) <= 0x7f)),
        fc.constantFrom("plain" as const, "octal" as const, "lf-cont" as const, "crlf-cont" as const),
        (text, mode) => {
          const encoded = ascii(encodeLiteralWithFeatures(text, mode));
          expect(decodeBoundedPdfString(encoded, 0, encoded.length, 128)).toBe(text);
        },
      ),
      { numRuns: 80 },
    );

    const nested = ascii("(outer (inner (deep)) tail)");
    expect(decodeBoundedPdfString(nested, 0, nested.length, 64)).toBe("outer (inner (deep)) tail");
  });

  it("preserves exact decoding for valid hex strings with odd nibbles, UTF-16BE BOM, and whitespace", () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer({ min: 0x20, max: 0x7e }), { minLength: 0, maxLength: 48 }),
        fc.constantFrom("", " ", "\n", " \t\r\n "),
        (bytes, spacing) => {
          const encoded = ascii(encodeHexWithWhitespace(bytes, spacing));
          const expected = String.fromCharCode(...bytes);
          expect(decodeBoundedPdfString(encoded, 0, encoded.length, 64)).toBe(expected);
        },
      ),
      { numRuns: 60 },
    );

    const oddNibble = ascii("<41 4>");
    expect(decodeBoundedPdfString(oddNibble, 0, oddNibble.length, 16)).toBe("A@");

    const utf16Be = ascii("<FE FF 00 41 00 42 20 14>");
    expect(decodeBoundedPdfString(utf16Be, 0, utf16Be.length, 16)).toBe("AB\u2014");
  });

  it("rejects padded literal continuations and padded hex whitespace within O(maxChars) scan budget and honors ScanBudget", () => {
    const lfPadded = ascii(`(${"\\\n".repeat(120_000)}ok)`);
    const crlfPadded = ascii(`(${"\\\r\n".repeat(120_000)}ok)`);
    const hexPadded = ascii(`<${" ".repeat(240_000)}4F4B>`);
    const maxChars = 64;
    const maxExpectedConsumed = (maxChars * 2 + 4) * 4 + 128;

    for (const padded of [lfPadded, crlfPadded, hexPadded]) {
      const budget: ScanBudget = { remaining: 1_000_000, stopOffset: 0 };
      expect(decodeBoundedPdfString(padded, 0, padded.length, maxChars, budget)).toBeNull();
      const consumed = 1_000_000 - budget.remaining;
      expect(consumed).toBeGreaterThan(0);
      expect(consumed).toBeLessThanOrEqual(maxExpectedConsumed);
      expect(budget.stopOffset).toBeLessThanOrEqual(maxExpectedConsumed);
    }

    const literalBudget: ScanBudget = { remaining: 10, stopOffset: 0 };
    const sampleLiteral = ascii("(0123456789abcdef)");
    expect(decodeBoundedPdfString(sampleLiteral, 0, sampleLiteral.length, 64, literalBudget)).toBeNull();
    expect(literalBudget.remaining).toBeLessThanOrEqual(0);

    const hexBudget: ScanBudget = { remaining: 10, stopOffset: 0 };
    const sampleHex = ascii("<4142434445464748494A>");
    expect(decodeBoundedString({ buf: sampleHex, start: 0, end: sampleHex.length }, 64, hexBudget)).toBeNull();
    expect(hexBudget.remaining).toBeLessThanOrEqual(0);
  });

  it("memoizes shared indirect literal and hex strings accurately across AcroForm fields", async () => {
    const pdf = ascii(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >> endobj",
        "5 0 obj (shared\\(val\\)\\\n_ok) endobj",
        "6 0 obj <FE FF 00 31 00 32 00 33> endobj",
        "7 0 obj (group) endobj",
        "8 0 obj /Yes endobj",
        "9 0 obj << /T 7 0 R /V (inherited) /Kids [10 0 R 11 0 R 12 0 R 13 0 R] >> endobj",
        "10 0 obj << /FT /Tx /T (a) /V 5 0 R >> endobj",
        "11 0 obj << /FT /Tx /T (b) /V 5 0 R >> endobj",
        "12 0 obj << /FT /Tx /T (c) /V 6 0 R >> endobj",
        "13 0 obj << /FT /Tx /T (d) /V 999 0 R >> endobj",
        "14 0 obj << /FT /Btn /T (chk) /V 8 0 R >> endobj",
        "4 0 obj << /Fields [9 0 R 14 0 R] >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    );

    const inspected = await inspectRawPdfStructure(pdf, false);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.fallback.text.get("group.a")).toBe("shared(val)_ok");
    expect(inspected.fallback.text.get("group.b")).toBe("shared(val)_ok");
    expect(inspected.fallback.text.get("group.c")).toBe("123");
    expect(inspected.fallback.text.get("group.d")).toBe("inherited");
    expect(inspected.fallback.checked.has("chk")).toBe(true);
  });

  it("handles 277 KB shared padded-string adversarial PDFs within bounded walk budget without quadratic stalls", async () => {
    const oversizedLiteralPdf = buildSharedIndirectStringPdf(3_000, `(${"\\\n".repeat(75_000)}x)`, "V");
    const oversizedHexPdf = buildSharedIndirectStringPdf(3_000, `<${" ".repeat(150_000)}78>`, "V");
    expect(oversizedLiteralPdf.byteLength).toBeGreaterThan(250_000);
    expect(oversizedHexPdf.byteLength).toBeGreaterThan(250_000);

    const litStats = { walkBudgetInitial: 0, walkBudgetConsumed: 0, walkBudgetStopOffset: 0 };
    const litRes = await inspectRawPdfStructure(oversizedLiteralPdf, false, litStats);
    expect(litRes).toEqual({ ok: false, error: "too_large" });
    expect(litStats.walkBudgetConsumed).toBeGreaterThan(0);
    expect(litStats.walkBudgetConsumed).toBeLessThan(64 * 1024);

    const hexStats = { walkBudgetInitial: 0, walkBudgetConsumed: 0, walkBudgetStopOffset: 0 };
    const hexRes = await inspectRawPdfStructure(oversizedHexPdf, false, hexStats);
    expect(hexRes).toEqual({ ok: false, error: "too_large" });
    expect(hexStats.walkBudgetConsumed).toBeGreaterThan(0);
    expect(hexStats.walkBudgetConsumed).toBeLessThan(64 * 1024);

    const inCapSharedLiteral = buildSharedIndirectStringPdf(MAX_ACROFORM_FIELDS, `(${"\\\n".repeat(12_000)}ok)`, "V");
    const memoStats = { walkBudgetInitial: 0, walkBudgetConsumed: 0, walkBudgetStopOffset: 0 };
    const memoRes = await inspectRawPdfStructure(inCapSharedLiteral, false, memoStats);
    expect(memoRes.ok).toBe(true);
    if (memoRes.ok) {
      expect(memoRes.fallback.text.size).toBe(MAX_ACROFORM_FIELDS);
      expect(memoRes.fallback.text.get("f0")).toBe("ok");
      expect(memoRes.fallback.text.get(`f${MAX_ACROFORM_FIELDS - 1}`)).toBe("ok");
    }
    expect(memoStats.walkBudgetConsumed).toBeGreaterThan(24_000);
    expect(memoStats.walkBudgetConsumed).toBeLessThan(250_000);
  });

  it("extracts every value from compressed filled forms whose decompressed strings dwarf the file size", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 40, max: 80 }),
        fc.integer({ min: 1_500, max: 3_000 }),
        fc.integer({ min: 0, max: 25 }),
        async (fieldCount, valueLength, shift) => {
          const values = Array.from({ length: fieldCount }, (_, i) => String.fromCharCode(0x41 + ((i + shift) % 26)).repeat(valueLength));
          const pdf = buildCompressedObjStmPdf(values.map((value) => `(${value})`));
          expect(pdf.byteLength).toBeLessThan(16_384);

          const inspected = await inspectRawPdfStructure(pdf, true);
          expect(inspected.ok).toBe(true);
          if (!inspected.ok) return;
          expect([...inspected.fallback.text]).toEqual(values.map((value, i) => [`field_${i}`, value]));
        },
      ),
      { numRuns: 12, examples: [[60, 2_000, 0]] },
    );
  });

  it("fails closed within walk budget when tiny compressed files expand into padded-string bombs", async () => {
    const paddedHex = `<${" ".repeat(30_000)}4F4B>`;
    const distinct = buildCompressedObjStmPdf(Array.from({ length: 400 }, () => paddedHex));
    const oversized = buildCompressedObjStmPdf([`<${" ".repeat(2_000_000)}4F4B>`]);
    expect(distinct.byteLength).toBeLessThan(65_536);
    expect(oversized.byteLength).toBeLessThan(16_384);

    const distinctStats = { walkBudgetInitial: 0, walkBudgetConsumed: 0, walkBudgetStopOffset: 0 };
    expect(await inspectRawPdfStructure(distinct, true, distinctStats)).toEqual({ ok: false, error: "too_complex" });
    expect(distinctStats.walkBudgetConsumed).toBeGreaterThanOrEqual(distinctStats.walkBudgetInitial);

    const oversizedStats = { walkBudgetInitial: 0, walkBudgetConsumed: 0, walkBudgetStopOffset: 0 };
    expect(await inspectRawPdfStructure(oversized, true, oversizedStats)).toEqual({ ok: false, error: "too_large" });
    expect(oversizedStats.walkBudgetConsumed).toBeGreaterThan(0);
    expect(oversizedStats.walkBudgetConsumed).toBeLessThan(64 * 1024);
  });
});
