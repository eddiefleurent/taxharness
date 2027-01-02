import { stripRootSchema } from "../../pipeline/input/parse-input.js";
import { rollForward } from "../../tax/carryover-ledger.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxYearSchema } from "../../tax/core/schemas.js";
import { FiledPacketDraftSchema, type PacketSafeHarbor, rollForwardFromFiledPacket } from "../../tax/index.js";
import { readPendingHubJournalMeta, readPersistedHubCommitId } from "../../workspace/commit-journal.js";
import { carryForwardConfirmations } from "../../workspace/confirmations.js";
import { isRecord } from "../../workspace/fs-safe.js";
import { HubRuleError, readHubIndexAt } from "../../workspace/hub.js";
import { parseHubReturn } from "../../workspace/hub-index.js";
import { sanitizeStoreError, storeErrorFlags } from "../../workspace/lock.js";
import { inputAfterEdit } from "../../workspace/return-edits.js";
import type { ReturnSnapshot } from "../../workspace/return-snapshot.js";
import {
  appendRevisionUnlocked,
  appendWorkspaceEdit,
  applyEditSidecarCleanup,
  persistableInput,
  type RevisionEntry,
  type RevisionRecord,
  readRevision,
} from "../../workspace/revisions.js";
import {
  readWorkspaceSidecar,
  readWorkspaceSidecarUnlocked,
  type WorkspaceSidecar,
  withSidecarRollback,
} from "../../workspace/sidecar-store.js";
import {
  defaultWorkspaceRoot,
  listRevisionNumbers,
  readHead,
  resolveWorkspaceRef,
  WORKSPACE_ID_PATTERN,
  type WorkspaceHead,
  type WorkspaceRef,
  withLock,
  withWorkspaceReadRecovery,
  workspaceState,
} from "../../workspace/store.js";
import { carryForwardProvenance, type SubmittedProvenanceEntry } from "../../workspace/submitted-provenance.js";
import { same } from "../../workspace/three-way-merge.js";
import { readLocalTaxInputFile } from "../io/local-input.js";
import { evaluateWorkspaceInput, type WorkspaceEvaluation } from "./eval.js";
import { validationFailureExtra } from "./patch-diagnostics.js";

export interface WorkspaceLoadedState {
  ref: WorkspaceRef;
  head: WorkspaceHead;
  record: RevisionRecord;
}

export { appendWorkspaceEdit, inputAfterEdit };

export type SidecarUpdater = (current: WorkspaceSidecar, nextRevision?: number) => WorkspaceSidecar;

export function normalizeWorkspaceInput(input: Record<string, unknown>, data: TaxReturnInput): Record<string, unknown> {
  const stripped = persistableInput(stripRootSchema(input));
  if (
    stripped.taxYear === data.taxYear &&
    stripped.filingStatus === data.filingStatus &&
    stripped.state === data.state &&
    stripped.roundingMode === data.roundingMode
  ) {
    return stripped;
  }
  return { ...stripped, taxYear: data.taxYear, filingStatus: data.filingStatus, state: data.state, roundingMode: data.roundingMode };
}

export const CORRUPT_WORKSPACE_ERROR =
  "Workspace metadata is missing or corrupted; restore workspace.json or inspect the workspace directory.";

export function workspaceHistory(loaded: WorkspaceLoadedState, limit: number) {
  const entries: Array<Record<string, unknown>> = [];
  const visited = new Set<number>();
  let current: RevisionRecord | null = loaded.record;
  let canUndo = false;
  let missingParent: number | null = null;
  while (current && entries.length < limit) {
    visited.add(current.revision);
    entries.push({
      revision: current.revision,
      parent: current.parent,
      op: current.op,
      createdAt: current.createdAt,
      changes: current.changes,
    });
    if (current.parent === null) break;
    if (visited.has(current.parent)) {
      missingParent = current.parent;
      break;
    }
    const parent = readRevision(loaded.ref, current.parent);
    if (entries.length === 1) canUndo = parent.ok;
    if (!parent.ok) {
      missingParent = current.parent;
      break;
    }
    if (entries.length >= limit) break;
    current = parent.value;
  }
  return { entries, canUndo, missingParent };
}

const HUB_RETURN_ID_PATTERN = /^r\d{4}-[0-9a-f]{12}$/;
const HUB_TAX_YEAR_ERROR = "Cannot change taxYear on a hub-indexed workspace; create a new return instead.";

type HubTaxYearEditGuard = { ok: true } | { ok: false; error: string; extra?: Record<string, unknown> };

export function guardHubTaxYearEdit(root: string, ref: WorkspaceRef, currentTaxYear: unknown, nextTaxYear: number): HubTaxYearEditGuard {
  if (!WORKSPACE_ID_PATTERN.test(ref.id)) return { ok: true };
  const expected = resolveWorkspaceRef(ref.id, root);
  if (!expected.ok || expected.value.dir !== ref.dir) return { ok: true };
  try {
    const entry = readHubIndexAt(root).returns.find((candidate) => candidate.workspaceId === ref.id);
    if (entry !== undefined && nextTaxYear !== entry.taxYear) return { ok: false, error: HUB_TAX_YEAR_ERROR };
    return { ok: true };
  } catch (err) {
    const journal = readPendingHubJournalMeta(root, parseHubReturn);
    const isHubCandidate =
      HUB_RETURN_ID_PATTERN.test(ref.id) ||
      readPersistedHubCommitId(ref.dir) !== undefined ||
      (journal.state === "pending" && journal.workspaceId === ref.id);
    if (!isHubCandidate) return { ok: true };
    const changingYear = nextTaxYear !== currentTaxYear;
    const blocksLegacyJournal =
      journal.state === "unreadable" || (journal.state === "pending" && journal.legacy && journal.workspaceId === ref.id);
    if (!changingYear && !blocksLegacyJournal) return { ok: true };
    return { ok: false, error: err instanceof HubRuleError ? err.message : sanitizeStoreError(err), extra: storeErrorFlags(err) };
  }
}

export function resolveExistingWorkspaceRef(raw: unknown, root: string): { ok: true; ref: WorkspaceRef } | { ok: false; error: string } {
  const ref = resolveWorkspaceRef(raw, root);
  if (!ref.ok) return ref;
  const state = workspaceState(ref.value);
  if (state === "corrupt") return { ok: false, error: CORRUPT_WORKSPACE_ERROR };
  if (state === "foreign") return { ok: false, error: "Path exists and is not a TaxHarness workspace; choose an empty or new directory." };
  if (state !== "workspace") {
    return { ok: false, error: "Workspace not found; create it with taxharness_workspace_open." };
  }
  return { ok: true, ref: ref.value };
}

export function loadWorkspaceState(raw: unknown, root: string): { ok: true; loaded: WorkspaceLoadedState } | { ok: false; error: string } {
  const resolved = resolveExistingWorkspaceRef(raw, root);
  if (!resolved.ok) return resolved;
  return withWorkspaceReadRecovery(resolved.ref, () => {
    const head = readHead(resolved.ref);
    if (!head.ok) return head;
    const record = readRevision(resolved.ref, head.value.head);
    if (!record.ok) return record;
    return { ok: true, loaded: { ref: resolved.ref, head: head.value, record: record.value } };
  });
}

export function checkExpectedRevision(expected: unknown, actual: number): { error: string; extra?: Record<string, unknown> } | null {
  if (expected === undefined) return null;
  if (typeof expected !== "number" || !Number.isInteger(expected)) return { error: "expectedRevision must be an integer." };
  if (expected !== actual)
    return { error: "Workspace is not at expectedRevision; read status and retry.", extra: { revision: actual, conflict: true } };
  return null;
}

export function loadWorkspaceBaseline(
  args: Record<string, unknown>,
  altKey: string,
  root = defaultWorkspaceRoot(),
): { ok: true; loaded: WorkspaceLoadedState | null } | { ok: false; error: string; extra?: Record<string, unknown> } {
  if (args.expectedRevision !== undefined && args.workspace === undefined) {
    return { ok: false, error: "expectedRevision requires workspace." };
  }
  if (args.workspace === undefined) return { ok: true, loaded: null };
  if (args[altKey] !== undefined) {
    return { ok: false, error: `Provide either ${altKey} or workspace, not both.` };
  }
  if (args.expectedRevision !== undefined && (typeof args.expectedRevision !== "number" || !Number.isInteger(args.expectedRevision))) {
    return { ok: false, error: "expectedRevision must be an integer." };
  }
  const loaded = loadWorkspaceState(args.workspace, root);
  if (!loaded.ok) return { ok: false, error: loaded.error };
  const revError = checkExpectedRevision(args.expectedRevision, loaded.loaded.head.head);
  if (revError) return { ok: false, ...revError };
  return { ok: true, loaded: loaded.loaded };
}

type CommitSidecarResult =
  { ok: true; record?: RevisionRecord; sidecar?: WorkspaceSidecar } | { ok: false; error: string; extra?: Record<string, unknown> };

export function commitRevisionWithSidecar(
  ref: WorkspaceRef,
  expected: number,
  entry: RevisionEntry | null,
  updateSidecar?: SidecarUpdater,
): CommitSidecarResult {
  try {
    return withLock<CommitSidecarResult>(ref, expected, () => {
      const current = readWorkspaceSidecarUnlocked(ref);
      if (!current.ok) return { ok: false, error: current.error };
      const append = (sidecar: WorkspaceSidecar): CommitSidecarResult => ({
        ok: true,
        sidecar,
        ...(entry ? { record: appendRevisionUnlocked(ref, entry) } : {}),
      });
      const nextRevision = entry ? (listRevisionNumbers(ref).at(-1) ?? 0) + 1 : expected;
      const committed = updateSidecar
        ? withSidecarRollback(ref, updateSidecar(current.value, nextRevision), append, nextRevision)
        : append(current.value);
      if (committed.ok && entry) {
        const latest = readWorkspaceSidecarUnlocked(ref);
        if (latest.ok) return { ...committed, sidecar: latest.value };
      }
      return committed;
    });
  } catch (err) {
    return { ok: false, error: sanitizeStoreError(err), extra: storeErrorFlags(err) };
  }
}

export function commitWorkspaceRevision(
  loaded: WorkspaceLoadedState,
  nextInput: Record<string, unknown>,
  changes: unknown[],
  now: () => string = () => new Date().toISOString(),
  submittedProvenance?: readonly SubmittedProvenanceEntry[],
  updateSidecar?: SidecarUpdater,
): { ok: true; workspace: string; revision: number } | { ok: false; error: string; extra?: Record<string, unknown> } {
  const candidate = inputAfterEdit(loaded.record.input, nextInput);
  const evaluated = evaluateWorkspaceInput(candidate);
  if (!evaluated.ok) {
    return {
      ok: false,
      error: "Merged TaxReturnInput is invalid; workspace unchanged.",
      extra: validationFailureExtra(evaluated.issues, loaded.head.head),
    };
  }
  const normalized = inputAfterEdit(loaded.record.input, normalizeWorkspaceInput(candidate, evaluated.evaluation.data));
  const inputUnchanged = same(loaded.record.input, normalized);
  if (inputUnchanged && !updateSidecar) {
    return { ok: true, workspace: loaded.ref.id, revision: loaded.head.head };
  }
  const entry: RevisionEntry | null = inputUnchanged
    ? null
    : (() => {
        const confirmations = carryForwardConfirmations(loaded.record.confirmations, normalized);
        const provenance = carryForwardProvenance(submittedProvenance ?? loaded.record.submittedProvenance, normalized);
        return {
          parent: loaded.head.head,
          op: "edit",
          changes,
          input: normalized,
          ...(confirmations ? { confirmations } : {}),
          ...(provenance ? { submittedProvenance: provenance } : {}),
          createdAt: now(),
        };
      })();
  if (updateSidecar) {
    const combinedUpdater: SidecarUpdater = (current, nextRevision) =>
      updateSidecar(inputUnchanged ? current : applyEditSidecarCleanup(current, loaded.record.input, normalized).sidecar, nextRevision);
    const committed = commitRevisionWithSidecar(loaded.ref, loaded.head.head, entry, combinedUpdater);
    if (!committed.ok) {
      return { ok: false, error: committed.error, extra: { revision: loaded.head.head, ...(committed.extra ?? {}) } };
    }
    return { ok: true, workspace: loaded.ref.id, revision: committed.record?.revision ?? loaded.head.head };
  }
  if (!entry) return { ok: true, workspace: loaded.ref.id, revision: loaded.head.head };
  try {
    const next = appendWorkspaceEdit(loaded.ref, loaded.head.head, loaded.record, entry);
    return { ok: true, workspace: loaded.ref.id, revision: next.revision };
  } catch (err) {
    return { ok: false, error: sanitizeStoreError(err), extra: { revision: loaded.head.head, ...storeErrorFlags(err) } };
  }
}

export async function resolveInitialWorkspaceInput(
  args: Record<string, unknown>,
  root: string,
  evaluate: (loaded: WorkspaceLoadedState) => WorkspaceEvaluation | null,
): Promise<InitialWorkspaceInput | { ok: false; error: string }> {
  const sources = ["input", "inputPath", "taxYear", "rollForwardFrom", "rollForwardFromPacket"].filter((key) => args[key] !== undefined);
  const packetWithSetup = args.rollForwardFromPacket !== undefined && sources.length === 2 && args.taxYear !== undefined;
  if (sources.length > 1 && !packetWithSetup)
    return {
      ok: false,
      error:
        'Provide only one of input, inputPath, taxYear, rollForwardFrom, or rollForwardFromPacket. Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" } or { workspace: "my-return", input: { taxYear: 2025, filingStatus: "single", state: "none" } }.',
    };
  const setupFields = ["filingStatus", "state", "partYearStates", "roundingMode"];
  if (args.rollForwardFromPacket !== undefined) return rollForwardPacket(args, setupFields);
  if (setupFields.some((field) => args[field] !== undefined) && args.taxYear === undefined)
    return {
      ok: false,
      error:
        'Blank-return setup fields go with taxYear; put them inside input instead. Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" }.',
    };
  if (args.taxYear !== undefined && (args.filingStatus === undefined || (args.state === undefined && args.partYearStates === undefined)))
    return {
      ok: false,
      error:
        'A blank return needs taxYear, filingStatus and state (or partYearStates) together. Pass state: "none" for no state, or partYearStates: [{ state: "CA", residency: "part_year", residentDays: 182 }]. Example: { workspace: "my-return", taxYear: 2025, filingStatus: "single", state: "none" }.',
    };
  if (args.rollForwardFrom !== undefined) {
    const from = loadWorkspaceState(args.rollForwardFrom, root);
    if (!from.ok) return from;
    const sidecar = readWorkspaceSidecar(from.loaded.ref);
    if (!sidecar.ok) return sidecar;
    const previous = evaluate(from.loaded);
    if (!previous?.result || previous.result.invariants.length)
      return { ok: false, error: "Resolve source return calculation errors before rolling forward." };
    try {
      return { ok: true, input: rollForward(previous.result, previous.data) };
    } catch {
      return { ok: false, error: "Unable to roll forward. Check the supported next tax year and carryover amounts." };
    }
  }
  if (args.input !== undefined)
    return isRecord(args.input) ? { ok: true, input: args.input } : { ok: false, error: "input must be an object." };
  if (args.inputPath !== undefined) {
    const read = await readLocalTaxInputFile(args.inputPath);
    if (!read.ok) return read;
    if (!isRecord(read.input)) return { ok: false, error: "inputPath must contain an object." };
    return { ok: true, input: read.input, ...(read.snapshot ? { snapshot: read.snapshot } : {}) };
  }
  if (args.taxYear === undefined) return { ok: true, input: null };
  const blank: Record<string, unknown> = { taxYear: args.taxYear, roundingMode: "wholeDollar" };
  for (const field of setupFields) if (args[field] !== undefined) blank[field] = args[field];
  return { ok: true, input: blank };
}

type InitialWorkspaceInput = {
  ok: true;
  input: Record<string, unknown> | null;
  snapshot?: ReturnSnapshot;
  rollover?: { safeHarbor: PacketSafeHarbor | null; warnings: string[] };
};

function rollForwardPacket(
  args: Record<string, unknown>,
  setupFields: readonly string[],
): InitialWorkspaceInput | { ok: false; error: string } {
  const packet = FiledPacketDraftSchema.safeParse(args.rollForwardFromPacket);
  if (!packet.success || !packet.data.confirmed || packet.data.taxYear === undefined)
    return { ok: false, error: "rollForwardFromPacket must be a confirmed filed packet draft with taxYear." };
  const target = TaxYearSchema.safeParse(args.taxYear ?? packet.data.taxYear + 1);
  if (!target.success) return { ok: false, error: "rollForwardFromPacket needs a supported next tax year." };
  const base: TaxReturnInputDraft = { taxYear: target.data, roundingMode: "cents" };
  for (const field of setupFields) if (args[field] !== undefined) Object.assign(base, { [field]: args[field] });
  try {
    const rolled = rollForwardFromFiledPacket(packet.data, target.data, base);
    return { ok: true, input: rolled.nextInput, rollover: { safeHarbor: rolled.safeHarbor ?? null, warnings: rolled.warnings } };
  } catch {
    return { ok: false, error: "Unable to roll this packet forward. Use the confirmed return from the year before a supported tax year." };
  }
}
