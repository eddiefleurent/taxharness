import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDF } from "@libpdf/core";
import * as fc from "fast-check";
import { Window } from "happy-dom";
import * as pdfLib from "pdf-lib";
import {
  PDFContext,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFObjectStreamParser,
  PDFParser,
  PDFRawStream,
  PDFWriter,
  PDFXRefStreamParser,
} from "pdf-lib";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { checkBundleBudget, DYNAMIC_CHUNK_BUDGET_BYTES } from "../../scripts/verify/check-bundle-budget.js";
import { openNativePdf } from "../../src/pipeline/native-pdf/native-pdf-pages.js";
import { stageDocuments } from "../../src/pipeline/prepare.js";
import { parseEncryptedPdfOnce } from "../../src/security/pdf-decrypt-core.js";
import {
  assertBoundedRawStreamInflation,
  hasEncryptDictionary,
  INGEST_MAX_PDF_INFLATED_BYTES,
  INGEST_MAX_PDF_OBJECT_STREAMS,
  INGEST_MAX_PDF_STREAM_BYTES,
  INGEST_MAX_PDF_XREF_ENTRIES,
  PdfPageCountError,
} from "../../src/security/pdf-preflight.js";
import { unlockLocalPdf } from "../../src/security/pdf-unlock.js";
import { ingestDeps, parseIngestForm } from "../../src/server/ingest/ingest-form.js";
import { requestIngest } from "../../src/ui/upload/ingest-request.js";
import { prepareBrowserPdf } from "../../src/ui/upload/pdf-unlock.js";
import { makeZip } from "../helpers/import-fixtures.js";
import { buildXRefBombPdf, deflateStages, encryptLegacyFixture, encryptR5Fixture, fixture } from "../helpers/pdf-unlock-fixtures.js";

const limit = 1_000_000;

type UnlockScheme = "r2" | "r4" | "r5" | "r6";

async function encryptedFixture(scheme: UnlockScheme, width: number, userPassword: string, ownerPassword: string): Promise<Uint8Array> {
  if (scheme === "r2")
    return encryptLegacyFixture(userPassword, { version: 1, revision: 2, keyLen: 5, aes: false }, width, -4, ownerPassword);
  if (scheme === "r4")
    return encryptLegacyFixture(userPassword, { version: 4, revision: 4, keyLen: 16, aes: true }, width, -4, ownerPassword);
  if (scheme === "r5") return encryptR5Fixture(userPassword, width);
  return (await fixture(userPassword, width, true, true, ownerPassword)).locked;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("on-device PDF unlock", () => {
  it("recovers page geometry and metadata with the supplied password only; failures are opaque", { timeout: 30_000 }, async () => {
    const logs = ["log", "error", "warn", "info", "debug"] as const;
    const spies = logs.map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 300, max: 612 }), async (width) => {
        const password = ` ${crypto.randomUUID()} `;
        const { locked, original } = await fixture(password, width);
        await expect(PDFDocument.load(locked)).rejects.toThrow(/encrypted/i);
        const never = vi.fn(async () => null);
        expect(await unlockLocalPdf(original, never, limit)).toEqual({ kind: "plain" });
        expect(never).not.toHaveBeenCalled();
        expect(await unlockLocalPdf(locked, never, limit)).toEqual({ kind: "cancelled" });
        expect(await unlockLocalPdf(locked, async () => password.trim(), limit)).toEqual({ kind: "locked" });
        expect(
          await unlockLocalPdf(
            locked,
            async () => {
              throw new Error(password);
            },
            limit,
          ),
        ).toEqual({ kind: "unsupported" });
        const result = await unlockLocalPdf(locked, async () => password, limit);
        if (result.kind !== "unlocked") throw new Error("Expected a plaintext PDF");
        const recovered = await PDFDocument.load(result.bytes);
        expect(recovered.getPageCount()).toBe(2);
        expect(recovered.getPage(0).getSize()).toEqual({ width, height: 680 });
        expect(recovered.getTitle()).toBe("Synthetic Form W-2");
        expect(new TextDecoder().decode(result.bytes).includes(password)).toBe(false);
        expect(spies.some((spy) => JSON.stringify(spy.mock.calls).includes(password.trim()))).toBe(false);
      }),
      { numRuns: 5 },
    );
  });

  it("unlocks owner-password-only encrypted PDFs transparently with an empty user password and no prompt", {
    timeout: 30_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("r2", "r4", "r5", "r6"), fc.integer({ min: 300, max: 612 }), async (scheme, width) => {
        const ownerPassword = `owner-${crypto.randomUUID()}`;
        const locked = await encryptedFixture(scheme, width, "", ownerPassword);
        const oracle = await PDF.load(locked, { credentials: "" });
        expect(oracle.isEncrypted).toBe(true);
        expect(oracle.isAuthenticated).toBe(true);
        const readPassword = vi.fn(async () => ownerPassword);
        const result = await unlockLocalPdf(locked, readPassword, limit);
        expect(readPassword).not.toHaveBeenCalled();
        if (result.kind !== "unlocked") throw new Error(`Expected transparent unlock for ${scheme}, got ${result.kind}`);
        const recovered = await PDFDocument.load(result.bytes);
        expect(recovered.getPageCount()).toBe(2);
        expect(recovered.getPage(0).getSize()).toEqual({ width, height: 680 });
        expect(recovered.getTitle()).toBe("Synthetic Form W-2");
      }),
      { numRuns: 4 },
    );
  });

  it("keeps user-password-protected PDFs locked for empty or wrong passwords and unlocks only with the right one", {
    timeout: 30_000,
  }, async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("r2", "r4", "r5", "r6"), fc.integer({ min: 300, max: 612 }), async (scheme, width) => {
        const password = `user-${crypto.randomUUID()}`;
        const locked = await encryptedFixture(scheme, width, password, `owner-${crypto.randomUUID()}`);
        expect((await PDF.load(locked, { credentials: "" })).isAuthenticated).toBe(false);
        expect((await PDF.load(locked, { credentials: "wrong-password" })).isAuthenticated).toBe(false);
        expect((await PDF.load(locked, { credentials: password })).isAuthenticated).toBe(true);
        expect(await unlockLocalPdf(locked, async () => "", limit)).toEqual({ kind: "locked" });
        expect(await unlockLocalPdf(locked, async () => "wrong-password", limit)).toEqual({ kind: "locked" });
        expect(await unlockLocalPdf(locked, async () => null, limit)).toEqual({ kind: "cancelled" });
        const prompt = vi.fn(async () => password);
        const result = await unlockLocalPdf(locked, prompt, limit);
        expect(prompt).toHaveBeenCalledTimes(1);
        if (result.kind !== "unlocked") throw new Error(`Expected password unlock for ${scheme}, got ${result.kind}`);
        const recovered = await PDFDocument.load(result.bytes);
        expect(recovered.getPageCount()).toBe(2);
        expect(recovered.getPage(0).getSize()).toEqual({ width, height: 680 });
        expect(recovered.getTitle()).toBe("Synthetic Form W-2");
      }),
      { numRuns: 4 },
    );
  });

  it("unlocks owner-password-only PDFs in the browser without a modal and allows empty modal submission for locked PDFs", async () => {
    const win = new Window();
    vi.stubGlobal("document", win.document);
    const ownerOnly = await encryptedFixture("r6", 430, "", "owner-browser");
    const ownerFile = new File([new Uint8Array(ownerOnly)], "owner-only.pdf", { type: "application/pdf" });
    const unlockedFile = await prepareBrowserPdf(ownerFile, false);
    expect(document.querySelector("dialog")).toBeNull();
    expect(unlockedFile).not.toBe(ownerFile);
    expect((await PDFDocument.load(await unlockedFile.arrayBuffer())).getTitle()).toBe("Synthetic Form W-2");
    const userLocked = await encryptedFixture("r6", 430, "user-browser", "owner-browser");
    const userFile = new File([new Uint8Array(userLocked)], "user-locked.pdf", { type: "application/pdf" });
    const pending = prepareBrowserPdf(userFile, false);
    await vi.waitFor(() => expect(document.querySelector("dialog input[type=password]")).not.toBeNull());
    const input = document.querySelector<HTMLInputElement>("dialog input");
    if (!input) throw new Error("Expected password input");
    const submit = document.querySelector<HTMLButtonElement>("dialog button:last-child");
    if (!submit) throw new Error("Expected submit button");
    input.value = "";
    submit.click();
    await expect(pending).rejects.toThrow("Incorrect PDF password");
    expect(document.querySelector("dialog")).toBeNull();
    await win.happyDOM.close();
  });

  it("unlocks R2 RC4-40, R3 RC4-128, R4 AES-128, R5 AES-256, and R6 AES-256 encrypted PDFs", { timeout: 30_000 }, async () => {
    const password = "tax-2025-password";
    const vectors: Array<{ label: string; bytes: Uint8Array; width: number }> = [
      {
        label: "R2 RC4-40",
        bytes: await encryptLegacyFixture(password, { version: 1, revision: 2, keyLen: 5, aes: false }, 360),
        width: 360,
      },
      {
        label: "R3 RC4-128",
        bytes: await encryptLegacyFixture(password, { version: 2, revision: 3, keyLen: 16, aes: false }, 390),
        width: 390,
      },
      {
        label: "R4 AES-128",
        bytes: await encryptLegacyFixture(password, { version: 4, revision: 4, keyLen: 16, aes: true }, 410),
        width: 410,
      },
      { label: "R5 AES-256", bytes: await encryptR5Fixture(password, 430), width: 430 },
      { label: "R6 AES-256", bytes: (await fixture(password, 450)).locked, width: 450 },
    ];
    for (const vector of vectors) {
      const oracle = await PDF.load(vector.bytes, { credentials: password });
      expect(oracle.isAuthenticated, vector.label).toBe(true);
      const wrong = await unlockLocalPdf(vector.bytes, async () => "wrong-password", limit);
      expect(wrong, vector.label).toEqual({ kind: "locked" });
      const prompt = vi.fn(async () => password);
      const result = await unlockLocalPdf(vector.bytes, prompt, limit);
      expect(prompt, vector.label).toHaveBeenCalledTimes(1);
      if (result.kind !== "unlocked") throw new Error(`Expected unlocked PDF for ${vector.label}, got ${result.kind}`);
      const recovered = await PDFDocument.load(result.bytes);
      expect(recovered.getPageCount(), vector.label).toBe(2);
      expect(recovered.getPage(0).getSize(), vector.label).toEqual({ width: vector.width, height: 680 });
      expect(recovered.getTitle(), vector.label).toBe("Synthetic Form W-2");
    }
  });

  it("parses an encrypted PDF once across wrong-password retries and eventual unlock", async () => {
    const password = crypto.randomUUID();
    const { locked } = await fixture(password);
    const parseSpy = vi.spyOn(PDFParser, "forBytesWithOptions");
    const attempts = ["wrong-1", "wrong-2", password];
    const readPassword = vi.fn(async (retry: boolean) => {
      const idx = readPassword.mock.calls.length - 1;
      expect(retry).toBe(idx > 0);
      return attempts[idx] ?? null;
    });
    const result = await unlockLocalPdf(locked, readPassword, limit);
    expect(result.kind).toBe("unlocked");
    expect(readPassword).toHaveBeenCalledTimes(3);
    expect(parseSpy).toHaveBeenCalledTimes(1);
    parseSpy.mockClear();
    const lockedResult = await unlockLocalPdf(locked, async () => "always-wrong", limit);
    expect(lockedResult).toEqual({ kind: "locked" });
    expect(parseSpy).toHaveBeenCalledTimes(1);
  });

  it("honors copy restrictions, modify restrictions, owner passwords, unsupported crypt filters, and size limits", async () => {
    const password = crypto.randomUUID();
    const { locked: noCopy, ownerPassword } = await fixture(password, 420, false, true);
    const { locked: noModify } = await fixture(password, 420, true, false);
    expect(await unlockLocalPdf(noCopy, async () => password, limit)).toEqual({ kind: "unsupported" });
    expect(await unlockLocalPdf(noModify, async () => password, limit)).toEqual({ kind: "unsupported" });
    expect(await unlockLocalPdf(noCopy, async () => password, 1)).toEqual({ kind: "unsupported" });
    const ownerUnlockR6 = await unlockLocalPdf(noCopy, async () => ownerPassword, limit);
    if (ownerUnlockR6.kind !== "unlocked") throw new Error(`Expected owner unlock for R6, got ${ownerUnlockR6.kind}`);
    expect((await PDFDocument.load(ownerUnlockR6.bytes)).getTitle()).toBe("Synthetic Form W-2");
    for (const spec of [
      { version: 1 as const, revision: 2 as const, keyLen: 5 as const, aes: false },
      { version: 4 as const, revision: 4 as const, keyLen: 16 as const, aes: true },
    ]) {
      const ownerSecret = `owner-${spec.revision}`;
      const lockedLegacy = await encryptLegacyFixture("user-pass", spec, 400, -4, ownerSecret);
      const unlocked = await unlockLocalPdf(lockedLegacy, async () => ownerSecret, limit);
      if (unlocked.kind !== "unlocked") throw new Error(`Expected owner unlock for R${spec.revision}, got ${unlocked.kind}`);
      expect((await PDFDocument.load(unlocked.bytes)).getTitle()).toBe("Synthetic Form W-2");
    }
    const r5Bytes = await encryptR5Fixture("r5-pass", 420);
    const badCfm = new TextEncoder().encode(new TextDecoder("latin1").decode(r5Bytes).replace("/AESV3", "/CustomCFM"));
    expect(await unlockLocalPdf(badCfm, async () => "r5-pass", limit)).toEqual({ kind: "unsupported" });
    const missingCf = new TextEncoder().encode(new TextDecoder("latin1").decode(r5Bytes).replace("/CF ", "/NoCF "));
    expect(await unlockLocalPdf(missingCf, async () => "r5-pass", limit)).toEqual({ kind: "unsupported" });
  });

  it("rejects encrypted PDFs exceeding maxPages before saving", async () => {
    const password = crypto.randomUUID();
    const { locked } = await fixture(password);
    const serializeSpy = vi.spyOn(PDFWriter.prototype, "serializeToBuffer");
    expect(await unlockLocalPdf(locked, async () => password, limit, undefined, 1)).toEqual({ kind: "unsupported" });
    expect(serializeSpy).not.toHaveBeenCalled();
    const ok = await unlockLocalPdf(locked, async () => password, limit, undefined, 2);
    expect(ok.kind).toBe("unlocked");
    expect(serializeSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed headers, oversized XRef /Size, and excessive /ObjStm streams before PDFParser or password prompt", async () => {
    const encoder = new TextEncoder();
    const missingHeader = encoder.encode("NOT-A-PDF\n<< /Encrypt 1 0 R >>\n");
    const oversizedXref = encoder.encode(
      `%PDF-1.7\n1 0 obj\n<< /Type /XRef /Size ${INGEST_MAX_PDF_XREF_ENTRIES + 1} /W [1 2 1] /Encrypt 2 0 R >>\nstream\nabc\nendstream\nendobj\n`,
    );
    const objStmChunk = "1 0 obj\n<< /Type /ObjStm /Filter /FlateDecode >>\nstream\nx\nendstream\nendobj\n";
    const excessiveObjStm = encoder.encode(`%PDF-1.7\n<< /Encrypt 2 0 R >>\n${objStmChunk.repeat(INGEST_MAX_PDF_OBJECT_STREAMS + 1)}`);
    const parseSpy = vi.spyOn(PDFParser, "forBytesWithOptions");
    const readPassword = vi.fn(async () => "secret");
    for (const payload of [missingHeader, oversizedXref, excessiveObjStm]) {
      expect(await unlockLocalPdf(payload, readPassword, limit)).toEqual({ kind: "unsupported" });
    }
    expect(await unlockLocalPdf(encoder.encode("not-a-real-pdf"), readPassword, limit)).toEqual({ kind: "plain" });
    expect(readPassword).not.toHaveBeenCalled();
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it("rejects single-stage and stacked /FlateDecode bombs in /XRef streams before PDFParser or password prompt", async () => {
    const oversized = new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 4096);
    const singleStageXRef = buildXRefBombPdf(deflateStages(oversized, 1), "/FlateDecode");
    const stackedXRef = buildXRefBombPdf(deflateStages(oversized, 2), "[/FlateDecode /FlateDecode]");
    const tooManyStagesXRef = buildXRefBombPdf(
      deflateStages(new Uint8Array(64), 1),
      "[/FlateDecode /FlateDecode /FlateDecode /FlateDecode /FlateDecode]",
    );
    const unsupportedFilterXRef = buildXRefBombPdf(new Uint8Array([0x30, 0x30]), "/ASCIIHexDecode");
    const parseSpy = vi.spyOn(PDFParser, "forBytesWithOptions");
    const readPassword = vi.fn(async () => "secret");
    for (const payload of [singleStageXRef, stackedXRef, tooManyStagesXRef, unsupportedFilterXRef]) {
      expect(await unlockLocalPdf(payload, readPassword, limit)).toEqual({ kind: "unsupported" });
    }
    expect(readPassword).not.toHaveBeenCalled();
    expect(parseSpy).not.toHaveBeenCalled();
    const origXRefForStream = PDFXRefStreamParser.forStream;
    await expect(parseEncryptedPdfOnce(pdfLib, singleStageXRef)).rejects.toThrow(PdfPageCountError);
    await expect(parseEncryptedPdfOnce(pdfLib, stackedXRef)).rejects.toThrow(PdfPageCountError);
    expect(PDFXRefStreamParser.forStream).toBe(origXRefForStream);
    const origParseDoc = PDFParser.prototype.parseDocument;
    vi.spyOn(PDFParser.prototype, "parseDocument").mockRejectedValueOnce(new Error("boom"));
    await expect(parseEncryptedPdfOnce(pdfLib, singleStageXRef)).rejects.toThrow("boom");
    expect(PDFXRefStreamParser.forStream).toBe(origXRefForStream);
    expect(PDFParser.prototype.parseDocument).not.toBeUndefined();
    void origParseDoc;
  });

  it("allows uncompressed, /Fl alias, and /DecodeParms streams while rejecting invalid filter chains", async () => {
    const ctx = PDFContext.create();
    const small = new Uint8Array(128).fill(7);
    const deflated = deflateStages(small, 1);
    const uncompressed = PDFRawStream.of(ctx.obj({ Length: PDFNumber.of(small.length) }), small);
    const flAlias = PDFRawStream.of(ctx.obj({ Filter: PDFName.of("Fl"), Length: PDFNumber.of(deflated.length) }), deflated);
    const withPredictor = PDFRawStream.of(
      ctx.obj({
        Filter: PDFName.of("FlateDecode"),
        DecodeParms: ctx.obj({ Predictor: PDFNumber.of(12), Columns: PDFNumber.of(4) }),
        Length: PDFNumber.of(deflated.length),
      }),
      deflated,
    );
    const unsupported = PDFRawStream.of(ctx.obj({ Filter: PDFName.of("LZWDecode"), Length: PDFNumber.of(4) }), new Uint8Array(4));
    const fiveStages = PDFRawStream.of(
      ctx.obj({ Filter: ctx.obj(Array.from({ length: 5 }, () => PDFName.of("FlateDecode"))), Length: PDFNumber.of(deflated.length) }),
      deflated,
    );
    expect(await assertBoundedRawStreamInflation(pdfLib, uncompressed, INGEST_MAX_PDF_INFLATED_BYTES)).toBe(small.length);
    expect(await assertBoundedRawStreamInflation(pdfLib, flAlias, INGEST_MAX_PDF_INFLATED_BYTES)).toBe(small.length);
    expect(await assertBoundedRawStreamInflation(pdfLib, withPredictor, INGEST_MAX_PDF_INFLATED_BYTES)).toBe(small.length);
    await expect(assertBoundedRawStreamInflation(pdfLib, unsupported, INGEST_MAX_PDF_INFLATED_BYTES)).rejects.toThrow(PdfPageCountError);
    await expect(assertBoundedRawStreamInflation(pdfLib, fiveStages, INGEST_MAX_PDF_INFLATED_BYTES)).rejects.toThrow(PdfPageCountError);
  });

  it("rejects encrypted and passthrough /ObjStm inflation bombs across AES-256 and legacy decryption", { timeout: 30_000 }, async () => {
    const password = "objstm-bomb-password";
    const oversized = new Uint8Array(INGEST_MAX_PDF_STREAM_BYTES + 4096);
    const singleBomb = deflateStages(oversized, 1);
    const stackedBomb = deflateStages(oversized, 2);
    const vectors: Array<{ label: string; bytes: Uint8Array }> = [
      {
        label: "R5 AES-256 encrypted single-stage ObjStm bomb",
        bytes: await encryptR5Fixture(password, 420, -4, { contents: singleBomb, filterStages: 1 }),
      },
      {
        label: "R5 AES-256 encrypted stacked ObjStm bomb",
        bytes: await encryptR5Fixture(password, 420, -4, { contents: stackedBomb, filterStages: 2 }),
      },
      {
        label: "R5 AES-256 passthrough ObjStm bomb",
        bytes: await encryptR5Fixture(password, 420, -4, { contents: singleBomb, filterStages: 1, passthroughStreams: true }),
      },
      {
        label: "R4 legacy encrypted ObjStm bomb",
        bytes: await encryptLegacyFixture(password, { version: 4, revision: 4, keyLen: 16, aes: true }, 410, -4, "owner-secret", {
          contents: singleBomb,
          filterStages: 1,
        }),
      },
      {
        label: "R4 legacy passthrough ObjStm bomb",
        bytes: await encryptLegacyFixture(password, { version: 4, revision: 4, keyLen: 16, aes: true }, 410, -4, "owner-secret", {
          contents: stackedBomb,
          filterStages: 2,
          passthroughStreams: true,
        }),
      },
    ];
    for (const vector of vectors) {
      const parseIntoContextSpy = vi.spyOn(PDFObjectStreamParser.prototype, "parseIntoContext");
      const prompt = vi.fn(async () => password);
      const result = await unlockLocalPdf(vector.bytes, prompt, limit);
      expect(prompt, vector.label).toHaveBeenCalledTimes(vector.label.includes("passthrough") ? 0 : 1);
      expect(result, vector.label).toEqual({ kind: "unsupported" });
      expect(parseIntoContextSpy, vector.label).not.toHaveBeenCalled();
      parseIntoContextSpy.mockRestore();
    }
  });

  it("enforces dynamic chunk gzip budgets in checkBundleBudget", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => errorSpy.mockRestore());
    const dir = mkdtempSync(join(tmpdir(), "bundle-budget-"));
    try {
      mkdirSync(join(dir, "assets"), { recursive: true });
      writeFileSync(
        join(dir, "index.html"),
        '<link rel="stylesheet" href="/assets/app.css"><script type="module" src="/assets/main.js"></script>',
      );
      writeFileSync(join(dir, "assets", "app.css"), "body{color:#000}");
      writeFileSync(join(dir, "assets", "main.js"), "console.log('ok');");
      writeFileSync(join(dir, "assets", "lazy-small.js"), "export const x = 1;");
      expect(checkBundleBudget(dir).ok).toBe(true);
      writeFileSync(join(dir, "assets", "lazy-huge.js"), randomBytes(DYNAMIC_CHUNK_BUDGET_BYTES + 16_384));
      const over = checkBundleBudget(dir);
      expect(over.ok).toBe(false);
      expect(over.dynamicChunks.some((chunk) => chunk.label === "assets/lazy-huge.js" && !chunk.ok)).toBe(true);
      expect(errorSpy).toHaveBeenCalledTimes(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends only the verified PDF after consent, clears password fields and never uploads on cancel", async () => {
    const win = new Window();
    vi.stubGlobal("document", win.document);
    const password = crypto.randomUUID();
    const { file } = await fixture(password);
    const form = new FormData();
    form.append("files", file);
    const fetchSpy = vi.fn(async (_path: string, _options: RequestInit) => Response.json({ taxInput: {}, result: {} }));
    vi.stubGlobal("fetch", fetchSpy);
    const run = () => requestIngest(form, () => undefined, undefined, { renderTriageImages: async () => [] });
    const prompt = async () => {
      await vi.waitFor(() => expect(document.querySelector("dialog input[type=password]")).not.toBeNull());
      return document.querySelector<HTMLInputElement>("dialog input")!;
    };
    const cancelled = run();
    const first = await prompt();
    first.value = password;
    document.querySelector<HTMLButtonElement>("dialog button")!.click();
    await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
    expect(first.value).toBe("");
    expect(fetchSpy).not.toHaveBeenCalled();
    const pending = run();
    const wrong = await prompt();
    wrong.value = "incorrect";
    document.querySelector<HTMLButtonElement>("dialog button:last-child")!.click();
    const retry = await prompt();
    expect(wrong.value).toBe("");
    expect(document.body.textContent).toContain("Try again");
    expect(fetchSpy).not.toHaveBeenCalled();
    retry.value = password;
    document.querySelector<HTMLButtonElement>("dialog button:last-child")!.click();
    await pending;
    expect(retry.value).toBe("");
    expect(document.querySelector("dialog")).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe("/api/ingest");
    expect(JSON.stringify(init.headers).includes(password)).toBe(false);
    const body = init.body as FormData;
    expect([...body.keys()]).toEqual(["files"]);
    const uploaded = body.get("files") as File;
    expect(uploaded.name).toBe(file.name);
    expect((await uploaded.text()).includes(password)).toBe(false);
    expect((await PDFDocument.load(await uploaded.arrayBuffer())).getTitle()).toBe("Synthetic Form W-2");
    const controller = new AbortController();
    const local = prepareBrowserPdf(file, false, controller.signal);
    const active = await prompt();
    expect(document.body.textContent).toContain("stay on this device");
    active.value = password;
    controller.abort();
    await expect(local).rejects.toMatchObject({ name: "AbortError" });
    expect(active.value).toBe("");
    expect(document.querySelector("dialog")).toBeNull();
    await win.happyDOM.close();
  });

  it("accepts a local-only environment secret over stdio, without leaking it to JSON-RPC, stderr or disk", {
    timeout: 30_000,
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "local-unlock-"));
    try {
      const password = crypto.randomUUID();
      const { locked } = await fixture(password);
      const path = join(dir, "sample.pdf");
      const outputPath = join(dir, "draft.json");
      writeFileSync(path, locked);
      const call = (value: string) => {
        const input = JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "taxharness_ingest_files", arguments: { paths: [path], outputPath } },
        });
        const { stdout, stderr, status } = spawnSync("bun", ["src/mcp/server.ts"], {
          input: `${input}\n`,
          encoding: "utf8",
          timeout: 8_000,
          env: { ...process.env, TAXHARNESS_PDF_PASSWORD: value },
        });
        expect(status).toBe(0);
        expect((stdout + stderr).includes(password)).toBe(false);
        if (value) expect((stdout + stderr).includes(value)).toBe(false);
        return JSON.parse(stdout).result;
      };
      expect(call("").isError).toBe(true);
      expect(call(crypto.randomUUID()).isError).toBe(true);
      expect(existsSync(outputPath)).toBe(false);
      expect(call(password).structuredContent.warnings[0].message).toContain("Unlocked 2 PDF page(s) locally");
      expect(readFileSync(outputPath, "utf8").includes(password)).toBe(false);
      expect(readdirSync(dir).sort()).toEqual(["draft.json", "sample.pdf"]);
      expect(Buffer.compare(readFileSync(path), locked)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("unlocks owner-password-only PDFs in parseIngestForm while preserving encrypted, plain, and page-budget behavior", async () => {
    const ownerR4 = await encryptedFixture("r4", 410, "", "owner-r4");
    const ownerR6 = await encryptedFixture("r6", 430, "", "owner-r6");
    const { original: plain, locked: userLocked } = await fixture("user-secret", 420);

    for (const [name, bytes] of [
      ["owner-r4.pdf", ownerR4],
      ["owner-r6.pdf", ownerR6],
      ["plain.pdf", plain],
    ] as const) {
      const form = new FormData();
      form.append("files", new File([new Uint8Array(bytes)], name, { type: "application/pdf" }));
      const parsed = await parseIngestForm(form);
      if (parsed instanceof Response) throw new Error(`Expected parsed form for ${name}, got ${parsed.status}`);
      const content = parsed.docs[0]?.content;
      if (!(content instanceof Uint8Array)) throw new Error(`Expected Uint8Array content for ${name}`);
      expect(hasEncryptDictionary(content), name).toBe(false);
      const recovered = await PDFDocument.load(content);
      expect(recovered.getPageCount(), name).toBe(2);
      expect(recovered.getTitle(), name).toBe("Synthetic Form W-2");
    }

    const lockedForm = new FormData();
    lockedForm.append("files", new File([new Uint8Array(userLocked)], "locked.pdf", { type: "application/pdf" }));
    const lockedRes = await parseIngestForm(lockedForm);
    expect(lockedRes).toBeInstanceOf(Response);
    if (lockedRes instanceof Response) {
      expect(lockedRes.status).toBe(400);
      expect(await lockedRes.json()).toEqual({ error: "encrypted_pdf", filename: "locked.pdf", documentIndex: 0 });
    }

    const budgetForm = new FormData();
    budgetForm.append("files", new File([new Uint8Array(plain)], "first.pdf", { type: "application/pdf" }));
    budgetForm.append("files", new File([new Uint8Array(ownerR4)], "second.pdf", { type: "application/pdf" }));
    const budgetRes = await parseIngestForm(budgetForm, { maxPages: 3 });
    expect(budgetRes).toBeInstanceOf(Response);
    if (budgetRes instanceof Response) {
      expect(budgetRes.status).toBe(413);
      expect(await budgetRes.json()).toEqual({ error: "too_many_pages", filename: "second.pdf", documentIndex: 1 });
    }
  });

  it("unlocks owner-password-only PDFs in openNativePdf and server-unpacked ZIP archives with skipped files", async () => {
    const ownerR4 = await encryptedFixture("r4", 410, "", "owner-r4");
    const ownerR6 = await encryptedFixture("r6", 430, "", "owner-r6");
    const { original: plain, locked: userLocked } = await fixture("user-secret", 420);

    for (const [label, bytes] of [
      ["owner-r4", ownerR4],
      ["owner-r6", ownerR6],
      ["plain", plain],
    ] as const) {
      const native = await openNativePdf(bytes, 10);
      try {
        expect(native.pageCount, label).toBe(2);
        expect(await native.pageUrl(0), label).toMatch(/^data:application\/pdf;base64,/);
      } finally {
        native.close?.();
      }
    }

    await expect(openNativePdf(userLocked, 10)).rejects.toMatchObject({ reason: "encrypted" });
    await expect(openNativePdf(ownerR4, 10, undefined, ownerR4.byteLength - 1)).rejects.toMatchObject({ reason: "too_large" });

    const archive = makeZip([
      { name: "owner-only.pdf", content: ownerR4 },
      { name: "scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
    ]);
    const zipForm = new FormData();
    zipForm.append("files", new File([archive], "packet.zip", { type: "application/zip" }));
    const parsedZip = await parseIngestForm(zipForm);
    if (parsedZip instanceof Response) throw new Error(`Expected parsed ZIP form, got ${parsedZip.status}`);
    const importWarnings: Array<{ filename: string; message: string }> = [];
    const structured = {
      capitalLots: [],
      structured1099Ints: [],
      structured1099Divs: [],
      txfRecordCounts: new Map<string, number>(),
      duplicatesDropped: 0,
      importWarnings,
    };
    const staged = await stageDocuments(parsedZip.docs, ingestDeps({ OPENROUTER_API_KEY: "test-key" }, parsedZip.options), structured);
    expect(importWarnings.some((w) => w.filename.includes("scan.png"))).toBe(true);
    expect(staged).toHaveLength(1);
    const entry = staged[0];
    if (entry?.kind !== "pdf") throw new Error("Expected staged PDF entry from ZIP");
    const prepared = await entry.open();
    try {
      expect(prepared.pages).toHaveLength(2);
      expect(prepared.nativePdf?.pageCount).toBe(2);
    } finally {
      prepared.nativePdf?.close?.();
    }
  });
});
