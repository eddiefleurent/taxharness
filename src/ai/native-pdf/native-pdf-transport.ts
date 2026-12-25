import { z } from "zod";
import { DEFAULT_CHAT_URL, type ExtractorConfig, postGatewayJson, prepareGatewayRequest, withProviderZdr } from "../gateway.js";
import { resolveTransientRetryDelayMs } from "../model-routing.js";
import { type CallStage, type CallTelemetry, errorLabel, estimateCostUsd, nowMs, parseUsage } from "../telemetry.js";
import { sanitizeSchemaIssues } from "./native-pdf-schema.js";

const ChatResponse = z.object({
  choices: z.array(z.object({ finish_reason: z.string().nullish(), message: z.object({ content: z.string().nullish() }) })).min(1),
});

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
    if (!choice) error = "empty_response";
    else if (choice.finish_reason === "length") error = "truncated";
    else if (choice.finish_reason && choice.finish_reason !== "stop") error = "empty_response";
    else if (!choice.message.content?.trim()) error = "empty_response";
    else result = parse(choice.message.content);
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
