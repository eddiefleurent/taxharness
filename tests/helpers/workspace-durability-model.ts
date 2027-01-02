export const maxRevisions = 2;
const maxAllocated = 4;
const maxReviews = 2;

export const durabilityActions = [
  "recoverWorkspace",
  "submitReview",
  "resolveReview",
  "edit",
  "undo",
  "redo",
  "hubPatch",
  "hubDelete",
  "crashAt(postHeadPreIndex)",
  "crashAt(preHead)",
  "crashAt(postHeadPreSidecar)",
  "crashAt(postTrashPreIndex)",
  "crashAt(postTrashPostIndex)",
  "recoverHub",
] as const;

export type DurabilityAction = (typeof durabilityActions)[number];
export const durabilityFaults = ["#1088", "#887", "#875", "#762"] as const;
export type DurabilityFault = (typeof durabilityFaults)[number];

type Review = { id: number; origin: number | null; resolved: number[] };
type Revision = { id: number; path: number[] };
type HubJournal = { target: number; commit: number };
type WorkspaceJournal = { target: number; reviews: Review[] };
export type DurabilityState = {
  head: number;
  redo: number[];
  allocated: number;
  history: Revision[];
  files: number[];
  findings: Review[];
  sidecar: Review[];
  workspaceJournal: WorkspaceJournal | null;
  hubJournal: HubJournal | null;
  landed: number;
  marker: number;
  index: number | null;
  location: "workspace" | "trash" | "deleted";
  damagedJournal: boolean;
};

export function initialDurability(damagedJournal = false): DurabilityState {
  return {
    head: 1,
    redo: [],
    allocated: 1,
    history: [{ id: 1, path: [1] }],
    files: [1],
    findings: [],
    sidecar: [],
    workspaceJournal: null,
    hubJournal: null,
    landed: 0,
    marker: 0,
    index: 0,
    location: "workspace",
    damagedJournal,
  };
}

function path(s: DurabilityState): number[] {
  const current = s.history.find(({ id }) => id === s.head);
  if (!current) throw new Error(`Missing logical revision ${s.head}`);
  return current.path;
}

function active(reviews: Review[], contains: (id: number) => boolean): number[] {
  return reviews.filter(({ origin, resolved }) => (origin === null || contains(origin)) && !resolved.some(contains)).map(({ id }) => id);
}

export const logicalReviews = (s: DurabilityState): number[] => {
  const ancestors = path(s);
  return active(s.findings, (id) => ancestors.includes(id));
};

export function storedReviews(s: DurabilityState): number[] {
  const retained = path(s).filter((id) => s.files.includes(id));
  const root = Math.min(...retained);
  return active(s.sidecar, (id) => retained.includes(id) || (id < root && !s.files.includes(id)));
}

const canonical = (s: unknown): string => JSON.stringify(s);
const sameIds = (a: number[], b: number[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);
const isRecovery = (a: DurabilityAction): boolean => a === "recoverWorkspace" || a === "recoverHub";
const limit = (s: DurabilityState): number => Math.max(s.head, ...s.redo);
const nextRevision = (s: DurabilityState): number => Math.max(...s.files) + 1;

function recoverWorkspace(s: DurabilityState, fault?: DurabilityFault): DurabilityState {
  if (s.location !== "workspace" || s.damagedJournal) return s;
  const journal = s.workspaceJournal;
  if (!journal && (fault === "#875" || (s.files.at(-1) ?? 0) <= limit(s))) return s;
  return {
    ...s,
    files: s.files.filter((rev) => rev <= limit(s)),
    sidecar: journal?.target === s.head ? journal.reviews : s.sidecar,
    workspaceJournal: null,
  };
}

function recoverHub(s: DurabilityState, fault?: DurabilityFault): DurabilityState {
  if (s.location !== "trash" && !s.hubJournal) return s;
  const location = s.location === "trash" ? (s.index === null ? "deleted" : "workspace") : s.location;
  const journal = s.hubJournal;
  const committed = journal && (fault === "#762" ? s.head === journal.target : s.marker === journal.commit);
  const index = s.index !== null && location === "workspace" && committed ? journal.commit : s.index;
  return { ...s, location, index, hubJournal: null };
}

function prune(s: DurabilityState, fault?: DurabilityFault): DurabilityState {
  if (s.files.length <= maxRevisions) return s;
  const ancestors = path(s);
  const files = ancestors.filter((id) => s.files.includes(id)).slice(-maxRevisions);
  const retired = (id: number): boolean => s.files.includes(id) && !files.includes(id);
  const onBranch = (id: number): boolean => ancestors.includes(id);
  const sidecar =
    fault === "#887"
      ? s.sidecar
      : s.sidecar.flatMap(({ id, origin, resolved }) => {
          if (origin !== null && retired(origin) && !onBranch(origin)) return [];
          const inherited = origin === null || retired(origin);
          if (inherited && resolved.some((rev) => retired(rev) && onBranch(rev))) return [];
          return [{ id, origin: inherited ? null : origin, resolved: resolved.filter((rev) => !retired(rev) || onBranch(rev)) }];
        });
  return { ...s, files, sidecar };
}

function append(s: DurabilityState, revision: number): DurabilityState {
  return {
    ...s,
    head: revision,
    redo: [],
    allocated: s.allocated + 1,
    history: [...s.history, { id: revision, path: [...path(s), revision] }],
    files: [...s.files, revision],
  };
}

function hubAction(s: DurabilityState, a: DurabilityAction, fault?: DurabilityFault): DurabilityState | undefined {
  if (a === "recoverHub") return recoverHub(s, fault);
  if (a === "hubDelete" || a === "crashAt(postTrashPreIndex)" || a === "crashAt(postTrashPostIndex)") {
    s = recoverHub(s, fault);
    if (s.index === null || (a !== "hubDelete" && s.location !== "workspace")) return undefined;
    if (fault === "#1088" && s.damagedJournal) return s;
    if (a !== "hubDelete") return { ...s, location: "trash", index: a === "crashAt(postTrashPreIndex)" ? s.index : null };
    return { ...s, location: "deleted", index: null };
  }
  s = recoverHub(s, fault);
  if (s.location !== "workspace" || s.damagedJournal) return undefined;
  s = recoverWorkspace(s, fault);
  const target = nextRevision(s);
  if (s.allocated >= maxAllocated) return undefined;
  const journal = { target, commit: target };
  if (a === "crashAt(preHead)") return { ...s, allocated: s.allocated + 1, files: [...s.files, target], hubJournal: journal };
  const committed = prune({ ...append(s, target), landed: target, marker: target }, fault);
  return a === "crashAt(postHeadPreIndex)" ? { ...committed, hubJournal: journal } : { ...committed, index: target };
}

export function moveDurability(s: DurabilityState, a: DurabilityAction, fault?: DurabilityFault): DurabilityState | undefined {
  if (a === "recoverWorkspace") return recoverWorkspace(s, fault);
  if (
    a === "hubPatch" ||
    a === "hubDelete" ||
    a === "recoverHub" ||
    a === "crashAt(preHead)" ||
    a === "crashAt(postHeadPreIndex)" ||
    a === "crashAt(postTrashPreIndex)" ||
    a === "crashAt(postTrashPostIndex)"
  ) {
    return hubAction(s, a, fault);
  }
  if (s.location !== "workspace" || s.damagedJournal) return undefined;
  s = recoverWorkspace(s, fault);
  if (a === "undo" || a === "redo") {
    const target = a === "undo" ? path(s).at(-2) : s.redo.at(-1);
    if (target === undefined || !s.files.includes(target)) return undefined;
    return { ...s, head: target, redo: a === "undo" ? [...s.redo, s.head] : s.redo.slice(0, -1) };
  }
  if (a === "submitReview") {
    if (s.findings.length >= maxReviews) return undefined;
    const review = { id: s.findings.length + 1, origin: s.head, resolved: [] };
    return { ...s, findings: [...s.findings, review], sidecar: [...s.sidecar, review] };
  }
  const target = nextRevision(s);
  if (s.allocated >= maxAllocated) return undefined;
  if (a === "edit") return prune(append(s, target), fault);
  const chosen = logicalReviews(s)[0];
  if (chosen === undefined) return undefined;
  const resolve = (reviews: Review[]): Review[] =>
    reviews.map((review) => (review.id === chosen ? { ...review, resolved: [...review.resolved, target] } : review));
  const next = { ...append(s, target), findings: resolve(s.findings) };
  const reviews = resolve(s.sidecar);
  return a === "crashAt(postHeadPreSidecar)"
    ? { ...next, workspaceJournal: { target, reviews } }
    : prune({ ...next, sidecar: reviews }, fault);
}

function violation(before: DurabilityState, action: DurabilityAction, s: DurabilityState, fault?: DurabilityFault): string | null {
  if (s !== before && s.location === "workspace" && !s.workspaceJournal && !sameIds(logicalReviews(s), storedReviews(s))) {
    return "active reviews differ from unpruned branch history";
  }
  if (s.location === "workspace" && (s.marker !== s.landed || (!s.hubJournal && s.index !== s.landed)))
    return "hub metadata differs from the last landed commit";
  if (s.location === "workspace" && action !== "crashAt(preHead)" && action !== "recoverHub" && s.files.some((id) => id > limit(s))) {
    return "orphan revision after workspace recovery";
  }
  if (action === "recoverHub" && s.location === "trash") return "dead-PID trash after hub recovery";
  if (
    (before.location === "deleted" && before !== s && canonical(before) !== canonical(s)) ||
    (action === "hubDelete" && (s.location !== "deleted" || s.index !== null))
  )
    return "deletion must not inspect or revive the workspace";
  if (isRecovery(action)) {
    const again = moveDurability(s, action, fault);
    if (again !== s && canonical(again) !== canonical(s)) return "recovery is not idempotent";
  }
  return null;
}

export type DurabilityTrace = DurabilityAction[];

function coverageKey(s: DurabilityState, action: DurabilityAction, next: DurabilityState): string {
  if (action === "recoverHub") {
    if (s.location === "trash") return `restoreTrash:${next.location}`;
    if (s.hubJournal) return `recoverHub:${s.marker === s.hubJournal.commit}:${s.head === s.hubJournal.target}`;
  }
  if (action === "recoverWorkspace" && s.workspaceJournal) return "recoverCommittedSidecar";
  if (action === "submitReview" && next.findings.length === maxReviews) return "twoReviews";
  if (action === "undo" && storedReviews(next).length > storedReviews(s).length) return "undoResolution";
  if (action === "redo" && storedReviews(next).length < storedReviews(s).length) return "redoResolution";
  if (next.files.length === maxRevisions && next.head > s.head && next.files[0] !== s.files[0] && storedReviews(next).length > 0)
    return "pruneActiveReview";
  return action;
}

export function exploreDurability(fault?: DurabilityFault) {
  const queue = [initialDurability(), initialDurability(true)].map((s) => ({
    s,
    damagedJournal: s.damagedJournal,
    trace: [] as DurabilityTrace,
  }));
  const seen = new Set(queue.map(({ s }) => canonical(s)));
  const coverage = new Map<string, DurabilityTrace>();
  let transitions = 0;
  for (const { s, damagedJournal, trace } of queue) {
    for (const action of durabilityActions) {
      const next = moveDurability(s, action, fault);
      if (!next) continue;
      transitions++;
      const error = violation(s, action, next, fault);
      if (error) return { states: seen.size, transitions, coverage, failure: { trace: [...trace, action], damagedJournal, error } };
      if (next === s) continue;
      const key = canonical(next);
      if (!fault && !damagedJournal) {
        const label = coverageKey(s, action, next);
        if (!coverage.has(label) && (!isRecovery(action) || key !== canonical(s))) coverage.set(label, [...trace, action]);
      }
      if (seen.has(key)) continue;
      seen.add(key);
      queue.push({ s: next, damagedJournal, trace: [...trace, action] });
    }
  }
  return { states: seen.size, transitions, coverage, failure: null };
}
