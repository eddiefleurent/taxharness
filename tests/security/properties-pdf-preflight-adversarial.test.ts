import { expect, it } from "vitest";
import { PdfPageCountError, preflightPdfBytes } from "../../src/security/pdf-preflight.js";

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

const valid = document();
const check = (pdf: string) => preflightPdfBytes(new TextEncoder().encode(pdf), 2000000);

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
  ["nested arrays", document({ extra: `/Data ${"[".repeat(32000)}0${"]".repeat(32000)}` })],
  ["nested dictionaries", document({ extra: `/Data ${"<< /D ".repeat(16000)}0${" >>".repeat(16000)}` })],
  ["oversized length", document({ content: "<< /Length 2147483647 >>\nstream\nq Q\nendstream" })],
  ["cyclic page tree", document({ kid: 2 })],
  ["invalid object stream", document({ content: "<< /Type /ObjStm /N 2 /First 99 /Length 3 >>\nstream\nbad\nendstream" })],
  ["encrypted trailer", document({ trailer: "/Encrypt << /Filter /Standard /V 2 >>" })],
])("rejects %s within the preflight budget", async (_, pdf) => {
  const start = performance.now();
  await expect(runQuietPdfLib(() => check(pdf))).rejects.toBeInstanceOf(PdfPageCountError);
  expect(performance.now() - start).toBeLessThan(1000);
});
