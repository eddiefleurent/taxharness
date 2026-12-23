import { type GatewayAuthConfig, postGatewayJson, prepareGatewayRequest } from "./gateway.js";
import { nowMs } from "./telemetry.js";

const DEFAULT_DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";
const DEFAULT_TRIAGE_RETRY_DELAYS_MS = [250, 750] as const;

export interface DecisionsClientConfig extends GatewayAuthConfig {
  apiKey: string;
  triageModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  delayFn?: (ms: number) => Promise<void>;
  triageRetryDelaysMs?: readonly number[];
}

class DecisionHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly body: string,
  ) {
    super(`OpenRouter decisions HTTP ${status}`);
    this.name = "DecisionHttpError";
  }
}

interface DecisionsCallResult {
  json: unknown;
  latencyMs: number;
}

export async function postDecisions(body: Record<string, unknown>, config: DecisionsClientConfig): Promise<DecisionsCallResult> {
  const prepared = prepareGatewayRequest(DEFAULT_DECISIONS_URL);
  const existingProvider = body.provider && typeof body.provider === "object" ? body.provider : {};
  const serialized = JSON.stringify({ ...body, provider: { ...existingProvider, zdr: true } });
  const timeoutMs = config.timeoutMs ?? 20_000;
  const delays = config.triageRetryDelaysMs ?? DEFAULT_TRIAGE_RETRY_DELAYS_MS;
  const started = nowMs();

  const json = await postGatewayJson(prepared, {
    apiKey: config.apiKey,
    body: serialized,
    timeoutMs,
    config,
    fetchImpl: config.fetchImpl,
    delayFn: config.delayFn,
    createHttpError: (res, text) => new DecisionHttpError(res.status, text),
    retryDelayMs: (attempt) => (attempt < delays.length ? (delays[attempt] ?? 0) : null),
    fallbackErrorMessage: "decisions request failed",
  });

  return { json, latencyMs: nowMs() - started };
}
