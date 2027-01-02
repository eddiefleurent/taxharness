import { randomUUID } from "node:crypto";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { removeHubCommitJournal, stageHubCommitJournal } from "./commit-journal.js";
import { type StoreResult, syncDir } from "./fs-safe.js";
import {
  HUB_INDEX_FILE,
  type HubHousehold,
  type HubIndex,
  type HubReturn,
  type HubStatus,
  LabelSchema,
  readHubIndex,
  validHubIndex,
} from "./hub-index.js";
import { assertValidHubReturnInput, HubInputInvalidError } from "./hub-input.js";
import {
  findHousehold,
  findReturn,
  HubNotFoundError,
  type HubReturnView,
  HubRuleError,
  hubRoot,
  loadIndex,
  mutateHub,
  newId,
  returnState,
  withHubLock,
  withHubReadRecovery,
  workspaceRef,
  writeIndex,
} from "./hub-storage.js";
import { inputAfterEdit } from "./return-edits.js";
import { appendWorkspaceEditUnlocked, readRevision } from "./revisions.js";
import { readEffectiveRevisionInputUnlocked } from "./sidecar-store.js";
import {
  initWorkspaceEntry,
  listRevisionNumbers,
  readHead,
  readRevisionBase,
  resolveWorkspaceRef,
  type WorkspaceRef,
  withLock,
  withWorkspaceLock,
  withWorkspaceReadRecovery,
  workspaceState,
} from "./store.js";

export { HUB_INDEX_FILE, HubInputInvalidError, HubNotFoundError, HubRuleError, type HubStatus, LabelSchema, readHubIndex };

type HubHouseholdView = HubHousehold & { returns: HubReturnView[] };
type HubListing = { revision: number; households: HubHouseholdView[] };

export const hubWorkspaceRef = (rawRoot: string, id: string): WorkspaceRef => workspaceRef(hubRoot(rawRoot, false), id);

export function listHub(rawRoot: string, options: { includeArchived?: boolean } = {}): HubListing {
  return withHubReadRecovery(rawRoot, false, (root) => {
    const index = loadIndex(root);
    const visible = (archivedAt: string | undefined) => options.includeArchived === true || archivedAt === undefined;
    const households = index.households
      .filter((household) => visible(household.archivedAt))
      .map((household) => ({
        ...household,
        returns: index.returns
          .filter((entry) => entry.householdId === household.id && visible(entry.archivedAt))
          .sort((a, b) => b.taxYear - a.taxYear || a.createdAt.localeCompare(b.createdAt) || a.workspaceId.localeCompare(b.workspaceId))
          .map((entry) => ({ ...entry, state: returnState(root, entry.workspaceId) })),
      }))
      .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
    return { revision: index.revision, households };
  });
}

export const readHubIndexAt = (rawRoot: string): HubIndex => withHubReadRecovery(rawRoot, false, loadIndex);

export function createHousehold(rawRoot: string, label: string, now: string): HubHousehold {
  return mutateHub(rawRoot, (index) => {
    const household: HubHousehold = { id: newId("h", index), label, createdAt: now };
    index.households.push(household);
    return { next: index, value: household };
  });
}

export function renameHousehold(rawRoot: string, id: string, label: string): HubHousehold {
  return mutateHub(rawRoot, (index) => {
    const household = findHousehold(index, id);
    household.label = label;
    return { next: index, value: household };
  });
}

interface CreateHubReturnRequest {
  householdId: string;
  taxYear: number;
  label: string;
  input: Record<string, unknown>;
  status?: HubStatus;
  rolledForwardFrom?: string;
  amendedFrom?: string;
  rolloverBasis?: HubReturn["rolloverBasis"];
  beforePublish?: (target: WorkspaceRef) => void;
  now: string;
}

type CreateHouseholdWithReturnRequest = Omit<CreateHubReturnRequest, "householdId"> & { householdLabel: string };

function buildHubReturnEntry(index: HubIndex, householdId: string, request: Omit<CreateHubReturnRequest, "householdId">): HubReturn {
  const entry: HubReturn = {
    workspaceId: newId(`r${request.taxYear}`, index),
    householdId,
    taxYear: request.taxYear,
    label: request.label,
    status: request.status ?? "draft",
    createdAt: request.now,
    updatedAt: request.now,
    revision: 1,
  };
  if (request.rolledForwardFrom !== undefined) entry.rolledForwardFrom = request.rolledForwardFrom;
  if (request.amendedFrom !== undefined) entry.amendedFrom = request.amendedFrom;
  if (request.rolloverBasis !== undefined) entry.rolloverBasis = request.rolloverBasis;
  return entry;
}

function stageNewHubReturn(
  index: HubIndex,
  root: string,
  householdId: string,
  request: Omit<CreateHubReturnRequest, "householdId">,
): { next: HubIndex; entry: HubReturn } {
  const entry = buildHubReturnEntry(index, householdId, request);
  const next = { ...index, returns: [...index.returns, entry] };
  const checked = validHubIndex(next);
  if (!checked.ok) throw new HubRuleError(checked.error);
  initWorkspaceEntry(
    workspaceRef(root, entry.workspaceId),
    { parent: null, op: "init", changes: [], input: request.input, createdAt: request.now },
    request.beforePublish,
  );
  return { next, entry };
}

export function createHubReturn(rawRoot: string, request: CreateHubReturnRequest): HubReturn {
  return mutateHub(rawRoot, (index, root) => {
    findHousehold(index, request.householdId);
    const { next, entry } = stageNewHubReturn(index, root, request.householdId, request);
    return { next, value: entry };
  });
}

export function createHouseholdWithReturn(
  rawRoot: string,
  request: CreateHouseholdWithReturnRequest,
): { householdId: string; entry: HubReturn } {
  return mutateHub(rawRoot, (index, root) => {
    const household: HubHousehold = { id: newId("h", index), label: request.householdLabel, createdAt: request.now };
    const { next, entry } = stageNewHubReturn({ ...index, households: [...index.households, household] }, root, household.id, request);
    return { next, value: { householdId: household.id, entry } };
  });
}
type HubReturnPatch = { label?: string; status?: HubStatus; archived?: boolean };

export class FiledAutosaveError extends Error {}
type HubPatchResult = { entry: HubReturn; head: number; adjusted?: boolean };
interface PatchHubReturnRequest {
  expectedRevision?: number;
  patch?: HubReturnPatch;
  input?: { expectedHead: number; automatic?: boolean | undefined; value: Record<string, unknown> };
  beforeIndexWrite?: () => void;
  now: string;
}

function applyReturnMetadataPatch(entry: HubReturn, patch: HubReturnPatch | undefined, now: string): boolean {
  if (!patch || !Object.values(patch).some((value) => value !== undefined)) return false;
  if (patch.label !== undefined) entry.label = patch.label;
  if (patch.status !== undefined) entry.status = patch.status;
  if (patch.archived === true && entry.archivedAt === undefined) entry.archivedAt = now;
  if (patch.archived === false) delete entry.archivedAt;
  entry.updatedAt = now;
  entry.revision += 1;
  return true;
}

export function updateHubReturn(rawRoot: string, id: string, expectedRevision: number, patch: HubReturnPatch, now: string): HubReturn {
  return mutateHub(rawRoot, (index) => {
    const entry = findReturn(index, id, expectedRevision);
    if (!applyReturnMetadataPatch(entry, patch, now)) {
      entry.updatedAt = now;
      entry.revision += 1;
    }
    return { next: index, value: entry };
  });
}
export function patchHubReturn(rawRoot: string, id: string, request: PatchHubReturnRequest): HubPatchResult {
  return withHubLock(rawRoot, (root) => {
    const current = loadIndex(root);
    const next = structuredClone(current);
    const entry = findReturn(next, id, request.expectedRevision);
    const ref = resolveWorkspaceRef(id, root);
    if (!ref.ok || workspaceState(ref.value) !== "workspace") throw new HubNotFoundError("Return workspace is missing or corrupted.");
    if (entry.status === "filed" && request.input?.automatic) throw new FiledAutosaveError();
    if (request.input !== undefined) assertValidHubReturnInput(request.input.value, entry.taxYear);
    const metadataChanged = applyReturnMetadataPatch(entry, request.patch, request.now);
    if (request.input !== undefined) entry.updatedAt = request.now;
    const willWriteIndex = metadataChanged || request.input !== undefined;
    if (willWriteIndex) {
      const checked = validHubIndex({ ...next, revision: current.revision + 1 });
      if (!checked.ok) throw new HubRuleError(checked.error);
    }
    let head: number;
    let adjusted = false;
    let journalStaged = false;
    if (request.input !== undefined) {
      const { expectedHead, value } = request.input;
      const record = withLock(ref.value, expectedHead, () => {
        const previous = readRevision(ref.value, expectedHead);
        if (!previous.ok) throw new HubNotFoundError(previous.error);
        const nextInput = inputAfterEdit(previous.value.input, value);
        const targetHead = (listRevisionNumbers(ref.value).at(-1) ?? 0) + 1;
        const commitId = randomUUID();
        stageHubCommitJournal(root, id, targetHead, entry, commitId);
        journalStaged = true;
        try {
          const edit = { parent: expectedHead, op: "edit" as const, changes: [], input: nextInput, createdAt: request.now };
          return appendWorkspaceEditUnlocked(ref.value, previous.value, { ...edit, hubCommitId: commitId });
        } catch (err) {
          const currentHead = readHead(ref.value);
          if (!currentHead.ok || currentHead.value.head !== targetHead) removeHubCommitJournal(root);
          throw err;
        }
      });
      head = record.revision;
      adjusted = record.input !== value;
    } else {
      const currentHead = readHead(ref.value);
      if (!currentHead.ok) throw new HubNotFoundError(currentHead.error);
      head = currentHead.value.head;
    }
    request.beforeIndexWrite?.();
    if (willWriteIndex) writeIndex(root, { ...next, revision: current.revision + 1 });
    if (journalStaged) removeHubCommitJournal(root);
    return { entry, head, ...(adjusted && { adjusted }) };
  });
}

export function deleteHubReturn(rawRoot: string, id: string, expectedRevision: number): void {
  withHubLock(rawRoot, (root) => {
    const index = loadIndex(root);
    findReturn(index, id, expectedRevision);
    if (index.returns.some((entry) => entry.rolledForwardFrom === id || entry.amendedFrom === id)) {
      throw new HubRuleError("Return has rolled-forward or amended children; delete or archive them first.");
    }
    const ref = workspaceRef(root, id);
    const state = workspaceState(ref);
    if (state === "foreign") throw new HubRuleError("Return directory is not a TaxHarness workspace.");
    const nextIndex = { ...index, revision: index.revision + 1, returns: index.returns.filter((entry) => entry.workspaceId !== id) };
    if (state === "missing") {
      writeIndex(root, nextIndex);
      return;
    }
    withWorkspaceLock(
      ref,
      () => {
        const trash = join(root, `.trash-${process.pid}-${randomUUID()}.${id}`);
        renameSync(ref.dir, trash);
        syncDir(root);
        try {
          writeIndex(root, nextIndex);
        } catch (err) {
          renameSync(trash, ref.dir);
          syncDir(root);
          throw err;
        }
        rmSync(trash, { recursive: true, force: true });
        syncDir(root);
      },
      { recover: false },
    );
  });
}

type HubReturnInput = ReturnType<typeof readEffectiveRevisionInputUnlocked> & {
  entry: HubReturn;
  head: number;
  ref: WorkspaceRef;
  parent: number | null;
};

export function readHubReturnInput(rawRoot: string, id: string): StoreResult<HubReturnInput> {
  return withHubReadRecovery(rawRoot, true, (root) => {
    const entry = loadIndex(root).returns.find((candidate) => candidate.workspaceId === id);
    if (!entry) return { ok: false, error: "Return not found." };
    const ref = resolveWorkspaceRef(id, root);
    if (!ref.ok || workspaceState(ref.value) !== "workspace") return { ok: false, error: "Return workspace is missing or corrupted." };
    return withWorkspaceReadRecovery(ref.value, () => {
      const head = readHead(ref.value);
      if (!head.ok) return head;
      const revision = readRevisionBase(ref.value, head.value.head);
      if (!revision.ok) return revision;
      const effective = readEffectiveRevisionInputUnlocked(ref.value, revision.value);
      return { ok: true, value: { entry, head: head.value.head, ref: ref.value, parent: revision.value.parent, ...effective } };
    });
  });
}

export function saveHubReturnInput(rawRoot: string, id: string, expectedHead: number, input: Record<string, unknown>, now: string): number {
  return patchHubReturn(rawRoot, id, { input: { expectedHead, value: input }, now }).head;
}
