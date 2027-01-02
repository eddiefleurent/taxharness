import type { z } from "zod";
import { isRecord } from "../tax/core/guards.js";
import {
  CapitalLotSchema,
  Form1095ASchema,
  Form1098ESchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099GSchema,
  Form1099IntSchema,
  Form1099KSchema,
  Form1099MiscSchema,
  Form1099NecSchema,
  Form1099RSchema,
  Form1099SaSchema,
  Form3921ExerciseSchema,
  FormSSA1099Schema,
  FormW2GSchema,
  W2Schema,
} from "../tax/core/schemas.js";
import { Form1099QSchema } from "../tax/core/schemas-forms.js";
import { ScheduleK1DetailSchema } from "../tax/core/schemas-k1.js";
import { demotePriorCorrectedLifecycles, draftRecordParty } from "./corrected-supersession.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import type { CompatibleIdentity } from "./dedupe-record-merge.js";
import { pairSameAmountCorrections } from "./draft-same-amount-match.js";
import { canonicalRecipientName } from "./owner.js";
import type { FlowWork } from "./same-amount-flow-match.js";
import { type RecordLifecycleMeta, type RecordLifecycles, reconcileKind } from "./statement-lifecycle.js";
import { normalizeLifecycleParty } from "./statement-scope.js";
import type { IngestPipelineResult, PdfSource } from "./types.js";

type LifecycleDraftKind =
  | "w2s"
  | "form1099Ints"
  | "form1099Divs"
  | "form1099Rs"
  | "form1099Necs"
  | "form1099Miscs"
  | "capitalLots"
  | "form1099Gs"
  | "form1099Ks"
  | "formW2Gs"
  | "form1098Es"
  | "form1098s"
  | "form1095As"
  | "form1099Qs"
  | "form1099SAs"
  | "ssa1099s"
  | "scheduleK1s"
  | "isoExercises";

interface CrossBatchReconcileResult<T> {
  records: T[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  keptIncoming: T[];
  supersededExisting: T[];
  supersededIncoming: T[];
  warnings: IngestPipelineResult["importWarnings"];
}

const DEDUP_IGNORED_FIELDS = new Set([
  "id",
  "accountId",
  "accountLast4",
  "accountLast4Inferred",
  "recipientName",
  "ownerHint",
  "ownerFallback",
  "corrected",
]);

const MASKED_TOKEN_PREFIX = /^\*+(?=[<[])/;
const PLACEHOLDER_ACCOUNT_LABELS = new Set(["unknown", "n/a", "na", "none", "redacted", "missing", "unassigned", "-"]);

function dedupSignature(record: object): string {
  return JSON.stringify(
    Object.entries(record)
      .filter(([key, value]) => value !== undefined && !DEDUP_IGNORED_FIELDS.has(key))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

function strProp(record: object, key: string): string | undefined {
  if (!isRecord(record) || !(key in record)) return undefined;
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function normalizePersistedAccountLast4(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim().replace(MASKED_TOKEN_PREFIX, "");
  if (!trimmed || PLACEHOLDER_ACCOUNT_LABELS.has(trimmed.toLowerCase()) || /^\[PII:/i.test(trimmed) || isTokenizedAccountId(trimmed))
    return undefined;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length >= 4) return digits.slice(-4);
  const unmasked = trimmed.replace(/[*•\s\p{P}]+/gu, "").replace(/^[xX]+/, "");
  if (!unmasked) return undefined;
  return unmasked.length <= 4 ? unmasked : unmasked.slice(-4);
}

export function attachPersistedLifecycleMeta<T extends object>(
  records: readonly T[],
  lifecycles: RecordLifecycles,
  accountIds?: WeakMap<object, string>,
): T[] {
  return records.map((record) => {
    const meta = lifecycles.get(record);
    const rawAccount = meta?.account ?? accountIds?.get(record);
    const accountLast4 = strProp(record, "accountLast4") ? undefined : normalizePersistedAccountLast4(rawAccount);
    const corrected = !isCorrectedDraftRecord(record) && meta?.lifecycle === "corrected" ? true : undefined;
    const ownerHint = !strProp(record, "ownerHint") && meta?.ownerHint && meta.ownerHint !== "unknown" ? meta.ownerHint : undefined;
    const rawRecipient = !strProp(record, "recipientName") ? meta?.recipient?.trim() : undefined;
    const recipientName =
      rawRecipient && !/\d{3}-?\d{2}-?\d{4}/.test(rawRecipient) && !/\d{2}-\d{7}/.test(rawRecipient) ? rawRecipient : undefined;
    if (!accountLast4 && !corrected && !ownerHint && !recipientName) return record;
    return {
      ...record,
      ...(corrected ? { corrected } : {}),
      ...(accountLast4 ? { accountLast4 } : {}),
      ...(ownerHint ? { ownerHint } : {}),
      ...(recipientName ? { recipientName } : {}),
    };
  });
}

export function isCorrectedDraftRecord(record: unknown): boolean {
  return isRecord(record) && record.corrected === true;
}

export function withCorrectedDedupKey<T>(keyOf: (record: T) => string): (record: T) => string {
  return (record) => (isCorrectedDraftRecord(record) ? JSON.stringify([keyOf(record), "corrected"]) : keyOf(record));
}

function normalizedAccountIdentity(record: unknown): string | undefined {
  if (!isRecord(record)) return undefined;
  return normalizePersistedAccountLast4(strProp(record, "accountLast4"))?.toLowerCase();
}

function normalizedRecipientIdentity(record: unknown): string | undefined {
  if (!isRecord(record)) return undefined;
  const raw = strProp(record, "recipientName");
  return raw ? canonicalRecipientName(raw) : undefined;
}

export function extractRecordIdentity(record: unknown): CompatibleIdentity {
  return { accountLast4: normalizedAccountIdentity(record), recipientName: normalizedRecipientIdentity(record) };
}

export function confirmMergedW2Owner<T>(existing: T, incoming: T): T {
  if (
    !isRecord(existing) ||
    !isRecord(incoming) ||
    existing.owner !== "primary" ||
    existing.ownerFallback !== true ||
    incoming.owner !== "primary" ||
    incoming.ownerFallback === true ||
    incoming.ownerUncertain === true
  )
    return existing;
  const confirmed = { ...existing };
  delete confirmed.ownerFallback;
  return confirmed;
}

function printedAccountLast4(record: object): string | undefined {
  if (isRecord(record) && record.accountLast4Inferred === true) return undefined;
  return strProp(record, "accountLast4");
}

function accountOfDraftRecord(record: object, kind: LifecycleDraftKind): string | null {
  const rawSuffix = printedAccountLast4(record);
  const suffix = normalizePersistedAccountLast4(rawSuffix) ?? rawSuffix;
  if (kind === "scheduleK1s") {
    const ein = strProp(record, "ein");
    return (ein ? ein.replace(/\D/g, "").slice(-4) || ein : undefined) ?? suffix ?? null;
  }
  if (kind === "capitalLots") return (suffix ?? strProp(record, "accountId"))?.replace(MASKED_TOKEN_PREFIX, "") ?? null;
  if (kind === "form1095As") return strProp(record, "policyNumber") ?? suffix ?? null;
  return suffix ?? null;
}

function ownerHintOfDraftRecord(record: object): "primary" | "spouse" | "joint" | null {
  const hint = strProp(record, "ownerHint")?.toLowerCase();
  return hint === "primary" || hint === "spouse" || hint === "joint" ? hint : null;
}

const LOT_DOCUMENT_ID_PREFIX = /^(doc:[0-9a-f]{16}(?=:)|import-\d+(?=-))/;

function lotDocumentOf(record: object, source?: PdfSource): string {
  if (source) return `upload-${source.uploadIndex}`;
  return LOT_DOCUMENT_ID_PREFIX.exec(strProp(record, "id") ?? "")?.[1] ?? "";
}

function lifecycleMetaFor(
  record: object,
  kind: LifecycleDraftKind,
  batch: "existing" | "incoming",
  index: number,
  source?: PdfSource,
): RecordLifecycleMeta {
  const account = accountOfDraftRecord(record, kind);
  const rawRecipient = strProp(record, "recipientName");
  const recipient = rawRecipient ? canonicalRecipientName(rawRecipient) : null;
  const ownerHint = ownerHintOfDraftRecord(record);
  const broker = kind === "capitalLots" ? normalizeLifecycleParty(strProp(record, "broker") ?? "") : "";
  const statementKey =
    kind === "capitalLots"
      ? `${batch}:${lotDocumentOf(record, source)}:${broker}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}`
      : `${batch}:${index}`;
  return {
    lifecycle: isCorrectedDraftRecord(record) ? "corrected" : "normal",
    account,
    recipient,
    ...(ownerHint ? { ownerHint } : {}),
    documentIndex: batch === "existing" ? 1 : 2,
    pageIndex: index,
    statementKey,
    ...(source ? { source } : {}),
  };
}

const KIND_SPECS: Record<LifecycleDraftKind, readonly [z.ZodType, string]> = {
  w2s: [W2Schema, "Form W-2"],
  form1099Ints: [Form1099IntSchema, "Form 1099-INT"],
  form1099Divs: [Form1099DivSchema, "Form 1099-DIV"],
  form1099Rs: [Form1099RSchema, "Form 1099-R"],
  form1099Necs: [Form1099NecSchema, "Form 1099-NEC"],
  form1099Miscs: [Form1099MiscSchema, "Form 1099-MISC"],
  capitalLots: [CapitalLotSchema, "Form 1099-B"],
  form1099Gs: [Form1099GSchema, "Form 1099-G"],
  form1099Ks: [Form1099KSchema, "Form 1099-K"],
  formW2Gs: [FormW2GSchema, "Form W-2G"],
  form1098Es: [Form1098ESchema, "Form 1098-E"],
  form1098s: [Form1098Schema, "Form 1098"],
  form1095As: [Form1095ASchema, "Form 1095-A"],
  form1099Qs: [Form1099QSchema, "Form 1099-Q"],
  form1099SAs: [Form1099SaSchema, "Form 1099-SA"],
  ssa1099s: [FormSSA1099Schema, "Form SSA-1099"],
  scheduleK1s: [ScheduleK1DetailSchema, "Schedule K-1"],
  isoExercises: [Form3921ExerciseSchema, "Form 3921"],
};

export function reconcileCrossBatchKind<T>(args: {
  kind: LifecycleDraftKind;
  existingCount: number;
  merged: readonly T[];
  sources?: Partial<Record<number, PdfSource>>;
  keptIncoming?: readonly T[];
  work?: FlowWork;
}): CrossBatchReconcileResult<T> {
  const { kind, existingCount, merged, sources, keptIncoming = [], work } = args;
  const addedCount = merged.length - existingCount;
  if (addedCount <= 0 || !merged.some(isCorrectedDraftRecord)) {
    return {
      records: [...merged],
      sources,
      added: Math.max(0, addedCount),
      keptIncoming: [...keptIncoming],
      supersededExisting: [],
      supersededIncoming: [],
      warnings: [],
    };
  }
  const [schema, label] = KIND_SPECS[kind];
  const lifecycles: RecordLifecycles = new WeakMap();
  const parsedList: object[] = [];
  const parsedToIndex = new Map<object, number>();
  const unparsedIndices = new Set<number>();
  const entries: Array<{ data: object; batch: "existing" | "incoming"; signature: string; meta: RecordLifecycleMeta }> = [];
  merged.forEach((record, index) => {
    const parsed = schema.safeParse(record);
    if (!parsed.success || typeof parsed.data !== "object" || parsed.data === null) {
      unparsedIndices.add(index);
      return;
    }
    const batch = index < existingCount ? "existing" : "incoming";
    const meta = lifecycleMetaFor(parsed.data, kind, batch, batch === "existing" ? index : index - existingCount, sources?.[index]);
    parsedList.push(parsed.data);
    parsedToIndex.set(parsed.data, index);
    lifecycles.set(parsed.data, meta);
    entries.push({ data: parsed.data, batch, signature: dedupSignature(parsed.data), meta });
  });
  const defaultParty = kind === "ssa1099s" ? "SSA" : "";
  const partyFallback = defaultParty || (kind === "form1095As" ? "Marketplace" : "");
  const eventDatesOf =
    kind === "isoExercises"
      ? (record: object) => ({ dateGranted: strProp(record, "dateGranted"), dateExercised: strProp(record, "dateExercised") })
      : undefined;
  demotePriorCorrectedLifecycles(
    entries.filter((entry) => entry.batch === "existing"),
    entries.filter((entry) => entry.batch === "incoming"),
    partyFallback,
    eventDatesOf,
  );
  const paired =
    kind === "form1098s" || kind === "scheduleK1s" || kind === "form1095As"
      ? new Set<object>()
      : pairSameAmountCorrections(entries, defaultParty, work);
  const ownerOf = (record: object) =>
    isRecord(record) && typeof record.owner === "string"
      ? record.owner
      : isRecord(record) && typeof record.recipient === "string"
        ? record.recipient
        : undefined;
  const partyOf = (record: object) => draftRecordParty(record, partyFallback);
  const run = (parsedRecords: readonly object[]): { kept: readonly object[]; warnings: IngestPipelineResult["importWarnings"] } => {
    if (!parsedRecords.every((record) => schema.safeParse(record).success)) return { kept: parsedRecords, warnings: [] };
    const outWarnings: IngestPipelineResult["importWarnings"] = [];
    const warnedPages = new Set<string>();
    if (kind === "capitalLots") {
      const keptLots = new Set([
        ...reconcileKind(
          parsedRecords.filter((r) => !(isRecord(r) && r.source === "crypto")),
          lifecycles,
          "Form 1099-B",
          partyOf,
          ownerOf,
          outWarnings,
          warnedPages,
        ).kept,
        ...reconcileKind(
          parsedRecords.filter((r) => isRecord(r) && r.source === "crypto"),
          lifecycles,
          "Form 1099-DA",
          partyOf,
          ownerOf,
          outWarnings,
          warnedPages,
        ).kept,
      ]);
      return { kept: parsedRecords.filter((r) => keptLots.has(r)), warnings: outWarnings };
    }
    return {
      kept: reconcileKind(parsedRecords, lifecycles, label, partyOf, ownerOf, outWarnings, warnedPages, eventDatesOf).kept,
      warnings: outWarnings,
    };
  };
  const pairedResult = run(parsedList.filter((record) => paired.has(record)));
  const openResult = run(parsedList.filter((record) => !paired.has(record)));
  const reconciled = { kept: [...pairedResult.kept, ...openResult.kept], warnings: [...pairedResult.warnings, ...openResult.warnings] };
  const keptIndices = new Set<number>(unparsedIndices);
  for (const keptObj of reconciled.kept) {
    const idx = parsedToIndex.get(keptObj);
    if (idx !== undefined) keptIndices.add(idx);
  }
  const nextRecords: T[] = [];
  const nextSources: Partial<Record<number, PdfSource>> = {};
  const nextKeptIncoming: T[] = [];
  const supersededExisting: T[] = [];
  const supersededIncoming: T[] = [];
  merged.forEach((record, index) => {
    if (keptIndices.has(index)) {
      const nextIndex = nextRecords.length;
      nextRecords.push(record);
      const src = sources?.[index];
      if (src) nextSources[nextIndex] = src;
      if (index >= existingCount) {
        const incomingOriginal = keptIncoming[index - existingCount] ?? record;
        nextKeptIncoming.push(incomingOriginal);
      }
    } else if (index < existingCount) {
      supersededExisting.push(record);
    } else {
      const incomingOriginal = keptIncoming[index - existingCount] ?? record;
      supersededIncoming.push(incomingOriginal);
    }
  });
  const warnings = reconciled.warnings.filter(
    (warning) => !(warning.filename === "Document 1" && warning.message.includes("does not match any original statement")),
  );
  const hasSources = sources !== undefined || Object.keys(nextSources).length > 0;
  return {
    records: nextRecords,
    sources: hasSources ? nextSources : undefined,
    added: nextKeptIncoming.length,
    keptIncoming: nextKeptIncoming,
    supersededExisting,
    supersededIncoming,
    warnings,
  };
}
