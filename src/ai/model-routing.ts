export const DEFAULT_NATIVE_EXTRACTOR_A_MODEL = "anthropic/claude-haiku-5.5";
export const DEFAULT_NATIVE_EXTRACTOR_B_MODEL = "openai/gpt-6.1-terra";
export const DEFAULT_NATIVE_ESCALATION_MODEL = "anthropic/claude-sonnet-5.5";
export const DEFAULT_NATIVE_TRIAGE_MODEL = "liquid/d1.3-ultra";

export const DEFAULT_NATIVE_PDF_MODELS = {
  extractorA: DEFAULT_NATIVE_EXTRACTOR_A_MODEL,
  extractorB: DEFAULT_NATIVE_EXTRACTOR_B_MODEL,
  escalation: DEFAULT_NATIVE_ESCALATION_MODEL,
  triage: DEFAULT_NATIVE_TRIAGE_MODEL,
} as const;

export interface NativeModelEnv {
  TAXHARNESS_EXTRACTOR_A_MODEL?: string;
  TAXHARNESS_EXTRACTOR_B_MODEL?: string;
  TAXHARNESS_ESCALATION_MODEL?: string;
  TAXHARNESS_TRIAGE_MODEL?: string;
}

export type NativePdfModels = { extractorA: string; extractorB: string; escalation: string; triage: string };

const OPENROUTER_MODEL_SLUG = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9._:-]{0,127}$/i;
const MAX_TRANSIENT_RETRIES = 3;
const DEFAULT_TRANSIENT_RETRY_BASE_MS = 350;
const MAX_TRANSIENT_RETRY_DELAY_MS = 5_000;

export function isValidOpenRouterModelSlug(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 192 && OPENROUTER_MODEL_SLUG.test(trimmed);
}

export class InvalidOpenRouterModelError extends Error {}

export function resolveOpenRouterModel(override: string | undefined, fallback: string): string {
  const trimmed = override?.trim();
  if (!trimmed) return fallback;
  if (!isValidOpenRouterModelSlug(trimmed)) throw new InvalidOpenRouterModelError("Invalid OpenRouter model ID");
  return trimmed;
}

export function resolveNativePdfModels(env: NativeModelEnv = typeof process === "undefined" ? {} : process.env): NativePdfModels {
  return {
    extractorA: resolveOpenRouterModel(env.TAXHARNESS_EXTRACTOR_A_MODEL, DEFAULT_NATIVE_EXTRACTOR_A_MODEL),
    extractorB: resolveOpenRouterModel(env.TAXHARNESS_EXTRACTOR_B_MODEL, DEFAULT_NATIVE_EXTRACTOR_B_MODEL),
    escalation: resolveOpenRouterModel(env.TAXHARNESS_ESCALATION_MODEL, DEFAULT_NATIVE_ESCALATION_MODEL),
    triage: resolveOpenRouterModel(env.TAXHARNESS_TRIAGE_MODEL, DEFAULT_NATIVE_TRIAGE_MODEL),
  };
}

export function resolveTransientRetryDelayMs(attempt: number, maxRetries?: number, baseDelayMs?: number): number | null {
  if (maxRetries === undefined || !Number.isFinite(maxRetries) || maxRetries <= 0) return null;
  const limit = Math.min(MAX_TRANSIENT_RETRIES, Math.trunc(maxRetries));
  if (attempt < 0 || attempt >= limit) return null;
  const base =
    baseDelayMs !== undefined && Number.isFinite(baseDelayMs) && baseDelayMs >= 0 ? baseDelayMs : DEFAULT_TRANSIENT_RETRY_BASE_MS;
  return Math.min(MAX_TRANSIENT_RETRY_DELAY_MS, Math.round(base * 2 ** attempt));
}
