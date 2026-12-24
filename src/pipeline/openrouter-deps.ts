import type { DecisionsClientConfig, ExtractorConfig } from "../ai/index.js";
import { resolveNativePdfModels } from "../ai/index.js";
import type { IngestLimits } from "../security/index.js";
import type { FilingStatus, StateCode } from "../tax/core/schemas.js";
import { LOCAL_INGEST_CONCURRENCY, resolveIngestConcurrency } from "./concurrency.js";
import type { IngestPipelineDeps } from "./types.js";

interface OpenRouterDepsEnv {
  OPENROUTER_API_KEY?: string;
  TAXHARNESS_INGEST_CONCURRENCY?: string;
  TAXHARNESS_TRIAGE_MODEL?: string;
  TAXHARNESS_EXTRACTOR_A_MODEL?: string;
  TAXHARNESS_EXTRACTOR_B_MODEL?: string;
  TAXHARNESS_ESCALATION_MODEL?: string;
}

export interface OpenRouterAiTransport {
  fetchImpl?: typeof fetch;
  delayFn?: (ms: number) => Promise<void>;
}

interface OpenRouterDepsOptions {
  filingStatus: FilingStatus;
  state: StateCode;
  primaryNames?: string[];
  spouseNames?: string[];
  defaultConcurrency?: number;
  signal?: AbortSignal;
}

function buildOpenRouterAiClientConfigs(
  env: OpenRouterDepsEnv,
  models: ReturnType<typeof resolveNativePdfModels>,
  transport: OpenRouterAiTransport = {},
  signal?: AbortSignal,
): { decisionsConfig: DecisionsClientConfig; extractorConfig: ExtractorConfig } {
  const shared = {
    apiKey: env.OPENROUTER_API_KEY ?? "",
    ...(transport.fetchImpl ? { fetchImpl: transport.fetchImpl } : {}),
    ...(transport.delayFn ? { delayFn: transport.delayFn } : {}),
    ...(signal ? { signal } : {}),
  };
  const decisionsConfig = { ...shared, triageModel: models.triage };
  const extractorConfig = { ...shared, maxRetries: 2, retryDelayMs: 350 };
  return { decisionsConfig, extractorConfig };
}

function ownerHintsFor(options: Pick<OpenRouterDepsOptions, "primaryNames" | "spouseNames">): Pick<IngestPipelineDeps, "ownerHints"> {
  const primaryNames = options.primaryNames ?? [];
  const spouseNames = options.spouseNames ?? [];
  return primaryNames.length || spouseNames.length ? { ownerHints: { primaryNames, spouseNames } } : {};
}

export function buildOpenRouterIngestDeps(
  env: OpenRouterDepsEnv,
  options: OpenRouterDepsOptions,
  transport: OpenRouterAiTransport = {},
  renderPageImage?: IngestPipelineDeps["renderPageImage"],
  limits?: IngestLimits,
): IngestPipelineDeps {
  const nativePdfModels = resolveNativePdfModels(env);
  return {
    ...buildOpenRouterAiClientConfigs(env, nativePdfModels, transport, options.signal),
    concurrency: resolveIngestConcurrency(env.TAXHARNESS_INGEST_CONCURRENCY, options.defaultConcurrency ?? LOCAL_INGEST_CONCURRENCY),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(renderPageImage ? { renderPageImage } : {}),
    ...(limits?.maxPages !== undefined ? { maxPages: limits.maxPages } : {}),
    ...(limits?.maxStructuredRows !== undefined ? { maxStructuredRows: limits.maxStructuredRows } : {}),
    ...(limits?.maxUnpackedZipFiles !== undefined ? { maxUnpackedZipFiles: limits.maxUnpackedZipFiles } : {}),
    ...(limits?.maxUnpackedZipBytes !== undefined ? { maxUnpackedZipBytes: limits.maxUnpackedZipBytes } : {}),
    nativePdfModels,
    filingStatus: options.filingStatus,
    state: options.state,
    ...ownerHintsFor(options),
  };
}
