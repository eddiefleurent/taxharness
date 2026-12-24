import type { z } from "zod";
import {
  CapitalLotSchema,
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
  form1099Qs: Form1099QSchema,
  form1099SAs: Form1099SaSchema,
  ssa1099s: FormSSA1099Schema,
  scheduleK1s: ScheduleK1DetailSchema,
};

function strProp(record: object, key: string): string | undefined {
  if (!(key in record)) return undefined;
  const value = (record as Record<string, unknown>)[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizePersistedAccountLast4(raw: string | null | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed || /^\[PII:/i.test(trimmed)) return undefined;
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
  if (typeof record !== "object" || record === null || !("corrected" in record)) return false;
  return (record as Record<string, unknown>).corrected === true;
}

export function withCorrectedDedupKey<T>(keyOf: (record: T) => string): (record: T) => string {
  return (record) => (isCorrectedDraftRecord(record) ? JSON.stringify([keyOf(record), "corrected"]) : keyOf(record));
}

function accountOfDraftRecord(record: object, kind: LifecycleDraftKind): string | null {
  if (kind === "scheduleK1s") {
    const ein = strProp(record, "ein");
    const einLast4 = ein ? ein.replace(/\D/g, "").slice(-4) || ein : undefined;
    return einLast4 ?? strProp(record, "accountLast4") ?? null;
  }
  if (kind === "capitalLots") {
    return strProp(record, "accountLast4") ?? strProp(record, "accountId") ?? null;
  }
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
    kind === "capitalLots" ? `${batch}:${broker}:${account ?? ""}:${recipient ?? ""}:${ownerHint ?? ""}` : `${batch}:${index}`;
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

function runReconcileForKind(
  kind: LifecycleDraftKind,
  parsedRecords: readonly unknown[],
  lifecycles: RecordLifecycles,
): { kept: readonly object[]; warnings: IngestPipelineResult["importWarnings"] } {
  const run = (patch: Partial<Parameters<typeof reconcileStatementLifecycle>[0]>): LifecycleReconcileResult =>
    reconcileStatementLifecycle({ ...EMPTY_RECONCILE, ...patch }, lifecycles);
  switch (kind) {
    case "w2s": {
      const res = run({ w2s: parsedRecords as z.output<typeof W2Schema>[] });
      return { kept: res.w2s, warnings: res.warnings };
    }
    case "form1099Ints": {
      const res = run({ form1099Ints: parsedRecords as z.output<typeof Form1099IntSchema>[] });
      return { kept: res.form1099Ints, warnings: res.warnings };
    }
    case "form1099Divs": {
      const res = run({ form1099Divs: parsedRecords as z.output<typeof Form1099DivSchema>[] });
      return { kept: res.form1099Divs, warnings: res.warnings };
    }
    case "form1099Rs": {
      const res = run({ form1099Rs: parsedRecords as z.output<typeof Form1099RSchema>[] });
      return { kept: res.form1099Rs, warnings: res.warnings };
    }
    case "form1099Necs": {
      const res = run({ form1099Necs: parsedRecords as z.output<typeof Form1099NecSchema>[] });
      return { kept: res.form1099Necs, warnings: res.warnings };
    }
    case "form1099Miscs": {
      const res = run({ form1099Miscs: parsedRecords as z.output<typeof Form1099MiscSchema>[] });
      return { kept: res.form1099Miscs, warnings: res.warnings };
    }
    case "capitalLots": {
      const res = run({ capitalLots: parsedRecords as z.output<typeof CapitalLotSchema>[] });
      return { kept: res.capitalLots, warnings: res.warnings };
    }
    case "form1099Gs": {
      const res = run({ form1099Gs: parsedRecords as z.output<typeof Form1099GSchema>[] });
      return { kept: res.form1099Gs, warnings: res.warnings };
    }
    case "form1099Ks": {
      const res = run({ form1099Ks: parsedRecords as z.output<typeof Form1099KSchema>[] });
      return { kept: res.form1099Ks, warnings: res.warnings };
    }
    case "formW2Gs": {
      const res = run({ formW2Gs: parsedRecords as z.output<typeof FormW2GSchema>[] });
      return { kept: res.formW2Gs, warnings: res.warnings };
    }
    case "form1098Es": {
      const res = run({ form1098Es: parsedRecords as z.output<typeof Form1098ESchema>[] });
      return { kept: res.form1098Es, warnings: res.warnings };
    }
    case "form1098s": {
      const res = run({ form1098s: parsedRecords as z.output<typeof Form1098Schema>[] });
      return { kept: res.form1098s, warnings: res.warnings };
    }
    case "form1099Qs": {
      const res = run({ form1099Qs: parsedRecords as z.output<typeof Form1099QSchema>[] });
      return { kept: res.form1099Qs, warnings: res.warnings };
    }
    case "form1099SAs": {
      const res = run({ form1099SAs: parsedRecords as z.output<typeof Form1099SaSchema>[] });
      return { kept: res.form1099SAs, warnings: res.warnings };
    }
    case "ssa1099s": {
      const res = run({ ssa1099s: parsedRecords as z.output<typeof FormSSA1099Schema>[] });
      return { kept: res.ssa1099s, warnings: res.warnings };
    }
    case "scheduleK1s": {
      const res = run({ scheduleK1Details: parsedRecords as z.output<typeof ScheduleK1DetailSchema>[] });
      return { kept: res.scheduleK1Details ?? [], warnings: res.warnings };
    }
  }
}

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
  merged.forEach((record, index) => {
    const parsed = schema.safeParse(record);
    if (!parsed.success || typeof parsed.data !== "object" || parsed.data === null) {
      unparsedIndices.add(index);
      return;
    }
    const batch = index < existingCount ? "existing" : "incoming";
    const batchIndex = batch === "existing" ? index : index - existingCount;
    lifecycles.set(parsed.data, lifecycleMetaFor(parsed.data, kind, batch, batchIndex, sources?.[index]));
    parsedList.push(parsed.data);
    parsedToIndex.set(parsed.data, index);
  });
  const reconciled = runReconcileForKind(kind, parsedList, lifecycles);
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
