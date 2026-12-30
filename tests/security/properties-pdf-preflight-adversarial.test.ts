import { expect, it } from "vitest";
import { INGEST_MAX_PDF_NESTING_DEPTH } from "../../src/security/limits.js";
import { PdfPageCountError, preflightPdfBytes, preflightPdfStructure } from "../../src/security/pdf-preflight.js";

function document({ kid = 3, extra = "", content = "<< /Length 3 >>\nstream\nq Q\nendstream", trailer = "" } = {}) {
  let pdf = "%PDF-1.7\n";
  const offsets = ["0000000000 65535 f "];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count 1 /Kids [${kid} 0 R] >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R ${extra} >>`,
    content,
  ];
  for (const [i, body] of objects.entries()) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return `${pdf}xref\n0 5\n${offsets.join("\n")}\ntrailer\n<< /Size 5 /Root 1 0 R ${trailer} >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

function nestedMixed(levels: number): string {
  let open = "";
  let close = "";
  for (let i = 0; i < levels; i++) {
    if (i % 2 === 0) {
      open += "[";
      close = `]${close}`;
    } else {
      open += "<< /D ";
      close = ` >>${close}`;
    }
  }
  return `${open}0${close}`;
}

const valid = document();
const encode = (pdf: string) => new TextEncoder().encode(pdf);
const check = (pdf: string) => preflightPdfBytes(encode(pdf), 2000000);
const checkStructure = (pdf: string) => preflightPdfStructure(encode(pdf), 2000000);

async function runQuietPdfLib<T>(fn: () => Promise<T>): Promise<T> {
  const origWarn = console.warn;
  const origError = console.error;
  const wrap =
    (orig: (...args: unknown[]) => void) =>
    (...args: unknown[]) => {
      const first = args[0];
      if (typeof first === "string" && (first.startsWith("Trying to parse invalid object:") || first.startsWith("Invalid object ref:"))) {
        return;
      }
      orig(...args);
    };
  console.warn = wrap(origWarn);
  console.error = wrap(origError);
  try {
    return await fn();
  } finally {
    console.warn = origWarn;
    console.error = origError;
  }
}

it("accepts a one-page PDF with a classic cross-reference table", async () => {
  await expect(check(valid)).resolves.toEqual({ compressed: false });
});

it.each([
  ["empty input", ""],
  ["truncated signature", "%PD"],
  ["truncated header", "%PDF-1."],
  ["corrupt xref offset", valid.replace("0000000009", "9999999999")],
  ["oversized length", document({ content: "<< /Length 2147483647 >>\nstream\nq Q\nendstream" })],
  ["cyclic page tree", document({ kid: 2 })],
  ["invalid object stream", document({ content: "<< /Type /ObjStm /N 2 /First 99 /Length 3 >>\nstream\nbad\nendstream" })],
  ["encrypted trailer", document({ trailer: "/Encrypt << /Filter /Standard /V 2 >>" })],
])("rejects %s within the preflight budget", async (_, pdf) => {
  await expect(runQuietPdfLib(() => check(pdf))).rejects.toBeInstanceOf(PdfPageCountError);
});

it.each([
  ["nested arrays", document({ extra: `/Data ${"[".repeat(32000)}0${"]".repeat(32000)}` })],
  ["nested dictionaries", document({ extra: `/Data ${"<< /D ".repeat(16000)}0${" >>".repeat(16000)}` })],
])("rejects %s with too_complex before pdf-lib parses input", async (_, pdf) => {
  expect(() => checkStructure(pdf)).toThrow(PdfPageCountError);
  expect(() => checkStructure(pdf)).toThrow(/too_complex/);
  await expect(check(pdf)).rejects.toBeInstanceOf(PdfPageCountError);
  await expect(check(pdf)).rejects.toMatchObject({ reason: "too_complex" });
});

const maxInner = INGEST_MAX_PDF_NESTING_DEPTH - 1;

it.each([
  ["arrays", (levels: number) => `${"[".repeat(levels)}0${"]".repeat(levels)}`],
  ["dictionaries", (levels: number) => `${"<< /D ".repeat(levels)}0${" >>".repeat(levels)}`],
  ["mixed containers", nestedMixed],
])("accepts %s at INGEST_MAX_PDF_NESTING_DEPTH and rejects depth + 1 with too_complex", async (_, buildNested) => {
  const atCap = document({ extra: `/Data ${buildNested(maxInner)}` });
  expect(checkStructure(atCap)).toEqual({ compressed: false });
  await expect(check(atCap)).resolves.toEqual({ compressed: false });

  const overCap = document({ extra: `/Data ${buildNested(maxInner + 1)}` });
  expect(() => checkStructure(overCap)).toThrow(PdfPageCountError);
  expect(() => checkStructure(overCap)).toThrow(/too_complex/);
  await expect(check(overCap)).rejects.toBeInstanceOf(PdfPageCountError);
  await expect(check(overCap)).rejects.toMatchObject({ reason: "too_complex" });
});
