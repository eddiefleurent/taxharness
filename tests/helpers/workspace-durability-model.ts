export const MAX_DURABILITY_REVISIONS = 2;
const MAX_ALLOCATED_REVISIONS = 4;
const MAX_REVIEW_ENTRIES = 2;

export const durabilityActions = [
  "edit",
  "submitReview",
  "resolveReview",
  "undo",
  "redo",
  "hubPatch",
  "hubDelete",
  "crashAt:preHead",
  "crashAt:postHeadPreSidecar",
  "crashAt:postHeadPreIndex",
  "crashAt:postTrashPreIndex",
  "recoverWorkspace",
  "recoverHub",
] as const;
export type DurabilityAction = (typeof durabilityActions)[number];
export type CrashPoint = "preHead" | "postHeadPreSidecar" | "postHeadPreIndex" | "postTrashPreIndex";
export const crashAt = (point: CrashPoint): DurabilityAction => `crashAt:${point}`;

export const durabilityFaults = [
  "deleteRunsWorkspaceRecovery",
  "pruneSkipsSidecarReconcile",
  "noOrphanSweepTrustsRevFile",
  "hubRecoveryRequiresExactHead",
] as const;
export type DurabilityFault = (typeof durabilityFaults)[number];

type OnDiskRevision = { rev: number; parent: number | null; hubCommitId: number | null };
type SidecarReview = { id: number; revision: number | null; resolvedAtRevisions: number[] };
type OracleReview = { id: number; createdRev: number; resolvedRevs: number[] };

export type DurabilityState = {
  onDiskRevs: OnDiskRevision[];
  head: number;
  redo: number[];
  lastHubCommitId: number | null;
  sidecarReviews: SidecarReview[];
  wsJournal: { targetHead: number; sidecarReviews: SidecarReview[] } | null;
  hubJournal: { targetHead: number; metaRev: number; commitId: number } | null;
  hubIndexMetaRev: number;
  indexHasReturn: boolean;
  workspaceDirPresent: boolean;
  trashPresent: boolean;
  deleted: boolean;
  nextReviewId: number;
  oracleParents: Record<number, number | null>;
  oracleReviews: OracleReview[];
  oracleCommittedHubMeta: number;
  oracleDeleted: boolean;
  deleteRanWorkspaceRecovery: boolean;
};

export const initialDurabilityState: DurabilityState = {
  onDiskRevs: [{ rev: 1, parent: null, hubCommitId: null }],
  head: 1,
  redo: [],
  lastHubCommitId: null,
  sidecarReviews: [{ id: 1, revision: 1, resolvedAtRevisions: [] }],
  wsJournal: null,
  hubJournal: null,
  hubIndexMetaRev: 0,
  indexHasReturn: true,
  workspaceDirPresent: true,
  trashPresent: false,
  deleted: false,
  nextReviewId: 2,
  oracleParents: { 1: null },
  oracleReviews: [{ id: 1, createdRev: 1, resolvedRevs: [] }],
  oracleCommittedHubMeta: 0,
  oracleDeleted: false,
  deleteRanWorkspaceRecovery: false,
};

const WS_LOCK_ACTIONS = new Set<DurabilityAction>([
  "recoverWorkspace",
  "edit",
  "submitReview",
  "resolveReview",
  "undo",
  "redo",
  "hubPatch",
]);
const HUB_RECOVER_ACTIONS = new Set<DurabilityAction>(["recoverHub", "hubDelete", "hubPatch"]);
const maxOnDiskRev = (s: Pick<DurabilityState, "onDiskRevs">): number => s.onDiskRevs.reduce((m, r) => Math.max(r.rev, m), 0);
const hasOrphanRevision = (s: Pick<DurabilityState, "onDiskRevs" | "head" | "redo">): boolean =>
  s.onDiskRevs.some((r) => r.rev > Math.max(s.head, ...s.redo));
const cloneReviews = (entries: readonly SidecarReview[]): SidecarReview[] =>
  entries.map((e) => ({ ...e, resolvedAtRevisions: [...e.resolvedAtRevisions] }));
const cloneState = (s: DurabilityState): DurabilityState => structuredClone(s);

const fmtReviews = (list: readonly SidecarReview[]) =>
  list.map((e) => `${e.id}:${e.revision ?? "-"}:${e.resolvedAtRevisions.join(".")}`).join(",");

function durabilityStateKey(s: DurabilityState): string {
  const revs = s.onDiskRevs.map((r) => `${r.rev}:${r.parent ?? "-"}:${r.hubCommitId ?? "-"}`).join(",");
  const wj = s.wsJournal ? `${s.wsJournal.targetHead}|${fmtReviews(s.wsJournal.sidecarReviews)}` : "-";
  const hj = s.hubJournal ? `${s.hubJournal.targetHead}:${s.hubJournal.metaRev}:${s.hubJournal.commitId}` : "-";
  const op = Object.entries(s.oracleParents)
    .map(([k, v]) => `${k}:${v ?? "-"}`)
    .join(",");
  const orv = s.oracleReviews.map((r) => `${r.id}:${r.createdRev}:${r.resolvedRevs.join(".")}`).join(",");
  const flags = `${+s.indexHasReturn}${+s.workspaceDirPresent}${+s.trashPresent}${+s.deleted}${+s.oracleDeleted}${+s.deleteRanWorkspaceRecovery}`;
  return `${revs}|${s.head}|${s.redo.join(",")}|${s.lastHubCommitId ?? "-"}|${fmtReviews(s.sidecarReviews)}|${wj}|${hj}|${s.hubIndexMetaRev}|${flags}|${s.nextReviewId}|${op}|${orv}|${s.oracleCommittedHubMeta}`;
}

export function oracleActiveReviewIds(s: Pick<DurabilityState, "oracleParents" | "oracleReviews" | "head">): number[] {
  const ancestors = new Set<number>();
  for (let cur: number | null = s.head; cur !== null && !ancestors.has(cur); cur = s.oracleParents[cur] ?? null) ancestors.add(cur);
  return s.oracleReviews
    .filter((r) => ancestors.has(r.createdRev) && !r.resolvedRevs.some((rev) => ancestors.has(rev)))
    .map((r) => r.id)
    .sort((a, b) => a - b);
}

function modelActiveReviewIds(s: Pick<DurabilityState, "onDiskRevs" | "head" | "sidecarReviews">): number[] {
  if (s.sidecarReviews.length === 0) return [];
  const allIds = () => s.sidecarReviews.map((e) => e.id).sort((a, b) => a - b);
  const byRev = new Map(s.onDiskRevs.map((e) => [e.rev, e]));
  const headRec = byRev.get(s.head);
  if (!headRec) return allIds();
  const earliest = Math.min(s.head, ...s.sidecarReviews.flatMap((e) => [e.revision ?? s.head, ...e.resolvedAtRevisions]));
  const revisions = new Set<number>([headRec.rev]);
  let oldest = headRec;
  while (oldest.parent !== null && oldest.parent >= earliest) {
    const parent = revisions.has(oldest.parent) ? undefined : byRev.get(oldest.parent);
    if (!parent) return allIds();
    oldest = parent;
    revisions.add(oldest.rev);
  }
  const legacyBefore = oldest.parent === null ? oldest.rev : 0;
  const onDisk = new Set(s.onDiskRevs.map((e) => e.rev));
  const inBranch = (rev: number): boolean => revisions.has(rev) || (rev < legacyBefore && !onDisk.has(rev));
  return s.sidecarReviews
    .filter((e) => (e.revision === null || inBranch(e.revision)) && !e.resolvedAtRevisions.some(inBranch))
    .map((e) => e.id)
    .sort((a, b) => a - b);
}

function pruneRevisions(s: DurabilityState, fault?: DurabilityFault): void {
  if (s.onDiskRevs.length <= MAX_DURABILITY_REVISIONS) return;
  const byRev = new Map(s.onDiskRevs.map((r) => [r.rev, r]));
  const activeAncestors = new Set<number>();
  const keep = new Set<number>();
  for (let cur: number | null = s.head; cur !== null && !activeAncestors.has(cur); cur = byRev.get(cur)?.parent ?? null) {
    activeAncestors.add(cur);
    if (keep.size < MAX_DURABILITY_REVISIONS) keep.add(cur);
  }
  for (const rev of s.redo) keep.add(rev);
  if (s.onDiskRevs.every((r) => keep.has(r.rev))) return;
  if (fault !== "pruneSkipsSidecarReconcile") {
    const existing = new Set(s.onDiskRevs.map((r) => r.rev));
    const isOff = (rev: number) => existing.has(rev) && !keep.has(rev) && !activeAncestors.has(rev);
    const isAct = (rev: number) => !keep.has(rev) && activeAncestors.has(rev);
    s.sidecarReviews = s.sidecarReviews.flatMap((e) => {
      if (e.revision !== null && isOff(e.revision)) return [];
      const inherited = e.revision === null || !existing.has(e.revision) || isAct(e.revision);
      if (inherited && e.resolvedAtRevisions.some(isAct)) return [];
      return [
        {
          id: e.id,
          revision: e.revision !== null && isAct(e.revision) ? null : e.revision,
          resolvedAtRevisions: e.resolvedAtRevisions.filter((rev) => !isOff(rev)),
        },
      ];
    });
  }
  s.onDiskRevs = s.onDiskRevs
    .filter((r) => keep.has(r.rev))
    .map((r) => ({ ...r, parent: r.parent !== null && keep.has(r.parent) ? r.parent : null }));
}

function recoverWorkspaceModel(s: DurabilityState, fault?: DurabilityFault): DurabilityState {
  if (!s.workspaceDirPresent || s.deleted) return s;
  const next = cloneState(s);
  const sweep = () => {
    const cap = Math.max(next.head, ...next.redo);
    next.onDiskRevs = next.onDiskRevs.filter((r) => r.rev <= cap);
  };
  if (next.wsJournal === null) {
    if (fault !== "noOrphanSweepTrustsRevFile") sweep();
    return next;
  }
  if (next.head === next.wsJournal.targetHead) next.sidecarReviews = cloneReviews(next.wsJournal.sidecarReviews);
  else sweep();
  return { ...next, wsJournal: null };
}

function recoverHubModel(s: DurabilityState, fault?: DurabilityFault): DurabilityState {
  const next = cloneState(s);
  if (next.trashPresent) {
    if (next.indexHasReturn && !next.workspaceDirPresent) next.workspaceDirPresent = true;
    next.trashPresent = false;
  }
  if (next.hubJournal !== null) {
    const j = next.hubJournal;
    const revFile = next.onDiskRevs.find((r) => r.rev === j.targetHead);
    const committed =
      next.workspaceDirPresent &&
      !next.deleted &&
      (fault === "hubRecoveryRequiresExactHead"
        ? next.head === j.targetHead
        : fault === "noOrphanSweepTrustsRevFile" && revFile
          ? revFile.hubCommitId === j.commitId
          : next.lastHubCommitId === j.commitId);
    if (committed && next.indexHasReturn && j.metaRev > next.hubIndexMetaRev) next.hubIndexMetaRev = j.metaRev;
    next.hubJournal = null;
  }
  return next;
}

function appendCommitted(
  s: DurabilityState,
  opts: {
    hubCommitId?: number;
    nextSidecar?: SidecarReview[];
    newReviewId?: number;
    resolveReviewId?: number;
    deferPrune?: boolean;
    fault?: DurabilityFault;
  },
): DurabilityState {
  const next = cloneState(s);
  const rev = maxOnDiskRev(next) + 1;
  next.onDiskRevs.push({ rev, parent: next.head, hubCommitId: opts.hubCommitId ?? null });
  next.oracleParents[rev] = next.head;
  next.head = rev;
  next.redo = [];
  if (opts.hubCommitId !== undefined) next.lastHubCommitId = opts.hubCommitId;
  if (opts.newReviewId !== undefined) {
    next.oracleReviews.push({ id: opts.newReviewId, createdRev: rev, resolvedRevs: [] });
    next.nextReviewId += 1;
  }
  if (opts.resolveReviewId !== undefined) next.oracleReviews.find((r) => r.id === opts.resolveReviewId)?.resolvedRevs.push(rev);
  if (opts.nextSidecar) next.sidecarReviews = cloneReviews(opts.nextSidecar);
  if (!opts.deferPrune) pruneRevisions(next, opts.fault);
  return next;
}

const buildResolvedSidecar = (s: DurabilityState, targetId: number, rev: number): SidecarReview[] =>
  s.sidecarReviews.map((e) => (e.id === targetId ? { ...e, resolvedAtRevisions: [...e.resolvedAtRevisions, rev] } : { ...e }));

function stepWorkspaceAction(
  s: DurabilityState,
  action: "edit" | "submitReview" | "resolveReview" | "undo" | "redo",
  fault?: DurabilityFault,
): DurabilityState {
  if (!s.workspaceDirPresent || s.deleted) return s;
  const base = recoverWorkspaceModel(s, fault);
  if (action === "undo") {
    const rec = base.onDiskRevs.find((r) => r.rev === base.head);
    return rec && rec.parent !== null ? { ...cloneState(base), head: rec.parent, redo: [...base.redo, base.head] } : base;
  }
  if (action === "redo") {
    const target = base.redo.at(-1);
    return target !== undefined && base.onDiskRevs.some((r) => r.rev === target)
      ? { ...cloneState(base), head: target, redo: base.redo.slice(0, -1) }
      : base;
  }
  if (maxOnDiskRev(base) >= MAX_ALLOCATED_REVISIONS) return base;
  if (action === "edit") return appendCommitted(base, { fault });
  const rev = maxOnDiskRev(base) + 1;
  if (action === "submitReview") {
    if (base.oracleReviews.length >= MAX_REVIEW_ENTRIES) return base;
    const nextSidecar = [...cloneReviews(base.sidecarReviews), { id: base.nextReviewId, revision: rev, resolvedAtRevisions: [] }];
    return appendCommitted(base, { nextSidecar, newReviewId: base.nextReviewId, fault });
  }
  const targetId = modelActiveReviewIds(base)[0];
  return targetId === undefined
    ? base
    : appendCommitted(base, { nextSidecar: buildResolvedSidecar(base, targetId, rev), resolveReviewId: targetId, fault });
}

function stepCrashWrite(
  s: DurabilityState,
  action: "crashAt:preHead" | "crashAt:postHeadPreSidecar" | "crashAt:postHeadPreIndex",
  fault?: DurabilityFault,
): DurabilityState {
  if (s.deleted || !s.workspaceDirPresent || s.trashPresent || s.wsJournal !== null || hasOrphanRevision(s)) return s;
  if ((action !== "crashAt:postHeadPreSidecar" && s.hubJournal !== null) || maxOnDiskRev(s) >= MAX_ALLOCATED_REVISIONS) return s;
  const rev = maxOnDiskRev(s) + 1;
  if (action === "crashAt:preHead" || action === "crashAt:postHeadPreIndex") {
    const metaRev = s.hubIndexMetaRev + 1;
    if (action === "crashAt:preHead") {
      const next = cloneState(s);
      next.onDiskRevs.push({ rev, parent: next.head, hubCommitId: metaRev });
      return { ...next, hubJournal: { targetHead: rev, metaRev, commitId: metaRev } };
    }
    const next = appendCommitted(s, { hubCommitId: metaRev, fault });
    return { ...next, oracleCommittedHubMeta: metaRev, hubJournal: { targetHead: next.head, metaRev, commitId: metaRev } };
  }
  if (s.oracleReviews.length < MAX_REVIEW_ENTRIES) {
    const staged = [...cloneReviews(s.sidecarReviews), { id: s.nextReviewId, revision: rev, resolvedAtRevisions: [] }];
    return {
      ...appendCommitted(s, { newReviewId: s.nextReviewId, deferPrune: true, fault }),
      wsJournal: { targetHead: rev, sidecarReviews: staged },
    };
  }
  const targetId = modelActiveReviewIds(s)[0];
  if (targetId === undefined) return s;
  return {
    ...appendCommitted(s, { resolveReviewId: targetId, deferPrune: true, fault }),
    wsJournal: { targetHead: rev, sidecarReviews: buildResolvedSidecar(s, targetId, rev) },
  };
}

export function stepDurability(s: DurabilityState, action: DurabilityAction, fault?: DurabilityFault): DurabilityState {
  if (action === "recoverWorkspace") return recoverWorkspaceModel(s, fault);
  if (action === "recoverHub") return recoverHubModel(s, fault);
  if (action === "edit" || action === "submitReview" || action === "resolveReview" || action === "undo" || action === "redo") {
    return stepWorkspaceAction(s, action, fault);
  }
  if (action === "hubPatch") {
    const hubRecovered = recoverHubModel(s, fault);
    if (hubRecovered.deleted || !hubRecovered.workspaceDirPresent || !hubRecovered.indexHasReturn) return hubRecovered;
    const base = recoverWorkspaceModel(hubRecovered, fault);
    if (maxOnDiskRev(base) >= MAX_ALLOCATED_REVISIONS) return base;
    const nextMeta = base.hubIndexMetaRev + 1;
    return { ...appendCommitted(base, { hubCommitId: nextMeta, fault }), hubIndexMetaRev: nextMeta, oracleCommittedHubMeta: nextMeta };
  }
  if (action === "hubDelete" || action === "crashAt:postTrashPreIndex") {
    const hubRecovered = recoverHubModel(s, fault);
    if (hubRecovered.deleted || !hubRecovered.indexHasReturn || !hubRecovered.workspaceDirPresent) return hubRecovered;
    let base = cloneState(hubRecovered);
    if (fault === "deleteRunsWorkspaceRecovery") {
      const hadPending = base.wsJournal !== null || hasOrphanRevision(base);
      base = recoverWorkspaceModel(base, fault);
      if (hadPending) base.deleteRanWorkspaceRecovery = true;
    }
    base.workspaceDirPresent = false;
    return action === "crashAt:postTrashPreIndex"
      ? { ...base, trashPresent: true }
      : { ...base, trashPresent: false, indexHasReturn: false, deleted: true, oracleDeleted: true };
  }
  return stepCrashWrite(s, action, fault);
}

function transitionViolation(t: DurabilityState, action: DurabilityAction): string | null {
  if (t.deleteRanWorkspaceRecovery) return "invariant3: deleteHubReturn ran workspace recovery";
  if (t.oracleDeleted && (!t.deleted || t.workspaceDirPresent || t.indexHasReturn || t.trashPresent)) {
    return "invariant3: deleted return revived or left zombie trash";
  }
  if (!t.deleted && t.workspaceDirPresent && t.wsJournal === null) {
    const expected = oracleActiveReviewIds(t).join(",");
    const actual = modelActiveReviewIds(t).join(",");
    if (expected !== actual) return `invariant1: active reviews mismatch expected=[${expected}] actual=[${actual}]`;
  }
  if (!t.deleted && t.workspaceDirPresent && t.hubJournal === null && t.hubIndexMetaRev !== t.oracleCommittedHubMeta) {
    return `invariant2: hub-index meta=${t.hubIndexMetaRev} mismatches committed=${t.oracleCommittedHubMeta}`;
  }
  if (WS_LOCK_ACTIONS.has(action) && !t.deleted && t.workspaceDirPresent && hasOrphanRevision(t)) {
    return "invariant3: orphan revision above max(head, ...redo) after lock recovery";
  }
  return HUB_RECOVER_ACTIONS.has(action) && t.trashPresent ? "invariant3: dead-PID trash remained after hub recovery" : null;
}

function idempotencyViolation(t: DurabilityState, fault?: DurabilityFault): string | null {
  const ws1 = recoverWorkspaceModel(t, fault);
  const hub1 = recoverHubModel(t, fault);
  const full1 = recoverWorkspaceModel(hub1, fault);
  const same = (a: DurabilityState, b: DurabilityState) => durabilityStateKey(a) === durabilityStateKey(b);
  if (!same(ws1, recoverWorkspaceModel(ws1, fault))) return "invariant4: recoverWorkspace not idempotent";
  if (!same(hub1, recoverHubModel(hub1, fault))) return "invariant4: recoverHub not idempotent";
  return same(full1, recoverWorkspaceModel(recoverHubModel(full1, fault), fault)) ? null : "invariant4: combined recovery not idempotent";
}

export function exploreDurability(fault?: DurabilityFault) {
  const queue: { s: DurabilityState; trace: DurabilityAction[] }[] = [{ s: initialDurabilityState, trace: [] }];
  const seen = new Set<string>([durabilityStateKey(initialDurabilityState)]);
  let edges = 0;
  let crashStates = 0;
  for (const item of queue) {
    for (const action of durabilityActions) {
      edges += 1;
      const t = stepDurability(item.s, action, fault);
      const error = transitionViolation(t, action);
      if (error) return { states: seen.size, edges, crashStates, failure: { error, trace: [...item.trace, action] } };
      const key = durabilityStateKey(t);
      if (seen.has(key)) continue;
      const idemError = idempotencyViolation(t, fault);
      if (idemError) return { states: seen.size, edges, crashStates, failure: { error: idemError, trace: [...item.trace, action] } };
      seen.add(key);
      if (t.wsJournal !== null || t.hubJournal !== null || t.trashPresent || hasOrphanRevision(t)) crashStates += 1;
      queue.push({ s: t, trace: [...item.trace, action] });
    }
  }
  return { states: seen.size, edges, crashStates, failure: null };
}
