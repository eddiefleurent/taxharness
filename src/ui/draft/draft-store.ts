import { z } from "zod";
import { type FilingProgress, ProgressSchema } from "../../pipeline/filing-progress.js";
import type { IngestPipelineResult, PageAuditRecord, RecordSources } from "../../pipeline/types.js";
import {
  FilingStatusSchema,
  RoundingModeSchema,
  StateCodeSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  TaxYearSchema,
} from "../../tax/core/schemas.js";
import type { Answers, PriorYearReturnSummary } from "../../tax/index.js";
import { AnswersSchema, type Inventory, InventorySchema, PriorYearReturnSummarySchema } from "../../tax/index.js";
import { type PersistedImportSources, sanitizeImportSources } from "../../workspace/import-sources.js";
import type { ReturnOptions } from "../../workspace/return-options.js";
import {
  DEVICE_OWNER,
  DRAFT_KEY,
  DRAFT_SCHEMA_VERSION,
  type DraftEnvelope,
  type DraftStorage,
  defaultStorage,
  draftClearKeyForOwner,
  draftKeyForOwner,
  legacySessionStorage,
} from "./draft-keys.js";
import {
  clearDraft,
  type DraftCorruptReason,
  hasDraftEnvelope,
  parseDraftOwner,
  purgeLegacyDraft,
  readDraftEnvelopeState,
  removeDraftKey,
} from "./draft-resume.js";
import { LEGACY_V2_DRAFT_KEY, legacyV2ClearKeyForOwner, legacyV2DraftKeyForOwner } from "./draft-slot-keys.js";

export { clearDraft, type DraftStorage, hasDraftEnvelope };

const DraftOptionsSchema = z.object({
  taxYear: TaxYearSchema,
  filingStatus: FilingStatusSchema,
  state: StateCodeSchema,
  roundingMode: RoundingModeSchema,
  qualifyingSurvivingSpouse: z.boolean().optional(),
});

const DraftConfirmationsSchema = z.object({}).catchall(z.string());
const DraftStringListSchema = z.array(z.string()).optional();
const PdfSourceSchema = z.object({
  uploadIndex: z.number().int().min(0),
  physicalPage: z.number().int().min(1).optional(),
  format: z.enum(["csv", "spreadsheet", "txf", "ai-pdf"]).optional(),
});
const DraftImportWarningsSchema = z.array(
  z.object({ filename: z.string(), message: z.string(), sources: z.array(PdfSourceSchema).optional() }),
);
const RecordSourceMapSchema = z.record(z.string(), PdfSourceSchema);
const DraftRecordSourcesSchema = z.custom<RecordSources>(
  (value) =>
    z
      .object({
        w2s: RecordSourceMapSchema,
        form1099Ints: RecordSourceMapSchema,
        form1099Divs: RecordSourceMapSchema,
        capitalLots: RecordSourceMapSchema,
        form1099Rs: RecordSourceMapSchema.optional(),
        form1099Necs: RecordSourceMapSchema.optional(),
        form1099Miscs: RecordSourceMapSchema.optional(),
        form1099Gs: RecordSourceMapSchema.optional(),
        form1099Ks: RecordSourceMapSchema.optional(),
        formW2Gs: RecordSourceMapSchema.optional(),
        form1098Es: RecordSourceMapSchema.optional(),
        form1098s: RecordSourceMapSchema.optional(),
        form1095As: RecordSourceMapSchema.optional(),
        form1099SAs: RecordSourceMapSchema.optional(),
        ssa1099s: RecordSourceMapSchema.optional(),
      })
      .strict()
      .safeParse(value).success,
);

const DraftUnreadDocsSchema = z.record(z.string(), z.number().int().min(0));

const DraftImportSourcesSchema = z.object({ records: DraftRecordSourcesSchema.optional(), unreadDocs: DraftUnreadDocsSchema.optional() });

const DraftAuditItemSchema = z
  .object({
    filename: z.string(),
    pageIndex: z.number().int().min(0),
    triage: z.object({
      formType: z.string(),
      formTypeConfidence: z.number(),
      route: z.string(),
      model: z.string(),
      costUsd: z.number().nullable(),
    }),
    totalCostUsd: z.number(),
    skippedAsNoise: z.boolean(),
    modelUsed: z.string().nullable(),
    escalated: z.boolean(),
    recordsExtracted: z.number().int().min(0),
  })
  .passthrough();

const DraftAuditSchema = z.array(z.custom<PageAuditRecord>((value) => DraftAuditItemSchema.safeParse(value).success));

const DraftTaxInputSchema = z.custom<TaxReturnInputDraft>((value) => TaxReturnInputSchema.safeParse(value).success);

const DraftSummarySavedAtSchema = z.object({ savedAt: z.string().min(1) });

const RawDraftSchema = z.object({
  taxInput: z.union([z.null(), DraftTaxInputSchema]),
  options: DraftOptionsSchema,
  confirmations: z.unknown().optional(),
  importWarnings: z.unknown().optional(),
  summary: z.unknown().optional(),
  deferredCategories: z.unknown().optional(),
  checkedTransferLines: z.unknown().optional(),
  isSample: z.boolean().optional(),
  filingProgress: z.unknown().optional(),
  inventory: z.unknown().optional(),
  answers: z.unknown().optional(),
  expectedIncomeTypes: z.unknown().optional(),
  importSources: z.unknown().optional(),
  audit: z.unknown().optional(),
  priorSummary: z.unknown().optional(),
});

interface DraftSummary {
  savedAt: string;
  taxYear: number;
  w2Count: number;
  interestCount: number;
  dividendCount: number;
  lotCount: number;
}

export interface DraftReturn {
  taxInput: TaxReturnInputDraft | null;
  options: ReturnOptions;
  confirmations: Record<string, string>;
  importWarnings: IngestPipelineResult["importWarnings"];
  summary: DraftSummary;
  deferredCategories?: string[];
  checkedTransferLines?: string[];
  isSample?: boolean;
  filingProgress?: FilingProgress;
  inventory?: Inventory;
  answers?: Answers;
  expectedIncomeTypes?: string[];
  importSources?: PersistedImportSources;
  audit?: readonly PageAuditRecord[];
  priorSummary?: PriorYearReturnSummary;
}

interface DraftOwner {
  ownerId: string;
  isSample: boolean;
}

export interface LoadedDraft extends DraftReturn {
  ownerId: string;
  isSample: boolean;
}

interface LoadDraftOptions {
  ownerId?: string;
  taxYear?: number;
}

interface LoadDraftResult {
  draft: LoadedDraft | null;
  corrupt: boolean;
  reason?: DraftCorruptReason;
}

export function summarizeDraft(taxInput: TaxReturnInputDraft | null, taxYear?: number, now: Date = new Date()): DraftSummary {
  return {
    savedAt: now.toISOString(),
    taxYear: taxInput?.taxYear ?? taxYear ?? 2025,
    w2Count: taxInput?.w2s?.length ?? 0,
    interestCount: taxInput?.form1099Ints?.length ?? 0,
    dividendCount: taxInput?.form1099Divs?.length ?? 0,
    lotCount: taxInput?.capitalLots?.length ?? 0,
  };
}

export function saveDraft(
  draft: Omit<DraftReturn, "summary">,
  storage: DraftStorage | null = defaultStorage(),
  owner: DraftOwner = { ownerId: DEVICE_OWNER, isSample: false },
): string | null {
  if (!storage || owner.ownerId.length === 0) return null;
  try {
    const taxYear = draft.options.taxYear;
    const sanitizedSources = sanitizeImportSources(draft.importSources);
    const full: DraftReturn = { ...draft, summary: summarizeDraft(draft.taxInput, taxYear) };
    const draftRecord: Record<string, unknown> = {
      taxInput: full.taxInput,
      options: full.options,
      confirmations: full.confirmations,
      importWarnings: full.importWarnings,
      summary: full.summary,
      ...(full.deferredCategories ? { deferredCategories: full.deferredCategories } : {}),
      ...(full.checkedTransferLines ? { checkedTransferLines: full.checkedTransferLines } : {}),
      ...(full.filingProgress ? { filingProgress: full.filingProgress } : {}),
      ...(full.inventory?.length ? { inventory: full.inventory } : {}),
      ...(full.answers ? { answers: full.answers } : {}),
      ...(full.expectedIncomeTypes ? { expectedIncomeTypes: full.expectedIncomeTypes } : {}),
      ...(sanitizedSources ? { importSources: sanitizedSources } : {}),
      ...(full.audit && full.audit.length > 0 ? { audit: full.audit } : {}),
      ...(full.priorSummary ? { priorSummary: full.priorSummary } : {}),
    };
    const envelope: DraftEnvelope = {
      schemaVersion: DRAFT_SCHEMA_VERSION,
      ownerId: owner.ownerId,
      taxYear,
      savedAt: full.summary.savedAt,
      isSample: owner.isSample,
      draft: draftRecord,
    };
    storage.setItem(draftKeyForOwner(owner.ownerId, taxYear), JSON.stringify(envelope));
    try {
      storage.removeItem(draftClearKeyForOwner(owner.ownerId));
      storage.removeItem(draftClearKeyForOwner(owner.ownerId, taxYear));
      storage.removeItem(legacyV2ClearKeyForOwner(owner.ownerId));
    } catch {
      void 0;
    }
    purgeLegacyDraft(storage);
    try {
      const legacyRaw = storage.getItem(DRAFT_KEY);
      if (legacyRaw !== null && parseDraftOwner(legacyRaw) === owner.ownerId) storage.removeItem(DRAFT_KEY);
      const legacyV2Raw = storage.getItem(LEGACY_V2_DRAFT_KEY);
      if (legacyV2Raw !== null && parseDraftOwner(legacyV2Raw) === owner.ownerId) storage.removeItem(LEGACY_V2_DRAFT_KEY);
      const v2OwnerRaw = storage.getItem(legacyV2DraftKeyForOwner(owner.ownerId));
      if (v2OwnerRaw !== null && parseDraftOwner(v2OwnerRaw) === owner.ownerId) storage.removeItem(legacyV2DraftKeyForOwner(owner.ownerId));
    } catch {
      void 0;
    }
    return full.summary.savedAt;
  } catch {
    return null;
  }
}

function restoreDraft(draft: Record<string, unknown>): DraftReturn | null {
  const parsed = RawDraftSchema.safeParse(draft);
  if (!parsed.success) return null;
  const { taxInput, options, confirmations, importWarnings, summary, deferredCategories, checkedTransferLines, expectedIncomeTypes } =
    parsed.data;
  const validConfirmations = DraftConfirmationsSchema.safeParse(confirmations ?? {});
  const validWarnings = DraftImportWarningsSchema.safeParse(importWarnings ?? []);
  const validSummary = DraftSummarySavedAtSchema.safeParse(summary);
  const validDeferred = DraftStringListSchema.safeParse(deferredCategories);
  const validChecked = DraftStringListSchema.safeParse(checkedTransferLines);
  const progress = ProgressSchema.safeParse(parsed.data.filingProgress);
  const inventory = InventorySchema.safeParse(parsed.data.inventory);
  const answers = AnswersSchema.safeParse(parsed.data.answers);
  const validExpected = DraftStringListSchema.safeParse(expectedIncomeTypes);
  const validSources = DraftImportSourcesSchema.safeParse(parsed.data.importSources);
  const validAudit = DraftAuditSchema.safeParse(parsed.data.audit);
  const validPriorSummary = PriorYearReturnSummarySchema.safeParse(parsed.data.priorSummary);
  const baseSummary = summarizeDraft(taxInput, options.taxYear);
  const savedAt =
    validSummary.success && !Number.isNaN(Date.parse(validSummary.data.savedAt)) ? validSummary.data.savedAt : baseSummary.savedAt;
  const sanitizedSources = validSources.success
    ? sanitizeImportSources({
        ...(validSources.data.records ? { records: validSources.data.records } : {}),
        ...(validSources.data.unreadDocs ? { unreadDocs: validSources.data.unreadDocs } : {}),
      })
    : undefined;
  return {
    taxInput,
    options,
    confirmations: validConfirmations.success ? validConfirmations.data : {},
    importWarnings: validWarnings.success ? validWarnings.data : [],
    summary: { ...baseSummary, savedAt },
    ...(validDeferred.success && validDeferred.data ? { deferredCategories: validDeferred.data } : {}),
    ...(validChecked.success && validChecked.data ? { checkedTransferLines: validChecked.data } : {}),
    ...(progress.success ? { filingProgress: progress.data } : {}),
    ...(inventory.success ? { inventory: inventory.data } : {}),
    ...(answers.success ? { answers: answers.data } : {}),
    ...(validExpected.success && validExpected.data ? { expectedIncomeTypes: validExpected.data } : {}),
    ...(sanitizedSources ? { importSources: sanitizedSources } : {}),
    ...(validAudit.success && validAudit.data.length > 0 ? { audit: validAudit.data } : {}),
    ...(validPriorSummary.success ? { priorSummary: validPriorSummary.data } : {}),
  };
}

export function loadDraftResult(
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
  options: LoadDraftOptions = {},
): LoadDraftResult {
  const ownerId = options.ownerId ?? DEVICE_OWNER;
  const read = readDraftEnvelopeState(ownerId, storage, legacyStorage, options.taxYear);
  if (!read.envelope) {
    return { draft: null, corrupt: read.corrupt, ...(read.reason ? { reason: read.reason } : {}) };
  }
  try {
    const restored = restoreDraft(read.envelope.draft);
    if (!restored) {
      if (read.source === "migrated") removeDraftKey(ownerId, storage, read.envelope.taxYear);
      return { draft: null, corrupt: true, reason: "invalid_draft" };
    }
    return { draft: { ...restored, ownerId: read.envelope.ownerId, isSample: read.envelope.isSample }, corrupt: false };
  } catch {
    if (read.source === "migrated") removeDraftKey(ownerId, storage, read.envelope.taxYear);
    return { draft: null, corrupt: true, reason: "invalid_draft" };
  }
}

export function loadDraft(
  storage: DraftStorage | null = defaultStorage(),
  legacyStorage: DraftStorage | null = storage === defaultStorage() ? legacySessionStorage() : null,
  options: LoadDraftOptions = {},
): LoadedDraft | null {
  return loadDraftResult(storage, legacyStorage, options).draft;
}
