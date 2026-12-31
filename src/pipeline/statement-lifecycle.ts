import type { CapitalLot, Form1099Div, Form1099Int, W2 } from "../tax/core/schemas.js";
import type { ScheduleK1Detail } from "../tax/core/schemas-k1.js";
import type { Native1099C, Native1099Ltc } from "./special-forms-assembly.js";
import { buildPartyStatementCounts, ScopeIndex } from "./statement-lifecycle-index.js";
import {
  accountsCompatible,
  type EventDateKey,
  type EventScopedCandidate,
  explicitKindsCompatible,
  form3921DatesCompatible,
  inferRecordKind,
  isCorrectedStatementPage,
  knownFormKindsMatch,
  normalizeLifecycleParty,
  pageStatementMeta,
  partyOwnerKey,
  recipientsConflict,
  resolveEventScopedSupersession,
  type ScopeKey,
  scopesCompatible,
} from "./statement-scope.js";
import type {
  ExtractedInfoRecordLists,
  IngestPipelineResult,
  Native1095A,
  Native1098T,
  NativeScheduleK1,
  PageStatementMeta,
  PdfSource,
  StatementLifecycle,
} from "./types.js";

export { extractPageAccount, extractPageRecipient, extractUniquePageAccount } from "./statement-scope.js";
export type { PageStatementMeta, StatementLifecycle } from "./types.js";
export { isCorrectedStatementPage, pageStatementMeta };

export interface RecordLifecycleMeta {
  lifecycle: StatementLifecycle;
  account: string | null;
  recipient: string | null;
  ownerHint?: string | null;
  documentIndex: number;
  pageIndex: number;
  statementKey?: string;
  source?: PdfSource;
  matched?: boolean;
}

export type RecordLifecycles = WeakMap<object, RecordLifecycleMeta>;

function pageLocation(meta: RecordLifecycleMeta): string {
  return meta.source?.physicalPage === undefined
    ? `page ${meta.pageIndex + 1} of document ${meta.documentIndex}`
    : `page ${meta.source.physicalPage} of document ${meta.documentIndex}`;
}

function addLifecycleWarning(
  warnings: IngestPipelineResult["importWarnings"],
  warnedPages: Set<string>,
  kindKey: string,
  formLabel: string,
  meta: RecordLifecycleMeta,
  message: string,
): void {
  const pageKey = `${kindKey}:${formLabel}:${meta.documentIndex}:${meta.pageIndex}`;
  if (warnedPages.has(pageKey)) return;
  warnedPages.add(pageKey);
  warnings.push({ filename: `Document ${meta.documentIndex}`, message, ...(meta.source ? { sources: [meta.source] } : {}) });
}

export function reconcileKind<T extends object>(
  records: readonly T[],
  lifecycles: RecordLifecycles | undefined,
  label: string,
  partyOf: (record: T) => string,
  ownerOf: ((record: T) => string | undefined) | undefined,
  warnings: IngestPipelineResult["importWarnings"],
  warnedPages: Set<string>,
  eventDatesOf?: (record: T) => EventDateKey,
): { kept: T[]; superseded: number } {
  if (!lifecycles || records.length === 0) return { kept: [...records], superseded: 0 };
  const originalIndex = new ScopeIndex();
  const correctedIndex = new ScopeIndex();
  const unmatchedCorrectedScopes: Array<{ scope: ScopeKey; statementKey?: string }> = [];
  const originalCandidates: EventScopedCandidate<T>[] = [];
  const normalStatementsByParty = new Map<string, Map<string, string | null>>();
  const normalCandidates: EventScopedCandidate<T>[] = [];
  const correctedCandidates: EventScopedCandidate<T>[] = [];
  const scopes: Array<ScopeKey | undefined> = new Array(records.length);
  const scopeOf = (record: T, meta: RecordLifecycleMeta): ScopeKey => {
    const owner = ownerOf?.(record);
    return {
      party: normalizeLifecycleParty(partyOf(record)),
      ...(owner !== undefined ? { owner } : {}),
      ...(meta.ownerHint ? { ownerHint: meta.ownerHint } : {}),
      account: meta.account,
      recipient: meta.recipient,
    };
  };

  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const meta = lifecycles.get(record);
    if (!meta) continue;
    const scope = scopeOf(record, meta);
    scopes[i] = scope;
    if (meta.lifecycle === "corrected") {
      if (eventDatesOf) {
        correctedCandidates.push({
          record,
          scope,
          dates: eventDatesOf(record),
          matched: Boolean(meta.matched),
          statementKey: meta.statementKey,
        });
      } else {
        correctedIndex.add(scope, meta.statementKey);
        if (!meta.matched) unmatchedCorrectedScopes.push({ scope, statementKey: meta.statementKey });
      }
    } else if (meta.lifecycle === "superseded_original") {
      if (eventDatesOf) {
        originalCandidates.push({
          record,
          scope,
          dates: eventDatesOf(record),
          matched: Boolean(meta.matched),
          statementKey: meta.statementKey,
        });
      } else {
        originalIndex.add(scope, meta.statementKey);
      }
    } else if (meta.lifecycle === "normal" && scope.party) {
      if (eventDatesOf) {
        const cand = { record, scope, dates: eventDatesOf(record), matched: Boolean(meta.matched), statementKey: meta.statementKey };
        normalCandidates.push(cand);
        originalCandidates.push(cand);
      } else {
        originalIndex.add(scope, meta.statementKey);
      }
      const key = partyOwnerKey(scope);
      const statements = normalStatementsByParty.get(key) ?? new Map<string, string | null>();
      normalStatementsByParty.set(key, statements);
      const stmtKey = meta.statementKey ?? `${meta.documentIndex}:${meta.pageIndex}`;
      statements.set(stmtKey, statements.get(stmtKey) ?? meta.ownerHint ?? null);
    }
  }

  const eventResolution = eventDatesOf ? resolveEventScopedSupersession(normalCandidates, correctedCandidates) : undefined;
  const partyCounts = eventResolution ? undefined : buildPartyStatementCounts(normalStatementsByParty);
  const unidentifiedIndex = new ScopeIndex();
  if (!eventResolution) {
    for (const entry of unmatchedCorrectedScopes) {
      if (!originalIndex.hasStrongMatch(entry.scope, entry.statementKey)) unidentifiedIndex.add(entry.scope, entry.statementKey);
    }
  }
  const kept: T[] = [];
  let superseded = 0;
  for (let i = 0; i < records.length; i++) {
    const record = records[i];
    if (!record) continue;
    const meta = lifecycles.get(record);
    const scope = scopes[i];
    if (meta?.lifecycle === "corrected" && scope) {
      const hasMatchingOriginal = eventDatesOf
        ? originalCandidates.some(
            (original) =>
              (original.statementKey === undefined || meta.statementKey === undefined || original.statementKey !== meta.statementKey) &&
              scopesCompatible(original.scope, scope) &&
              form3921DatesCompatible(original.dates, eventDatesOf(record)),
          )
        : originalIndex.hasCompatible(scope, meta.statementKey);
      if (!hasMatchingOriginal) {
        addLifecycleWarning(
          warnings,
          warnedPages,
          "unmatched",
          label,
          meta,
          `Corrected ${label} on ${pageLocation(meta)} does not match any original statement from the same payer. It may be a double count, or the original may be missing. Review before filing.`,
        );
      }
    }
    if (!meta || meta.lifecycle === "corrected" || !scope) {
      kept.push(record);
      continue;
    }
    const supersededByEvent = eventResolution?.superseded.has(record) ?? false;
    const strong = !eventResolution && correctedIndex.hasStrongMatch(scope, meta.statementKey);
    const counts = partyCounts?.get(partyOwnerKey(scope));
    const unambiguousSingle = !eventResolution && !strong && unidentifiedIndex.hasUnambiguousSuperseder(scope, counts, meta.statementKey);

    if (meta.lifecycle === "superseded_original" || supersededByEvent || strong || unambiguousSingle) {
      superseded++;
      const message =
        meta.matched || supersededByEvent || strong || unambiguousSingle
          ? `Superseded original ${label} on ${pageLocation(meta)} was replaced by a corrected statement. Review before filing.`
          : `Superseded original ${label} on ${pageLocation(meta)} was excluded because it is marked superseded by a corrected statement. Confirm the corrected statement is included before filing.`;
      addLifecycleWarning(warnings, warnedPages, "superseded", label, meta, message);
      continue;
    }
    if (
      eventResolution
        ? eventResolution.accountScopedAmbiguous.has(record) || eventResolution.multiMatchAmbiguous.has(record)
        : correctedIndex.hasCompatible(scope, meta.statementKey)
    ) {
      const accountScoped = eventResolution
        ? eventResolution.accountScopedAmbiguous.has(record)
        : counts?.total === 1 && scope.account === null && correctedIndex.hasCompatibleWithAccount(scope, meta.statementKey);
      const message = accountScoped
        ? `Original ${label} on ${pageLocation(meta)} has no account number and was not superseded by an account-scoped corrected statement. Both statements were kept for review before filing.`
        : `Multiple original ${label} statements match the same payer as a corrected statement on ${pageLocation(meta)} without a matching account or recipient. Both statements were kept for review before filing.`;
      addLifecycleWarning(warnings, warnedPages, "ambiguous", label, meta, message);
    }
    kept.push(record);
  }
  return { kept, superseded };
}

interface LifecyclePageContext {
  documentIndex: number;
  kind: string | null;
  pageFormKind: string | null;
  lifecycle: StatementLifecycle;
  account: string | null;
  recipient: string | null;
  ownerHint?: string | null;
  statementKey: string;
}

const lastLifecycleContext = new WeakMap<RecordLifecycles, LifecyclePageContext>();

export function attachRecordLifecycles(
  records: readonly object[],
  lifecycles: RecordLifecycles,
  meta: PageStatementMeta | undefined,
  prevPageLifecycle: StatementLifecycle,
  location: { documentIndex: number; pageIndex: number; source?: PdfSource; statementKey?: string },
  formKind?: string | null,
): StatementLifecycle {
  if (!meta) return prevPageLifecycle;
  const currentKind = formKind ?? inferRecordKind(records) ?? meta.formKind ?? null;
  const prev = lastLifecycleContext.get(lifecycles);
  const standaloneBoundary =
    meta.standaloneHeader === true &&
    !(meta.account !== null && prev !== undefined && prev.account !== null && accountsCompatible(prev.account, meta.account));
  const kindOk =
    prev === undefined ||
    (!recipientsConflict(prev.recipient, meta.recipient) &&
      (meta.explicitContinuation === true
        ? explicitKindsCompatible(prev.kind, currentKind)
        : knownFormKindsMatch(prev.kind, prev.pageFormKind, currentKind, meta.formKind ?? null)));
  const sameCtx = !prev || (prev.documentIndex === location.documentIndex && kindOk && accountsCompatible(prev.account, meta.account));
  const inheritsContinuation = meta.continuation && sameCtx && (meta.explicitContinuation === true || !standaloneBoundary);
  const effectivePrev: StatementLifecycle = inheritsContinuation ? (prev ? prev.lifecycle : prevPageLifecycle) : "normal";
  const effective: StatementLifecycle = meta.lifecycle === "normal" && effectivePrev !== "normal" ? effectivePrev : meta.lifecycle;
  const sameStatement = inheritsContinuation && prev !== undefined && (meta.lifecycle === "normal" || meta.lifecycle === prev.lifecycle);
  const account = sameStatement && prev ? (meta.account ?? prev.account) : meta.account;
  const recipient = sameStatement && prev ? (meta.recipient ?? prev.recipient) : meta.recipient;
  const ownerHint = sameStatement && prev ? (meta.ownerHint ?? prev.ownerHint ?? null) : (meta.ownerHint ?? null);
  const statementKey =
    location.statementKey ?? (sameStatement && prev ? prev.statementKey : `${location.documentIndex}:${location.pageIndex}`);
  lastLifecycleContext.set(lifecycles, {
    documentIndex: location.documentIndex,
    kind: currentKind,
    pageFormKind: meta.formKind ?? null,
    lifecycle: effective,
    account,
    recipient,
    ownerHint,
    statementKey,
  });
  const entry: RecordLifecycleMeta = {
    lifecycle: effective,
    account,
    recipient,
    ...(ownerHint ? { ownerHint } : {}),
    documentIndex: location.documentIndex,
    pageIndex: location.pageIndex,
    statementKey,
    ...(location.source ? { source: location.source } : {}),
  };
  for (const record of records) lifecycles.set(record, entry);
  return effective;
}

export interface LifecycleReconcileResult extends ExtractedInfoRecordLists {
  form1095As: Native1095A[];
  form1098Ts: Native1098T[];
  form1099Ltcs: Native1099Ltc[];
  form1099Cs: Native1099C[];
  scheduleK1s: NativeScheduleK1[];
  scheduleK1Details?: ScheduleK1Detail[];
  capitalLots: CapitalLot[];
  supersededCount: number;
  warnings: IngestPipelineResult["importWarnings"];
}

type LifecycleReconcileRecords = {
  [K in keyof Omit<LifecycleReconcileResult, "supersededCount" | "warnings">]?: readonly NonNullable<LifecycleReconcileResult[K]>[number][];
} & { w2s: readonly W2[]; form1099Ints: readonly Form1099Int[]; form1099Divs: readonly Form1099Div[]; capitalLots: readonly CapitalLot[] };

export function reconcileStatementLifecycle(records: LifecycleReconcileRecords, lifecycles?: RecordLifecycles): LifecycleReconcileResult {
  const warnings: IngestPipelineResult["importWarnings"] = [];
  const warnedPages = new Set<string>();
  let supersededCount = 0;
  const run = <T extends object>(
    list: readonly T[] | undefined,
    label: string,
    partyOf: (r: T) => string,
    ownerOf?: (r: T) => string | undefined,
    eventDatesOf?: (r: T) => EventDateKey,
  ): T[] => {
    const res = reconcileKind(list ?? [], lifecycles, label, partyOf, ownerOf, warnings, warnedPages, eventDatesOf);
    supersededCount += res.superseded;
    return res.kept;
  };

  const byOwner = (r: { owner?: string }) => r.owner;
  const byPayer = (r: { payer: string }) => r.payer;
  const byPayerName = (r: { payerName?: string }) => r.payerName ?? "";
  const byCorp = (r: { corporation: string }) => r.corporation;
  const byBroker = (r: { broker: string }) => r.broker;
  const byEntity = (r: { entityName: string }) => r.entityName;
  const form3921EventDates = (r: { dateGranted?: string; dateExercised?: string }): EventDateKey => ({
    dateGranted: r.dateGranted,
    dateExercised: r.dateExercised,
  });

  const reconcileCapitalLots = (): CapitalLot[] => {
    const keptLots = new Set([
      ...run(
        records.capitalLots.filter((r) => r.source !== "crypto"),
        "Form 1099-B",
        byBroker,
        byOwner,
      ),
      ...run(
        records.capitalLots.filter((r) => r.source === "crypto"),
        "Form 1099-DA",
        byBroker,
        byOwner,
      ),
    ]);
    return records.capitalLots.filter((r) => keptLots.has(r));
  };
  const k1Details = records.scheduleK1Details ? run(records.scheduleK1Details, "Schedule K-1", byEntity, byOwner) : undefined;

  return {
    w2s: run(records.w2s, "Form W-2", (r) => r.employer, byOwner),
    form1099Ints: run(records.form1099Ints, "Form 1099-INT", byPayer, byOwner),
    form1099Divs: run(records.form1099Divs, "Form 1099-DIV", byPayer, byOwner),
    form1099Rs: run(records.form1099Rs, "Form 1099-R", byPayer, byOwner),
    form1099Necs: run(records.form1099Necs, "Form 1099-NEC", byPayer, byOwner),
    form1099Miscs: run(records.form1099Miscs, "Form 1099-MISC", byPayer, byOwner),
    form3921s: run(records.form3921s, "Form 3921", byCorp, undefined, form3921EventDates),
    form3922s: run(records.form3922s, "Form 3922", byCorp),
    form1098s: run(records.form1098s, "Form 1098", (r) => r.lender),
    form1099Gs: run(records.form1099Gs, "Form 1099-G", byPayerName, byOwner),
    form1099Ks: run(records.form1099Ks, "Form 1099-K", byPayerName, byOwner),
    formW2Gs: run(records.formW2Gs, "Form W-2G", byPayerName, byOwner),
    form1098Es: run(records.form1098Es, "Form 1098-E", (r) => r.lenderName ?? "", byOwner),
    form1099Qs: run(records.form1099Qs, "Form 1099-Q", byPayerName, byOwner),
    form1099SAs: run(records.form1099SAs, "Form 1099-SA", byPayerName, byOwner),
    ssa1099s: run(
      records.ssa1099s,
      "Form SSA-1099",
      () => "SSA",
      (r) => r.recipient,
    ),
    form1095As: run(records.form1095As, "Form 1095-A", (r) => r.marketplaceIdentifier?.trim() || "Marketplace"),
    form1098Ts: run(records.form1098Ts, "Form 1098-T", (r) => r.institution),
    form1099Ltcs: run(records.form1099Ltcs, "Form 1099-LTC", byPayer),
    form1099Cs: run(records.form1099Cs, "Form 1099-C", (r) => r.creditor),
    scheduleK1s: run(records.scheduleK1s, "Schedule K-1", byEntity, byOwner),
    ...(k1Details ? { scheduleK1Details: k1Details } : {}),
    capitalLots: reconcileCapitalLots(),
    supersededCount,
    warnings,
  };
}
