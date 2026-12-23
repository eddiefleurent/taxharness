import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createHeadlessPdfPageRenderer } from "../../src/mcp/ingest/pdf-render.js";
import { dispatchLocalIngestFiles, LOCAL_INGEST_TOOL } from "../../src/mcp/ingest/tool.js";
import { buildOpenRouterIngestDeps, type IngestPipelineResult } from "../../src/pipeline/index.js";
import { INGEST_MAX_PDF_IMAGE_PIXELS } from "../../src/security/pdf-preflight.js";
import { isJpegBytes, MAX_TRIAGE_IMAGE_BYTES } from "../../src/server/ingest/triage-images.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { initWorkspace } from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const record = z.record(z.string(), z.unknown());
const warningList = z.array(z.object({ filename: z.string(), message: z.string(), code: z.string().optional() }));
const tempDirs: string[] = [];
const savedEnv = { OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY };

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-byok-test-"));
  tempDirs.push(dir);
  return dir;
}

async function createMultiPagePdf(filePath: string, pages: readonly string[]): Promise<void> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const text of pages) {
    const page = doc.addPage();
    page.drawText(text, { x: 40, y: 700, size: 12, font });
  }
  writeFileSync(filePath, await doc.save());
}

async function createSamplePdf(filePath: string, text: string): Promise<void> {
  await createMultiPagePdf(filePath, [text]);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  if (savedEnv.OPENROUTER_API_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = savedEnv.OPENROUTER_API_KEY;
  vi.restoreAllMocks();
});

describe("buildOpenRouterIngestDeps", () => {
  it("wires OpenRouter API key, model overrides, and concurrency into pipeline deps", () => {
    const deps = buildOpenRouterIngestDeps(
      {
        OPENROUTER_API_KEY: "sk-or-test-key",
        TAXHARNESS_TRIAGE_MODEL: "custom/triage",
        TAXHARNESS_EXTRACTOR_A_MODEL: "custom/extractor-a",
        TAXHARNESS_EXTRACTOR_B_MODEL: "custom/extractor-b",
        TAXHARNESS_ESCALATION_MODEL: "custom/escalation",
        TAXHARNESS_INGEST_CONCURRENCY: "7",
      },
      { filingStatus: "single", state: "CA" },
    );

    expect(deps.decisionsConfig.apiKey).toBe("sk-or-test-key");
    expect(deps.decisionsConfig.triageModel).toBe("custom/triage");
    expect(deps.extractorConfig.apiKey).toBe("sk-or-test-key");
    expect(deps.nativePdfModels).toEqual({
      triage: "custom/triage",
      extractorA: "custom/extractor-a",
      extractorB: "custom/extractor-b",
      escalation: "custom/escalation",
    });
    expect(deps.concurrency).toBe(7);
    expect(deps.filingStatus).toBe("single");
    expect(deps.state).toBe("CA");
  });
});

describe("taxharness_ingest_files BYOK OpenRouter mode", () => {
  it("advertises useByokAi boolean defaulting to false in tool schema", () => {
    const props = record.parse(LOCAL_INGEST_TOOL.inputSchema.properties);
    expect(props.useByokAi).toEqual({ type: "boolean", default: false });
  });

  it("stays strictly offline by default even when OPENROUTER_API_KEY is set", async () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "w2.pdf");
    await createSamplePdf(pdfPath, "Form W-2 Wage and Tax Statement");
    process.env.OPENROUTER_API_KEY = "sk-or-should-not-be-used";

    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const ingestSpy = vi.fn();

    for (const args of [{ paths: [pdfPath] }, { paths: [pdfPath], useByokAi: false }]) {
      const res = await dispatchLocalIngestFiles(args, { ingestFn: ingestSpy });
      expect(res.isError).toBeUndefined();
      const body = record.parse(res.structuredContent);
      expect(body.totalCostUsd).toBeUndefined();
      expect(body.pagesNeedingReview).toBeUndefined();
      const warnings = warningList.parse(body.warnings);
      expect(warnings.some((w) => w.code === "needs_ai_or_manual_review" && w.filename === "w2.pdf")).toBe(true);
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(ingestSpy).not.toHaveBeenCalled();
  });

  it("returns clear MCP errors for missing key, invalid combinations, and disallowed key arguments", async () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "sample.pdf");
    await createSamplePdf(pdfPath, "Form 1099-INT");

    delete process.env.OPENROUTER_API_KEY;
    const missingKey = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true });
    expect(missingKey.isError).toBe(true);
    expect(missingKey.content[0]?.text).toContain("OPENROUTER_API_KEY");
    expect(missingKey.content[0]?.text).toContain("Never pass API keys in tool arguments");

    process.env.OPENROUTER_API_KEY = "sk-or-test-key";
    const withDryRun = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true, dryRun: true });
    expect(withDryRun.isError).toBe(true);
    expect(withDryRun.content[0]?.text).toContain("useByokAi cannot be combined with dryRun");

    const withPdfPages = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true, pdfPages: { mode: "triage" } });
    expect(withPdfPages.isError).toBe(true);
    expect(withPdfPages.content[0]?.text).toContain("useByokAi cannot be combined with pdfPages");

    const badType = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: "yes" });
    expect(badType.isError).toBe(true);
    expect(badType.content[0]?.text).toContain("Invalid useByokAi");

    const leakedArg = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true, openrouterApiKey: "sk-or-secret" });
    expect(leakedArg.isError).toBe(true);
    expect(leakedArg.content[0]?.text).toContain("Unexpected tool argument");
  });

  it("runs ingestDocuments for PDFs when useByokAi is true, merges with CSV and workspace, and returns cost and review counts", async () => {
    const dir = makeTempDir();
    const wsRoot = join(dir, "workspaces");
    const pdfPath = join(dir, "forms.pdf");
    const csvPath = join(dir, "broker.csv");
    await createSamplePdf(pdfPath, "Form W-2 and 1099-C");
    writeFileSync(csvPath, "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME Corp,2024-01-15,2025-06-10,1500.00,1000.00\n");

    const resolved = resolveWorkspaceRef("byok-ws", wsRoot);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error(resolved.error);
    const wsRecord = initWorkspace(
      resolved.value,
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        w2s: [
          {
            id: "existing-w2",
            owner: "primary",
            employer: "Prior Corp",
            box1WagesCents: 5000000,
            box2FedWithheldCents: 600000,
            box3SsWagesCents: 5000000,
            socialSecurityTaxWithheldCents: 310000,
            box5MedicareWagesCents: 5000000,
            box6MedicareWithheldCents: 72500,
            box16StateWagesCents: 5000000,
            box17StateWithheldCents: 200000,
          },
        ],
      },
      "2026-01-01T00:00:00.000Z",
    );
    const ws = { workspace: "byok-ws", revision: wsRecord.revision };

    process.env.OPENROUTER_API_KEY = "sk-or-test-key";
    const mockIngest = vi.fn(async (documents, _sessionId, _taxYear, deps): Promise<IngestPipelineResult> => {
      expect(documents).toHaveLength(1);
      expect(documents[0].filename).toBe("forms.pdf");
      expect(deps.decisionsConfig.apiKey).toBe("sk-or-test-key");
      return {
        taxInput: TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          w2s: [
            {
              id: "ai-w2-1",
              owner: "primary",
              employer: "New AI Employer",
              box1WagesCents: 8000000,
              box2FedWithheldCents: 1200000,
              box3SsWagesCents: 8000000,
              socialSecurityTaxWithheldCents: 496000,
              box5MedicareWagesCents: 8000000,
              box6MedicareWithheldCents: 116000,
              box16StateWagesCents: 8000000,
              box17StateWithheldCents: 350000,
            },
          ],
          form982: { canceledDebtCents: 450000, insolvency: true },
        }),
        audit: [],
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
        telemetry: [],
        disagreements: [],
        totalCostUsd: 0.0325,
        pagesNeedingReview: 1,
        duplicatesDropped: 0,
        importWarnings: [{ filename: "Form 1099-C", message: "Imported 1 Form 1099-C record(s) into form982." }],
      };
    });

    const res = await dispatchLocalIngestFiles(
      { paths: [pdfPath, csvPath], workspace: ws.workspace, expectedRevision: ws.revision, useByokAi: true, includeInput: true },
      { root: wsRoot, ingestFn: mockIngest },
    );

    expect(res.isError, res.content[0]?.text).toBeUndefined();
    expect(mockIngest).toHaveBeenCalledTimes(1);
    const body = record.parse(res.structuredContent);
    expect(body.workspace).toBe(ws.workspace);
    expect(body.revision).toBe(ws.revision + 1);
    expect(body.totalCostUsd).toBe(0.0325);
    expect(body.pagesNeedingReview).toBe(1);

    const counts = record.parse(body.counts);
    expect(counts.w2s).toBe(2);
    expect(counts.capitalLots).toBe(1);

    const parsedCounts = record.parse(body.parsedCounts);
    expect(parsedCounts.w2s).toBe(1);
    expect(parsedCounts.capitalLots).toBe(1);

    const input = record.parse(body.input);
    expect(record.parse(input.form982).canceledDebtCents).toBe(450000);
    const warnings = warningList.parse(body.warnings);
    expect(warnings.some((w) => w.filename === "Form 1099-C")).toBe(true);
  });

  it("never leaks OPENROUTER_API_KEY or newly extracted PII labels in BYOK errors or warnings", async () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "leak-check.pdf");
    await createSamplePdf(pdfPath, "Form W-2");
    process.env.OPENROUTER_API_KEY = "sk-or-v1-supersecretkey999";

    const failingIngest = vi.fn(async (): Promise<IngestPipelineResult> => {
      throw new Error("Upstream failed with Authorization: Bearer sk-or-v1-supersecretkey999 for SSN 123-45-6789");
    });
    const errRes = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true }, { ingestFn: failingIngest });
    expect(errRes.isError).toBe(true);
    const errText = errRes.content[0]?.text ?? "";
    expect(errText).not.toContain("sk-or-v1-supersecretkey999");
    expect(errText).not.toContain("123-45-6789");
    expect(errText).toContain("BYOK PDF extraction failed.");

    const leakyWarningIngest = vi.fn(
      async (): Promise<IngestPipelineResult> => ({
        taxInput: TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          w2s: [
            {
              id: "ai-w2-leak",
              owner: "primary",
              employer: "Secretive Holdings LLC",
              box1WagesCents: 1000000,
              box2FedWithheldCents: 100000,
              box3SsWagesCents: 1000000,
              socialSecurityTaxWithheldCents: 62000,
              box5MedicareWagesCents: 1000000,
              box6MedicareWithheldCents: 14500,
              box16StateWagesCents: 1000000,
              box17StateWithheldCents: 50000,
            },
          ],
        }),
        audit: [],
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
        telemetry: [],
        disagreements: [],
        totalCostUsd: 0.01,
        pagesNeedingReview: 0,
        duplicatesDropped: 0,
        importWarnings: [{ filename: "leak-check.pdf", message: "Review Secretive Holdings LLC with key sk-or-v1-supersecretkey999" }],
      }),
    );
    const okRes = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true }, { ingestFn: leakyWarningIngest });
    expect(okRes.isError).toBeUndefined();
    const okText = okRes.content[0]?.text ?? "";
    expect(okText).not.toContain("sk-or-v1-supersecretkey999");
    const warnings = warningList.parse(record.parse(okRes.structuredContent).warnings);
    expect(warnings.some((w) => w.message.includes("Secretive Holdings LLC"))).toBe(false);
    expect(warnings.some((w) => w.message.includes("sk-or-v1-supersecretkey999"))).toBe(false);
  });

  it("emits sanitized cross-format duplicate warnings for CSV, TXF, and prior draft overlaps without duplicating exact-key drops", async () => {
    const makeInt = (id: string, payer: string, box1InterestCents: number) => ({
      id,
      owner: "primary" as const,
      payer,
      box1InterestCents,
      box2EarlyWithdrawalPenaltyCents: 0,
      box3UsSavingsBondInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
      box11BondPremiumCents: 0,
    });
    const makeLot = (
      id: string,
      description: string,
      dateAcquired: string,
      dateSold: string,
      proceedsCents: number,
      costBasisCents: number,
    ) => ({
      id,
      broker: "Broker PDF",
      description,
      dateAcquired,
      dateSold,
      proceedsCents,
      costBasisCents,
      term: "long" as const,
      covered: true,
      adjustmentCents: 0,
      washSaleLossDisallowedCents: 0,
      source: "1099-b" as const,
    });
    const dir = makeTempDir();
    const wsRoot = join(dir, "workspaces");
    const pdfPath = join(dir, "statement.pdf");
    const csvPath = join(dir, "broker.csv");
    const txfPath = join(dir, "trades.txf");
    await createSamplePdf(pdfPath, "Consolidated 1099");
    writeFileSync(csvPath, "Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nACME Corp,2024-01-15,2025-06-10,1500.00,1000.00\n");
    writeFileSync(txfPath, "V042\nATest\nD01/01/2026\n^\nTD\nN323\nC1\nL1\nPBeta Inc\nD01/10/2024\nD07/15/2025\n$2000.00\n$2500.00\n^\n");

    const resolved = resolveWorkspaceRef("dup-ws", wsRoot);
    expect(resolved.ok).toBe(true);
    if (!resolved.ok) throw new Error(resolved.error);
    const wsRecord = initWorkspace(
      resolved.value,
      {
        taxYear: 2025,
        filingStatus: "single",
        state: "CA",
        form1099Ints: [makeInt("base-int-1", "Chase", 42500), makeInt("base-int-exact", "Exact Match Bank", 12000)],
      },
      "2026-01-01T00:00:00.000Z",
    );

    process.env.OPENROUTER_API_KEY = "sk-or-dup-secret-key";
    const mockIngest = vi.fn(
      async (): Promise<IngestPipelineResult> => ({
        taxInput: TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          form1099Ints: [makeInt("pdf-int-1", "Chase Bank", 42500), makeInt("pdf-int-exact", "Exact Match Bank", 12000)],
          capitalLots: [
            makeLot("pdf-lot-csv", "ACME Corp", "2024-01-15", "2025-06-10", 150000, 100000),
            makeLot("pdf-lot-txf", "Beta Inc", "2024-01-10", "2025-07-15", 250000, 200000),
          ],
        }),
        audit: [],
        recordSources: {
          w2s: {},
          form1099Ints: { 0: { uploadIndex: 0, physicalPage: 1 }, 1: { uploadIndex: 0, physicalPage: 1 } },
          form1099Divs: {},
          capitalLots: { 0: { uploadIndex: 0, physicalPage: 1 }, 1: { uploadIndex: 0, physicalPage: 1 } },
        },
        telemetry: [],
        disagreements: [],
        totalCostUsd: 0.02,
        pagesNeedingReview: 0,
        duplicatesDropped: 0,
        importWarnings: [],
      }),
    );

    const res = await dispatchLocalIngestFiles(
      { paths: [pdfPath, csvPath, txfPath], workspace: "dup-ws", expectedRevision: wsRecord.revision, useByokAi: true },
      { root: wsRoot, ingestFn: mockIngest },
    );

    expect(res.isError, res.content[0]?.text).toBeUndefined();
    const body = record.parse(res.structuredContent);
    expect(body.duplicatesDropped).toBe(1);
    const warnings = warningList.parse(body.warnings);
    expect(
      warnings.some(
        (w) =>
          w.message.includes("Possible duplicate 1099-B record for $1,500.00") &&
          w.message.includes("appears in both statement.pdf and [redacted]."),
      ),
    ).toBe(true);
    expect(
      warnings.some(
        (w) =>
          w.message.includes("Possible duplicate 1099-B record for $2,500.00") &&
          w.message.includes("statement.pdf") &&
          w.message.includes("trades.txf"),
      ),
    ).toBe(true);
    expect(
      warnings.some(
        (w) =>
          w.message.includes("Possible duplicate 1099-INT record for $425.00") &&
          w.message.includes("statement.pdf") &&
          w.message.includes("the existing draft"),
      ),
    ).toBe(true);
    expect(warnings.some((w) => w.message.includes("$120.00"))).toBe(false);
    expect(warnings.some((w) => w.message.includes("sk-or-dup-secret-key"))).toBe(false);
  });

  it("renders JPEG triage images headlessly and enables triageNativePdf skip and supplemental_detail deferral", async () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "triage-pages.pdf");
    await createMultiPagePdf(pdfPath, [
      "THIS PAGE INTENTIONALLY LEFT BLANK - GENERAL INSTRUCTIONS",
      "SUPPLEMENTAL DIVIDEND DETAIL BY DATE - SUPPORTING SCHEDULE",
    ]);

    const pdfBytes = new Uint8Array(readFileSync(pdfPath));
    const renderer = createHeadlessPdfPageRenderer([
      { filename: "triage-pages.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 },
    ]);
    let page0Image: string | null = null;
    try {
      page0Image = await renderer.renderPageImage(0, 0);
      const page1 = await renderer.renderPageImage(0, 1);
      expect(typeof page0Image).toBe("string");
      expect(typeof page1).toBe("string");
      const bytes0 = Buffer.from(page0Image ?? "", "base64");
      expect(bytes0.length).toBeGreaterThan(0);
      expect(bytes0.length).toBeLessThanOrEqual(MAX_TRIAGE_IMAGE_BYTES);
      expect(isJpegBytes(new Uint8Array(bytes0))).toBe(true);
    } finally {
      await renderer.close();
    }

    const doc: Parameters<typeof createHeadlessPdfPageRenderer>[0] = [
      { filename: "triage-pages.pdf", mimeType: "application/pdf", content: pdfBytes, uploadIndex: 0 },
    ];
    const unavailable = createHeadlessPdfPageRenderer(doc, { loadCanvas: async () => null });
    expect(await unavailable.renderPageImage(0, 0)).toBeNull();
    await unavailable.close();
    const tinyBudget = createHeadlessPdfPageRenderer(doc, { maxImageBytes: 16 });
    expect(await tinyBudget.renderPageImage(0, 0)).toBeNull();
    await tinyBudget.close();
    const getDocument = vi.fn(() => ({ promise: Promise.reject(new Error("stop")), destroy: vi.fn(async () => undefined) }));
    const stubCanvas = async () => ({
      createCanvas: () => ({ getContext: () => ({ fillStyle: "", fillRect: vi.fn() }), encode: async () => new Uint8Array([0xff, 0xd8]) }),
    });
    const hardened = createHeadlessPdfPageRenderer(doc, { loadCanvas: stubCanvas, loadPdfJs: async () => ({ getDocument }) });
    expect(await hardened.renderPageImage(0, 0)).toBeNull();
    await hardened.close();
    expect(getDocument).toHaveBeenCalledWith({
      data: expect.any(Uint8Array),
      isEvalSupported: false,
      maxImageSize: INGEST_MAX_PDF_IMAGE_PIXELS,
      useSystemFonts: false,
      disableFontFace: true,
      useWasm: false,
      useWorkerFetch: false,
      verbosity: 0,
      standardFontDataUrl: expect.any(String),
    });

    process.env.OPENROUTER_API_KEY = "sk-or-triage-test-key";
    const callOrder: string[] = [];
    const extractedPromptTexts: string[] = [];
    const seenImageUrls: string[] = [];
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = record.parse(JSON.parse(String(init?.body ?? "{}")));
      expect(body.provider).toMatchObject({ zdr: true });
      if (url.includes("/decisions")) {
        callOrder.push("triage");
        const state = Array.isArray(body.state) ? body.state : [];
        const imgEntry = state.find(
          (item): item is { type: string; image_url?: { url?: string } } =>
            typeof item === "object" && item !== null && "image_url" in item,
        );
        const imageUrl = imgEntry?.image_url?.url;
        if (imageUrl) seenImageUrls.push(imageUrl);
        const answer =
          imageUrl === `data:image/jpeg;base64,${page0Image ?? ""}`
            ? { page_profile: { choice: "other" }, page_route: { choice: "skip", confidence: 0.99 } }
            : { page_profile: { choice: "supplemental_detail" }, page_route: { choice: "tax_data", confidence: 0.96 } };
        return new Response(JSON.stringify({ answers: answer, usage: { prompt_tokens: 100, completion_tokens: 10 } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      callOrder.push("extract");
      extractedPromptTexts.push(JSON.stringify(body.messages ?? ""));
      return new Response(JSON.stringify({ error: "deferred supplemental fallback" }), { status: 500 });
    };

    const res = await dispatchLocalIngestFiles(
      { paths: [pdfPath], useByokAi: true },
      { byokTransport: { fetchImpl, delayFn: async () => undefined } },
    );

    expect(res.isError, res.content[0]?.text).toBeUndefined();
    expect(callOrder.slice(0, 2)).toEqual(["triage", "triage"]);
    expect(seenImageUrls).toHaveLength(2);
    expect(seenImageUrls.every((u) => u.startsWith("data:image/jpeg;base64,"))).toBe(true);
    expect(extractedPromptTexts.length).toBeGreaterThan(0);
    expect(
      extractedPromptTexts.every((text) => text.toLowerCase().includes("page 2 of 2") && !text.toLowerCase().includes("page 1 of 2")),
    ).toBe(true);
  });

  it("reports counts and parsedCounts for all 7 special, education, health, and equity form fields", async () => {
    const dir = makeTempDir();
    const pdfPath = join(dir, "all-forms.pdf");
    await createSamplePdf(pdfPath, "K-1 1098-T 1095-A 1099-LTC 1099-C 3921 3922");
    process.env.OPENROUTER_API_KEY = "sk-or-counts-test-key";

    const makeIso = (id: string, exercisePricePerShareMicros: number, sharesTransferred: number, bargainElementCents: number) => ({
      id,
      corporation: "Acme Corp",
      exercisePricePerShareMicros,
      fmvPerShareAtExerciseMicros: 25000000,
      sharesTransferred,
      bargainElementCents,
    });
    const mockIngest = vi.fn(
      async (): Promise<IngestPipelineResult> => ({
        taxInput: TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          scheduleK1s: [
            { id: "k1-1", entityName: "Alpha LP", form: "1065" },
            { id: "k1-2", entityName: "Beta S-Corp", form: "1120S" },
          ],
          form8863: {
            students: [
              { id: "stu-1", creditType: "aotc", qualifiedExpensesCents: 400000 },
              { id: "stu-2", creditType: "llc", qualifiedExpensesCents: 300000 },
            ],
          },
          form8962: { familySize: 1, months: [{ enrollmentPremiumsCents: 50000, slcspCents: 55000, aptcCents: 20000 }] },
          acceleratedDeathBenefits: { grossBenefitsReceivedCents: 500000, illnessStatus: "terminally_ill", form1099LtcReceived: true },
          form982: { canceledDebtCents: 250000, insolvency: true },
          isoExercises: [makeIso("iso-1", 10000000, 100, 150000), makeIso("iso-2", 12000000, 50, 65000)],
        }),
        esppTransfers: [
          {
            id: "espp-1",
            corporation: "Acme Corp",
            dateGranted: "2024-01-01",
            datePurchased: "2025-06-30",
            fmvAtGrantMicros: 20000000,
            fmvAtPurchaseMicros: 24000000,
            purchasePricePerShareMicros: 17000000,
            sharesTransferred: 40,
            discountCents: 12000,
          },
        ],
        audit: [],
        recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
        telemetry: [],
        disagreements: [],
        totalCostUsd: 0.05,
        pagesNeedingReview: 0,
        duplicatesDropped: 0,
        importWarnings: [],
      }),
    );

    const res = await dispatchLocalIngestFiles({ paths: [pdfPath], useByokAi: true }, { ingestFn: mockIngest });
    expect(res.isError, res.content[0]?.text).toBeUndefined();
    const body = record.parse(res.structuredContent);
    const counts = record.parse(body.counts);
    const parsedCounts = record.parse(body.parsedCounts);

    const expectedCounts: Record<string, number> = {
      scheduleK1s: 2,
      form8863: 2,
      form8962: 1,
      acceleratedDeathBenefits: 1,
      form982: 1,
      isoExercises: 2,
      esppTransfers: 0,
    };
    for (const [key, value] of Object.entries(expectedCounts)) {
      expect(counts[key], `counts.${key}`).toBe(value);
      expect(parsedCounts[key], `parsedCounts.${key}`).toBe(key === "esppTransfers" ? 1 : value);
    }
  });
});
