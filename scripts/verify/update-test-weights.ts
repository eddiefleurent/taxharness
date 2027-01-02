import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { allTestFiles } from "../../vitest-projects.js";
import { classifyTestLane } from "./pr-check-lanes.js";
import measured from "./test-weights.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const WEIGHTS_PATH = path.join(ROOT, "scripts/verify/test-weights.json");

export function vitestTestFiles(root = ROOT): string[] {
  return allTestFiles(root).filter((file) => classifyTestLane(file, root) !== "bun-fast");
}

export function mergeTestTimes(
  log: string,
  known: Readonly<Record<string, number>>,
  files: readonly string[],
): { seconds: Record<string, number>; read: number } {
  const existing = new Set(files);
  const times = new Map<string, number>();
  for (const [, seconds = "", file = ""] of log.matchAll(/\[test-time\] ([\d.]+)s (tests\/\S+)/g)) {
    if (!existing.has(file)) continue;
    times.set(file, Math.max(times.get(file) ?? 0, Number(seconds)));
  }
  const merged = [...new Map([...Object.entries(known), ...times])].filter(([file]) => existing.has(file));
  return { seconds: Object.fromEntries(merged.sort(([a], [b]) => (a < b ? -1 : 1))), read: times.size };
}

if (import.meta.main) {
  const { seconds, read } = mergeTestTimes(readFileSync(0, "utf8"), measured.seconds, vitestTestFiles(ROOT));
  if (read === 0) throw new Error("no matching Vitest [test-time] lines on standard input; pass the logs of main's unit test jobs");
  writeFileSync(WEIGHTS_PATH, `${JSON.stringify({ seconds }, null, 2)}\n`);
  console.log(`Updated ${read} test times`);
}
