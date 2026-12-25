import type { ModelPrice } from "./telemetry.js";
import { isFields } from "./untrusted.js";

const GATEWAY_MAX_ATTEMPTS = 8;
const GATEWAY_REDIRECT_CAUSE_MAX_DEPTH = 4;
const UNEXPECTED_REDIRECT_MESSAGE = /unexpected redirect/i;

export const GATEWAY_MAX_ERROR_BYTES = 16 * 1024;
export const GATEWAY_MAX_JSON_BYTES = 4 * 1024 * 1024;

interface GatewayPageBudget {
  reserve: (worstCaseUsd: number) => boolean;
  settle: (reservedUsd: number, actualUsd: number) => void;
  canAfford?: (nextCallWorstCaseUsd: number) => boolean;
}

export interface GatewayAuthConfig {
  redirectFence?: { failed: boolean };
  signal?: AbortSignal;
  pageBudget?: GatewayPageBudget;
  gatewayRetryReserveUsd?: number;
  attemptCostsUsd?: number[];
}

function requestSignal(timeout: AbortSignal, parent?: AbortSignal): AbortSignal {
  return parent ? AbortSignal.any([timeout, parent]) : timeout;
}

let cachedSupportsRedirectError: boolean | undefined;

function supportsRedirectError(): boolean {
  if (cachedSupportsRedirectError !== undefined) return cachedSupportsRedirectError;
  try {
    new Request("https://openrouter.ai", { redirect: "error" });
    cachedSupportsRedirectError = true;
  } catch {
    cachedSupportsRedirectError = false;
  }
  return cachedSupportsRedirectError;
}

function gatewayRedirect(): RequestInit["redirect"] {
  return supportsRedirectError() ? "error" : "manual";
}

function rejectGatewayRedirect(res: Response): boolean {
  if (res.status !== 0 && (res.status < 300 || res.status >= 400) && res.type !== "opaqueredirect") return false;
  try {
    void res.body?.cancel().catch(() => undefined);
  } catch {
    return true;
  }
  return true;
}

export class GatewayRedirectError extends Error {
  readonly errorLabel = "gateway_redirect";

  constructor() {
    super("gateway_redirect");
    this.name = "GatewayRedirectError";
  }
}

export class GatewayResponseTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`Gateway response exceeded ${maxBytes} bytes`);
    this.name = "GatewayResponseTooLargeError";
    this.maxBytes = maxBytes;
  }
}

export function isGatewayRedirectError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current !== null && current !== undefined && depth <= GATEWAY_REDIRECT_CAUSE_MAX_DEPTH; depth++) {
    if (current instanceof GatewayRedirectError) return true;
    if (typeof current !== "object") break;
    if ("code" in current && current.code === "UnexpectedRedirect") return true;
    if ("message" in current && typeof current.message === "string" && UNEXPECTED_REDIRECT_MESSAGE.test(current.message)) {
      return true;
    }
    current = "cause" in current ? current.cause : undefined;
  }
  return false;
}

export function rethrowGatewayRedirect(err: unknown, fence?: { failed: boolean }): void {
  if (isGatewayRedirectError(err)) {
    if (fence) fence.failed = true;
    throw err instanceof GatewayRedirectError ? err : new GatewayRedirectError();
  }
}

function isTransientGatewayError(err: unknown): boolean {
  if (err && typeof err === "object") {
    if ("status" in err && typeof err.status === "number") {
      const status = err.status;
      return status === 429 || status >= 500;
    }
    if ("name" in err) {
      const name = String(err.name);
      return name === "AbortError" || name === "TimeoutError" || name === "TypeError";
    }
  }
  return false;
}

interface PreparedGatewayRequest {
  url: string;
  redirect: RequestInit["redirect"];
}

export function prepareGatewayRequest(url: string): PreparedGatewayRequest {
  if (url !== DEFAULT_CHAT_URL && url !== "https://openrouter.ai/api/v1/decisions") throw new Error("Invalid OpenRouter endpoint");
  const redirect = gatewayRedirect();
  return { url, redirect };
}

interface GatewayJsonPostOptions {
  apiKey: string;
  body: string;
  timeoutMs: number;
  config: GatewayAuthConfig;
  fetchImpl?: typeof fetch;
  delayFn?: (ms: number) => Promise<void>;
  createHttpError: (res: Response, body: string) => Error;
  retryDelayMs: (attempt: number, err: unknown) => number | null;
  fallbackErrorMessage?: string;
  maxErrorBytes?: number;
  maxJsonBytes?: number;
}

function parseContentLength(res: Response): number | null {
  const raw = res.headers?.get("content-length");
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function concatUint8Arrays(chunks: readonly Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readBoundedBody(res: Response, maxBytes: number, onOverflow: "truncate" | "throw"): Promise<string> {
  const limit = Math.max(0, maxBytes);
  if (onOverflow === "throw") {
    const contentLength = parseContentLength(res);
    if (contentLength !== null && contentLength > limit) {
      await res.body?.cancel().catch(() => undefined);
      throw new GatewayResponseTooLargeError(limit);
    }
  }
  if (!res.body) {
    const text = await res.text();
    const bytes = new TextEncoder().encode(text);
    if (bytes.byteLength <= limit) return text;
    if (onOverflow === "throw") throw new GatewayResponseTooLargeError(limit);
    return new TextDecoder("utf-8").decode(bytes.subarray(0, limit));
  }
  if (limit === 0 && onOverflow === "truncate") {
    await res.body.cancel().catch(() => undefined);
    return "";
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > limit) {
        if (onOverflow === "throw") {
          await reader.cancel().catch(() => undefined);
          throw new GatewayResponseTooLargeError(limit);
        }
        const remaining = limit - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
      if (onOverflow === "truncate" && total >= limit) {
        await reader.cancel().catch(() => undefined);
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder("utf-8").decode(concatUint8Arrays(chunks, total));
}

function throwOrFallback(err: unknown, fallbackErrorMessage?: string): never {
  if (err instanceof Error || !fallbackErrorMessage) throw err;
  throw new Error(fallbackErrorMessage);
}

async function waitForRetry(ms: number, signal?: AbortSignal, delay?: (ms: number) => Promise<void>): Promise<void> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (delay) void delay(ms).then(resolve, reject);
      else timer = setTimeout(resolve, ms);
    });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export function withProviderZdr(body: Record<string, unknown>): Record<string, unknown> {
  const existingProvider = isFields(body.provider) ? body.provider : {};
  return { ...body, provider: { ...existingProvider, zdr: true } };
}

function normalizeGatewayJsonBody(rawBody: string): string {
  const parsed: unknown = JSON.parse(rawBody);
  if (!isFields(parsed)) throw new SyntaxError("Gateway request body must be a JSON object");
  return JSON.stringify(withProviderZdr(parsed));
}

export async function postGatewayJson(prepared: PreparedGatewayRequest, options: GatewayJsonPostOptions): Promise<unknown> {
  const { url, redirect } = prepared;
  const { config } = options;
  const fetchFn = options.fetchImpl ?? fetch;
  const body = normalizeGatewayJsonBody(options.body);

  const maxErrorBytes = options.maxErrorBytes ?? GATEWAY_MAX_ERROR_BYTES;
  const maxJsonBytes = options.maxJsonBytes ?? GATEWAY_MAX_JSON_BYTES;

  let lastError: unknown;
  let retryReservedUsd = 0;
  const meterDispatchedFailure = (err: unknown, dispatched: boolean): void => {
    if (!dispatched || err instanceof GatewayRedirectError) return;
    if (err && typeof err === "object" && "status" in err && typeof err.status === "number") return;
    const fallbackUsd = config.gatewayRetryReserveUsd;
    if (fallbackUsd !== undefined && Number.isFinite(fallbackUsd) && fallbackUsd > 0) config.attemptCostsUsd?.push(fallbackUsd);
  };
  for (let attempt = 0; attempt < GATEWAY_MAX_ATTEMPTS; attempt++) {
    config.signal?.throwIfAborted();
    retryReservedUsd = 0;
    if (attempt > 0 && config.pageBudget && config.gatewayRetryReserveUsd !== undefined) {
      const meteredUsd = (config.attemptCostsUsd ?? []).reduce((sum, cost) => sum + cost, 0);
      if (config.pageBudget.canAfford && !config.pageBudget.canAfford(config.gatewayRetryReserveUsd + meteredUsd)) {
        throw new Error("page budget exhausted");
      }
      if (!config.pageBudget.reserve(config.gatewayRetryReserveUsd)) throw new Error("page budget exhausted");
      retryReservedUsd = config.gatewayRetryReserveUsd;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), options.timeoutMs);
    let dispatched = false;
    try {
      if (config.redirectFence?.failed) throw new GatewayRedirectError();
      dispatched = true;
      const res = await fetchFn(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${options.apiKey}`, "Content-Type": "application/json" },
        body,
        signal: requestSignal(controller.signal, config.signal),
        ...(redirect ? { redirect } : {}),
      });

      if (rejectGatewayRedirect(res)) throw new GatewayRedirectError();
      if (!res.ok) {
        throw options.createHttpError(res, await readBoundedBody(res, maxErrorBytes, "truncate"));
      }

      return JSON.parse(await readBoundedBody(res, maxJsonBytes, "throw"));
    } catch (err) {
      rethrowGatewayRedirect(err, config.redirectFence);
      meterDispatchedFailure(err, dispatched);
      if (config.signal?.aborted || !isTransientGatewayError(err)) {
        throwOrFallback(err, options.fallbackErrorMessage);
      }
      lastError = err;
      const waitMs = options.retryDelayMs(attempt, err);
      if (waitMs === null) {
        throwOrFallback(err, options.fallbackErrorMessage);
      }
      if (attempt + 1 < GATEWAY_MAX_ATTEMPTS && waitMs > 0) await waitForRetry(waitMs, config.signal, options.delayFn);
    } finally {
      clearTimeout(timer);
      if (retryReservedUsd > 0) {
        config.pageBudget?.settle(retryReservedUsd, 0);
        retryReservedUsd = 0;
      }
    }
  }
  throwOrFallback(lastError, options.fallbackErrorMessage);
}

export const DEFAULT_CHAT_URL = "https://openrouter.ai/api/v1/chat/completions";

export interface ExtractorConfig extends GatewayAuthConfig {
  apiKey: string;
  fetchImpl?: typeof fetch;
  pricing?: Readonly<Record<string, ModelPrice>>;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  totalBudgetMs?: number;
  delayFn?: (ms: number) => Promise<void>;
  nowFn?: () => number;
  modelParams?: Readonly<Record<string, Record<string, unknown>>>;
}
