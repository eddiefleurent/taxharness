import { createHash, randomUUID } from "node:crypto";
import { WorkspaceBusyError } from "../../workspace/lock.js";
import { defaultWorkspaceRoot } from "../../workspace/store.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { parseOwnerNames } from "../ingest/metadata.js";
import { control, EXPECTED_REVISION_WORKSPACE_REQUIRED, ID, WORKSPACE_DRAFT_CONFLICT } from "./batch-schema.js";
import {
  deleteBatchFile,
  ensureStagedBatchesDir,
  existingStagedBatchesDir,
  FINALIZING_LEASE_MS,
  isFinalizingActive,
  MAX_ACTIVE_BATCHES,
  type PersistedBatch,
  purgeExpiredBatches,
  readBatch,
  sanitizeBatchStoreError,
  sweepExpiredBatchesLocked,
  trySweepExpiredBatches,
  withBatchLock,
  withBatchLockAsync,
  withStagedBatchesDirLock,
  writeBatchAtomic,
} from "./batch-store.js";
import { dispatchLocalSubmitExtraction } from "./extraction.js";
import { unknownDocumentKeysError } from "./pages.js";
import { ALL_ARRAY_KEYS, isRecord } from "./records.js";

const MAX_STEP = 12_000;
const MAX_BATCH = 2_000_000;
const PAGE_SLICE = 8000;
const RESPONSE_BUDGET = 11_000;
const MULTIPART_KEYS = new Set([
  "documentId",
  "pageNumber",
  "fragmentIndex",
  "complete",
  "formType",
  "taxYear",
  "pageKind",
  "legibility",
  "uncertainFields",
  ...ALL_ARRAY_KEYS,
]);
const TTL = 30 * 60 * 1000;

interface StagedSubmitOptions {
  root?: string;
  now?: () => number;
}

function result(value: Record<string, unknown>, isError = false): McpToolCallResult {
  return { content: [{ type: "text", text: JSON.stringify(value) }], ...(isError ? { isError: true } : { structuredContent: value }) };
}

function loadActiveBatch(dir: string, token: string, nowMs: number): PersistedBatch | null {
  const batch = readBatch(dir, token);
  if (!batch) return null;
  if (batch.expiresAt <= nowMs && !isFinalizingActive(batch, nowMs)) {
    deleteBatchFile(dir, token);
    return null;
  }
  return batch;
}

const FINALIZING_IN_PROGRESS_ERROR = "Batch finalization is already in progress; retry shortly.";

function mergeBatchDocuments(batch: PersistedBatch): Record<string, unknown>[] {
  return Object.entries(batch.pages)
    .map(([pageKey, page]) => [Number(pageKey), page] as const)
    .sort(([a], [b]) => a - b)
    .map(([, page]) => {
      const merged: Record<string, unknown> = Object.create(null);
      for (const fragment of page.fragments) {
        for (const [key, value] of Object.entries(fragment)) {
          const prior = merged[key];
          merged[key] = Array.isArray(prior) && Array.isArray(value) ? [...prior, ...value] : value;
        }
      }
      return merged;
    });
}

function boundedFailurePayload(failure: Record<string, unknown>): Record<string, unknown> {
  const base: Record<string, unknown> = {
    error: typeof failure.error === "string" ? failure.error : "Batch rejected.",
    ...(typeof failure.pageNumber === "number" ? { pageNumber: failure.pageNumber } : {}),
    ...(typeof failure.revision === "number" ? { revision: failure.revision } : {}),
    ...(typeof failure.conflict === "boolean" ? { conflict: failure.conflict } : {}),
    ...(typeof failure.busy === "boolean" ? { busy: failure.busy } : {}),
  };
  let issues = Array.isArray(failure.issues) ? failure.issues.slice(0, 10) : undefined;
  let needsReview = Array.isArray(failure.needs_review) ? failure.needs_review.slice(0, 10) : undefined;
  for (;;) {
    const candidate: Record<string, unknown> = {
      ...base,
      ...(issues && issues.length > 0 ? { issues } : {}),
      ...(needsReview && needsReview.length > 0 ? { needs_review: needsReview } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(candidate)) <= RESPONSE_BUDGET) return candidate;
    if (needsReview && needsReview.length > 0) needsReview = needsReview.slice(0, needsReview.length - 1);
    else if (issues && issues.length > 0) issues = issues.slice(0, issues.length - 1);
    else return base;
  }
}

export function createStagedSubmit(submitOptions: StagedSubmitOptions = {}) {
  const getRoot = () => submitOptions.root ?? defaultWorkspaceRoot();
  const getNow = () => (submitOptions.now ?? Date.now)();
  try {
    purgeExpiredBatches(getRoot(), getNow());
  } catch {
    undefined;
  }

  async function dispatch(raw: unknown, overrides: { includeInput?: boolean } = {}): Promise<McpToolCallResult> {
    const error = (message: string) => result({ error: message }, true);
    const encoded = JSON.stringify(raw);
    if (!encoded || Buffer.byteLength(encoded) > MAX_STEP) return error("Batch arguments exceed 12,000 bytes.");
    const parsed = control.safeParse(raw);
    if (!parsed.success) {
      const known = parsed.error.issues.find(
        (issue) => issue.message === WORKSPACE_DRAFT_CONFLICT || issue.message === EXPECTED_REVISION_WORKSPACE_REQUIRED,
      );
      return error(known ? known.message : "Invalid batch action or arguments.");
    }
    const action = parsed.data;
    const root = getRoot();
    const nowMs = getNow();
    try {
      if (action.action === "start") {
        const { action: _action, documentId, ...storedOptions } = action;
        const ownerNames = parseOwnerNames(storedOptions);
        if (!ownerNames.ok) return error(ownerNames.error);
        const options = overrides.includeInput !== undefined ? { ...storedOptions, includeInput: overrides.includeInput } : storedOptions;
        const pageCount = Number(ID.exec(documentId)?.[1]);
        if (pageCount > 200) return error("Invalid document page count.");
        const dir = ensureStagedBatchesDir(root);
        return withStagedBatchesDirLock(dir, () => {
          const activeCount = sweepExpiredBatchesLocked(dir, nowMs);
          if (activeCount >= MAX_ACTIVE_BATCHES) {
            return error("Too many active staged batches; discard or finalize an existing batch first.");
          }
          const token = randomUUID();
          const batch: PersistedBatch = {
            schemaVersion: 1,
            token,
            documentId,
            pageCount,
            options,
            pages: {},
            bytes: 0,
            acknowledgments: {},
            expiresAt: nowMs + TTL,
          };
          withBatchLock(dir, token, () => {
            writeBatchAtomic(dir, batch);
          });
          return result({ token, pageCount });
        });
      }
      const dir = existingStagedBatchesDir(root);
      if (dir === null) return error("Batch not found or expired.");
      if (action.action === "discard") {
        try {
          return withBatchLock(dir, action.token, () => {
            const state = loadActiveBatch(dir, action.token, nowMs);
            if (!state) return error("Batch not found or expired.");
            if (isFinalizingActive(state, nowMs)) return result({ error: FINALIZING_IN_PROGRESS_ERROR, busy: true }, true);
            deleteBatchFile(dir, action.token);
            return result({ discarded: true });
          });
        } finally {
          try {
            trySweepExpiredBatches(dir, nowMs);
          } catch {
            undefined;
          }
        }
      }
      if (action.action === "read") {
        return withBatchLock(dir, action.token, () => {
          const state = loadActiveBatch(dir, action.token, nowMs);
          if (!state) return error("Batch not found or expired.");
          if (state.output === undefined) return error("Finalize before reading the result.");
          const offset = action.offset ?? 0;
          if (offset >= state.output.length || /[\uDC00-\uDFFF]/.test(state.output.charAt(offset))) return error("Invalid result offset.");
          let width = PAGE_SLICE;
          for (;;) {
            let end = Math.min(state.output.length, offset + width);
            if (end < state.output.length && /[\uD800-\uDBFF]/.test(state.output.charAt(end - 1))) end--;
            const part = result({ offset, json: state.output.slice(offset, end), nextOffset: end < state.output.length ? end : null });
            if (Buffer.byteLength(JSON.stringify(part)) <= RESPONSE_BUDGET) return part;
            width = Math.floor(width / 2);
          }
        });
      }
      if (action.action === "append") {
        return withBatchLock(dir, action.token, () => {
          const state = loadActiveBatch(dir, action.token, nowMs);
          if (!state) return error("Batch not found or expired.");
          if (state.output !== undefined) return error("Batch already finalized.");
          if (isFinalizingActive(state, nowMs)) return result({ error: FINALIZING_IN_PROGRESS_ERROR, busy: true }, true);
          const requestHash = createHash("sha256").update(encoded).digest("hex");
          if (Object.hasOwn(state.acknowledgments, requestHash)) {
            const priorAck = state.acknowledgments[requestHash];
            if (priorAck) return result(priorAck);
          }
          const bytes = Buffer.byteLength(encoded);
          if (state.bytes + bytes > MAX_BATCH) return error("Batch exceeds its memory budget.");
          const seen = new Set<number>();
          for (const [docIndex, doc] of action.documents.entries()) {
            const { pageNumber, documentId, complete, fragmentIndex, ...content } = doc;
            const keyError = unknownDocumentKeysError({ ...content, pageNumber, documentId }, docIndex);
            if (keyError) return error(keyError);
            const pageKey = typeof pageNumber === "number" ? String(pageNumber) : "";
            const existingPage = Object.hasOwn(state.pages, pageKey) ? state.pages[pageKey] : undefined;
            if (
              documentId !== state.documentId ||
              "sourcePath" in doc ||
              typeof pageNumber !== "number" ||
              !Number.isSafeInteger(pageNumber) ||
              pageNumber < 1 ||
              pageNumber > state.pageCount ||
              seen.has(pageNumber) ||
              existingPage?.complete ||
              (complete !== undefined && typeof complete !== "boolean")
            )
              return error("Invalid batch page or duplicate completed page.");
            seen.add(pageNumber);
            const previous = existingPage?.fragments ?? [];
            if (
              (fragmentIndex === undefined ? 0 : fragmentIndex) !== previous.length ||
              (complete === false && fragmentIndex === undefined)
            )
              return error("Missing, repeated or out-of-order fragmentIndex. Resend the identical append to retry.");
            const hasRecord = "record" in doc;
            const hasRecords = "records" in doc;
            const hasFormType = "formType" in doc;
            const hasKind = "kind" in doc;
            const wrapper = hasRecord || hasRecords || hasKind;
            const arrays = ALL_ARRAY_KEYS.some((key) => Object.hasOwn(doc, key));
            if ((hasRecord && hasRecords) || (hasFormType && hasKind) || (wrapper && (arrays || "priorYearForm1040" in doc)))
              return error("Do not mix page record selector shapes.");
            if ((complete === false || previous.length > 0) && Object.keys(doc).some((key) => !MULTIPART_KEYS.has(key)))
              return error("Multipart pages require named record arrays and page metadata, not singleton or kind selectors.");
            if (
              (complete === false || previous.length > 0) &&
              [...ALL_ARRAY_KEYS, "uncertainFields"].some((key) => Object.hasOwn(doc, key) && !Array.isArray(doc[key]))
            )
              return error("Multipart record fields must be arrays.");
            if (previous.length >= 30) return error("Too many fragments for one page.");
            for (const fragment of previous) {
              if (
                Object.entries(doc).some(
                  ([key, value]) =>
                    key !== "complete" &&
                    key !== "fragmentIndex" &&
                    Object.hasOwn(fragment, key) &&
                    !(Array.isArray(value) && Array.isArray(fragment[key])) &&
                    JSON.stringify(value) !== JSON.stringify(fragment[key]),
                )
              )
                return error("Conflicting fields in page fragments.");
            }
          }
          for (const { complete, fragmentIndex: _fragmentIndex, ...doc } of action.documents) {
            const pageNumber = doc.pageNumber;
            if (typeof pageNumber !== "number") return error("Invalid batch page.");
            const pageKey = String(pageNumber);
            const fragments = (Object.hasOwn(state.pages, pageKey) ? state.pages[pageKey]?.fragments : undefined) ?? [];
            state.pages[pageKey] = { complete: complete !== false, fragments: [...fragments, doc] };
          }
          state.bytes += bytes;
          const allPages = Object.values(state.pages);
          const ack = { pagesReceived: allPages.length, pagesComplete: allPages.filter((page) => page.complete).length };
          state.acknowledgments[requestHash] = ack;
          state.expiresAt = nowMs + TTL;
          writeBatchAtomic(dir, state);
          return result(ack);
        });
      }
      return await withBatchLockAsync(dir, action.token, async () => {
        const state = loadActiveBatch(dir, action.token, nowMs);
        if (!state) return error("Batch not found or expired.");
        if (state.output !== undefined) return error("Batch already finalized.");
        if (isFinalizingActive(state, nowMs)) return result({ error: FINALIZING_IN_PROGRESS_ERROR, busy: true }, true);
        const expectedRevision = action.expectedRevision ?? state.options.expectedRevision;
        if (expectedRevision !== undefined && state.options.workspace === undefined) {
          return error(EXPECTED_REVISION_WORKSPACE_REQUIRED);
        }
        const pageValues = Object.values(state.pages);
        if (pageValues.length !== state.pageCount || pageValues.some((page) => !page.complete)) {
          return error("Incomplete PDF batch: append every original page and finish all fragments.");
        }
        const submitArgs: Record<string, unknown> = {
          ...state.options,
          ...(overrides.includeInput !== undefined ? { includeInput: overrides.includeInput } : {}),
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
          documents: mergeBatchDocuments(state),
        };
        const clearFinalizing = () => {
          delete state.finalizing;
          try {
            writeBatchAtomic(dir, state);
          } catch {
            void 0;
          }
        };
        state.finalizing = { id: randomUUID(), expiresAt: getNow() + FINALIZING_LEASE_MS };
        writeBatchAtomic(dir, state);
        let response: Awaited<ReturnType<typeof dispatchLocalSubmitExtraction>>;
        try {
          response = await dispatchLocalSubmitExtraction(submitArgs, {
            root,
            now: () => new Date(getNow()).toISOString(),
            maxResultBytes: 2 * MAX_BATCH,
            paginatedResult: true,
          });
        } catch (err) {
          clearFinalizing();
          throw err;
        }
        if (response.isError) {
          clearFinalizing();
          const content = response.content[0];
          if (content === undefined) return error("Batch rejected.");
          const failure: unknown = JSON.parse(content.text);
          if (!isRecord(failure)) return error("Batch rejected.");
          return result(boundedFailurePayload(failure), true);
        }
        const structured = response.structuredContent;
        if (structured === undefined) {
          clearFinalizing();
          return error("Extraction returned no structured content.");
        }
        const output = JSON.stringify(structured);
        if (Buffer.byteLength(output) > 2 * MAX_BATCH) {
          clearFinalizing();
          return error("Final result exceeds the bounded batch budget.");
        }
        const finishNowMs = getNow();
        delete state.finalizing;
        state.output = output;
        state.pages = {};
        state.acknowledgments = {};
        state.expiresAt = finishNowMs + TTL;
        writeBatchAtomic(dir, state);
        const { appliedCount, needs_review, warnings, workspace, revision } = structured;
        return result({
          appliedCount,
          reviewCount: Array.isArray(needs_review) ? needs_review.length : 0,
          warningCount: Array.isArray(warnings) ? warnings.length : 0,
          resultOffset: 0,
          ...(typeof workspace === "string" ? { workspace } : {}),
          ...(typeof revision === "number" ? { revision } : {}),
        });
      });
    } catch (err) {
      if (err instanceof WorkspaceBusyError) return result({ error: sanitizeBatchStoreError(err), busy: true }, true);
      return error(sanitizeBatchStoreError(err));
    }
  }
  return { dispatch };
}
