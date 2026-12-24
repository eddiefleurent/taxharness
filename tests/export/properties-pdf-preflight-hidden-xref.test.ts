import { describe, expect, it } from "vitest";
import { preflightPdfBytes } from "../../src/security/limits.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

function ascii(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function padOffset(offset: number): string {
  return String(offset).padStart(10, "0");
}

function buildPdfWithXrefTableInStream(options: { hidden: boolean; bodyPadding: number; whitespace: string }): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  const xrefRows = (count: number): string => {
    const rows = ["0000000000 65535 f \n"];
    for (let id = 1; id < count; id++) rows.push(`${padOffset(offsets.get(id) ?? 0)} 00000 n \n`);
    return rows.join("");
  };
  push(ascii("%PDF-1.4\n"));
  offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n")));

  offsets.set(4, cursor);
  const hiddenBody = ascii(`${options.whitespace}xref\n0 5\n${xrefRows(5)}trailer\n<< /Size 5 /Root 1 0 R >>\n`);
  const visibleBody = ascii("C".repeat(options.bodyPadding));
  const body = options.hidden ? hiddenBody : visibleBody;
  push(ascii(`4 0 obj\n<< /Length ${body.byteLength} >>\nstream\n`));
  const bodyStart = push(body);
  push(ascii("\nendstream\nendobj\n"));
  if (options.hidden) {
    push(ascii(`startxref\n${bodyStart - 1}\n%%EOF\n`));
  } else {
    const xrefTarget = cursor;
    push(ascii(`${options.whitespace}xref\n0 5\n${xrefRows(5)}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${xrefTarget}\n%%EOF\n`));
  }
  return concatBytes(chunks);
}

describe("PDF preflight hidden xref target validation", { timeout: 120_000 }, () => {
  it("property: rejects xref tables entered through whitespace inside excluded stream bodies", async () => {
    await runAsyncProperty({
      name: "xref target whitespace entering excluded stream body",
      runs: 12,
      baseSeed: 0x4ef0_0006,
      generate: (rng) => ({ hidden: rng.bool(), bodyPadding: rng.int(0, 96), whitespace: rng.pick(["", "\n", " \n", "\r\n \t"] as const) }),
      check: async ({ hidden, bodyPadding, whitespace }) => {
        const pdf = buildPdfWithXrefTableInStream({ hidden, bodyPadding, whitespace });
        if (hidden) {
          await expect(preflightPdfBytes(pdf, 20_000_000), whitespace || "empty").rejects.toMatchObject({ reason: "too_complex" });
        } else {
          await expect(preflightPdfBytes(pdf, 20_000_000), whitespace || "empty").resolves.toEqual({ compressed: false });
        }
      },
    });
  });
});
