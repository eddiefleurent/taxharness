import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildNativeExtractorRequestBody,
  DEFAULT_NATIVE_PDF_MODELS,
  isValidOpenRouterModelSlug,
  resolveNativePdfModels,
  resolveTransientRetryDelayMs,
  transcribe,
} from "../../src/ai/index.js";
import {
  buildFileIntakeTelemetry,
  buildOpenRouterIngestDeps,
  classifyIntakeFailure,
  ingestDocuments,
  type PageAuditRecord,
} from "../../src/pipeline/index.js";
import { txfFile, txfRecord } from "../helpers/import-fixtures.js";

const VALID_SLUG_CHAR = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789".split(""));
const validSlugPart = fc.array(VALID_SLUG_CHAR, { minLength: 2, maxLength: 10 }).map((chars) => chars.join(""));
const validModelSlugArb = fc.tuple(validSlugPart, validSlugPart).map(([provider, model]) => `${provider}/${model}`);

const INVALID_SLUGS = ["gpt", "no-slash", "/leading-slash", "trailing-slash/", "bad slug/model", "prov/model\nnewline"];

describe("BYOK OpenRouter model routing and transient retries", () => {
  it("defaults only blank or absent settings and rejects malformed overrides", () => {
    fc.assert(
      fc.property(validModelSlugArb, fc.constantFrom(...INVALID_SLUGS), (validSlug, invalidSlug) => {
        expect(isValidOpenRouterModelSlug(validSlug)).toBe(true);
        expect(isValidOpenRouterModelSlug(invalidSlug)).toBe(false);

        expect(resolveNativePdfModels()).toEqual(DEFAULT_NATIVE_PDF_MODELS);
        expect(() => buildOpenRouterIngestDeps({ TAXHARNESS_TRIAGE_MODEL: invalidSlug }, { filingStatus: "single", state: "NC" })).toThrow(
          "Invalid OpenRouter model ID",
        );
        const overridden = resolveNativePdfModels({
          TAXHARNESS_EXTRACTOR_A_MODEL: `  ${validSlug}  `,
          TAXHARNESS_EXTRACTOR_B_MODEL: "",
          TAXHARNESS_ESCALATION_MODEL: validSlug,
          TAXHARNESS_TRIAGE_MODEL: "   ",
        });
        expect(overridden.extractorA).toBe(validSlug);
        expect(overridden.extractorB).toBe(DEFAULT_NATIVE_PDF_MODELS.extractorB);
        expect(overridden.escalation).toBe(validSlug);
        expect(overridden.triage).toBe(DEFAULT_NATIVE_PDF_MODELS.triage);

        const deps = buildOpenRouterIngestDeps(
          { OPENROUTER_API_KEY: "sk-or-test", TAXHARNESS_TRIAGE_MODEL: "   ", TAXHARNESS_EXTRACTOR_A_MODEL: validSlug },
          { filingStatus: "single", state: "NC" },
        );
        expect(deps.decisionsConfig.triageModel).toBe(DEFAULT_NATIVE_PDF_MODELS.triage);
        expect(deps.nativePdfModels?.extractorA).toBe(validSlug);
        expect(deps.extractorConfig.maxRetries).toBe(2);
      }),
      { numRuns: 50 },
    );
  });

  it("bounds transient retry backoff and stops after max retries", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 50, max: 2000 }), (maxRetries, baseDelayMs) => {
        const capped = Math.min(3, maxRetries);
        const delays: number[] = [];
        for (let attempt = 0; attempt < capped; attempt++) {
          const delay = resolveTransientRetryDelayMs(attempt, maxRetries, baseDelayMs);
          expect(delay).not.toBeNull();
          if (delay !== null) {
            expect(delay).toBeGreaterThanOrEqual(0);
            expect(delay).toBeLessThanOrEqual(5_000);
            delays.push(delay);
          }
        }
        for (let i = 1; i < delays.length; i++) {
          expect(delays[i] ?? 0).toBeGreaterThanOrEqual(delays[i - 1] ?? 0);
        }
        expect(resolveTransientRetryDelayMs(capped, maxRetries, baseDelayMs)).toBeNull();
        expect(resolveTransientRetryDelayMs(0, 0, baseDelayMs)).toBeNull();
        expect(resolveTransientRetryDelayMs(0, undefined, baseDelayMs)).toBeNull();
      }),
      { numRuns: 50 },
    );
  });

  it("retries transient HTTP 429/503 in transcribe while keeping provider.zdr true, and does not retry HTTP 400", async () => {
    let calls = 0;
    const seenZdr: boolean[] = [];
    const body = buildNativeExtractorRequestBody("data:application/pdf;base64,AA==", "prompt", DEFAULT_NATIVE_PDF_MODELS.extractorA);
    const fetch429ThenOk: typeof fetch = async (_url, init) => {
      calls += 1;
      const parsed: unknown = JSON.parse(String(init?.body ?? "{}"));
      const provider = typeof parsed === "object" && parsed !== null && "provider" in parsed ? parsed.provider : null;
      seenZdr.push(typeof provider === "object" && provider !== null && "zdr" in provider && provider.zdr === true);
      if (calls === 1) return new Response("rate limited", { status: 429 });
      if (calls === 2) return new Response("upstream down", { status: 503 });
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ ok: true }) } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      });
    };

    const res = await transcribe(
      body,
      DEFAULT_NATIVE_PDF_MODELS.extractorA,
      "extract_a",
      { apiKey: "sk-or-test", maxRetries: 2, retryDelayMs: 1, delayFn: async () => undefined, fetchImpl: fetch429ThenOk },
      (text) => JSON.parse(text),
    );
    expect(calls).toBe(3);
    expect(seenZdr).toEqual([true, true, true]);
    expect(res.telemetry.ok).toBe(true);

    let badReqCalls = 0;
    const fetch400: typeof fetch = async () => {
      badReqCalls += 1;
      return new Response("bad request", { status: 400 });
    };
    const failRes = await transcribe(
      body,
      DEFAULT_NATIVE_PDF_MODELS.extractorA,
      "extract_a",
      { apiKey: "sk-or-test", maxRetries: 2, retryDelayMs: 1, delayFn: async () => undefined, fetchImpl: fetch400 },
      (text) => JSON.parse(text),
    );
    expect(badReqCalls).toBe(1);
    expect(failRes.telemetry.ok).toBe(false);
    expect(failRes.telemetry.error).toBe("http_400");
  });
});

describe("per-file ingestion telemetry", () => {
  it("tracks deterministic records and duplicate suppression across real structured ingests", async () => {
    const csvHeader = "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Account\n";
    const csvBody = `${csvHeader}10 sh ACME,2024-01-10,2025-05-01,1500.00,1000.00,ACCT-9988\n5 sh BETA,2024-02-10,2025-06-01,900.00,700.00,ACCT-9988\n`;
    const interestTxf = txfFile([txfRecord(287, ["PBank", "$250.00"], "S")]);

    const result = await ingestDocuments(
      [
        { filename: "broker-a.csv", mimeType: "text/csv", content: csvBody, brokerHint: "Schwab" },
        { filename: "broker-a-copy.csv", mimeType: "text/csv", content: csvBody, brokerHint: "Schwab" },
        { filename: "bank.txf", mimeType: "application/x-txf", content: interestTxf },
      ],
      "intake-telemetry-test",
      2025,
      { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } },
    );

    const intake = result.fileIntake ?? [];
    const byName = new Map(intake.map((row) => [row.filename, row]));

    expect(byName.get("broker-a.csv")).toMatchObject({
      filename: "broker-a.csv",
      sourceKind: "deterministic",
      recordCount: 2,
      duplicateSuppressedCount: 0,
      unreadPages: [],
      forms: ["1099_b"],
    });
    expect(byName.get("broker-a-copy.csv")).toMatchObject({
      filename: "broker-a-copy.csv",
      sourceKind: "skipped",
      recordCount: 0,
      duplicateSuppressedCount: 2,
      unreadPages: [],
    });
    expect(byName.get("bank.txf")).toMatchObject({
      filename: "bank.txf",
      sourceKind: "deterministic",
      recordCount: 1,
      duplicateSuppressedCount: 0,
      unreadPages: [],
      forms: ["1099_int"],
    });
    expect(byName.get("broker-a.csv")?.model).toBeUndefined();
    expect(byName.get("broker-a.csv")?.estimatedCostUsd).toBeUndefined();
  });

  it("aggregates AI PDF pages, unread page numbers, cost/model metadata, and failure retryability", () => {
    const audit: PageAuditRecord[] = [
      {
        filename: "consolidated.pdf",
        pageIndex: 0,
        triage: { formType: "1099_div", formTypeConfidence: 0.96, route: "extract", model: "liquid/d1.3-ultra", costUsd: 0.0004 },
        skippedAsNoise: false,
        outcome: "records_extracted",
        modelUsed: "anthropic/claude-haiku-5.5",
        escalated: false,
        recordsExtracted: 3,
        totalCostUsd: 0.0025,
      },
      {
        filename: "consolidated.pdf",
        pageIndex: 3,
        triage: { formType: "1099_b", formTypeConfidence: 0.9, route: "extract", model: "liquid/d1.3-ultra", costUsd: 0.0004 },
        skippedAsNoise: false,
        outcome: "unresolved",
        modelUsed: "anthropic/claude-sonnet-5.5",
        escalated: true,
        recordsExtracted: 0,
        totalCostUsd: 0.006,
        needsHumanReview: true,
        extractionFailure: "unverified_read",
      },
      {
        filename: "broken.pdf",
        pageIndex: 0,
        triage: { formType: "tax_data", formTypeConfidence: 0.8, route: "extract", model: "liquid/d1.3-ultra", costUsd: 0.0004 },
        skippedAsNoise: false,
        outcome: "unresolved",
        modelUsed: null,
        escalated: false,
        recordsExtracted: 0,
        totalCostUsd: 0.0004,
        needsHumanReview: true,
        extractionFailure: "http_status",
      },
    ];

    const rows = buildFileIntakeTelemetry({ audit });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      filename: "consolidated.pdf",
      sourceKind: "ai_pdf",
      pageCount: 2,
      extractedPages: 1,
      recordCount: 3,
      duplicateSuppressedCount: 0,
      unreadPages: [4],
      forms: ["1099_div", "1099_b"],
      model: "anthropic/claude-sonnet-5.5",
      estimatedCostUsd: 0.0085,
    });
    expect(rows[1]).toMatchObject({
      filename: "broken.pdf",
      sourceKind: "error",
      unreadPages: [1],
      errorCode: "http_status",
      retryable: true,
    });

    expect(classifyIntakeFailure("encrypted_pdf").retryable).toBe(false);
    expect(classifyIntakeFailure("unreadable_pdf").retryable).toBe(false);
    expect(classifyIntakeFailure("http_429").retryable).toBe(true);
    expect(classifyIntakeFailure("http_503").retryable).toBe(true);
    expect(classifyIntakeFailure("timeout").retryable).toBe(true);
    expect(classifyIntakeFailure("truncated")).toMatchObject({ errorCode: "truncated", retryable: true });
    expect(classifyIntakeFailure("empty_response")).toMatchObject({ errorCode: "empty_response", retryable: true });
  });
});

it("redacts unexpected failure text and rejects permanent request failures", () => {
  expect(classifyIntakeFailure("private text")).toEqual(classifyIntakeFailure(undefined));
  for (const status of [400, 401, 403]) expect(classifyIntakeFailure(`http_${status}`).retryable).toBe(false);
});
