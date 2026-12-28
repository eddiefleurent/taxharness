import { isTokenizedAccountId } from "./dedupe-lots.js";

interface FlowMatchEntry {
  readonly meta: { readonly account: string | null; readonly recipient: string | null; readonly ownerHint?: string | null };
}

type AccountCategory = "null" | "tokenized" | "plain";

export interface FlowWork {
  edgeInspections: number;
}

interface FlowEdge {
  readonly to: number;
  readonly rev: number;
  readonly isForward: boolean;
  readonly cap: number;
  flow: number;
}

interface ScopeClass<T> {
  readonly acc: AccountCategory;
  readonly rec: string | null;
  readonly recKind: string | null;
  readonly hint: string | null;
  readonly node: number;
  readonly entries: T[];
}

interface RunEdge<T> {
  readonly classNode: number;
  readonly entries: readonly T[];
  readonly edge: FlowEdge;
}

const INF = 1_000_000_000;
const TOKEN_KIND_RE = /^<([a-z][a-z0-9_]*)_[a-f0-9]{8}>$/;
const COMPAT_O_ACC: Record<AccountCategory, readonly AccountCategory[]> = {
  null: ["null", "tokenized", "plain"],
  tokenized: ["null", "plain"],
  plain: ["null", "tokenized"],
};

function addNode(adj: FlowEdge[][]): number {
  adj.push([]);
  return adj.length - 1;
}

function addEdge(adj: FlowEdge[][], from: number, to: number, cap: number): FlowEdge {
  const fromAdj = adj[from];
  const toAdj = adj[to];
  if (!fromAdj || !toAdj) throw new Error("invalid flow node");
  const fwd: FlowEdge = { to, rev: toAdj.length, isForward: true, cap, flow: 0 };
  fromAdj.push(fwd);
  toAdj.push({ to: from, rev: fromAdj.length - 1, isForward: false, cap: 0, flow: 0 });
  return fwd;
}

function dinicAugment(
  adj: FlowEdge[][],
  source: number,
  sink: number,
  level: Int32Array,
  queue: Int32Array,
  iter: Int32Array,
  owner: Int32Array,
  tag: number,
  nodes: readonly number[] | null,
  work?: FlowWork,
): void {
  const bfs = (): boolean => {
    if (nodes) {
      for (let i = 0; i < nodes.length; i++) level[nodes[i] ?? 0] = -1;
      level[sink] = -1;
    } else {
      level.fill(-1);
    }
    level[source] = 0;
    let head = 0;
    let tail = 0;
    queue[tail++] = source;
    while (head < tail) {
      const u = queue[head++] ?? 0;
      const next = (level[u] ?? 0) + 1;
      const edges = adj[u] ?? [];
      if (work) work.edgeInspections += edges.length;
      for (const e of edges) {
        if (e.cap - e.flow > 0 && owner[e.to] === tag && level[e.to] === -1) {
          level[e.to] = next;
          queue[tail++] = e.to;
        }
      }
    }
    return (level[sink] ?? -1) !== -1;
  };
  const dfs = (u: number, pushed: number): number => {
    if (u === sink || pushed === 0) return pushed;
    const edges = adj[u];
    if (!edges) return 0;
    const next = (level[u] ?? 0) + 1;
    const start = iter[u] ?? 0;
    for (let i = start; i < edges.length; i++) {
      iter[u] = i;
      const e = edges[i];
      if (!e || owner[e.to] !== tag || level[e.to] !== next || e.cap - e.flow <= 0) continue;
      const tr = dfs(e.to, Math.min(pushed, e.cap - e.flow));
      if (tr > 0) {
        if (work) work.edgeInspections += i - start + 1;
        e.flow += tr;
        const rev = adj[e.to]?.[e.rev];
        if (rev) rev.flow -= tr;
        return tr;
      }
    }
    if (work) work.edgeInspections += edges.length - start;
    iter[u] = edges.length;
    return 0;
  };
  while (bfs()) {
    if (nodes) {
      for (let i = 0; i < nodes.length; i++) iter[nodes[i] ?? 0] = 0;
      iter[source] = 0;
      iter[sink] = 0;
    } else {
      iter.fill(0);
    }
    let pushed = dfs(source, INF);
    while (pushed > 0) pushed = dfs(source, INF);
  }
}

function trimContendingRuns<T>(runs: readonly RunEdge<T>[]): RunEdge<T>[] {
  let start = 0;
  while (start < runs.length) {
    const run = runs[start];
    if (!run || run.edge.flow < run.edge.cap) break;
    start++;
  }
  let end = runs.length;
  while (end > start) {
    const run = runs[end - 1];
    if (!run || run.edge.flow > 0) break;
    end--;
  }
  return runs.slice(start, end);
}

function getOrAddNode(adj: FlowEdge[][], map: Map<string, number>, key: string): number {
  const existing = map.get(key);
  if (existing !== undefined) return existing;
  const node = addNode(adj);
  map.set(key, node);
  return node;
}

function getOrAddClass<T extends FlowMatchEntry>(adj: FlowEdge[][], map: Map<string, ScopeClass<T>>, entry: T): ScopeClass<T> {
  const acc: AccountCategory = entry.meta.account === null ? "null" : isTokenizedAccountId(entry.meta.account) ? "tokenized" : "plain";
  const rec = entry.meta.recipient;
  const hint = entry.meta.ownerHint || null;
  const key = `${acc}\u0000${rec === null ? "\u0001" : rec}\u0000${hint === null ? "\u0001" : hint}`;
  let cls = map.get(key);
  if (!cls) {
    cls = { acc, rec, recKind: rec === null ? null : (TOKEN_KIND_RE.exec(rec)?.[1] ?? null), hint, node: addNode(adj), entries: [] };
    map.set(key, cls);
  }
  cls.entries.push(entry);
  return cls;
}

function wireKindChain(
  adj: FlowEdge[][],
  order: readonly string[],
  oKinds: ReadonlyMap<string, number>,
  cKinds: ReadonlyMap<string, number>,
): void {
  let prev = -1;
  for (let i = 0; i < order.length - 1; i++) {
    const node = addNode(adj);
    if (prev !== -1) addEdge(adj, prev, node, INF);
    const cNode = cKinds.get(order[i] ?? "");
    if (cNode !== undefined) addEdge(adj, cNode, node, INF);
    const oNode = oKinds.get(order[i + 1] ?? "");
    if (oNode !== undefined) addEdge(adj, node, oNode, INF);
    prev = node;
  }
}

export function matchSameAmountSignature<T extends FlowMatchEntry>(
  originals: readonly T[],
  corrections: readonly T[],
  work?: FlowWork,
): { supersededOriginals: T[]; pairedCorrections: T[] } {
  if (originals.length === 0 || corrections.length === 0) return { supersededOriginals: [], pairedCorrections: [] };
  const adj: FlowEdge[][] = [];
  const source = addNode(adj);
  const sink = addNode(adj);
  const origClasses = new Map<string, ScopeClass<T>>();
  for (const entry of originals) getOrAddClass(adj, origClasses, entry);
  const corrClasses = new Map<string, ScopeClass<T>>();
  const tierRuns: Array<Array<{ classNode: number; entries: T[] }>> = Array.from({ length: 8 }, () => []);
  for (const entry of corrections) {
    const cls = getOrAddClass(adj, corrClasses, entry);
    const runs = tierRuns[(entry.meta.account ? 4 : 0) + (entry.meta.recipient ? 2 : 0) + (entry.meta.ownerHint ? 1 : 0)];
    if (!runs) continue;
    const last = runs[runs.length - 1];
    if (last && last.classNode === cls.node) last.entries.push(entry);
    else runs.push({ classNode: cls.node, entries: [entry] });
  }
  let hasCorrNullHint = false;
  let hasCorrNonNullHint = false;
  let hasCorrNullRec = false;
  for (const cls of corrClasses.values()) {
    if (cls.hint === null) hasCorrNullHint = true;
    else hasCorrNonNullHint = true;
    if (cls.rec === null) hasCorrNullRec = true;
  }
  const sinkEdges: Array<{ cls: ScopeClass<T>; edge: FlowEdge }> = [];
  const hubs = new Map<string, number>();
  const kindGroups = new Map<string, { oKinds: Map<string, number>; cKinds: Map<string, number> }>();
  for (const cls of origClasses.values()) {
    sinkEdges.push({ cls, edge: addEdge(adj, cls.node, sink, cls.entries.length) });
    const hModes: string[] = [];
    if (hasCorrNullHint) hModes.push("A");
    if (hasCorrNonNullHint) hModes.push(cls.hint === null ? "N" : `E:${cls.hint}`);
    for (const hMode of hModes) {
      const prefix = `${cls.acc}\u0000${hMode}`;
      if (hasCorrNullRec) addEdge(adj, getOrAddNode(adj, hubs, `${prefix}\u0000A`), cls.node, INF);
      addEdge(adj, getOrAddNode(adj, hubs, `${prefix}\u0000${cls.rec === null ? "N" : `E:${cls.rec}`}`), cls.node, INF);
      if (cls.recKind !== null) {
        const group = kindGroups.get(prefix) ?? { oKinds: new Map(), cKinds: new Map() };
        kindGroups.set(prefix, group);
        addEdge(adj, getOrAddNode(adj, group.oKinds, cls.recKind), cls.node, INF);
      }
    }
  }
  for (const cls of corrClasses.values()) {
    for (const oAcc of COMPAT_O_ACC[cls.acc]) {
      for (const hMode of cls.hint === null ? ["A"] : ["N", `E:${cls.hint}`]) {
        const prefix = `${oAcc}\u0000${hMode}`;
        for (const rKey of cls.rec === null ? ["A"] : ["N", `E:${cls.rec}`]) {
          const hub = hubs.get(`${prefix}\u0000${rKey}`);
          if (hub !== undefined) addEdge(adj, cls.node, hub, INF);
        }
        if (cls.recKind !== null) {
          const group = kindGroups.get(prefix);
          if (group && group.oKinds.size > 0) addEdge(adj, cls.node, getOrAddNode(adj, group.cKinds, cls.recKind), INF);
        }
      }
    }
  }
  for (const { oKinds, cKinds } of kindGroups.values()) {
    if (oKinds.size === 0 || cKinds.size === 0) continue;
    const allKinds = [...new Set([...oKinds.keys(), ...cKinds.keys()])];
    if (allKinds.length < 2) continue;
    wireKindChain(adj, allKinds, oKinds, cKinds);
    wireKindChain(adj, [...allKinds].reverse(), oKinds, cKinds);
  }
  const baseNodeCount = adj.length;
  const superS = addNode(adj);
  const superT = addNode(adj);
  const level = new Int32Array(adj.length);
  const queue = new Int32Array(adj.length);
  const iter = new Int32Array(adj.length);
  const owner = new Int32Array(adj.length);
  let nextTag = 0;
  let internalNodes: number[] | null = null;

  const lexOptimize = (rawRuns: readonly RunEdge<T>[], activeNodes: readonly number[]): void => {
    const runs = trimContendingRuns(rawRuns);
    if (runs.length <= 1 || activeNodes.length === 0) return;
    const mid = runs.length >> 1;
    const left = runs.slice(0, mid);
    const right = runs.slice(mid);
    if (!left.some((run) => run.edge.flow < run.edge.cap)) {
      lexOptimize(right, activeNodes);
      return;
    }
    if (!right.some((run) => run.edge.flow > 0)) {
      lexOptimize(left, activeNodes);
      return;
    }
    const sAdj = adj[superS];
    const tAdj = adj[superT];
    if (!sAdj || !tAdj) return;
    sAdj.length = 0;
    tAdj.length = 0;
    const leftAdded: Array<{ run: RunEdge<T>; edge: FlowEdge }> = [];
    const rightAdded: Array<{ run: RunEdge<T>; edge: FlowEdge }> = [];
    for (const run of left) {
      const slack = run.edge.cap - run.edge.flow;
      if (slack > 0) leftAdded.push({ run, edge: addEdge(adj, superS, run.classNode, slack) });
    }
    for (const run of right) {
      if (run.edge.flow > 0) rightAdded.push({ run, edge: addEdge(adj, run.classNode, superT, run.edge.flow) });
    }
    const tag = ++nextTag;
    for (let i = 0; i < activeNodes.length; i++) owner[activeNodes[i] ?? 0] = tag;
    owner[superS] = tag;
    owner[superT] = tag;
    dinicAugment(adj, superS, superT, level, queue, iter, owner, tag, activeNodes, work);
    for (const { run, edge } of leftAdded) {
      if (edge.flow > 0) {
        run.edge.flow += edge.flow;
        const rev = adj[run.classNode]?.[run.edge.rev];
        if (rev) rev.flow -= edge.flow;
      }
    }
    for (const { run, edge } of rightAdded) {
      if (edge.flow > 0) {
        run.edge.flow -= edge.flow;
        const rev = adj[run.classNode]?.[run.edge.rev];
        if (rev) rev.flow += edge.flow;
      }
    }
    const leftNodes: number[] = [];
    const rightNodes: number[] = [];
    for (let i = 0; i < activeNodes.length; i++) {
      const u = activeNodes[i] ?? 0;
      if ((level[u] ?? -1) !== -1) leftNodes.push(u);
      else rightNodes.push(u);
    }
    const leftRuns = left.filter((run) => (level[run.classNode] ?? -1) !== -1);
    const rightRuns = right.filter((run) => (level[run.classNode] ?? -1) === -1);
    for (let i = rightAdded.length - 1; i >= 0; i--) {
      const item = rightAdded[i];
      if (item) adj[item.run.classNode]?.pop();
    }
    for (let i = leftAdded.length - 1; i >= 0; i--) {
      const item = leftAdded[i];
      if (item) adj[item.run.classNode]?.pop();
    }
    sAdj.length = 0;
    tAdj.length = 0;
    lexOptimize(leftRuns, leftNodes);
    lexOptimize(rightRuns, rightNodes);
  };

  const runEdges: RunEdge<T>[] = [];
  for (let rank = 7; rank >= 0; rank--) {
    const runs = tierRuns[rank];
    if (!runs || runs.length === 0) continue;
    const tierEdges: RunEdge<T>[] = [];
    for (const run of runs) {
      const item: RunEdge<T> = {
        classNode: run.classNode,
        entries: run.entries,
        edge: addEdge(adj, source, run.classNode, run.entries.length),
      };
      runEdges.push(item);
      tierEdges.push(item);
    }
    const tag = ++nextTag;
    owner.fill(tag, 0, baseNodeCount);
    owner[superS] = -1;
    owner[superT] = -1;
    dinicAugment(adj, source, sink, level, queue, iter, owner, tag, null, work);
    const trimmed = trimContendingRuns(tierEdges);
    if (trimmed.length >= 2) {
      if (!internalNodes) {
        internalNodes = [];
        for (let u = 2; u < baseNodeCount; u++) internalNodes.push(u);
      }
      lexOptimize(trimmed, internalNodes);
    }
  }
  const visited = new Uint8Array(adj.length);
  let head = 0;
  let tail = 0;
  for (const { cls, edge } of sinkEdges) {
    if (edge.flow < edge.cap) {
      visited[cls.node] = 1;
      queue[tail++] = cls.node;
    }
  }
  while (head < tail) {
    for (const e of adj[queue[head++] ?? 0] ?? []) {
      if (e.to !== source && e.to !== sink && !visited[e.to] && (!e.isForward || e.flow > 0)) {
        visited[e.to] = 1;
        queue[tail++] = e.to;
      }
    }
  }
  const supersededOriginals: T[] = [];
  for (const { cls } of sinkEdges) {
    if (!visited[cls.node]) supersededOriginals.push(...cls.entries);
  }
  const pairedCorrections: T[] = [];
  for (const { classNode, entries, edge } of runEdges) {
    if (!visited[classNode] && edge.flow > 0) pairedCorrections.push(...entries.slice(0, edge.flow));
  }
  return { supersededOriginals, pairedCorrections };
}
