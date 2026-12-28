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
import { demotePriorCorrectedLifecycles } from "./corrected-supersession.js";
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

function kindSpec<T extends object>(schema: z.ZodType<T>, key: keyof Omit<LifecycleReconcileResult, "supersededCount" | "warnings">) {
  return {
    schema,
    run: (parsedRecords: readonly object[], lifecycles: RecordLifecycles): KindReconcileOutput => {
      if (!isKindArray(parsedRecords, schema)) return { kept: parsedRecords, warnings: [] };
      const result = reconcileStatementLifecycle({ ...EMPTY_RECONCILE, [key]: parsedRecords }, lifecycles);
      return { kept: result[key] ?? [], warnings: result.warnings };
    },
  };
}

const KIND_SPECS: Record<
  LifecycleDraftKind,
  { schema: z.ZodType; run: (parsedRecords: readonly object[], lifecycles: RecordLifecycles) => KindReconcileOutput }
> = {
  w2s: kindSpec(W2Schema, "w2s"),
  form1099Ints: kindSpec(Form1099IntSchema, "form1099Ints"),
  form1099Divs: kindSpec(Form1099DivSchema, "form1099Divs"),
  form1099Rs: kindSpec(Form1099RSchema, "form1099Rs"),
  form1099Necs: kindSpec(Form1099NecSchema, "form1099Necs"),
  form1099Miscs: kindSpec(Form1099MiscSchema, "form1099Miscs"),
  capitalLots: kindSpec(CapitalLotSchema, "capitalLots"),
  form1099Gs: kindSpec(Form1099GSchema, "form1099Gs"),
  form1099Ks: kindSpec(Form1099KSchema, "form1099Ks"),
  formW2Gs: kindSpec(FormW2GSchema, "formW2Gs"),
  form1098Es: kindSpec(Form1098ESchema, "form1098Es"),
  form1098s: kindSpec(Form1098Schema, "form1098s"),
  form1095As: kindSpec(Form1095ASchema, "form1095As"),
  form1099Qs: kindSpec(Form1099QSchema, "form1099Qs"),
  form1099SAs: kindSpec(Form1099SaSchema, "form1099SAs"),
  ssa1099s: kindSpec(FormSSA1099Schema, "ssa1099s"),
  scheduleK1s: kindSpec(ScheduleK1DetailSchema, "scheduleK1Details"),
  isoExercises: kindSpec(Form3921ExerciseSchema, "form3921s"),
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
  const { schema, run } = KIND_SPECS[kind];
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
  demotePriorCorrectedLifecycles(
    entries.filter((entry) => entry.batch === "existing"),
    entries.filter((entry) => entry.batch === "incoming"),
    kind === "ssa1099s" ? "SSA" : kind === "form1095As" ? "Marketplace" : "",
    kind === "isoExercises"
      ? (record) => ({ dateGranted: strProp(record, "dateGranted"), dateExercised: strProp(record, "dateExercised") })
      : undefined,
  );
  const paired =
    kind === "form1098s" || kind === "scheduleK1s" || kind === "form1095As"
      ? new Set<object>()
      : pairSameAmountCorrections(entries, kind === "ssa1099s" ? "SSA" : "");
  const pairedResult = run(
    parsedList.filter((record) => paired.has(record)),
    lifecycles,
  );
  const openResult = run(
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
