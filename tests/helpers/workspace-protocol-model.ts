export const protocolActions = [
  "patch",
  "confirm",
  "refresh",
  "undo",
  "redo",
  "batchStart",
  "batchFinalizeStart",
  "batchFinalizeComplete",
  "batchDiscard",
] as const;

export type ProtocolAction = (typeof protocolActions)[number];

export const protocolFaults = [
  "confirmSkipsRevision",
  "staleConfirmAccepted",
  "undoLeaksConfirm",
  "batchSkipsCommit",
  "batchIgnoresExpectedRev",
  "discardDuringFinalize",
  "doubleFinalize",
] as const;

export type ProtocolFault = (typeof protocolFaults)[number];

export type BatchLifecycle = "none" | "open" | "finalizing" | "finalized";

export interface ProtocolState {
  timeline: number[];
  cursor: number;
  allocated: number;
  observed: number;
  confirmedUnreadRevs: number[];
  leakedConfirm: boolean;
  batchState: BatchLifecycle;
  batchExpectedRev: number | null;
}

export const initialProtocol: ProtocolState = {
  timeline: [1],
  cursor: 0,
  allocated: 1,
  observed: 1,
  confirmedUnreadRevs: [],
  leakedConfirm: false,
  batchState: "none",
  batchExpectedRev: null,
};

function revisionAt(timeline: readonly number[], index: number): number {
  const rev = timeline[index];
  if (rev === undefined) throw new Error(`Missing revision at index ${index}`);
  return rev;
}

export const protocolHead = (s: ProtocolState): number => revisionAt(s.timeline, s.cursor);

export const isUnreadConfirmed = (s: ProtocolState): boolean => s.leakedConfirm || s.confirmedUnreadRevs.includes(protocolHead(s));

function appendRevisionState(s: ProtocolState): Pick<ProtocolState, "timeline" | "cursor" | "allocated"> {
  const next = s.allocated + 1;
  return { timeline: [...s.timeline.slice(0, s.cursor + 1), next], cursor: s.cursor + 1, allocated: next };
}

export function moveProtocol(s: ProtocolState, action: ProtocolAction, fault?: ProtocolFault): ProtocolState {
  switch (action) {
    case "refresh":
      return { ...s, observed: protocolHead(s) };
    case "patch": {
      const parentConfirmed = isUnreadConfirmed(s);
      const next = appendRevisionState(s);
      const confirmedUnreadRevs = parentConfirmed ? [...s.confirmedUnreadRevs, next.allocated] : s.confirmedUnreadRevs;
      return { ...s, ...next, confirmedUnreadRevs };
    }
    case "confirm": {
      if (s.observed !== protocolHead(s) && fault !== "staleConfirmAccepted") return s;
      if (isUnreadConfirmed(s)) return s;
      if (fault === "confirmSkipsRevision") {
        const rev = protocolHead(s);
        return { ...s, confirmedUnreadRevs: [...s.confirmedUnreadRevs, rev] };
      }
      const next = appendRevisionState(s);
      return { ...s, ...next, confirmedUnreadRevs: [...s.confirmedUnreadRevs, next.allocated] };
    }
    case "undo": {
      if (s.cursor === 0) return s;
      const nextCursor = s.cursor - 1;
      const leakedConfirm = fault === "undoLeaksConfirm" && isUnreadConfirmed(s);
      return { ...s, cursor: nextCursor, leakedConfirm: s.leakedConfirm || leakedConfirm };
    }
    case "redo": {
      if (s.cursor + 1 >= s.timeline.length) return s;
      return { ...s, cursor: s.cursor + 1 };
    }
    case "batchStart":
      return s.batchState === "none" ? { ...s, batchState: "open", batchExpectedRev: s.observed } : s;
    case "batchFinalizeStart": {
      if (s.batchState === "open") return { ...s, batchState: "finalizing" };
      if (s.batchState === "finalizing" && fault === "doubleFinalize") return { ...s, batchState: "finalized" };
      return s;
    }
    case "batchFinalizeComplete": {
      if (s.batchState !== "finalizing") return s;
      const stale = s.batchExpectedRev !== null && s.batchExpectedRev !== protocolHead(s);
      if (stale && fault !== "batchIgnoresExpectedRev") return { ...s, batchState: "open" };
      if (fault === "batchSkipsCommit") return { ...s, batchState: "finalized" };
      const parentConfirmed = isUnreadConfirmed(s);
      const next = appendRevisionState(s);
      const confirmedUnreadRevs = parentConfirmed ? [...s.confirmedUnreadRevs, next.allocated] : s.confirmedUnreadRevs;
      return { ...s, ...next, confirmedUnreadRevs, batchState: "finalized" };
    }
    case "batchDiscard": {
      if (s.batchState === "none") return s;
      if (s.batchState === "finalizing" && fault !== "discardDuringFinalize") return s;
      return { ...s, batchState: "none", batchExpectedRev: null };
    }
  }
}

function protocolViolation(s: ProtocolState, action: ProtocolAction, t: ProtocolState): string | null {
  if (action === "confirm") {
    if (s.observed !== protocolHead(s)) {
      return JSON.stringify(s) !== JSON.stringify(t) ? "reject stale expectedRevision confirm" : null;
    }
    if (isUnreadConfirmed(s)) {
      return protocolHead(t) !== protocolHead(s) ? "reject no-op confirm without creating empty revision" : null;
    }
    if (protocolHead(t) <= s.allocated || !isUnreadConfirmed(t)) return "confirm must commit a new confirmed revision";
  }
  if (action === "undo" && s.cursor > 0) {
    const targetRev = revisionAt(s.timeline, s.cursor - 1);
    if (isUnreadConfirmed(t) !== t.confirmedUnreadRevs.includes(targetRev))
      return "undo must restore exact target revision confirmation state";
  }
  if (action === "redo" && s.cursor + 1 < s.timeline.length) {
    const targetRev = revisionAt(s.timeline, s.cursor + 1);
    if (isUnreadConfirmed(t) !== t.confirmedUnreadRevs.includes(targetRev))
      return "redo must restore exact target revision confirmation state";
  }
  if (action === "batchFinalizeStart" && s.batchState === "finalizing" && t.batchState !== "finalizing") {
    return "reject overlapping finalize while finalizing";
  }
  if (action === "batchDiscard" && s.batchState === "finalizing" && t.batchState !== "finalizing") {
    return "reject discard while finalizing";
  }
  if (action === "batchFinalizeComplete" && s.batchState === "finalizing") {
    const stale = s.batchExpectedRev !== null && s.batchExpectedRev !== protocolHead(s);
    if (stale) {
      if (t.batchState !== "open" || protocolHead(t) !== protocolHead(s)) return "reject stale batch expectedRevision";
    } else {
      if (t.batchState !== "finalized" || protocolHead(t) <= s.allocated) return "batch finalize must commit new revision";
    }
  }
  return null;
}

export function exploreProtocol(depth: number, fault?: ProtocolFault, examples?: readonly (readonly ProtocolAction[])[]) {
  const queue: { s: ProtocolState; trace: ProtocolAction[] }[] = [{ s: initialProtocol, trace: [] }];
  const seen = new Set([JSON.stringify(initialProtocol)]);
  let transitions = 0;
  function check(s: ProtocolState, trace: ProtocolAction[], action: ProtocolAction) {
    transitions++;
    const t = moveProtocol(s, action, fault);
    const error = protocolViolation(s, action, t);
    const key = JSON.stringify(t);
    if (!seen.has(key)) {
      seen.add(key);
      queue.push({ s: t, trace: [...trace, action] });
    }
    return { t, failure: error ? { error, trace: [...trace, action] } : null };
  }
  if (examples) {
    for (const example of examples) {
      let s = initialProtocol;
      const trace: ProtocolAction[] = [];
      for (const action of example) {
        const result = check(s, trace, action);
        if (result.failure) return { states: seen.size, transitions, failure: result.failure };
        s = result.t;
        trace.push(action);
      }
    }
  } else {
    for (const { s, trace } of queue) {
      if (trace.length >= depth) break;
      for (const action of protocolActions) {
        const { failure } = check(s, trace, action);
        if (failure) return { states: seen.size, transitions, failure };
      }
    }
  }
  return { states: seen.size, transitions, failure: null };
}

export const protocolExamples: ProtocolAction[][] = [
  ["confirm", "patch", "refresh", "confirm", "undo", "redo"],
  ["batchStart", "batchFinalizeStart", "batchDiscard", "batchFinalizeComplete"],
  ["batchStart", "patch", "batchFinalizeStart", "batchFinalizeComplete", "batchDiscard"],
];
