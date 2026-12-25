import { describe, expect, it } from "vitest";
import {
  errorLabel,
  extractFiledReturn,
  extractionFailureReason,
  parseNativeTranscription,
  resolveNativePdfModels,
  transcribe,
} from "../../src/ai/index.js";
import { nativeReturnBudget } from "../../src/ai/native-pdf/native-pdf.js";
import { runNativePdfStage } from "../../src/pipeline/native-pdf/native-pdf-stage.js";
import { UnreadPageSchema } from "../../src/tax/core/schemas.js";
import { intakeTelemetryForDoc, summarizeImportedDocs } from "../../src/ui/upload/imported-docs.js";
import { bank, employer, envelope, models, run } from "../helpers/native-pdf-run.js";
import { runAsyncProperty, type SeededRng } from "../helpers/property-harness.js";

const validRead = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
const blankRead = { ...envelope, pageKind: "blank" as const };
const docStub = { bytes: new Uint8Array(4), pageCount: 1, pageUrl: async () => "data:application/pdf;base64,AAAA" };

const ssn = (rng: SeededRng) => `${rng.digits(3)}-${rng.digits(2)}-${rng.digits(4)}`;
const personName = (rng: SeededRng) =>
  `${rng.pick(["Avery", "Jordan", "Morgan", "Quinn", "Taylor"])} ${rng.pick(["Vance", "Okafor", "Reyes", "Keller"])}`;

function randomCase(rng: SeededRng, text: string): string {
  const mixed = [...text].map((ch) => (rng.bool() ? ch.toUpperCase() : ch.toLowerCase())).join("");
  const padLeft = rng.bool() ? " " : "";
  const padRight = rng.bool() ? " \t" : "";
  return `${padLeft}${mixed}${padRight}`;
}

describe("native PDF truncated and refusal transport guards", () => {
  it("classifies every truncation finish_reason variant and casing as truncated even if content parses as valid JSON or message is missing", async () => {
    const truncatedReasons = ["length", "max_tokens", "max_output_tokens", "model_context_window_exceeded"] as const;
    await runAsyncProperty({
      name: "truncation variants never parse or retry",
      runs: 40,
      baseSeed: 0x710c,
      generate: (rng) => {
        const reason = randomCase(rng, rng.pick(truncatedReasons));
        const viaNative = rng.bool();
        const contentKind = rng.pick(["valid_json", "partial_json", "null", "empty", "missing_message", "parts_array"] as const);
        return { reason, viaNative, contentKind };
      },
      check: async ({ reason, viaNative, contentKind }) => {
        const message =
          contentKind === "missing_message"
            ? undefined
            : {
                content:
                  contentKind === "valid_json"
                    ? JSON.stringify(validRead)
                    : contentKind === "partial_json"
                      ? '{"pageKind":"tax_form",'
                      : contentKind === "null"
                        ? null
                        : contentKind === "empty"
                          ? ""
                          : [{ type: "text", text: "{" }],
                refusal: null,
              };
        const choice: Record<string, unknown> = viaNative
          ? { finish_reason: "stop", native_finish_reason: reason, ...(message ? { message } : {}) }
          : { finish_reason: reason, ...(message ? { message } : {}) };
        const payload = { choices: [choice], usage: { prompt_tokens: 100, completion_tokens: 50, cost: 0.002 } };

        const direct = await transcribe(
          { model: models.extractorA, messages: [] },
          models.extractorA,
          "extract_a",
          { apiKey: "stub", fetchImpl: async () => Response.json(payload) },
          parseNativeTranscription,
        );
        expect(direct.result).toBeUndefined();
        expect(direct.telemetry.ok).toBe(false);
        expect(direct.telemetry.error).toBe("truncated");
        expect(direct.telemetry.schemaIssues).toBeUndefined();
        expect(direct.telemetry.estimatedCostUsd).toBe(0.002);

        const { count, telemetry } = await run({ a: [Response.json(payload)], b: [validRead], judge: [validRead] });
        expect(count(models.extractorA)).toBe(1);
        expect(telemetry.find((entry) => entry.stage === "extract_a")?.error).toBe("truncated");
        expect(count(models.escalation)).toBe(1);
      },
    });
  });

  it("rejects refusal fields and safety finish_reasons without leaking PII or accepting blank fallback JSON", async () => {
    const safetyReasons = [
      "content_filter",
      "refusal",
      "safety",
      "recitation",
      "prohibited_content",
      "blocklist",
      "spii",
      "image_safety",
    ] as const;
    await runAsyncProperty({
      name: "refusal envelopes fail closed with zero PII leakage",
      runs: 40,
      baseSeed: 0x5afe,
      generate: (rng) => {
        const secretName = personName(rng);
        const secretSsn = ssn(rng);
        const secret = `Cannot process taxpayer ${secretName} SSN ${secretSsn}`;
        const shape = rng.pick([
          "string_refusal_null_content",
          "string_refusal_blank_json_content",
          "string_refusal_with_length",
          "object_refusal",
          "array_refusal",
          "boolean_refusal",
          "content_part_refusal",
          "safety_finish_reason",
          "native_safety_finish_reason",
          "malformed_error_envelope",
        ] as const);
        const safetyReason = randomCase(rng, rng.pick(safetyReasons));
        return { secretName, secretSsn, secret, shape, safetyReason };
      },
      check: async ({ secretName, secretSsn, secret, shape, safetyReason }) => {
        let payload: unknown;
        if (shape === "string_refusal_null_content") {
          payload = { choices: [{ finish_reason: "stop", message: { content: null, refusal: secret } }] };
        } else if (shape === "string_refusal_blank_json_content") {
          payload = { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(blankRead), refusal: secret } }] };
        } else if (shape === "string_refusal_with_length") {
          payload = { choices: [{ finish_reason: "length", message: { content: null, refusal: secret } }] };
        } else if (shape === "object_refusal") {
          payload = {
            choices: [
              { finish_reason: "stop", message: { content: JSON.stringify(validRead), refusal: { reason: "policy", detail: secret } } },
            ],
          };
        } else if (shape === "array_refusal") {
          payload = { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(validRead), refusal: [secret] } }] };
        } else if (shape === "boolean_refusal") {
          payload = { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(validRead), refusal: true } }] };
        } else if (shape === "content_part_refusal") {
          payload = {
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: [
                    { type: "text", text: JSON.stringify(blankRead) },
                    { type: "refusal", refusal: secret },
                  ],
                },
              },
            ],
          };
        } else if (shape === "safety_finish_reason") {
          payload = { choices: [{ finish_reason: safetyReason, message: { content: JSON.stringify(blankRead) } }] };
        } else if (shape === "native_safety_finish_reason") {
          payload = {
            choices: [{ finish_reason: "stop", native_finish_reason: safetyReason, message: { content: JSON.stringify(blankRead) } }],
          };
        } else {
          payload = { error: { code: 500, message: secret } };
        }

        const cfg = { apiKey: "stub", fetchImpl: async () => Response.json(payload) };
        const stage = await runNativePdfStage(
          { deps: { decisionsConfig: cfg, extractorConfig: cfg }, filename: "doc.pdf", documentIndex: 0, pageIndex: 0, taxYear: 2025 },
          docStub,
        );
        expect(stage.nativePage).toBeUndefined();
        expect(stage.extractionFailure).toBe("empty_response");
        expect(stage.audit.extractionFailure).toBe("empty_response");
        expect(stage.audit.needsHumanReview).toBe(true);
        expect(stage.audit.skippedAsNoise).toBe(false);
        expect(stage.telemetry.filter((call) => call.stage === "extract_a")).toHaveLength(1);
        expect(stage.telemetry.filter((call) => call.stage === "extract_b")).toHaveLength(1);
        for (const call of stage.telemetry) {
          expect(call.error).toBe("empty_response");
          expect(call.schemaIssues).toBeUndefined();
        }
        const serialized = JSON.stringify(stage);
        expect(serialized).not.toContain(secretName);
        expect(serialized).not.toContain(secretSsn);
      },
    });
  });

  it("accepts benign null/empty/whitespace refusal values and case-insensitive normal finish_reasons", async () => {
    const benignRefusals: unknown[] = [undefined, null, "", "   \n\t ", false, 0, [], {}, { message: "   ", detail: null }];
    const normalReasons: unknown[] = ["stop", "STOP", " Stop ", "end_turn", "END_TURN", null, undefined, "  "];
    for (const refusal of benignRefusals) {
      for (const finishReason of normalReasons) {
        const payload = {
          choices: [
            { finish_reason: finishReason, native_finish_reason: "STOP", message: { content: JSON.stringify(validRead), refusal } },
          ],
        };
        const out = await transcribe(
          { model: models.extractorA, messages: [] },
          models.extractorA,
          "extract_a",
          { apiKey: "stub", fetchImpl: async () => Response.json(payload) },
          parseNativeTranscription,
        );
        expect(out.telemetry.ok).toBe(true);
        expect(out.telemetry.error).toBeUndefined();
        expect(out.result?.page.form1099Ints?.[0]?.box1InterestCents).toBe(1250);
      }
    }
  });

  it("classifies malformed non-string finish_reason and empty/whitespace content as empty_response without retries, while incomplete JSON under stop still retries once", async () => {
    for (const payload of [
      { choices: [] },
      { choices: [null] },
      { choices: [{ finish_reason: 123, message: { content: JSON.stringify(validRead) } }] },
      { choices: [{ finish_reason: "tool_calls", message: { content: JSON.stringify(validRead) } }] },
      { choices: [{ finish_reason: "stop", message: { content: "   \n " } }] },
      { choices: [{ finish_reason: "stop", message: { content: null } }] },
    ]) {
      const { count, telemetry } = await run({ a: [Response.json(payload)], b: [validRead], judge: [validRead] });
      const call = telemetry.find((entry) => entry.stage === "extract_a");
      expect([count(models.extractorA), call?.error, call?.schemaIssues]).toEqual([1, "empty_response", undefined]);
    }

    const incompleteUnderStop = Response.json({
      choices: [{ finish_reason: "stop", message: { content: '{"pageKind":"tax_form","taxYear":2025' } }],
    });
    const { count, telemetry } = await run({ a: [incompleteUnderStop, validRead], b: [validRead] });
    expect(count(models.extractorA)).toBe(2);
    expect(count(models.escalation)).toBe(0);
    expect(telemetry.filter((entry) => entry.stage === "extract_a").map((entry) => entry.error)).toEqual(["invalid_json", undefined]);
  });
});

describe("truncated and refusal diagnostics across single-pass, patch judge, budget cutoff, and filed-return flows", () => {
  it("preserves truncated and empty_response failure diagnostics when patch-only judge fails", async () => {
    const a = { ...envelope, w2s: [employer], form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...envelope, w2s: [employer], form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    for (const [judgePayload, expectedFailure] of [
      [{ choices: [{ finish_reason: "max_tokens", message: { content: '{"form1099Ints":[' } }] }, "truncated"],
      [
        { choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ form1099Ints: [] }), refusal: "policy" } }] },
        "empty_response",
      ],
    ] as const) {
      const fetchImpl: typeof fetch = async (_url, options) => {
        const body = JSON.parse(String(options?.body));
        if (body.model === models.extractorA) {
          return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(a) } }] });
        }
        if (body.model === models.extractorB) {
          return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(b) } }] });
        }
        return Response.json(judgePayload);
      };
      const cfg = { apiKey: "stub", fetchImpl };
      const stage = await runNativePdfStage(
        { deps: { decisionsConfig: cfg, extractorConfig: cfg }, filename: "patch.pdf", documentIndex: 0, pageIndex: 0, taxYear: 2025 },
        docStub,
      );
      expect(stage.nativePage).toBeUndefined();
      expect(stage.extractionFailure).toBe(expectedFailure);
      expect(stage.audit.extractionFailure).toBe(expectedFailure);
      expect(stage.audit.needsHumanReview).toBe(true);
      expect(stage.telemetry.find((call) => call.stage === "escalation")?.error).toBe(expectedFailure);
    }
  });

  it("preserves truncated failure deterministically on single-pass brokerage_detail and budget-exhausted races", async () => {
    const triageBrokerDetail = {
      answers: { page_profile: { choice: "brokerage_detail" }, page_route: { choice: "tax_data", confidence: 0.98 } },
      usage: { cost: 0.0001 },
    };
    const truncated = { choices: [{ finish_reason: "MAX_TOKENS", message: { content: null } }], usage: { cost: 0.001 } };
    const detailCfg = {
      apiKey: "stub",
      fetchImpl: async (url: string | URL | Request) =>
        String(url).includes("/decisions") ? Response.json(triageBrokerDetail) : Response.json(truncated),
    };
    const detailStage = await runNativePdfStage(
      {
        deps: { decisionsConfig: detailCfg, extractorConfig: detailCfg, renderPageImage: async () => "data:image/jpeg;base64,AAAA" },
        filename: "lots.pdf",
        documentIndex: 0,
        pageIndex: 0,
        taxYear: 2025,
      },
      docStub,
    );
    expect(detailStage.nativePage).toBeUndefined();
    expect([detailStage.extractionFailure, detailStage.audit.extractionFailure]).toEqual(["truncated", "truncated"]);

    for (const delayA of [0, 25]) {
      const delayB = delayA === 0 ? 25 : 0;
      const raceCfg = {
        apiKey: "stub",
        fetchImpl: async (_url: string | URL | Request, options?: RequestInit) => {
          const body = JSON.parse(String(options?.body));
          if (body.model === models.extractorA) {
            await new Promise((resolve) => setTimeout(resolve, delayA));
            return Response.json({ choices: [{ finish_reason: "length", message: { content: "{" } }], usage: { cost: 0.05 } });
          }
          await new Promise((resolve) => setTimeout(resolve, delayB));
          return Response.json({
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify(validRead) } }],
            usage: { cost: 0.05 },
          });
        },
      };
      const stage = await runNativePdfStage(
        {
          budget: nativeReturnBudget(0.08),
          deps: { decisionsConfig: raceCfg, extractorConfig: raceCfg },
          filename: "race.pdf",
          documentIndex: 0,
          pageIndex: 0,
          taxYear: 2025,
        },
        docStub,
      );
      expect(stage.nativePage).toBeUndefined();
      expect(stage.extractionFailure).toBe("truncated");
      expect(stage.audit.extractionFailure).toBe("truncated");
    }
  });

  it("emits truncation warnings and guards refusals without leaking PII in filed-return extraction", async () => {
    const filedModels = resolveNativePdfModels({});
    const truncatedOut = await extractFiledReturn({
      pdfUrl: "data:application/pdf;base64,JVBERg==",
      pageCount: 2,
      models: filedModels,
      extractor: {
        apiKey: "stub",
        fetchImpl: async () => Response.json({ choices: [{ finish_reason: "MAX_TOKENS", message: { content: null } }] }),
      },
    });
    expect(truncatedOut.telemetry.map((call) => call.error)).toEqual(["truncated", "truncated"]);
    expect(truncatedOut.draft.lines).toEqual([]);
    expect(truncatedOut.draft.warnings).toContain("A filed-return response was truncated. Check for missing amounts.");

    const secret = "Refused taxpayer Morgan Vance SSN 987-65-4321";
    const refusedOut = await extractFiledReturn({
      pdfUrl: "data:application/pdf;base64,JVBERg==",
      pageCount: 2,
      models: filedModels,
      extractor: {
        apiKey: "stub",
        fetchImpl: async () =>
          Response.json({
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ taxYear: "2024", lines: [] }), refusal: secret } }],
          }),
      },
    });
    expect(refusedOut.telemetry.map((call) => call.error)).toEqual(["empty_response", "empty_response"]);
    expect(refusedOut.draft.lines).toEqual([]);
    expect(refusedOut.draft.warnings).toContain("The filed return could not be read. No amounts were extracted.");
    expect(JSON.stringify(refusedOut)).not.toContain("987-65-4321");
    expect(JSON.stringify(refusedOut)).not.toContain("Morgan Vance");
  });

  it("preserves truncated across telemetry labels, unread page schema, and UI intake summaries", () => {
    expect(extractionFailureReason("truncated")).toBe("truncated");
    expect(errorLabel({ name: "ExtractionCallError", errorLabel: "truncated" })).toBe("truncated");
    expect(UnreadPageSchema.safeParse({ document: 0, page: 1, reason: "truncated" }).success).toBe(true);
    const docs = summarizeImportedDocs([
      {
        filename: "long-statement.pdf",
        pageIndex: 0,
        triage: { formType: "tax_data", formTypeConfidence: 0.9, route: "extract", model: "deterministic", costUsd: 0 },
        skippedAsNoise: false,
        outcome: "unresolved",
        modelUsed: null,
        escalated: true,
        recordsExtracted: 0,
        totalCostUsd: 0.003,
        needsHumanReview: true,
        extractionFailure: "truncated",
      },
    ]);
    expect(intakeTelemetryForDoc(docs[0]!)).toMatchObject({
      sourceKind: "error",
      errorCode: "truncated",
      retryable: true,
      errorMessage: "AI response was truncated before completing the page. Retry this file or enter amounts manually.",
    });
  });
});
