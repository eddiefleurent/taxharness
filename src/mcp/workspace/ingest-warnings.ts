import { basename } from "node:path";
import type { EngineWarningCode } from "../../tax/core/engine-warning.js";
import { isRecord } from "../../workspace/fs-safe.js";
import type { IngestWarningEntry, WorkspaceSidecar } from "../../workspace/sidecar-store.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import { EXTRACTION_REVIEW_CODE, isWarningReviewed, withPendingExtractionReviews } from "../core/review-queue.js";
import { createDiagnosticSanitizer } from "../core/sanitize.js";
import { loadWorkspaceState, type WorkspaceLoadedState } from "./binding.js";
import type { WorkspaceEvaluation } from "./eval.js";
import {
  appendSidecarEntries,
  branchExtractionReviews,
  branchSidecarEntries,
  isExtractionReviewEntry,
  stripReviewedWarning,
} from "./extraction-review.js";
import { loadEffectiveWorkspaceInput } from "./sidecar.js";

const NAMES_PER_SANITIZER = 64;
const INGEST_WARNING_CODE = "INGEST_WARNING" satisfies EngineWarningCode;

function redactFileNames(names: readonly string[]): (message: string) => string {
  const all = [...new Set(names.flatMap((name) => [name, basename(name)]))].sort((a, b) => b.length - a.length);
  const sanitizers: ((message: string) => string)[] = [];
  for (let start = 0; start < all.length; start += NAMES_PER_SANITIZER) {
    sanitizers.push(createDiagnosticSanitizer(all.slice(start, start + NAMES_PER_SANITIZER)));
  }
  return (message) => sanitizers.reduce((text, sanitize) => sanitize(text), message);
}

export function withIngestWarnings(
  current: WorkspaceSidecar,
  warnings: readonly { filename: string; fileIndex?: number; code?: string; message: string }[],
  fileNames: readonly string[],
  revision?: number,
): WorkspaceSidecar {
  if (warnings.length === 0) return current;
  const redact = redactFileNames([...fileNames, ...warnings.map((w) => w.filename)]);
  const entries: IngestWarningEntry[] = warnings.map((w) => ({
    ...(w.fileIndex !== undefined ? { fileIndex: w.fileIndex } : {}),
    ...(w.code ? { code: w.code.slice(0, 120) } : {}),
    message: redact(w.message).slice(0, 2000),
    ...(revision !== undefined ? { revision } : {}),
  }));
  return appendSidecarEntries(current, entries);
}

export function stripReviewedIngestWarning(input: Record<string, unknown>): Record<string, unknown> {
  return stripReviewedWarning(input, INGEST_WARNING_CODE);
}

function branchIngestWarnings(sidecar: WorkspaceSidecar | null | undefined, loaded: WorkspaceLoadedState): IngestWarningEntry[] {
  return branchSidecarEntries(sidecar, loaded).filter((entry) => !isExtractionReviewEntry(entry));
}

function activeIngestWarnings(
  sidecar: WorkspaceSidecar | null | undefined,
  loaded: WorkspaceLoadedState,
  input: Record<string, unknown>,
): IngestWarningEntry[] {
  return isWarningReviewed(input, INGEST_WARNING_CODE) ? [] : branchIngestWarnings(sidecar, loaded);
}

function collectConfirmableWarningCodes(
  input: Record<string, unknown>,
  ingestWarnings: readonly IngestWarningEntry[] | undefined,
  blockingReasons: readonly { code: string; confirmable?: boolean }[],
  warnings: readonly { code: string; confirmable?: boolean }[],
): string[] {
  const codes = [...blockingReasons, ...warnings].filter(({ confirmable }) => confirmable).map(({ code }) => code);
  if (ingestWarnings && ingestWarnings.length > 0) codes.push(INGEST_WARNING_CODE);
  return [...new Set(codes)].filter((code) => !isWarningReviewed(input, code)).sort();
}

export function sidecarStatusFields(
  sidecar: WorkspaceSidecar | null | undefined,
  loaded: WorkspaceLoadedState,
  input: Record<string, unknown>,
  report: WorkspaceEvaluation["report"],
  sidecarWarning?: string,
) {
  const effective = sidecar === undefined ? loadEffectiveWorkspaceInput(loaded) : null;
  const reviewSource = sidecar === undefined ? (effective?.sidecar ?? null) : sidecar;
  if (reviewSource === null) {
    const message = sidecarWarning ?? effective?.sidecarWarning ?? "Invalid workspace sidecar.";
    const blockingReasons = [...report.blockingReasons, { code: "SIDECAR_CORRUPT", message, confirmable: false }];
    const confirmableWarnings = collectConfirmableWarningCodes(input, undefined, blockingReasons, report.warnings);
    return {
      ...report,
      filingReadiness: "draft" as const,
      blockingReasons,
      ...(confirmableWarnings.length > 0 ? { confirmableWarnings } : {}),
    };
  }
  const ingestWarnings = activeIngestWarnings(reviewSource, loaded, input);
  const reviews = isWarningReviewed(input, EXTRACTION_REVIEW_CODE) ? [] : branchExtractionReviews(reviewSource, loaded);
  const merged = withPendingExtractionReviews(report, reviews);
  const confirmableWarnings = collectConfirmableWarningCodes(input, ingestWarnings, merged.blockingReasons, merged.warnings);
  return {
    ...(ingestWarnings.length > 0 ? { ingestWarnings } : {}),
    ...merged,
    ...(confirmableWarnings.length > 0 ? { confirmableWarnings } : {}),
  };
}

export function activeConfirmableWarnings(
  sidecar: WorkspaceSidecar | null | undefined,
  loaded: WorkspaceLoadedState,
  input: Record<string, unknown>,
  report: WorkspaceEvaluation["report"],
): string[] {
  return sidecarStatusFields(sidecar, loaded, input, report).confirmableWarnings ?? [];
}

export function appendIngestWarningsToGaps(result: McpToolCallResult, workspace: unknown, root: string): McpToolCallResult {
  if (result.isError || !isRecord(result.structuredContent)) return result;
  const loaded = loadWorkspaceState(workspace, root);
  if (!loaded.ok) return result;
  const effective = loadEffectiveWorkspaceInput(loaded.loaded);
  if (!effective.sidecar) return toolResult({ error: effective.sidecarWarning ?? "Invalid workspace sidecar." }, true);
  const [first, ...rest] = branchIngestWarnings(effective.sidecar, loaded.loaded);
  if (!first) return result;
  const { message } = first;
  const relatedMessages = rest.map((w) => w.message).slice(0, 25);
  const payload = result.structuredContent;
  if (isWarningReviewed(effective.input, INGEST_WARNING_CODE)) {
    const existing = Array.isArray(payload.confirmedWarnings) ? payload.confirmedWarnings : [];
    return toolResult({ ...payload, confirmedWarnings: [...existing, { code: INGEST_WARNING_CODE, message, confirmable: true }] });
  }
  const existingQueue = Array.isArray(payload.reviewQueue) ? payload.reviewQueue : [];
  const item = {
    category: "notice",
    code: INGEST_WARNING_CODE,
    message,
    confirmable: true,
    ...(relatedMessages.length > 0 ? { relatedMessages } : {}),
  };
  return toolResult({ ...payload, reviewQueue: [...existingQueue, item] });
}
