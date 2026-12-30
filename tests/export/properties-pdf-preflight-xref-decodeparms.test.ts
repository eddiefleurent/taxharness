import { deflateSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { countPdfPagesAsync, PdfPageCountError, preflightPdfBytes, preflightPdfStructure } from "../../src/security/limits.js";
import {
  parseDecodeParmsDict,
  parseXrefAuxDict,
  resolveXrefStageDecodeParms,
  unpredictXrefStream,
} from "../../src/security/pdf-preflight-xref-decode.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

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

function buildStreamObject(objNum: number, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const compressed = new Uint8Array(deflateSync(payload));
  return concatBytes([
    ascii(`${objNum} 0 obj\n<< /Filter /FlateDecode /Length ${compressed.byteLength} >>\nstream\n`),
    compressed,
    ascii("\nendstream\nendobj\n"),
  ]);
}

function encodePngUp(raw: Uint8Array, rowWidth: number): Uint8Array<ArrayBuffer> {
  const rows = raw.length / rowWidth;
  const out = new Uint8Array(rows * (rowWidth + 1));
  for (let r = 0; r < rows; r++) {
    const dst = r * (rowWidth + 1);
    out[dst] = 2;
    for (let c = 0; c < rowWidth; c++) {
      const cur = raw[r * rowWidth + c] ?? 0;
      const up = r > 0 ? (raw[(r - 1) * rowWidth + c] ?? 0) : 0;
      out[dst + 1 + c] = (cur - up) & 0xff;
    }
  }
  return out;
}

function encodeTiffPredictor(raw: Uint8Array, rowWidth: number, bpp = 1): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(raw.length);
  for (let rowStart = 0; rowStart < raw.length; rowStart += rowWidth) {
    for (let c = 0; c < rowWidth; c++) {
      const cur = raw[rowStart + c] ?? 0;
      const left = c >= bpp ? (raw[rowStart + c - bpp] ?? 0) : 0;
      out[rowStart + c] = (cur - left) & 0xff;
    }
  }
  return out;
}

type StageEncoding = "flate" | "flate_png_up" | "flate_tiff" | "flate_png_none_partial" | "raw";

interface XrefStreamOpts {
  hidden?: boolean;
  filterExpr?: string | null;
  decodeParmsExpr?: string;
  extraDictEntries?: string;
  stages?: readonly StageEncoding[];
  extraObjs?: readonly { id: number; body: string }[];
}

function buildPdfWithXrefStream(opts: XrefStreamOpts): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const offsets = new Map<number, number>();
  let cursor = 0;
  const push = (chunk: Uint8Array): number => {
    const start = cursor;
    chunks.push(chunk);
    cursor += chunk.byteLength;
    return start;
  };
  push(ascii("%PDF-1.5\n"));
  offsets.set(1, push(ascii("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")));
  offsets.set(2, push(ascii("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")));
  offsets.set(3, push(ascii("3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 5 0 R >>\nendobj\n")));
  const targetObj = buildStreamObject(5, ascii("BT (XRefStreamPayload) Tj ET"));
  if (opts.hidden ?? true) {
    offsets.set(4, push(ascii(`4 0 obj\n<< /Length ${targetObj.byteLength} >>\nstream\n`)));
    offsets.set(5, push(targetObj));
    push(ascii("\nendstream\nendobj\n"));
  } else {
    offsets.set(4, push(ascii("4 0 obj\n<< /Length 4 >>\nstream\ndata\nendstream\nendobj\n")));
    offsets.set(5, push(targetObj));
  }
  for (const extra of opts.extraObjs ?? []) offsets.set(extra.id, push(ascii(`${extra.id} 0 obj\n${extra.body}\nendobj\n`)));
  const xrefOffset = cursor;
  offsets.set(6, xrefOffset);
  const maxId = Math.max(6, ...(opts.extraObjs ?? []).map((o) => o.id));
  const rowWidth = 4;
  const table = new Uint8Array((maxId + 1) * rowWidth);
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id) ?? 0;
    if (off === 0) continue;
    table[id * rowWidth] = 1;
    table[id * rowWidth + 1] = (off >>> 8) & 0xff;
    table[id * rowWidth + 2] = off & 0xff;
  }
  let streamBody: Uint8Array = table;
  const stages = opts.stages ?? ["flate"];
  for (let s = stages.length - 1; s >= 0; s--) {
    const stage = stages[s];
    const cols = s === stages.length - 1 ? rowWidth : 1;
    if (stage === "raw") continue;
    if (stage === "flate_png_up") streamBody = new Uint8Array(deflateSync(encodePngUp(streamBody, cols)));
    else if (stage === "flate_tiff") streamBody = new Uint8Array(deflateSync(encodeTiffPredictor(streamBody, cols)));
    else if (stage === "flate_png_none_partial") {
      const partial = new Uint8Array(streamBody.byteLength + 1);
      partial[0] = 0;
      partial.set(streamBody, 1);
      streamBody = new Uint8Array(deflateSync(partial));
    } else streamBody = new Uint8Array(deflateSync(streamBody));
  }
  const filterPart = opts.filterExpr === null ? "" : ` /Filter ${opts.filterExpr ?? "/FlateDecode"}`;
  const dpPart = opts.decodeParmsExpr ? ` /DecodeParms ${opts.decodeParmsExpr}` : "";
  const extraPart = opts.extraDictEntries ? ` ${opts.extraDictEntries}` : "";
  push(
    ascii(
      `6 0 obj\n<< /Type /XRef /Size ${maxId + 1} /Root 1 0 R /W [1 2 1]${filterPart}${dpPart}${extraPart} /Length ${streamBody.byteLength} >>\nstream\n`,
    ),
  );
  push(streamBody);
  push(ascii(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`));
  return concatBytes(chunks);
}

describe("PDF preflight XRef DecodeParms and Predictor fail-closed validation", { timeout: 120_000 }, () => {
  const origWarn = console.warn;
  const origError = console.error;
  beforeAll(() => {
    const filter =
      (orig: (...args: unknown[]) => void) =>
      (...args: unknown[]) => {
        if (typeof args[0] === "string" && /^(?:Trying to parse invalid object:|Invalid object ref:)/.test(args[0])) return;
        orig(...args);
      };
    console.warn = filter(origWarn);
    console.error = filter(origError);
  });
  afterAll(() => {
    console.warn = origWarn;
    console.error = origError;
  });
  it("rejects indirect, aliased, mismatched, and partial-row XRef DecodeParms bypasses with too_complex", async () => {
    const indirectDictObj = [{ id: 7, body: "<< /Predictor 12 /Columns 4 >>" }];
    const indirectIntObj = [{ id: 8, body: "12" }];
    const variants: Array<[string, XrefStreamOpts]> = [
      ["indirect decodeParms dict", { decodeParmsExpr: "7 0 R", stages: ["flate_png_up"], extraObjs: indirectDictObj }],
      [
        "indirect decodeParms array entry",
        { filterExpr: "[/FlateDecode]", decodeParmsExpr: "[7 0 R]", stages: ["flate_png_up"], extraObjs: indirectDictObj },
      ],
      ["indirect predictor", { decodeParmsExpr: "<< /Predictor 8 0 R /Columns 4 >>", stages: ["flate_png_up"], extraObjs: indirectIntObj }],
      ["indirect columns", { decodeParmsExpr: "<< /Predictor 12 /Columns 8 0 R >>", stages: ["flate_png_up"], extraObjs: indirectIntObj }],
      [
        "indirect colors",
        { decodeParmsExpr: "<< /Predictor 12 /Columns 4 /Colors 8 0 R >>", stages: ["flate_png_up"], extraObjs: indirectIntObj },
      ],
      [
        "indirect bitsPerComponent",
        { decodeParmsExpr: "<< /Predictor 12 /Columns 4 /BitsPerComponent 8 0 R >>", stages: ["flate_png_up"], extraObjs: indirectIntObj },
      ],
      ["DP alias", { extraDictEntries: "/DP << /Predictor 12 /Columns 4 >>", stages: ["flate_png_up"] }],
      ["escaped DP alias", { extraDictEntries: "/#44P << /Predictor 12 /Columns 4 >>", stages: ["flate_png_up"] }],
      ["BPC alias", { decodeParmsExpr: "<< /Predictor 12 /Columns 4 /BPC 16 >>", stages: ["flate_png_up"] }],
      ["escaped BPC alias", { decodeParmsExpr: "<< /Predictor 12 /Columns 4 /#42PC 16 >>", stages: ["flate_png_up"] }],
      ["F external filter alias", { filterExpr: null, extraDictEntries: "/F /FlateDecode", stages: ["flate"] }],
      ["FFilter external filter", { extraDictEntries: "/FFilter /FlateDecode", stages: ["flate"] }],
      ["FDecodeParms external parms", { extraDictEntries: "/FDecodeParms << /Predictor 12 /Columns 4 >>", stages: ["flate"] }],
      [
        "filter array with dict decodeParms",
        { filterExpr: "[/FlateDecode]", decodeParmsExpr: "<< /Predictor 12 /Columns 4 >>", stages: ["flate"] },
      ],
      [
        "filter name with array decodeParms",
        { filterExpr: "/FlateDecode", decodeParmsExpr: "[<< /Predictor 12 /Columns 4 >>]", stages: ["flate"] },
      ],
      ["no filter with dict decodeParms", { filterExpr: null, decodeParmsExpr: "<< /Predictor 12 /Columns 4 >>", stages: ["raw"] }],
      ["predictor 0", { decodeParmsExpr: "<< /Predictor 0 /Columns 4 >>", stages: ["flate"] }],
      ["unsupported predictor 9", { decodeParmsExpr: "<< /Predictor 9 /Columns 4 >>", stages: ["flate"] }],
      ["unsupported predictor 16", { decodeParmsExpr: "<< /Predictor 16 /Columns 4 >>", stages: ["flate"] }],
      ["columns 0", { decodeParmsExpr: "<< /Predictor 1 /Columns 0 >>", stages: ["flate"] }],
      ["colors 0", { decodeParmsExpr: "<< /Predictor 1 /Colors 0 >>", stages: ["flate"] }],
      ["invalid bitsPerComponent 7", { decodeParmsExpr: "<< /Predictor 12 /Columns 4 /BitsPerComponent 7 >>", stages: ["flate_png_up"] }],
      ["unsupported tiff bpc 16", { decodeParmsExpr: "<< /Predictor 2 /Columns 4 /BitsPerComponent 16 >>", stages: ["flate_tiff"] }],
      ["overflow columns", { decodeParmsExpr: "<< /Predictor 12 /Columns 9007199254740991 >>", stages: ["flate_png_none_partial"] }],
      ["partial PNG row truncation bypass", { decodeParmsExpr: "<< /Predictor 12 /Columns 50 >>", stages: ["flate_png_none_partial"] }],
      ["partial TIFF row truncation bypass", { decodeParmsExpr: "<< /Predictor 2 /Columns 50 >>", stages: ["flate"] }],
      [
        "multi-stage hidden stream",
        {
          filterExpr: "[/FlateDecode /FlateDecode]",
          decodeParmsExpr: "[null << /Predictor 12 /Columns 4 >>]",
          stages: ["flate", "flate_png_up"],
        },
      ],
    ];
    for (const [label, opts] of variants) {
      const pdf = buildPdfWithXrefStream(opts);
      await expect(preflightPdfBytes(pdf, 20_000_000), label).rejects.toBeInstanceOf(PdfPageCountError);
      await expect(preflightPdfBytes(pdf, 20_000_000), label).rejects.toMatchObject({ reason: "too_complex" });
      await expect(countPdfPagesAsync(pdf), label).rejects.toMatchObject({ reason: "too_complex" });
      await expect(openNativePdf(pdf, 10), label).rejects.toMatchObject({ reason: "too_complex" });
    }
    const indirectStruct = buildPdfWithXrefStream({ decodeParmsExpr: "7 0 R", stages: ["flate_png_up"], extraObjs: indirectDictObj });
    expect(() => preflightPdfStructure(indirectStruct, 20_000_000)).toThrow(PdfPageCountError);
    try {
      preflightPdfStructure(indirectStruct, 20_000_000);
    } catch (err) {
      expect(err).toMatchObject({ reason: "too_complex" });
    }
  });

  it("accepts legitimate standard single-stage, null, omitted, and matched multi-stage inline XRef streams", async () => {
    const cleanVariants: Array<[string, XrefStreamOpts]> = [
      ["omitted DecodeParms", { hidden: false, stages: ["flate"] }],
      ["null DecodeParms", { hidden: false, decodeParmsExpr: "null", stages: ["flate"] }],
      ["empty DecodeParms dict", { hidden: false, decodeParmsExpr: "<< >>", stages: ["flate"] }],
      ["inline PNG Up predictor", { hidden: false, decodeParmsExpr: "<< /Columns 4 /Predictor 12 >>", stages: ["flate_png_up"] }],
      [
        "inline TIFF predictor 2",
        { hidden: false, decodeParmsExpr: "<< /Predictor 2 /Columns 4 /Colors 1 /BitsPerComponent 8 >>", stages: ["flate_tiff"] },
      ],
      [
        "matched 1-element Filter and DecodeParms arrays",
        { hidden: false, filterExpr: "[/FlateDecode]", decodeParmsExpr: "[<< /Columns 4 /Predictor 12 >>]", stages: ["flate_png_up"] },
      ],
      [
        "matched multi-stage Filter and DecodeParms arrays",
        {
          hidden: false,
          filterExpr: "[/FlateDecode /FlateDecode]",
          decodeParmsExpr: "[null << /Predictor 12 /Columns 4 >>]",
          stages: ["flate", "flate_png_up"],
        },
      ],
    ];
    for (const [label, opts] of cleanVariants) {
      const pdf = buildPdfWithXrefStream(opts);
      await expect(preflightPdfBytes(pdf, 20_000_000), label).resolves.toEqual({ compressed: true });
    }
  });

  it("validates aux dict parsing, DecodeParms domain checks, and Filter/DecodeParms shape parity", () => {
    const badAuxBodies = [
      "/Prev 1 0 R",
      "/XRefStm 2 0 R",
      "/Prev 10 /Prev 20",
      "/XRefStm 10 /XRefStm 20",
      "/DecodeParms null /DecodeParms null",
      "/DP << /Predictor 12 /Columns 4 >>",
      "/F /FlateDecode",
      "/FFilter /FlateDecode",
      "/FDecodeParms << /Predictor 12 /Columns 4 >>",
      "/DecodeParms 7 0 R",
      "/DecodeParms [7 0 R]",
      "/DecodeParms [null << /Predictor 12 /Columns 4 >>",
      "/Size 7 /Prev",
      "/Size 7 123",
      "/Size (unterminated",
    ];
    for (const body of badAuxBodies) {
      const raw = ascii(`<< ${body} >>`);
      expect(parseXrefAuxDict(raw, 0, raw.length).invalid, body).toBe(true);
    }
    const badParmsBodies = [
      "/Predictor 1 0 R /Columns 4",
      "/Predictor 12 /Columns 4 0 R",
      "/Predictor 12 /Predictor 1",
      "/Predictor /None",
      "/Predictor 0",
      "/Predictor 3",
      "/Predictor 9",
      "/Predictor 16",
      "/Columns -4",
      "/Columns 0",
      "/Colors 0",
      "/BitsPerComponent 0",
      "/BitsPerComponent 7",
      "/Predictor 2 /BitsPerComponent 16",
      "/Predictor 12 /Columns 100000000",
      "/Predictor 12 /Columns 4 /BPC 8",
      "/Predictor",
      "/Extra (unterminated",
    ];
    for (const body of badParmsBodies) {
      const raw = ascii(`<< ${body} >>`);
      expect(parseDecodeParmsDict(raw, 0, raw.length).valid, body).toBe(false);
    }
    const stageFor = (raw: string, n: number, isArray: boolean) =>
      resolveXrefStageDecodeParms(parseXrefAuxDict(ascii(raw), 0, raw.length), n, isArray);
    const single = "<< /DecodeParms << /Predictor 12 /Columns 4 >> >>";
    expect(stageFor(single, 0, false)).toBeNull();
    expect(stageFor(single, 1, false)?.length).toBe(1);
    expect(stageFor(single, 1, true)).toBeNull();
    expect(stageFor(single, 2, true)).toBeNull();
    const pair = "<< /DecodeParms [null << /Predictor 12 /Columns 4 >>] >>";
    expect(stageFor(pair, 1, false)).toBeNull();
    expect(stageFor(pair, 1, true)).toBeNull();
    expect(stageFor(pair, 2, false)).toBeNull();
    expect(stageFor(pair, 2, true)?.length).toBe(2);
    const empty = "<< /DecodeParms null >>";
    expect(stageFor(empty, 0, false)).toEqual([]);
    expect(stageFor(empty, 1, false)).toEqual([]);
    expect(stageFor(empty, 2, true)).toEqual([]);
  });

  it("property: multi-stage inline XRef DecodeParms rejects hidden streams and accepts clean streams", async () => {
    await runAsyncProperty({
      name: "multi-stage inline xref decodeParms parity",
      runs: 12,
      baseSeed: 0x4ef0_0008,
      generate: (rng) => ({
        hidden: rng.bool(),
        stage0: rng.pick(["flate", "flate_png_up", "flate_tiff"] as const),
        stage1: rng.pick(["flate", "flate_png_up", "flate_tiff"] as const),
      }),
      check: async ({ hidden, stage0, stage1 }) => {
        const parmFor = (stage: "flate" | "flate_png_up" | "flate_tiff", cols: number): string =>
          stage === "flate"
            ? "null"
            : stage === "flate_png_up"
              ? `<< /Predictor 12 /Columns ${cols} >>`
              : `<< /Predictor 2 /Columns ${cols} >>`;
        const pdf = buildPdfWithXrefStream({
          hidden,
          filterExpr: "[/FlateDecode /FlateDecode]",
          decodeParmsExpr: `[${parmFor(stage0, 1)} ${parmFor(stage1, 4)}]`,
          stages: [stage0, stage1],
        });
        if (hidden) {
          await expect(preflightPdfBytes(pdf, 20_000_000)).rejects.toMatchObject({ reason: "too_complex" });
        } else {
          await expect(preflightPdfBytes(pdf, 20_000_000)).resolves.toEqual({ compressed: true });
        }
      },
    });
  });

  it("property: unpredictXrefStream round-trips PNG Up and TIFF predictors and rejects truncated rows", () => {
    runProperty({
      name: "unpredictXrefStream round-trip and truncation oracle",
      runs: 40,
      baseSeed: 0x4ef0_0009,
      generate: (rng) => {
        const columns = rng.int(1, 16);
        const rows = rng.int(1, 24);
        const predictor = rng.pick([2, 12] as const);
        const raw = new Uint8Array(rows * columns);
        for (let i = 0; i < raw.length; i++) raw[i] = rng.int(0, 255);
        const dropBytes = rng.int(1, predictor === 12 ? columns : Math.max(1, columns - 1));
        return { columns, predictor, raw, dropBytes };
      },
      check: ({ columns, predictor, raw, dropBytes }) => {
        const parms = { predictor, columns, colors: 1, bitsPerComponent: 8 };
        const encoded = predictor === 12 ? encodePngUp(raw, columns) : encodeTiffPredictor(raw, columns);
        const decoded = unpredictXrefStream(encoded, parms);
        expect(decoded).toEqual(raw);
        if (predictor === 12 || columns > 1) {
          const truncated = encoded.subarray(0, Math.max(1, encoded.length - dropBytes));
          const stride = predictor === 12 ? columns + 1 : columns;
          if (truncated.length % stride !== 0) {
            expect(unpredictXrefStream(truncated, parms)).toBeNull();
          }
        }
      },
    });
  });
});
