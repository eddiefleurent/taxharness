import type { z } from "zod";
import type { FilingProgress } from "../pipeline/filing-progress.js";
import type { IngestPipelineResult, PageAuditRecord } from "../pipeline/types.js";
import { parseReturnJson, ReturnJsonError } from "../security/json-guard.js";
import type { TaxReturnInputDraft } from "../tax/core/schemas.js";
import type { Answers, Inventory, PriorYearReturnSummary } from "../tax/index.js";
import type { ArchivedFiledReturn } from "./filed-archive-schema.js";
import { type PersistedImportSources, sanitizeImportSources } from "./import-sources.js";
import type { ReturnOptions } from "./return-options.js";
import type { PriorYearsByDigest } from "./return-snapshot-schemas.js";
import {
  MAX_SNAPSHOT_BYTES,
  OPTIONS_MISMATCH_MESSAGE,
  SNAPSHOT_FORMAT,
  SNAPSHOT_LEGACY_VERSION,
  SNAPSHOT_VERSION,
  SnapshotEnvelopeSchema,
  type SnapshotIngestWarning,
  type SnapshotPriorHints,
  type SnapshotSubmittedProvenanceEntry,
  SnapshotV1BodySchema,
  SnapshotV2BodySchema,
} from "./return-snapshot-schemas.js";

export { MAX_SNAPSHOT_BYTES, SNAPSHOT_FORMAT, SNAPSHOT_LEGACY_VERSION, SNAPSHOT_VERSION };

type SnapshotImportWarnings = IngestPipelineResult["importWarnings"];

interface ReturnSnapshotInput {
  options: ReturnOptions;
  taxInput: TaxReturnInputDraft;
  confirmations: Record<string, string>;
  importWarnings: SnapshotImportWarnings;
  deferredCategories?: string[];
  checkedTransferLines?: string[];
  expectedIncomeTypes?: string[];
  filingProgress?: FilingProgress;
  inventory?: Inventory;
  answers?: Answers;
  importSources?: PersistedImportSources;
  audit?: readonly PageAuditRecord[];
  prior?: SnapshotPriorHints;
  priorSummary?: PriorYearReturnSummary;
  ingestWarnings?: readonly SnapshotIngestWarning[];
  priorYearsByDigest?: PriorYearsByDigest;
  submittedPathDigests?: string[];
  submittedProvenance?: readonly SnapshotSubmittedProvenanceEntry[];
  expected?: string[];
  filedArchives?: readonly ArchivedFiledReturn[];
  archivedFiledReturns?: readonly ArchivedFiledReturn[];
  archivedReturns?: readonly ArchivedFiledReturn[];
  filedReturns?: readonly ArchivedFiledReturn[];
  archives?: readonly ArchivedFiledReturn[];
}

export interface ReturnSnapshot {
  savedAt: string;
  options: ReturnOptions;
  taxInput: TaxReturnInputDraft;
  confirmations: Record<string, string>;
  importWarnings: SnapshotImportWarnings;
  deferredCategories: string[];
  checkedTransferLines: string[];
  expectedIncomeTypes: string[];
  filingProgress: FilingProgress;
  inventory: Inventory;
  answers: Answers;
  importSources?: PersistedImportSources;
  audit?: readonly PageAuditRecord[];
  prior?: SnapshotPriorHints;
  priorSummary?: PriorYearReturnSummary;
  ingestWarnings?: readonly SnapshotIngestWarning[];
  priorYearsByDigest?: PriorYearsByDigest;
  submittedPathDigests?: string[];
  submittedProvenance?: SnapshotSubmittedProvenanceEntry[];
  expected?: string[];
  filedArchives?: readonly ArchivedFiledReturn[];
  archivedFiledReturns?: readonly ArchivedFiledReturn[];
  archivedReturns?: readonly ArchivedFiledReturn[];
  filedReturns?: readonly ArchivedFiledReturn[];
  archives?: readonly ArchivedFiledReturn[];
}

export type SnapshotResult<T> = { ok: true; value: T } | { ok: false; error: string };

const MAX_CANONICAL_DEPTH = 64;

export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > MAX_CANONICAL_DEPTH) throw new Error("Return snapshot is too deeply nested.");
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item === undefined ? null : item, depth + 1)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item, depth + 1)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error("Browser SHA-256 verification is unavailable in this context.");
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function snapshotError(error: z.ZodError, fallback = "Invalid return snapshot."): string {
  if (error.issues.some((issue) => issue.code === "unrecognized_keys")) return "Invalid return snapshot. Unrecognized key.";
  if (error.issues.some((issue) => issue.message === OPTIONS_MISMATCH_MESSAGE)) return OPTIONS_MISMATCH_MESSAGE;
  return fallback;
}

function validateV1Body(raw: unknown): SnapshotResult<Omit<ReturnSnapshot, "savedAt">> {
  const parsed = SnapshotV1BodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: snapshotError(parsed.error) };
  return {
    ok: true,
    value: {
      options: parsed.data.options,
      taxInput: parsed.data.taxInput,
      confirmations: parsed.data.confirmations,
      importWarnings: parsed.data.importWarnings,
      deferredCategories: [],
      checkedTransferLines: [],
      expectedIncomeTypes: [],
      filingProgress: {},
      inventory: [],
      answers: {},
    },
  };
}

function validateV2Body(raw: unknown): SnapshotResult<Omit<ReturnSnapshot, "savedAt">> {
  const parsed = SnapshotV2BodySchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: snapshotError(parsed.error) };
  const sanitizedSources = sanitizeImportSources(parsed.data.importSources);
  return {
    ok: true,
    value: {
      options: parsed.data.options,
      taxInput: parsed.data.taxInput,
      confirmations: parsed.data.confirmations,
      importWarnings: parsed.data.importWarnings,
      deferredCategories: parsed.data.deferredCategories,
      checkedTransferLines: parsed.data.checkedTransferLines,
      expectedIncomeTypes: parsed.data.expectedIncomeTypes,
      filingProgress: parsed.data.filingProgress,
      inventory: parsed.data.inventory,
      answers: parsed.data.answers,
      ...(sanitizedSources ? { importSources: sanitizedSources } : {}),
      ...(parsed.data.audit && parsed.data.audit.length > 0 ? { audit: parsed.data.audit } : {}),
      ...(parsed.data.prior !== undefined ? { prior: parsed.data.prior } : {}),
      ...(parsed.data.priorSummary !== undefined ? { priorSummary: parsed.data.priorSummary } : {}),
      ...(parsed.data.ingestWarnings !== undefined ? { ingestWarnings: parsed.data.ingestWarnings } : {}),
      ...(parsed.data.priorYearsByDigest !== undefined ? { priorYearsByDigest: parsed.data.priorYearsByDigest } : {}),
      ...(parsed.data.submittedPathDigests !== undefined ? { submittedPathDigests: parsed.data.submittedPathDigests } : {}),
      ...(parsed.data.submittedProvenance !== undefined ? { submittedProvenance: parsed.data.submittedProvenance } : {}),
      ...(parsed.data.expected !== undefined ? { expected: parsed.data.expected } : {}),
      ...(parsed.data.filedArchives !== undefined ? { filedArchives: parsed.data.filedArchives } : {}),
      ...(parsed.data.archivedFiledReturns !== undefined ? { archivedFiledReturns: parsed.data.archivedFiledReturns } : {}),
      ...(parsed.data.archivedReturns !== undefined ? { archivedReturns: parsed.data.archivedReturns } : {}),
      ...(parsed.data.filedReturns !== undefined ? { filedReturns: parsed.data.filedReturns } : {}),
      ...(parsed.data.archives !== undefined ? { archives: parsed.data.archives } : {}),
    },
  };
}

export async function serializeSnapshot(snapshot: ReturnSnapshotInput, now: Date = new Date()): Promise<SnapshotResult<string>> {
  const sanitizedSources = sanitizeImportSources(snapshot.importSources);
  const body = {
    options: snapshot.options,
    taxInput: snapshot.taxInput,
    confirmations: snapshot.confirmations,
    importWarnings: snapshot.importWarnings,
    deferredCategories: snapshot.deferredCategories ?? [],
    checkedTransferLines: snapshot.checkedTransferLines ?? [],
    expectedIncomeTypes: snapshot.expectedIncomeTypes ?? [],
    filingProgress: snapshot.filingProgress ?? {},
    inventory: snapshot.inventory ?? [],
    answers: snapshot.answers ?? {},
    ...(sanitizedSources ? { importSources: sanitizedSources } : {}),
    ...(snapshot.audit && snapshot.audit.length > 0 ? { audit: snapshot.audit } : {}),
    ...(snapshot.prior !== undefined ? { prior: snapshot.prior } : {}),
    ...(snapshot.priorSummary !== undefined ? { priorSummary: snapshot.priorSummary } : {}),
    ...(snapshot.ingestWarnings !== undefined
      ? {
          ingestWarnings: snapshot.ingestWarnings.map(({ fileIndex, code, message }) => ({
            ...(fileIndex !== undefined ? { fileIndex } : {}),
            ...(code !== undefined ? { code } : {}),
            message,
          })),
        }
      : {}),
    ...(snapshot.priorYearsByDigest !== undefined ? { priorYearsByDigest: snapshot.priorYearsByDigest } : {}),
    ...(snapshot.submittedPathDigests !== undefined ? { submittedPathDigests: snapshot.submittedPathDigests } : {}),
    ...(snapshot.submittedProvenance !== undefined ? { submittedProvenance: snapshot.submittedProvenance } : {}),
    ...(snapshot.expected !== undefined ? { expected: snapshot.expected } : {}),
    ...(snapshot.filedArchives !== undefined ? { filedArchives: snapshot.filedArchives } : {}),
    ...(snapshot.archivedFiledReturns !== undefined ? { archivedFiledReturns: snapshot.archivedFiledReturns } : {}),
    ...(snapshot.archivedReturns !== undefined ? { archivedReturns: snapshot.archivedReturns } : {}),
    ...(snapshot.filedReturns !== undefined ? { filedReturns: snapshot.filedReturns } : {}),
    ...(snapshot.archives !== undefined ? { archives: snapshot.archives } : {}),
  };
  const plain: unknown = structuredClone(body);
  const checked = validateV2Body(plain);
  if (!checked.ok) return checked;
  let checksum: string;
  try {
    checksum = `sha256:${await sha256Hex(canonicalJson(plain))}`;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not sign return snapshot." };
  }
  const envelope = { format: SNAPSHOT_FORMAT, version: SNAPSHOT_VERSION, savedAt: now.toISOString(), checksum, body: plain };
  return { ok: true, value: `${JSON.stringify(envelope, null, 2)}\n` };
}

export async function parseSnapshot(text: string): Promise<SnapshotResult<ReturnSnapshot>> {
  let raw: unknown;
  try {
    raw = parseReturnJson(text);
  } catch (error) {
    return { ok: false, error: error instanceof ReturnJsonError ? error.message : "Invalid return snapshot." };
  }
  const envelope = SnapshotEnvelopeSchema.safeParse(raw);
  if (!envelope.success) {
    return { ok: false, error: snapshotError(envelope.error, "Not a TaxHarness return snapshot.") };
  }
  let checksum: string;
  try {
    checksum = `sha256:${await sha256Hex(canonicalJson(envelope.data.body))}`;
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Could not verify return snapshot checksum." };
  }
  if (checksum !== envelope.data.checksum) {
    return { ok: false, error: "Return snapshot checksum does not match. The file was modified or corrupted." };
  }
  const body = envelope.data.version === SNAPSHOT_LEGACY_VERSION ? validateV1Body(envelope.data.body) : validateV2Body(envelope.data.body);
  if (!body.ok) return body;
  return { ok: true, value: { savedAt: envelope.data.savedAt, ...body.value } };
}

export function snapshotFilename(options: ReturnOptions, now: Date = new Date()): string {
  return `taxharness-${options.taxYear}-${now.toISOString().slice(0, 10)}.taxharness.json`;
}
