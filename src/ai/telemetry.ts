import { isFields } from "./untrusted.js";

export type CallStage = "triage" | "extract_a" | "extract_b" | "escalation" | "second_read" | "judge";

export interface CallTelemetry {
  stage: CallStage;
  model: string;
  promptTokens: number | null;
  cachedPromptTokens?: number | null;
  completionTokens: number | null;
  estimatedCostUsd: number;
  costReported: boolean;
  latencyMs: number;
  startedAtMs?: number;
  escalated: boolean;
  shadowDisagreements: number;
  ok: boolean;
  error?: string;
  errorDetail?: string;
  schemaIssues?: string[];
  disputeKeys?: string[];
}

type StageSpanStatus = "ok" | "error";

interface StageSpanEvent {
  name: string;
  startedAtMs: number;
  endedAtMs: number;
  attributes?: Record<string, string | number | boolean>;
  status?: StageSpanStatus;
  pageKey?: string;
  documentKey?: string;
}

export type StageSpanListener = (event: StageSpanEvent) => void;

export interface ModelPrice {
  inputPerMTok: number;
  outputPerMTok: number;
}

export const DEFAULT_MODEL_PRICING: Readonly<Record<string, ModelPrice>> = {
  "anthropic/claude-haiku-5.5": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  "anthropic/claude-sonnet-5.5": { inputPerMTok: 2, outputPerMTok: 10 },
  "deepseek/deepseek-v4.1-flash-1017": { inputPerMTok: 0.17, outputPerMTok: 0.77 },
  "google/gemini-3.5-flash-lite": { inputPerMTok: 0.3, outputPerMTok: 2.5 },
  "liquid/d1.2": { inputPerMTok: 0.02, outputPerMTok: 0 },
  "liquid/d1.3-ultra": { inputPerMTok: 0.04, outputPerMTok: 0 },
  "microsoft/microsoft-decision-1.1": { inputPerMTok: 0.042, outputPerMTok: 0 },
  "openai/gpt-6-luna": { inputPerMTok: 0.1, outputPerMTok: 0.5 },
  "openai/gpt-6.1-terra": { inputPerMTok: 1, outputPerMTok: 5 },
  "openai/gpt-6.2-sol": { inputPerMTok: 2, outputPerMTok: 10 },
  "openai/gpt-6.2-astra": { inputPerMTok: 8, outputPerMTok: 40 },
  "perplexity/pplx-decider-v1.2": { inputPerMTok: 0.02, outputPerMTok: 0 },
  "typesafe/jev-1.14": { inputPerMTok: 0.042, outputPerMTok: 0 },
};

interface ParsedUsage {
  promptTokens: number | null;
  cachedPromptTokens: number | null;
  completionTokens: number | null;
  reportedCostUsd: number | null;
}

function nonNegNumber(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

export function parseUsage(usage: unknown): ParsedUsage {
  const u = isFields(usage) ? usage : {};
  const details = isFields(u.prompt_tokens_details) ? u.prompt_tokens_details : {};
  return {
    promptTokens: nonNegNumber(u.prompt_tokens) ?? nonNegNumber(u.input_tokens),
    cachedPromptTokens: nonNegNumber(details.cached_tokens) ?? nonNegNumber(u.cache_read_input_tokens),
    completionTokens: nonNegNumber(u.completion_tokens) ?? nonNegNumber(u.output_tokens),
    reportedCostUsd: nonNegNumber(u.cost),
  };
}

export const FALLBACK_MODEL_PRICE: ModelPrice = { inputPerMTok: 10, outputPerMTok: 50 };
export const FALLBACK_CALL_COST_USD = 0.05;

export function estimateCostUsd(
  model: string,
  usage: ParsedUsage,
  pricing: Readonly<Record<string, ModelPrice>> = DEFAULT_MODEL_PRICING,
): { costUsd: number; reported: boolean } {
  if (usage.reportedCostUsd !== null) {
    return { costUsd: usage.reportedCostUsd, reported: true };
  }
  const price = pricing[model];
  if (usage.promptTokens === null && usage.completionTokens === null) {
    return { costUsd: FALLBACK_CALL_COST_USD, reported: false };
  }
  const effectivePrice = price ?? FALLBACK_MODEL_PRICE;
  const tokenCostUsd =
    ((usage.promptTokens ?? 0) * effectivePrice.inputPerMTok + (usage.completionTokens ?? 0) * effectivePrice.outputPerMTok) / 1_000_000;
  const costUsd = price ? tokenCostUsd : Math.max(tokenCostUsd, FALLBACK_CALL_COST_USD);
  return { costUsd, reported: false };
}

export function nowMs(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

const STABLE_ERROR_LABEL =
  /^(schema_validation|invalid_json|timeout|network|empty_response|truncated|error|gateway_redirect|http_(?:0|\d{3}))$/;

export function errorLabel(err: unknown): string {
  if (isFields(err)) {
    const named = err;
    if (named.name === "ExtractionCallError" && typeof named.errorLabel === "string" && STABLE_ERROR_LABEL.test(named.errorLabel)) {
      return named.errorLabel;
    }
    if ("name" in err) {
      const name = String(named.name);
      if (name === "GatewayRedirectError") return "gateway_redirect";
      if (name === "ZodError") return "schema_validation";
      if (name === "SyntaxError") return "invalid_json";
      if (name === "AbortError" || name === "TimeoutError") return "timeout";
      if (name === "TypeError") return "network";
      if (name === "EmptyResponse") return "empty_response";
      if (name === "ExtractorHttpError" || name === "DecisionHttpError") {
        return `http_${typeof named.status === "number" ? named.status : "error"}`;
      }
    }
  }
  return "error";
}
