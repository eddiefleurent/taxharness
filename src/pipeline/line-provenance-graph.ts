import type { LineProvenance } from "../tax/index.js";

export function traceKey(line: string): string {
  return line
    .trim()
    .replace(/\s+\(.+\)$/, "")
    .replace(/\s+total gain or loss$/i, "")
    .toLowerCase();
}

const LOGICAL_LINKS: ReadonlyArray<readonly [string, string, string, string]> = [
  ["Form 1040", "1a", "Form 1040", "1z"],
  ["Schedule B", "4", "Form 1040", "2b"],
  ["Schedule B", "6", "Form 1040", "3b"],
  ["Schedule D", "7", "Form 1040", "7a"],
  ["Schedule D", "15", "Form 1040", "7a"],
  ["Schedule D", "7", "Form 1040", "7"],
  ["Schedule D", "15", "Form 1040", "7"],
];

export function traceRelations(selected: LineProvenance, lines: readonly LineProvenance[]) {
  const steps = new Map<string, string[]>();
  for (const line of lines) {
    for (const step of line.steps) steps.set(step.id, [...step.from]);
  }
  const finalId = (line: LineProvenance) => line.steps.at(-1)?.id;
  const byFormLine = new Map(lines.map((line) => [`${line.form}\0${traceKey(line.line)}`, line] as const));
  for (const [srcForm, srcLine, dstForm, dstLine] of LOGICAL_LINKS) {
    const src = byFormLine.get(`${srcForm}\0${traceKey(srcLine)}`);
    const dst = byFormLine.get(`${dstForm}\0${traceKey(dstLine)}`);
    const srcId = src ? finalId(src) : undefined;
    const dstId = dst ? finalId(dst) : undefined;
    if (srcId && dstId) {
      const existing = steps.get(dstId);
      if (existing && !existing.includes(srcId)) existing.push(srcId);
    }
  }
  const reachable = (start?: string) => {
    const seen = new Set<string>();
    const queue = start ? [start] : [];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      if (seen.has(id)) continue;
      seen.add(id);
      queue.push(...(steps.get(id) ?? []));
    }
    return seen;
  };
  const upstreamIds = reachable(finalId(selected));
  const selectedId = finalId(selected);
  const others = lines.filter((line) => line !== selected);
  return {
    facts: lines.flatMap((line) => line.given.filter((fact) => upstreamIds.has(fact.id))),
    upstream: others.filter((line) => upstreamIds.has(finalId(line) ?? "")),
    downstream: selectedId ? others.filter((line) => reachable(finalId(line)).has(selectedId)) : [],
  };
}
