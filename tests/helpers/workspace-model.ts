export const actions = ["writeA", "writeB", "readA", "readB", "undo", "redo", "stop", "connect"] as const;
export type Action = (typeof actions)[number];
export const faults = ["ignoreConflict", "reuseId", "keepFuture", "wrongUndo", "skipRedo", "retainView", "resumeOld"] as const;
type Fault = (typeof faults)[number];

export interface State {
  timeline: number[];
  cursor: number;
  allocated: number;
  a: number;
  b: number | null;
}
export const initial: State = { timeline: [1], cursor: 0, allocated: 1, a: 1, b: 1 };
export const head = (s: State) => s.timeline[s.cursor]!;

export function move(s: State, action: Action, fault?: Fault): State {
  switch (action) {
    case "readA":
      return { ...s, a: head(s) };
    case "readB":
      return s.b === null ? s : { ...s, b: head(s) };
    case "stop":
      return fault === "retainView" ? s : { ...s, b: null };
    case "connect":
      return s.b === null ? { ...s, b: fault === "resumeOld" ? 1 : head(s) } : s;
    case "undo":
      return s.cursor === 0 ? s : { ...s, cursor: fault === "wrongUndo" ? 0 : s.cursor - 1 };
    case "redo":
      return s.cursor + 1 === s.timeline.length ? s : { ...s, cursor: fault === "skipRedo" ? s.timeline.length - 1 : s.cursor + 1 };
    default: {
      const base = action === "writeA" ? s.a : s.b;
      if (base === null || (base !== head(s) && fault !== "ignoreConflict")) return s;
      const next = fault === "reuseId" ? head(s) + 1 : s.allocated + 1;
      const timeline = [...s.timeline.slice(0, s.cursor + 1), next];
      if (fault === "keepFuture") timeline.push(...s.timeline.slice(s.cursor + 1));
      return { timeline, cursor: s.cursor + 1, allocated: next, a: action === "writeA" ? next : s.a, b: action === "writeB" ? next : s.b };
    }
  }
}

function violation(s: State, action: Action, t: State) {
  if (action === "readA" && t.a !== head(s)) return "refresh stdio view";
  if (action === "readB" && t.b !== (s.b === null ? null : head(s))) return "refresh live bridge only";
  if (action !== "writeA" && action !== "writeB" && (s.allocated !== t.allocated || s.timeline.join() !== t.timeline.join()))
    return "preserve history";
  if (action === "stop" && t.b !== null) return "discard session";
  if (action === "connect" && s.b === null && t.b !== head(s)) return "read current head";
  if (action === "undo" && head(t) !== (s.timeline[s.cursor - 1] ?? head(s))) return "restore parent";
  if (action === "redo" && head(t) !== (s.timeline[s.cursor + 1] ?? head(s))) return "restore child";
  if (action === "writeA" || action === "writeB") {
    const base = action === "writeA" ? s.a : s.b;
    if (base !== head(s)) return JSON.stringify(s) !== JSON.stringify(t) ? "reject stale or disconnected" : null;
    if (head(t) <= s.allocated) return "fresh identity";
    if (t.timeline.at(-1) !== head(t)) return "invalidate redo";
    if (t.timeline[t.cursor - 1] !== head(s)) return "append to observed parent";
  }
  return null;
}

export function explore(depth: number, fault?: Fault, examples?: readonly (readonly Action[])[]) {
  const queue: { s: State; trace: Action[] }[] = [{ s: initial, trace: [] }];
  const seen = new Set([JSON.stringify(initial)]);
  let transitions = 0;
  function check(s: State, trace: Action[], action: Action) {
    transitions++;
    const t = move(s, action, fault);
    const error = violation(s, action, t);
    const key = JSON.stringify(t);
    if (!seen.has(key)) {
      seen.add(key);
      queue.push({ s: t, trace: [...trace, action] });
    }
    return { t, failure: error ? { error, trace: [...trace, action] } : null };
  }
  if (examples) {
    for (const example of examples) {
      let s = initial;
      const trace: Action[] = [];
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
      for (const action of actions) {
        const { failure } = check(s, trace, action);
        if (failure) return { states: seen.size, transitions, failure };
      }
    }
  }
  return { states: seen.size, transitions, failure: null };
}

export const examples: Action[][] = [
  ["writeA", "writeB", "readB", "writeB", "undo", "redo"],
  ["writeB", "undo", "writeA", "redo"],
  ["stop", "writeA", "connect", "writeB"],
];

export {
  exploreProtocol,
  initialProtocol,
  isUnreadConfirmed,
  moveProtocol,
  type ProtocolAction,
  type ProtocolFault,
  type ProtocolState,
  protocolActions,
  protocolExamples,
  protocolFaults,
  protocolHead,
} from "./workspace-protocol-model.js";
