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
  FormSSA1099Schema,
  FormW2GSchema,
  W2Schema,
} from "../tax/core/schemas.js";
import { Form1099QSchema } from "../tax/core/schemas-forms.js";
import { ScheduleK1DetailSchema } from "../tax/core/schemas-k1.js";
import { isTokenizedAccountId } from "./dedupe-lots.js";
import { pairSameAmountCorrections } from "./draft-same-amount-match.js";
import {
  type LifecycleReconcileResult,
  type RecordLifecycleMeta,
  type RecordLifecycles,
  reconcileStatementLifecycle,
} from "./statement-lifecycle.js";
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
  | "scheduleK1s";

interface CrossBatchReconcileResult<T> {
  records: T[];
  sources: Partial<Record<number, PdfSource>> | undefined;
  added: number;
  keptIncoming: T[];
  supersededExisting: T[];
  supersededIncoming: T[];
  warnings: IngestPipelineResult["importWarnings"];
}

const EMPTY_RECONCILE = { w2s: [], form1099Ints: [], form1099Divs: [], capitalLots: [] };
const DEDUP_IGNORED_FIELDS = new Set(["id", "accountId", "accountLast4", "recipientName", "ownerHint", "corrected"]);

const MASKED_TOKEN_PREFIX = /^\*+(?=[<[])/;

function dedupSignature(record: object): string {
  return JSON.stringify(
    Object.entries(record)
      .filter(([key, value]) => value !== undefined && !DEDUP_IGNORED_FIELDS.has(key))
      .sort(([left], [right]) => left.localeCompare(right)),
  );
}

const KIND_SCHEMAS: Record<LifecycleDraftKind, z.ZodType> = {
  w2s: W2Schema,
  form1099Ints: Form1099IntSchema,
  form1099Divs: Form1099DivSchema,
  form1099Rs: Form1099RSchema,
  form1099Necs: Form1099NecSchema,
  form1099Miscs: Form1099MiscSchema,
  capitalLots: CapitalLotSchema,
  form1099Gs: Form1099GSchema,
  form1099Ks: Form1099KSchema,
  formW2Gs: FormW2GSchema,
  form1098Es: Form1098ESchema,
  form1098s: Form1098Schema,
  form1095As: Form1095ASchema,
  form1099Qs: Form1099QSchema,
  form1099SAs: Form1099SaSchema,
  ssa1099s: FormSSA1099Schema,
  scheduleK1s: ScheduleK1DetailSchema,
};

function strProp(record: object, key: string): string | undefined {
  if (!isRecord(record) || !(key in record)) return undefined;
  const value = record[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function normalizePersistedAccountLast4(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim().replace(MASKED_TOKEN_PREFIX, "");
  if (!trimmed || /^\[PII:/i.test(trimmed) || isTokenizedAccountId(trimmed)) return undefined;
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length >= 4) return digits.slice(-4);
  return trimmed.length <= 4 ? trimmed : trimmed.slice(-4);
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

function accountOfDraftRecord(record: object, kind: LifecycleDraftKind): string | null {
  if (kind === "scheduleK1s") {
    const ein = strProp(record, "ein");
    return (ein ? ein.replace(/\D/g, "").slice(-4) || ein : undefined) ?? strProp(record, "accountLast4") ?? null;
  }
  if (kind === "capitalLots")
    return (strProp(record, "accountLast4") ?? strProp(record, "accountId"))?.replace(MASKED_TOKEN_PREFIX, "") ?? null;
  if (kind === "form1095As") return strProp(record, "policyNumber") ?? strProp(record, "accountLast4") ?? null;
  return strProp(record, "accountLast4") ?? null;
}

function ownerHintOfDraftRecord(record: object): "primary" | "spouse" | "joint" | null {
  const hint = strProp(record, "ownerHint")?.toLowerCase();
  return hint === "primary" || hint === "spouse" || hint === "joint" ? hint : null;
}

function lifecycleMetaFor(
  record: object,
  kind: LifecycleDraftKind,
  batch: "existing" | "incoming",
  index: number,
  source?: PdfSource,
): RecordLifecycleMeta {
  const account = accountOfDraftRecord(record, kind);
  const recipient = strProp(record, "recipientName")?.replace(/\s+/g, " ").toLowerCase() ?? null;
  const ownerHint = ownerHintOfDraftRecord(record);
  const broker = kind === "capitalLots" ? normalizeLifecycleParty(strProp(record, "broker") ?? "") : "";
  const statementKey =
    kind === "capitalLots" ? `${batch}:${broker}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}:${index}` : `${batch}:${index}`;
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

type KindReconcileOutput = { kept: readonly object[]; warnings: IngestPipelineResult["importWarnings"] };

function isKindArray<T extends object>(records: readonly object[], schema: z.ZodType<T>): records is readonly T[] {
  return records.every((record) => schema.safeParse(record).success);
}

function makeKindRunner<T extends object>(
  schema: z.ZodType<T>,
  patchOf: (records: readonly T[]) => Partial<Parameters<typeof reconcileStatementLifecycle>[0]>,
  select: (result: LifecycleReconcileResult) => readonly object[] | undefined,
): (parsedRecords: readonly object[], lifecycles: RecordLifecycles) => KindReconcileOutput {
  return (parsedRecords, lifecycles) => {
    if (!isKindArray(parsedRecords, schema)) return { kept: parsedRecords, warnings: [] };
    const result = reconcileStatementLifecycle({ ...EMPTY_RECONCILE, ...patchOf(parsedRecords) }, lifecycles);
    return { kept: select(result) ?? [], warnings: result.warnings };
  };
}

const RECONCILERS: Record<LifecycleDraftKind, (parsedRecords: readonly object[], lifecycles: RecordLifecycles) => KindReconcileOutput> = {
  w2s: makeKindRunner(
    W2Schema,
    (w2s) => ({ w2s }),
    (result) => result.w2s,
  ),
  form1099Ints: makeKindRunner(
    Form1099IntSchema,
    (form1099Ints) => ({ form1099Ints }),
    (result) => result.form1099Ints,
  ),
  form1099Divs: makeKindRunner(
    Form1099DivSchema,
    (form1099Divs) => ({ form1099Divs }),
    (result) => result.form1099Divs,
  ),
  form1099Rs: makeKindRunner(
    Form1099RSchema,
    (form1099Rs) => ({ form1099Rs }),
    (result) => result.form1099Rs,
  ),
  form1099Necs: makeKindRunner(
    Form1099NecSchema,
    (form1099Necs) => ({ form1099Necs }),
    (result) => result.form1099Necs,
  ),
  form1099Miscs: makeKindRunner(
    Form1099MiscSchema,
    (form1099Miscs) => ({ form1099Miscs }),
    (result) => result.form1099Miscs,
  ),
  capitalLots: makeKindRunner(
    CapitalLotSchema,
    (capitalLots) => ({ capitalLots }),
    (result) => result.capitalLots,
  ),
  form1099Gs: makeKindRunner(
    Form1099GSchema,
    (form1099Gs) => ({ form1099Gs }),
    (result) => result.form1099Gs,
  ),
  form1099Ks: makeKindRunner(
    Form1099KSchema,
    (form1099Ks) => ({ form1099Ks }),
    (result) => result.form1099Ks,
  ),
  formW2Gs: makeKindRunner(
    FormW2GSchema,
    (formW2Gs) => ({ formW2Gs }),
    (result) => result.formW2Gs,
  ),
  form1098Es: makeKindRunner(
    Form1098ESchema,
    (form1098Es) => ({ form1098Es }),
    (result) => result.form1098Es,
  ),
  form1098s: makeKindRunner(
    Form1098Schema,
    (form1098s) => ({ form1098s }),
    (result) => result.form1098s,
  ),
  form1095As: makeKindRunner(
    Form1095ASchema,
    (form1095As) => ({ form1095As }),
    (result) => result.form1095As,
  ),
  form1099Qs: makeKindRunner(
    Form1099QSchema,
    (form1099Qs) => ({ form1099Qs }),
    (result) => result.form1099Qs,
  ),
  form1099SAs: makeKindRunner(
    Form1099SaSchema,
    (form1099SAs) => ({ form1099SAs }),
    (result) => result.form1099SAs,
  ),
  ssa1099s: makeKindRunner(
    FormSSA1099Schema,
    (ssa1099s) => ({ ssa1099s }),
    (result) => result.ssa1099s,
  ),
  scheduleK1s: makeKindRunner(
    ScheduleK1DetailSchema,
    (scheduleK1Details) => ({ scheduleK1Details }),
    (result) => result.scheduleK1Details,
  ),
};

export function reconcileCrossBatchKind<T>(args: {
  kind: LifecycleDraftKind;
  existingCount: number;
  merged: readonly T[];
  sources?: Partial<Record<number, PdfSource>>;
  keptIncoming?: readonly T[];
}): CrossBatchReconcileResult<T> {
  const { kind, existingCount, merged, sources, keptIncoming = [] } = args;
  const addedCount = merged.length - existingCount;
  if (addedCount <= 0) {
    return {
      records: [...merged],
      sources,
      added: 0,
      keptIncoming: [...keptIncoming],
      supersededExisting: [],
      supersededIncoming: [],
      warnings: [],
    };
  }
  const hasCorrected = merged.some((record) => isCorrectedDraftRecord(record));
  if (!hasCorrected) {
    return {
      records: [...merged],
      sources,
      added: addedCount,
      keptIncoming: [...keptIncoming],
      supersededExisting: [],
      supersededIncoming: [],
      warnings: [],
    };
  }
  const schema = KIND_SCHEMAS[kind];
  const lifecycles: RecordLifecycles = new WeakMap();
  const parsedList: object[] = [];
  const parsedToIndex = new Map<object, number>();
  const unparsedIndices = new Set<number>();
  const parsedEntries: Array<{ data: object; index: number; batch: "existing" | "incoming"; batchIndex: number; signature: string }> = [];
  merged.forEach((record, index) => {
    const parsed = schema.safeParse(record);
    if (!parsed.success || typeof parsed.data !== "object" || parsed.data === null) {
      unparsedIndices.add(index);
      return;
    }
    const batch = index < existingCount ? "existing" : "incoming";
    const batchIndex = batch === "existing" ? index : index - existingCount;
    parsedList.push(parsed.data);
    parsedToIndex.set(parsed.data, index);
    parsedEntries.push({ data: parsed.data, index, batch, batchIndex, signature: dedupSignature(parsed.data) });
  });
  const entries = parsedEntries.map((entry) => ({
    data: entry.data,
    signature: entry.signature,
    meta: lifecycleMetaFor(entry.data, kind, entry.batch, entry.batchIndex, sources?.[entry.index]),
  }));
  for (const entry of entries) lifecycles.set(entry.data, entry.meta);
  const paired =
    kind === "form1098s" || kind === "scheduleK1s" || kind === "form1095As"
      ? new Set<object>()
      : pairSameAmountCorrections(entries, kind === "ssa1099s" ? "SSA" : "");
  const pairedResult = RECONCILERS[kind](
    parsedList.filter((record) => paired.has(record)),
    lifecycles,
  );
  const openResult = RECONCILERS[kind](
    parsedList.filter((record) => !paired.has(record)),
    lifecycles,
  );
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
