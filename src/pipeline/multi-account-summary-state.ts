import { formatUsd, sumSafeCents } from "../tax/core/money.js";
import type { Form1099Div, Form1099Int } from "../tax/core/schemas.js";

type AdditionalStateRow = NonNullable<Form1099Int["additionalStates"]>[number];

import type { RecordDocIdSets, RecordDocIds, RecordIdentities, RecordOwners } from "./types.js";

interface SummaryStateWithholdingDelta {
  state: string;
  cents: number;
}

interface SummaryStateWithholdingConflict {
  state: string;
  summaryCents: number;
  accountCents: number;
}

interface SummaryStateWithholdingResidualEvent {
  kind: "residual";
  form: "1099_int" | "1099_div";
  payer: string;
  docId: string;
  summaryRecord: object;
  residualRecords: readonly object[];
  deltas: readonly SummaryStateWithholdingDelta[];
}

interface SummaryStateWithholdingConflictEvent {
  kind: "conflict";
  form: "1099_int" | "1099_div";
  payer: string;
  docId: string;
  summaryRecord: object;
  conflicts: readonly SummaryStateWithholdingConflict[];
}

export type SummaryStateWithholdingEvent = SummaryStateWithholdingResidualEvent | SummaryStateWithholdingConflictEvent;

export interface StateWithholdingRecordLike {
  state?: string | undefined;
  additionalStates?: readonly AdditionalStateRow[] | undefined;
}

const MAX_ADDITIONAL_STATES = 4;

const normalizeStateCode = (state?: string): string => (state ?? "").trim().toUpperCase();

function primaryStateOf(record: object): string {
  if ("stateCode" in record && typeof record.stateCode === "string" && record.stateCode.trim() !== "") {
    return normalizeStateCode(record.stateCode);
  }
  if ("state" in record && typeof record.state === "string" && record.state.trim() !== "") {
    return normalizeStateCode(record.state);
  }
  return "";
}

function addStateCents(map: Map<string, number>, state: string, cents: number): void {
  if (cents <= 0) return;
  const prev = map.get(state) ?? 0;
  map.set(state, sumSafeCents([prev, cents]));
}

export function stateWithholdingMap<T extends StateWithholdingRecordLike>(
  record: T,
  primaryWithheldOf: (r: T) => number | undefined,
): Map<string, number> {
  const totals = new Map<string, number>();
  const primaryCents = primaryWithheldOf(record) ?? 0;
  if (primaryCents > 0) {
    addStateCents(totals, primaryStateOf(record), primaryCents);
  }
  for (const entry of record.additionalStates ?? []) {
    if (entry.withheldCents > 0) {
      addStateCents(totals, normalizeStateCode(entry.state), entry.withheldCents);
    }
  }
  return totals;
}

function poolStateWithholdingMap<T extends StateWithholdingRecordLike>(
  records: readonly T[],
  primaryWithheldOf: (r: T) => number | undefined,
): Map<string, number> {
  const pooled = new Map<string, number>();
  for (const record of records) {
    for (const [state, cents] of stateWithholdingMap(record, primaryWithheldOf)) {
      addStateCents(pooled, state, cents);
    }
  }
  return pooled;
}

export function coversStateWithholding(rich: ReadonlyMap<string, number>, poor: ReadonlyMap<string, number>): boolean {
  for (const [state, cents] of poor) {
    if (cents <= 0) continue;
    if ((rich.get(state) ?? 0) !== cents) return false;
  }
  return true;
}

function sortedDeltaEntries(deltas: ReadonlyMap<string, number>): SummaryStateWithholdingDelta[] {
  return [...deltas.entries()]
    .filter(([, cents]) => cents > 0)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([state, cents]) => ({ state, cents }));
}

interface ResidualStateSlice {
  state?: string;
  primaryCents: number;
  additionalStates?: AdditionalStateRow[];
}

function partitionDeltaSlices(deltas: ReadonlyMap<string, number>): ResidualStateSlice[] {
  const entries = sortedDeltaEntries(deltas);
  const slices: ResidualStateSlice[] = [];
  let index = 0;
  while (index < entries.length) {
    const primary = entries[index];
    if (!primary) break;
    index += 1;
    const extras: AdditionalStateRow[] = [];
    while (index < entries.length && extras.length < MAX_ADDITIONAL_STATES) {
      const next = entries[index];
      if (!next) break;
      extras.push({ state: next.state, withheldCents: next.cents });
      index += 1;
    }
    slices.push({
      ...(primary.state !== "" ? { state: primary.state } : {}),
      primaryCents: primary.cents,
      ...(extras.length > 0 ? { additionalStates: extras } : {}),
    });
  }
  return slices;
}

function residualId(sourceId: string, sliceIndex: number): string {
  const base = `${sourceId}:state-withholding`;
  return sliceIndex === 0 ? base : `${base}:${sliceIndex + 1}`;
}

export function buildIntResidualRecords(source: Form1099Int, payer: string, deltas: ReadonlyMap<string, number>): Form1099Int[] {
  return partitionDeltaSlices(deltas).map((slice, index) => ({
    id: residualId(source.id, index),
    payer,
    ...(source.owner !== undefined ? { owner: source.owner } : {}),
    box1InterestCents: 0,
    box3UsTreasuryInterestCents: 0,
    box4FedWithheldCents: 0,
    box8TaxExemptInterestCents: 0,
    box17StateWithholdingCents: slice.primaryCents,
    ...(slice.state !== undefined ? { state: slice.state } : {}),
    ...(slice.additionalStates !== undefined ? { additionalStates: slice.additionalStates } : {}),
  }));
}

export function buildDivResidualRecords(source: Form1099Div, payer: string, deltas: ReadonlyMap<string, number>): Form1099Div[] {
  return partitionDeltaSlices(deltas).map((slice, index) => ({
    id: residualId(source.id, index),
    payer,
    ...(source.owner !== undefined ? { owner: source.owner } : {}),
    box1aOrdinaryDividendsCents: 0,
    box1bQualifiedDividendsCents: 0,
    box2aCapitalGainDistCents: 0,
    box4FedWithheldCents: 0,
    section199aDividendsCents: 0,
    box7ForeignTaxPaidCents: 0,
    exemptInterestDividendsCents: 0,
    box13SpecifiedPrivateActivityBondInterestCents: 0,
    usTreasuryDividendCents: 0,
    box16StateWithholdingCents: slice.primaryCents,
    ...(slice.state !== undefined ? { state: slice.state } : {}),
    ...(slice.additionalStates !== undefined ? { additionalStates: slice.additionalStates } : {}),
  }));
}

const formLabel = (form: "1099_int" | "1099_div"): string => (form === "1099_int" ? "Form 1099-INT" : "Form 1099-DIV");
const stateLabel = (state: string): string => (state === "" ? "unattributed state" : state);

export function summaryStateWithholdingWarnings(
  events: readonly SummaryStateWithholdingEvent[],
  nativeSources?: ReadonlyMap<object, { documentIndex: number; pageIndex: number; kind: string }>,
): Array<{ filename: string; message: string }> {
  return events.map((event) => {
    const source = nativeSources?.get(event.summaryRecord);
    const filename = source ? `Document ${source.documentIndex}` : event.docId || formLabel(event.form);
    const label = formLabel(event.form);
    if (event.kind === "residual") {
      const detail = event.deltas.map((d) => `${stateLabel(d.state)} ${formatUsd(d.cents)}`).join(", ");
      return {
        filename,
        message:
          `Consolidated ${label} summary for ${event.payer} matched individual account federal totals and was dropped as a federal duplicate; ` +
          `unmatched state withholding (${detail}) was preserved in a zero-federal residual record. Verify state withholding totals before filing.`,
      };
    }
    const detail = event.conflicts
      .map((c) => `${stateLabel(c.state)} summary ${formatUsd(c.summaryCents)} vs accounts ${formatUsd(c.accountCents)}`)
      .join(", ");
    return {
      filename,
      message:
        `Consolidated ${label} summary for ${event.payer} matched federal totals and was dropped because its federal income was already counted. State withholding conflicts across records ` +
        `(${detail}). Account amounts were retained for disputed states. Verify withholding before filing.`,
    };
  });
}

interface ReconcileMatchedSummariesInput<T extends StateWithholdingRecordLike & { id: string; payer: string }> {
  form: "1099_int" | "1099_div";
  docId: string;
  matches: readonly T[];
  distinctPool: readonly T[];
  primaryWithheldOf: (r: T) => number | undefined;
  buildResiduals: (source: T, payer: string, deltas: ReadonlyMap<string, number>) => T[];
  isPlaceholderPayer: (payer: string) => boolean;
  identities?: RecordIdentities;
  docIds?: RecordDocIds;
  recordOwners?: RecordOwners;
  docIdSets?: RecordDocIdSets;
  events?: SummaryStateWithholdingEvent[];
  replacements: Map<T, T[]>;
}

function propagateResidualMeta(
  source: object,
  residuals: readonly object[],
  docId: string,
  identities?: RecordIdentities,
  docIds?: RecordDocIds,
  recordOwners?: RecordOwners,
  docIdSets?: RecordDocIdSets,
): void {
  const srcIdentity = identities?.get(source);
  const srcDocId = docIds?.get(source) ?? docId;
  const srcOwner = recordOwners?.get(source);
  const srcDocSet = docIdSets?.get(source);
  for (const residual of residuals) {
    if (identities && srcIdentity !== undefined) identities.set(residual, srcIdentity);
    if (docIds && srcDocId) docIds.set(residual, srcDocId);
    if (recordOwners && srcOwner !== undefined) recordOwners.set(residual, srcOwner);
    if (docIdSets) {
      const merged = new Set<string>(srcDocSet ?? []);
      if (srcDocId) merged.add(srcDocId);
      if (merged.size > 0) docIdSets.set(residual, merged);
    }
  }
}

function pickCanonicalPayer<T extends { payer: string }>(
  preferred: string,
  pool: readonly T[],
  isPlaceholderPayer: (payer: string) => boolean,
): string {
  if (!isPlaceholderPayer(preferred)) return preferred;
  const named = pool.map((r) => r.payer).filter((p) => !isPlaceholderPayer(p));
  named.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return named[0] ?? preferred;
}

function pickDeterministicSummary<T extends { id: string; payer: string }>(
  candidates: readonly T[],
  isPlaceholderPayer: (payer: string) => boolean,
): T | undefined {
  const sorted = [...candidates].sort((a, b) => {
    const placeholderDiff = Number(isPlaceholderPayer(a.payer)) - Number(isPlaceholderPayer(b.payer));
    if (placeholderDiff !== 0) return placeholderDiff;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return sorted[0];
}

export function reconcileMatchedSummaries<T extends StateWithholdingRecordLike & { id: string; payer: string }>(
  input: ReconcileMatchedSummariesInput<T>,
): void {
  const {
    form,
    docId,
    matches,
    distinctPool,
    primaryWithheldOf,
    buildResiduals,
    isPlaceholderPayer,
    identities,
    docIds,
    recordOwners,
    docIdSets,
    events,
    replacements,
  } = input;
  const stateMapOf = (r: T) => stateWithholdingMap(r, primaryWithheldOf);
  const poolStateMap = poolStateWithholdingMap(distinctPool, primaryWithheldOf);
  const bestMatch = pickDeterministicSummary(matches, isPlaceholderPayer);
  if (!bestMatch) return;
  const canonicalPayer = pickCanonicalPayer(bestMatch.payer, distinctPool, isPlaceholderPayer);
  const amounts = new Map<string, Set<number>>();
  for (const match of matches) {
    for (const [state, cents] of stateMapOf(match)) {
      const values = amounts.get(state) ?? new Set<number>();
      values.add(cents);
      amounts.set(state, values);
    }
  }
  const conflicts: SummaryStateWithholdingConflict[] = [];
  const deltas = new Map<string, number>();
  for (const [state, values] of amounts) {
    const accountCents = poolStateMap.get(state) ?? 0;
    for (const summaryCents of values) {
      if (values.size > 1 || summaryCents < accountCents) {
        conflicts.push({ state, summaryCents, accountCents });
      } else if (summaryCents > accountCents) {
        deltas.set(state, sumSafeCents([summaryCents, -accountCents]));
      }
    }
  }
  if (conflicts.length) {
    events?.push({ kind: "conflict", form, payer: canonicalPayer, docId, summaryRecord: bestMatch, conflicts });
  }
  if (deltas.size) {
    const residuals = buildResiduals(bestMatch, canonicalPayer, deltas);
    propagateResidualMeta(bestMatch, residuals, docId, identities, docIds, recordOwners, docIdSets);
    replacements.set(bestMatch, residuals);
    events?.push({
      kind: "residual",
      form,
      payer: canonicalPayer,
      docId,
      summaryRecord: bestMatch,
      residualRecords: residuals,
      deltas: sortedDeltaEntries(deltas),
    });
  }
}
