import { app, type Env } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export const VALID_INPUT: TaxReturnInputDraft = {
  taxYear: 2025,
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 100_000_00, box2FedWithheldCents: 20_000_00 }],
};

export const JSON_PATHS = ["/api/calculate", "/api/export/sheet", "/api/export/txf", "/api/export/pdf"] as const;

export const CSV = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nETF,2025-01-01,2025-02-01,100.00,90.00\n";

export function jsonPost(path: string, body: string, env: Env, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    app.request(
      path,
      { method: "POST", headers: { "content-type": "application/json", "x-taxharness-request": "1", ...headers }, body },
      env,
    ),
  );
}

export function ingestPost(form: FormData, env: Env, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(
    app.request("/api/ingest", { method: "POST", headers: { "x-taxharness-request": "1", ...headers }, body: form }, env),
  );
}

export function filesForm(files: ReadonlyArray<{ name: string; content: BlobPart }>): FormData {
  const form = new FormData();
  form.append("taxYear", "2025");
  for (const file of files) form.append("files", new Blob([file.content]), file.name);
  return form;
}

export function paddedJson(bytes: number): string {
  return `{}${" ".repeat(Math.max(0, bytes - 2))}`;
}

export function spyFetch(): { calls: () => number; restore: () => void } {
  const original = globalThis.fetch;
  let count = 0;
  globalThis.fetch = async () => {
    count += 1;
    throw new Error("network blocked in test");
  };
  return {
    calls: () => count,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

export function ascii(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0));
}

export function encodeAscii85(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out: number[] = [];
  for (let i = 0; i < bytes.byteLength; i += 4) {
    const rem = Math.min(4, bytes.byteLength - i);
    const b0 = bytes[i] ?? 0;
    const b1 = rem > 1 ? (bytes[i + 1] ?? 0) : 0;
    const b2 = rem > 2 ? (bytes[i + 2] ?? 0) : 0;
    const b3 = rem > 3 ? (bytes[i + 3] ?? 0) : 0;
    let val = ((b0 << 24) | (b1 << 16) | (b2 << 8) | b3) >>> 0;
    if (rem === 4 && val === 0) {
      out.push(0x7a);
      continue;
    }
    const digits = [0, 0, 0, 0, 0];
    for (let d = 4; d >= 0; d--) {
      digits[d] = (val % 85) + 33;
      val = Math.floor(val / 85);
    }
    for (let d = 0; d < rem + 1; d++) out.push(digits[d] ?? 33);
  }
  out.push(0x7e, 0x3e);
  return Uint8Array.from(out);
}

export function encodeAsciiHex(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return ascii(`${Buffer.from(bytes).toString("hex")}>`);
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function appendMinimalXref(parts: readonly (Uint8Array | string)[], trailerEntries = ""): Uint8Array<ArrayBuffer> {
  const body = concatBytes(parts.map((part) => (typeof part === "string" ? ascii(part) : part)));
  const xrefOffset = body.byteLength;
  const extra = trailerEntries ? ` ${trailerEntries}` : "";
  return concatBytes([body, ascii(`xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 1${extra} >>\nstartxref\n${xrefOffset}\n%%EOF\n`)]);
}

export function wrapInDecoyCommentSpan(innerBeforeEndstream: Uint8Array, afterEndstream = "\nendobj\n"): Uint8Array<ArrayBuffer> {
  return appendMinimalXref([
    ascii(`%PDF-1.5\n% << /Type /ObjStm /Length ${innerBeforeEndstream.byteLength} >> stream\n`),
    innerBeforeEndstream,
    ascii(`endstream${afterEndstream}`),
  ]);
}

export function wrapInDecoyLiteralStringDict(innerObj: Uint8Array): Uint8Array<ArrayBuffer> {
  return appendMinimalXref([ascii("%PDF-1.5\n% << /Type /ObjStm /Note (\n"), innerObj, ascii("\n% ) /Length 0 >> stream\n\nendstream\n")]);
}

export const DECOY_PREFLIGHT_KINDS = [
  "comment_bomb",
  "comment_indirect_filter",
  "comment_oversized_xref",
  "comment_indirect_type",
  "literal_string_bomb",
] as const;

export function decoyPreflightCase(
  run: number,
  bomb: Uint8Array,
  small: Uint8Array,
  extraXrefEntries: number,
): { kind: (typeof DECOY_PREFLIGHT_KINDS)[number]; pdf: Uint8Array<ArrayBuffer>; reason: "too_large" | "too_complex" } {
  const kind = DECOY_PREFLIGHT_KINDS[run % DECOY_PREFLIGHT_KINDS.length];
  if (!kind) throw new Error("Invalid decoy index");
  return { kind, ...buildDecoyPreflightCase(kind, bomb, small, extraXrefEntries) };
}

function buildDecoyPreflightCase(
  kind: (typeof DECOY_PREFLIGHT_KINDS)[number],
  bomb: Uint8Array,
  small: Uint8Array,
  extraXrefEntries: number,
): { pdf: Uint8Array<ArrayBuffer>; reason: "too_large" | "too_complex" } {
  if (kind === "comment_bomb") {
    return {
      pdf: wrapInDecoyCommentSpan(
        concatBytes([
          ascii(`1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`),
          bomb,
          ascii("\n"),
        ]),
      ),
      reason: "too_large",
    };
  }
  if (kind === "comment_indirect_filter") {
    return {
      pdf: wrapInDecoyCommentSpan(
        concatBytes([
          ascii(`1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter 9 0 R /Length ${small.length} >>\nstream\n`),
          small,
          ascii("\n"),
        ]),
      ),
      reason: "too_complex",
    };
  }
  if (kind === "comment_oversized_xref") {
    return {
      pdf: wrapInDecoyCommentSpan(
        concatBytes([
          ascii(`1 0 obj\n<< /Type /XRef /Size ${extraXrefEntries} /W [1 2 1] /Filter /FlateDecode /Length ${small.length} >>\nstream\n`),
          small,
          ascii("\n"),
        ]),
      ),
      reason: "too_complex",
    };
  }
  if (kind === "comment_indirect_type") {
    return {
      pdf: wrapInDecoyCommentSpan(
        concatBytes([
          ascii(
            `1 0 obj\n/ObjStm\nendobj\n2 0 obj\n<< /Type 1 0 R /N 1 /First 0 /Filter /FlateDecode /Length ${small.length} >>\nstream\n`,
          ),
          small,
          ascii("\n"),
        ]),
      ),
      reason: "too_complex",
    };
  }
  return {
    pdf: wrapInDecoyLiteralStringDict(
      concatBytes([
        ascii(`1 0 obj\n<< /Type /ObjStm /N 1 /First 0 /Filter /FlateDecode /Length ${bomb.length} >>\nstream\n`),
        bomb,
        ascii("\nendstream\nendobj"),
      ]),
    ),
    reason: "too_large",
  };
}
