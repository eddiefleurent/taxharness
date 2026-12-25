import { z } from "zod";
import { DEFAULT_CHAT_URL, type ExtractorConfig, postGatewayJson, prepareGatewayRequest, withProviderZdr } from "../gateway.js";
import { resolveTransientRetryDelayMs } from "../model-routing.js";
import { type CallStage, type CallTelemetry, errorLabel, estimateCostUsd, nowMs, parseUsage } from "../telemetry.js";
import { isFields } from "../untrusted.js";
import { sanitizeSchemaIssues } from "./native-pdf-schema.js";

const NORMAL_FINISH_REASONS: ReadonlySet<string> = new Set(["stop", "end_turn"]);
const TRUNCATED_FINISH_REASONS: ReadonlySet<string> = new Set([
  "length",
  "max_tokens",
  "max_output_tokens",
  "model_context_window_exceeded",
]);
const REFUSAL_FINISH_REASONS: ReadonlySet<string> = new Set([
  "content_filter",
  "refusal",
  "safety",
  "recitation",
  "prohibited_content",
  "blocklist",
  "spii",
  "image_safety",
]);

const ChatChoiceSchema = z.object({
  finish_reason: z.unknown().optional(),
  native_finish_reason: z.unknown().optional(),
  message: z.unknown().optional(),
});

const ChatResponse = z.object({ choices: z.array(ChatChoiceSchema).min(1) });

function normalizeFinishReason(raw: unknown): { invalid: boolean; value?: string } {
  if (raw === undefined || raw === null) return { invalid: false };
  if (typeof raw !== "string") return { invalid: true };
  const normalized = raw.trim().toLowerCase();
  return normalized ? { invalid: false, value: normalized } : { invalid: false };
}

function hasRefusalValue(value: unknown, depth = 0): boolean {
  if (value === undefined || value === null || value === false) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value !== 0;
  if (depth >= 4) return true;
  if (Array.isArray(value)) return value.some((item) => hasRefusalValue(item, depth + 1));
  if (typeof value === "object") return Object.values(value).some((item) => hasRefusalValue(item, depth + 1));
  return true;
}

function hasContentRefusal(content: unknown): boolean {
  if (!Array.isArray(content)) return false;
  return content.some((part) => {
    if (!isFields(part)) return false;
    if (typeof part.type === "string" && part.type.trim().toLowerCase() === "refusal") return true;
    return hasRefusalValue(part.refusal);
  });
}

function classifyChatChoice(choice: z.infer<typeof ChatChoiceSchema>): { content?: string; error?: "truncated" | "empty_response" } {
  const finish = normalizeFinishReason(choice.finish_reason);
  const nativeFinish = normalizeFinishReason(choice.native_finish_reason);
  const message = isFields(choice.message) ? choice.message : undefined;
  const refused = message !== undefined && (hasRefusalValue(message.refusal) || hasContentRefusal(message.content));
  const refusalFinish =
    (finish.value !== undefined && REFUSAL_FINISH_REASONS.has(finish.value)) ||
    (nativeFinish.value !== undefined && REFUSAL_FINISH_REASONS.has(nativeFinish.value));
  if (refused || refusalFinish) return { error: "empty_response" };
  const truncated =
    (finish.value !== undefined && TRUNCATED_FINISH_REASONS.has(finish.value)) ||
    (nativeFinish.value !== undefined && TRUNCATED_FINISH_REASONS.has(nativeFinish.value));
  if (truncated) return { error: "truncated" };
  if (finish.invalid || (finish.value !== undefined && !NORMAL_FINISH_REASONS.has(finish.value))) {
    return { error: "empty_response" };
  }
  if (!message || typeof message.content !== "string" || !message.content.trim()) {
    return { error: "empty_response" };
  }
  return { content: message.content };
}

export async function transcribe<T>(
  body: Record<string, unknown>,
  model: string,
  stage: CallStage,
  config: ExtractorConfig,
  parse: (text: string) => T,
) {
  const started = nowMs();
  const startedAtMs = Date.now();
  let usage = parseUsage(undefined);
  let result: T | undefined;
  let error: string | undefined;
  let schemaIssues: string[] = [];
  try {
    const prepared = prepareGatewayRequest(DEFAULT_CHAT_URL);
    const json = await postGatewayJson(prepared, {
      apiKey: config.apiKey,
      body: JSON.stringify(withProviderZdr(body)),
      timeoutMs: config.timeoutMs ?? 90_000,
      config,
      fetchImpl: config.fetchImpl,
      delayFn: config.delayFn,
      createHttpError: (response) =>
        Object.assign(new Error("Native PDF extraction failed"), { name: "ExtractorHttpError", status: response.status }),
      retryDelayMs: (attempt) => resolveTransientRetryDelayMs(attempt, config.maxRetries, config.retryDelayMs),
    });
    usage = parseUsage(z.object({ usage: z.unknown() }).safeParse(json).data?.usage);
    const parsed = ChatResponse.safeParse(json);
    const choice = parsed.success ? parsed.data.choices[0] : undefined;
    if (!choice) {
      error = "empty_response";
    } else {
      const classified = classifyChatChoice(choice);
      if (classified.error) error = classified.error;
      else if (classified.content !== undefined) result = parse(classified.content);
    }
  } catch (err) {
    error = errorLabel(err);
    if (error === "schema_validation") schemaIssues = sanitizeSchemaIssues(err);
  }
  const cost = estimateCostUsd(model, usage, config.pricing);
  const telemetry: CallTelemetry = {
    stage,
    model,
    promptTokens: usage.promptTokens,
    cachedPromptTokens: usage.cachedPromptTokens,
    completionTokens: usage.completionTokens,
    estimatedCostUsd: cost.costUsd,
    costReported: cost.reported,
    latencyMs: nowMs() - started,
    startedAtMs,
    escalated: stage === "escalation",
    shadowDisagreements: 0,
    ok: result !== undefined,
    ...(error ? { error } : {}),
    ...(schemaIssues.length ? { schemaIssues } : {}),
  };
  return { result, telemetry };
}

export function retryCorrectionPrompt(prompt: string, telemetry: CallTelemetry): string {
  const issues = telemetry.schemaIssues ?? [];
  return issues.length > 0
    ? `${prompt}\nCorrection note: the previous response failed validation (${issues.join("; ")}). Return valid JSON matching the required schema exactly.`
    : prompt;
}

export function nativeReturnBudget(maxReturnCostUsd = 4.0) {
  let spent = 0;
  return {
    available: () => spent < maxReturnCostUsd,
    charge: (call: CallTelemetry) => {
      spent += call.estimatedCostUsd;
    },
  };
}
