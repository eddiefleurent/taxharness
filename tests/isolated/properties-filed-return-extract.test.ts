import * as fc from "fast-check";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FILED_RETURN_JUDGE_SYSTEM_PROMPT } from "../../src/ai/filed-return-prompts.js";
import { type ExtractorConfig, extractFiledReturn, GatewayRedirectError, resolveNativePdfModels } from "../../src/ai/index.js";
import { hasEncryptDictionary } from "../../src/security/pdf-preflight.js";
import { createApp } from "../../src/server/app.js";
import { FILED_PACKET_CONSENT_HEADER, FILED_PACKET_CONSENT_VALUE, handleFiledPacketExtract } from "../../src/server/ingest/index.js";
import { FiledPacketDraftSchema, rollForwardFromFiledPacket } from "../../src/tax/index.js";
import { fixture } from "../helpers/pdf-unlock-fixtures.js";

const models = resolveNativePdfModels({});
type Wire = Record<string, unknown>;
interface Mock {
  fetchImpl: typeof fetch;
  bodies: Record<string, unknown>[];
}

function respond(content: unknown): Response {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: JSON.stringify(content) } }],
    usage: { prompt_tokens: 10, completion_tokens: 10 },
  });
}

function redirectResponse(): Response {
  return new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
}

function mock(
  a: Wire | Error | number | Response,
  b: Wire | Error | number | Response,
  judge: (prompt: string) => Wire | Response = () => ({ readings: [] }),
): Mock {
  const bodies: Record<string, unknown>[] = [];
  const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    bodies.push(body);
    const system = body.messages[0].content;
    const prompt = body.messages[1].content[0].text;
    if (system === FILED_RETURN_JUDGE_SYSTEM_PROMPT) {
      const judged = judge(prompt);
      return judged instanceof Response ? judged : respond(judged);
    }
    const pick = body.model === models.extractorA ? a : b;
    if (pick instanceof Error) throw pick;
    if (pick instanceof Response) return pick;
    if (typeof pick === "number") return Response.json({ error: { code: pick } }, { status: pick });
    return respond(pick);
  });
  return { fetchImpl, bodies };
}

const read = (lines: Wire[], extra: Wire = {}): Wire => ({ taxYear: "2024", needs_escalation: false, lines, ...extra });
const line = (lineNo: string, printedAmount: string | undefined, legibility = "clear", printedLabel = "Adjusted gross income"): Wire => ({
  form: "Form 1040",
  line: lineNo,
  page: 2,
  printedLabel,
  ...(printedAmount !== undefined && { printedAmount }),
  legibility,
});
const run = (m: Mock, extractorExtra: Partial<ExtractorConfig> = {}) =>
  extractFiledReturn({
    pdfUrl: "data:application/pdf;base64,JVBERg==",
    pageCount: 3,
    models,
    extractor: { apiKey: "test-key", fetchImpl: m.fetchImpl, ...extractorExtra },
  });

function printedFrom(cents: bigint, style: number): string {
  const negative = cents < 0n;
  const magnitude = negative ? -cents : cents;
  const dollars = (magnitude / 100n).toString();
  const grouped = dollars.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (magnitude % 100n).toString().padStart(2, "0");
  const whole = magnitude % 100n === 0n && style % 2 === 0;
  const body = whole ? `${grouped}${style === 2 ? "." : ""}` : `${grouped}.${fraction}`;
  if (!negative) return style > 1 ? `$${body}` : body;
  return style > 1 ? `(${body})` : `-${body}`;
}

afterEach(() => vi.restoreAllMocks());

describe("BYOK filed-return extraction", () => {
  it("turns every agreed printed amount into exact integer cents and sends only ZDR, temperature-0 requests", async () => {
    await fc.assert(
      fc.asyncProperty(fc.bigInt({ min: -10_000_000_000n, max: 10_000_000_000n }), fc.integer({ min: 0, max: 3 }), async (cents, style) => {
        const printed = printedFrom(cents, style);
        const m = mock(read([line("11", printed)]), read([line("11", printed)]));
        const { draft } = await run(m);
        expect(draft.lines).toHaveLength(1);
        expect(BigInt(draft.lines[0]?.amountCents ?? Number.NaN)).toBe(cents);
        expect(draft.lines[0]?.evidence).toEqual({
          page: 2,
          printedLabel: "Adjusted gross income",
          legibility: "clear",
          sourceKind: "byok_pdf",
        });
        expect(draft.confirmed).toBe(false);
        expect(m.bodies).toHaveLength(2);
        for (const body of m.bodies) expect(body).toMatchObject({ temperature: 0, provider: { zdr: true } });
      }),
      { numRuns: 60 },
    );
  });

  it("sends only disputed lines to the judge and keeps a judged value only when it matches one reader", async () => {
    const prompts: string[] = [];
    const judged = (amount: string) => (prompt: string) => {
      prompts.push(prompt);
      return { readings: [{ key: JSON.stringify(["line", "Form 1040", "", "24"]), printedAmount: amount, legibility: "clear" }] };
    };
    const a = read([line("11", "50,000."), line("24", "1,000.00")]);
    const b = read([line("11", "50,000."), line("24", "1,001.00")]);
    const resolved = await run(mock(a, b, judged("1,001.00")));
    expect(resolved.draft.lines.map((l) => [l.line, l.amountCents, l.evidence.legibility])).toEqual([
      ["11", 5_000_000, "clear"],
      ["24", 100_100, "degraded"],
    ]);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('\\"24\\"');
    expect(prompts[0]).not.toContain('\\"11\\"');
    const invented = await run(mock(a, b, judged("1,002.00")));
    expect(invented.draft.lines.map((l) => l.line)).toEqual(["11"]);
    expect(invented.draft.warnings.join(" ")).toContain("line 24 could not be read consistently");
  });

  it("never turns blank, illegible or single-reader lines into amounts, and never into zero", async () => {
    const blank = mock(read([line("8", undefined)]), read([line("8", undefined)]));
    const blankDraft = (await run(blank)).draft;
    expect(blankDraft.lines).toEqual([]);
    expect(blank.bodies).toHaveLength(2);
    const illegible = mock(read([line("8", "4,2?0", "illegible")]), read([line("8", undefined, "illegible")]), () => ({
      readings: [{ key: JSON.stringify(["line", "Form 1040", "", "8"]), legibility: "illegible" }],
    }));
    const illegibleDraft = (await run(illegible)).draft;
    expect(illegibleDraft.lines).toEqual([]);
    expect(illegibleDraft.warnings.some((w) => w.includes("line 8"))).toBe(true);
    const lonely = mock(read([line("2b", "120.00")]), new Error("network down"));
    const lonelyDraft = (await run(lonely)).draft;
    expect(lonelyDraft.lines).toEqual([]);
    expect(lonelyDraft.taxYear).toBeUndefined();
    const missing = mock(read([line("2b", "120.00")]), read([]));
    expect((await run(missing)).draft.lines).toEqual([]);
  });

  it("keeps omitted carryovers undefined and only maps agreed ones", async () => {
    const carry = (kind: string, printedAmount: string, extra: Wire = {}) => ({
      kind,
      page: 9,
      printedLabel: "Carryover",
      printedAmount,
      legibility: "clear",
      ...extra,
    });
    const both = read([], {
      filingStatus: "mfj",
      carryovers: [
        carry("shortTermLossCarryforward", "(3,000)"),
        carry("priorYearAgi", "(12,000.)"),
        carry("foreignTaxCreditVintage", "250.00", { basket: "passive", originYear: "2019" }),
      ],
    });
    const { draft } = await run(mock(both, both));
    const cited = { page: 9, printedLabel: "Carryover", legibility: "clear", sourceKind: "byok_pdf" };
    expect(draft.carryovers).toEqual({
      shortTermLossCarryforwardCents: 300_000,
      safeHarbor: { priorYearAgiCents: -1_200_000, priorYearFilingStatus: "mfj" },
      foreignTaxCreditVintages: [{ basket: "passive", originYear: 2019, amountCents: 25_000 }],
      citations: [
        { field: "shortTermLossCarryforwardCents", evidence: cited },
        { field: "priorYearAgiCents", evidence: cited },
        { field: "foreignTaxCreditVintages", originYear: 2019, basket: "passive", evidence: cited },
      ],
    });
    expect(draft.taxYear).toBe(2024);
  });

  it("normalizes Line/Ln prefixes and warns instead of silently dropping unrecognized line labels", async () => {
    const a = read([
      line("Line 11", "50,000.00"),
      line("Ln. 2b", "125.00"),
      line("  ln 24  ", "4,000.00"),
      line("1a(i)", "100.00"),
      line("20a-1", "200.00"),
    ]);
    const b = read([
      line("11", "50,000.00"),
      line("2b", "125.00"),
      line("Line 24", "4,000.00"),
      line("1a(i)", "100.00"),
      line("20a-1", "200.00"),
    ]);
    const { draft } = await run(mock(a, b));
    expect(draft.lines.map((l) => [l.line, l.amountCents])).toEqual([
      ["11", 5_000_000],
      ["2b", 12_500],
      ["24", 400_000],
    ]);
    expect(draft.warnings.some((w) => w.includes("2 extracted lines had an unrecognized line number"))).toBe(true);
    expect(FiledPacketDraftSchema.safeParse(draft).success).toBe(true);
  });

  it("keeps a full unreadable-page list and an invalid tax year within draft bounds", async () => {
    const packet = read([], { taxYear: "2101", unreadablePages: Array.from({ length: 500 }, (_, i) => i + 1) });
    const { draft } = await run(mock(packet, packet));
    expect(draft.taxYear).toBeUndefined();
    expect(draft.warnings).toContain("The printed tax year could not be confirmed. Enter it before comparing.");
    expect(draft.warnings.some((warning) => warning.includes("20 and 480 more"))).toBe(true);
    expect(FiledPacketDraftSchema.safeParse(draft).success).toBe(true);
  });

  it("caps warnings at 64 before schema validation so rollover accepts drafts with >64 disputes and ambiguity", async () => {
    const disputedA: Wire[] = [line("1", "100.00"), line("1", "200.00")];
    const disputedB: Wire[] = [line("1", "100.00"), line("1", "200.00")];
    for (let i = 2; i <= 75; i++) {
      disputedA.push(line(String(i), `${i}.00`));
      disputedB.push(line(String(i), `${i + 1}.00`));
    }
    disputedA.push(line("99", "50,000.00"));
    disputedB.push(line("99", "50,000.00"));
    const { draft } = await run(mock(read(disputedA), read(disputedB)));
    expect(draft.warnings.length).toBe(64);
    expect(draft.warnings[0]).toContain("appear more than once");
    expect(FiledPacketDraftSchema.safeParse(draft).success).toBe(true);
    const rolled = rollForwardFromFiledPacket({ ...draft, confirmed: true }, 2025);
    expect(rolled.carryoverLedger.sourceYear).toBe(2024);
  });

  it("guards out-of-range originYear and caps ftc, charity, and lines arrays before parsing", async () => {
    const carry = (kind: string, originYear: string, printedAmount: string, extra: Wire = {}) => ({
      kind,
      originYear,
      page: 4,
      printedLabel: "Carryover",
      printedAmount,
      legibility: "clear",
      ...extra,
    });
    const ftcRows = Array.from({ length: 35 }, (_, i) =>
      carry("foreignTaxCreditVintage", String(1985 + i), "10.00", { basket: "passive" }),
    );
    const charityRows = Array.from({ length: 68 }, (_, i) =>
      carry("charitableVintage", String(1985 + i), "20.00", { charityKind: "cash" }),
    );
    const badYearRows = [
      carry("foreignTaxCreditVintage", "1979", "50.00", { basket: "general" }),
      carry("charitableVintage", "2101", "60.00", { charityKind: "nonCash" }),
    ];
    const carryWire = read([], { carryovers: [...badYearRows, ...ftcRows, ...charityRows] });
    const carryDraft = (await run(mock(carryWire, carryWire))).draft;
    expect(FiledPacketDraftSchema.safeParse(carryDraft).success).toBe(true);
    expect(carryDraft.carryovers?.foreignTaxCreditVintages).toHaveLength(32);
    expect(carryDraft.carryovers?.charitableVintages).toHaveLength(64);
    expect(carryDraft.warnings.some((w) => w.includes("More than 32 foreign tax credit carryovers"))).toBe(true);
    expect(carryDraft.warnings.some((w) => w.includes("More than 64 charitable carryovers"))).toBe(true);
    expect(carryDraft.warnings.some((w) => w.includes("origin year (1979)"))).toBe(true);
    expect(carryDraft.warnings.some((w) => w.includes("origin year (2101)"))).toBe(true);

    const linesA = Array.from({ length: 260 }, (_, i) => line(`${i + 1}a`, `${i + 1}.00`));
    const linesB = Array.from({ length: 260 }, (_, i) => line(`${i + 1}b`, `${i + 1}.00`));
    const judgeAll = () => ({
      readings: [
        ...linesA.map((l) => ({
          key: JSON.stringify(["line", "Form 1040", "", l.line]),
          printedAmount: String(l.printedAmount),
          legibility: "clear",
        })),
        ...linesB.map((l) => ({
          key: JSON.stringify(["line", "Form 1040", "", l.line]),
          printedAmount: String(l.printedAmount),
          legibility: "clear",
        })),
      ],
    });
    const bigDraft = (await run(mock(read(linesA), read(linesB), judgeAll))).draft;
    expect(FiledPacketDraftSchema.safeParse(bigDraft).success).toBe(true);
    expect(bigDraft.lines).toHaveLength(500);
    expect(bigDraft.warnings.some((w) => w.includes("More than 500 lines"))).toBe(true);
  });

  it("enforces redirectFence and rejects with GatewayRedirectError when either reader or judge returns 302", async () => {
    const bothFence = { failed: false };
    const bothJudge = vi.fn(() => ({ readings: [] }));
    const bothMock = mock(redirectResponse(), redirectResponse(), bothJudge);
    await expect(run(bothMock, { redirectFence: bothFence })).rejects.toBeInstanceOf(GatewayRedirectError);
    expect(bothFence.failed).toBe(true);
    expect(bothJudge).not.toHaveBeenCalled();

    const aRedirectFence = { failed: false };
    const aJudge = vi.fn(() => ({ readings: [] }));
    const aRedirectMock = mock(redirectResponse(), read([line("11", "50,000.00")]), aJudge);
    await expect(run(aRedirectMock, { redirectFence: aRedirectFence })).rejects.toBeInstanceOf(GatewayRedirectError);
    expect(aRedirectFence.failed).toBe(true);
    expect(aJudge).not.toHaveBeenCalled();

    const bRedirectFence = { failed: false };
    const bJudge = vi.fn(() => ({ readings: [] }));
    const bRedirectMock = mock(read([line("11", "50,000.00")]), redirectResponse(), bJudge);
    await expect(run(bRedirectMock, { redirectFence: bRedirectFence })).rejects.toBeInstanceOf(GatewayRedirectError);
    expect(bRedirectFence.failed).toBe(true);
    expect(bJudge).not.toHaveBeenCalled();

    const judgeFence = { failed: false };
    const judgeMock = mock(read([line("24", "1,000.00")]), read([line("24", "1,001.00")]), () => redirectResponse());
    await expect(run(judgeMock, { redirectFence: judgeFence })).rejects.toBeInstanceOf(GatewayRedirectError);
    expect(judgeFence.failed).toBe(true);
    expect(judgeMock.bodies).toHaveLength(3);

    const trippedMock = mock(read([line("11", "50,000.00")]), read([line("11", "50,000.00")]));
    await expect(run(trippedMock, { redirectFence: { failed: true } })).rejects.toBeInstanceOf(GatewayRedirectError);
    expect(trippedMock.bodies).toEqual([]);

    const controller = new AbortController();
    controller.abort(new DOMException("cancelled", "AbortError"));
    const abortedMock = mock(read([line("11", "50,000.00")]), read([line("11", "50,000.00")]));
    await expect(run(abortedMock, { signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(abortedMock.bodies).toEqual([]);
  });
});

function extractUploadedPdfBytes(body: Record<string, unknown>): Uint8Array {
  const messages = body.messages;
  if (!Array.isArray(messages)) throw new Error("Expected messages array");
  const userMessage = messages[1];
  if (typeof userMessage !== "object" || userMessage === null || !("content" in userMessage) || !Array.isArray(userMessage.content))
    throw new Error("Expected user content array");
  const filePart = userMessage.content[1];
  if (typeof filePart !== "object" || filePart === null || !("file" in filePart)) throw new Error("Expected file part");
  const fileObj = filePart.file;
  if (typeof fileObj !== "object" || fileObj === null || !("file_data" in fileObj) || typeof fileObj.file_data !== "string")
    throw new Error("Expected file_data string");
  const comma = fileObj.file_data.indexOf(",");
  return new Uint8Array(Buffer.from(comma >= 0 ? fileObj.file_data.slice(comma + 1) : "", "base64"));
}

function pageXObjectText(doc: PDFDocument): string {
  const resources = doc.getPage(0).node.Resources();
  const xobjects = resources?.lookup(PDFName.of("XObject"));
  if (!(xobjects instanceof PDFDict)) return "";
  const chunks: string[] = [];
  for (const key of xobjects.keys()) {
    const ref = xobjects.get(key);
    const stream = ref instanceof PDFRef ? doc.context.lookup(ref) : ref;
    if (stream instanceof PDFRawStream) {
      const raw = Buffer.from(decodePDFRawStream(stream).decode()).toString("latin1");
      chunks.push(raw);
      for (const match of raw.matchAll(/<([0-9A-Fa-f]{2,})>/g)) {
        const hex = match[1];
        if (hex && hex.length % 2 === 0) chunks.push(Buffer.from(hex, "hex").toString("latin1"));
      }
    }
  }
  return chunks.join("\n");
}

async function pdfBytes(pages: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  return doc.save();
}

async function acroFormPdfBytes(fieldValue: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 400]);
  const field = doc.getForm().createTextField("f1040.line11");
  field.addToPage(page, { x: 40, y: 300, width: 160, height: 24 });
  field.setText(fieldValue);
  return doc.save();
}

async function xfaOnlyPdfBytes(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([300, 300]);
  const xfaStream = doc.context.stream("<xdp:xdp><template/></xdp:xdp>");
  const xfaRef = doc.context.register(xfaStream);
  const acroForm = doc.context.obj({ Fields: PDFArray.withContext(doc.context), XFA: xfaRef });
  doc.catalog.set(PDFName.of("AcroForm"), doc.context.register(acroForm));
  return doc.save();
}

function post(bytes: Uint8Array, headers: Record<string, string>) {
  return new Request("http://127.0.0.1:4000/api/filed-packet/extract", {
    method: "POST",
    headers: { host: "127.0.0.1:4000", "x-taxharness-request": "1", "content-type": "application/pdf", ...headers },
    body: new Uint8Array(bytes),
  });
}

describe("POST /api/filed-packet/extract", () => {
  const consent = { [FILED_PACKET_CONSENT_HEADER]: FILED_PACKET_CONSENT_VALUE };

  it("makes zero network calls before explicit consent, a key and a valid PDF", async () => {
    const m = mock(read([]), read([]));
    vi.stubGlobal("fetch", m.fetchImpl);
    const app = createApp();
    const pdf = await pdfBytes(2);
    const env = { OPENROUTER_API_KEY: "test-key" };
    expect((await app.fetch(post(pdf, {}), env)).status).toBe(403);
    expect((await app.fetch(post(pdf, { ...consent, host: "evil.example" }), env)).status).toBe(403);
    expect((await app.fetch(post(pdf, consent), {})).status).toBe(503);
    expect((await app.fetch(post(new TextEncoder().encode("not a pdf"), consent), env)).status).toBe(415);
    expect(m.bodies).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("returns an unconfirmed draft without leaking names or taxpayer IDs into responses, telemetry or logs", async () => {
    const pii = "Pat Q Sample SSN 123-45-6789";
    const m = mock(read([line("1z", "75,000.00", "clear", pii)]), read([line("1z", "75,000.00", "clear", pii)]));
    vi.stubGlobal("fetch", m.fetchImpl);
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const response = await createApp().fetch(post(await pdfBytes(3), consent), { OPENROUTER_API_KEY: "test-key" });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(text).not.toContain("123-45-6789");
    expect(text).not.toContain("Pat Q Sample");
    expect(JSON.parse(text).draft).toMatchObject({
      confirmed: false,
      lines: [{ line: "1z", amountCents: 7_500_000, evidence: { printedLabel: "Form 1040 line 1z" } }],
    });
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    const failing = mock(new Error(pii), new Error(pii));
    vi.stubGlobal("fetch", failing.fetchImpl);
    const failed = await createApp().fetch(post(await pdfBytes(1), consent), { OPENROUTER_API_KEY: "test-key" });
    const failedText = await failed.text();
    expect(failedText).not.toContain("123-45-6789");
    expect(JSON.parse(failedText)).toMatchObject({ draft: { lines: [] }, failedCalls: 2 });
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("unlocks owner-password-only PDFs and rejects user-password-locked PDFs with 422 encrypted_pdf", async () => {
    const ownerOnly = (await fixture("", 420, true, true, "owner-secret")).locked;
    expect(hasEncryptDictionary(ownerOnly)).toBe(true);
    const m = mock(read([line("11", "42,000.00")]), read([line("11", "42,000.00")]));
    vi.stubGlobal("fetch", m.fetchImpl);
    const app = createApp();
    const env = { OPENROUTER_API_KEY: "test-key" };
    const okRes = await app.fetch(post(ownerOnly, consent), env);
    expect(okRes.status).toBe(200);
    expect(m.bodies.length).toBe(2);
    const uploaded = extractUploadedPdfBytes(m.bodies[0] ?? {});
    expect(hasEncryptDictionary(uploaded)).toBe(false);
    const reloaded = await PDFDocument.load(uploaded);
    expect(reloaded.getPageCount()).toBe(2);

    const userLocked = (await fixture("user-secret", 420, true, true, "owner-secret")).locked;
    const lockedMock = mock(read([]), read([]));
    vi.stubGlobal("fetch", lockedMock.fetchImpl);
    const lockedRes = await app.fetch(post(userLocked, consent), env);
    expect(lockedRes.status).toBe(422);
    expect(await lockedRes.json()).toEqual({ error: "encrypted_pdf" });
    expect(lockedMock.bodies).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("flattens AcroForm widgets before uploading to OpenRouter and rejects XFA-only PDFs with 422 unreadable_pdf", async () => {
    const fieldValue = "88123.45";
    const acroBytes = await acroFormPdfBytes(fieldValue);
    const m = mock(read([line("11", fieldValue)]), read([line("11", fieldValue)]));
    vi.stubGlobal("fetch", m.fetchImpl);
    const app = createApp();
    const env = { OPENROUTER_API_KEY: "test-key" };
    const okRes = await app.fetch(post(acroBytes, consent), env);
    expect(okRes.status).toBe(200);
    expect(m.bodies.length).toBe(2);
    const uploaded = extractUploadedPdfBytes(m.bodies[0] ?? {});
    const reloaded = await PDFDocument.load(uploaded);
    expect(reloaded.catalog.get(PDFName.of("AcroForm"))).toBeUndefined();
    expect(pageXObjectText(reloaded)).toContain(fieldValue);

    const xfaMock = mock(read([]), read([]));
    vi.stubGlobal("fetch", xfaMock.fetchImpl);
    const xfaRes = await app.fetch(post(await xfaOnlyPdfBytes(), consent), env);
    expect(xfaRes.status).toBe(422);
    expect(await xfaRes.json()).toEqual({ error: "unreadable_pdf" });
    expect(xfaMock.bodies).toEqual([]);
    vi.unstubAllGlobals();
  });

  it("fails closed with HTTP 502 and no-store when OpenRouter responds with a 302 redirect", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const pdf = await pdfBytes(2);
    const directMock = mock(redirectResponse(), redirectResponse());
    const directResponse = await handleFiledPacketExtract(
      post(pdf, consent),
      { OPENROUTER_API_KEY: "test-key" },
      { fetchImpl: directMock.fetchImpl },
    );
    expect(directResponse.status).toBe(502);
    expect(directResponse.headers.get("cache-control")).toBe("no-store");
    const directBody = await directResponse.json();
    expect(directBody.error).toBe("openrouter_gateway_redirect");
    expect(typeof directBody.message).toBe("string");
    expect(directBody.message.length).toBeGreaterThan(0);

    const routeMock = mock(read([line("11", "50,000.00")]), redirectResponse());
    vi.stubGlobal("fetch", routeMock.fetchImpl);
    const routeResponse = await createApp().fetch(post(pdf, consent), { OPENROUTER_API_KEY: "test-key" });
    expect(routeResponse.status).toBe(502);
    expect(routeResponse.headers.get("cache-control")).toBe("no-store");
    const routeBody = await routeResponse.json();
    expect(routeBody.error).toBe("openrouter_gateway_redirect");
    expect(typeof routeBody.message).toBe("string");
    expect(routeBody.message.length).toBeGreaterThan(0);
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
