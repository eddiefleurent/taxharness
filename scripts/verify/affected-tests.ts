import { spawnSync } from "node:child_process";
import path from "node:path";
import { analyzeInParallel, CODE_FILE, type FileAnalysis, MIN_PARALLEL_FILES } from "./affected-analyze.js";
import { DemandGraph, indexRepo, type RepoIndex } from "./affected-graph.js";

const GLOBAL_TRIGGERS: readonly RegExp[] = [
  /^package\.json$/,
  /^bun\.lockb?$/,
  /^tsconfig(?:\.[\w-]+)?\.json$/,
  /^vitest(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/,
  /^vite(?:\.[\w-]+)?\.config\.[cm]?[jt]s$/,
  /^vitest-projects\.ts$/,
  /^\.bun-version$/,
  /^\.node-version$/,
  /^bunfig\.toml$/,
  /^tests\/setup-fast-check\.ts$/,
  /^patches\//,
];
const CONFIG_ENTRYPOINTS = ["vitest.config.ts", "vite.config.ts", "vitest-projects.ts"];

export interface AffectedResult {
  fullSuite: boolean;
  reason: string;
  changed: string[];
  affected: string[];
  total: number;
}

function configClosure(graph: DemandGraph, files: ReadonlySet<string>): Set<string> {
  const closure = new Set<string>();
  const queue = CONFIG_ENTRYPOINTS.filter((file) => files.has(file));
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || closure.has(file)) continue;
    closure.add(file);
    for (const spec of graph.specifiersOf(file)) {
      const target = graph.resolve(file, spec);
      if (target !== null && "file" in target) queue.push(target.file);
    }
  }
  return closure;
}

function normalizeChanged(changedInput: readonly string[]): string[] {
  return [...new Set(changedInput.map((file) => file.trim().replace(/^\.\//, "")).filter((file) => file.length > 0))].sort();
}

export function createAffectedResolver(root: string): (changedInput: readonly string[]) => AffectedResult {
  return affectedResolverFor(indexRepo(path.resolve(root)));
}

function affectedResolverFor(
  repo: RepoIndex,
  prepared?: ReadonlyMap<string, FileAnalysis>,
): (changedInput: readonly string[]) => AffectedResult {
  const all = repo.tests;
  const graph = new DemandGraph(repo, prepared);
  const globals = configClosure(graph, repo.files);
  let built = false;
  return (changedInput) => {
    const changed = normalizeChanged(changedInput);
    const trigger = changed.find((file) => globals.has(file) || GLOBAL_TRIGGERS.some((pattern) => pattern.test(file)));
    if (trigger !== undefined) {
      return { fullSuite: true, reason: `global trigger changed: ${trigger}`, changed, affected: all, total: all.length };
    }
    if (!built) {
      graph.build();
      built = true;
    }
    const affected = new Set(graph.affectedBy(changed));
    for (const file of changed) if (all.includes(file)) affected.add(file);
    const selected = [...affected].sort();
    return {
      fullSuite: false,
      reason: `${selected.length} of ${all.length} tests reach a changed file`,
      changed,
      affected: selected,
      total: all.length,
    };
  };
}

export function computeAffectedTests(root: string, changedInput: readonly string[]): AffectedResult {
  return createAffectedResolver(root)(changedInput);
}

function git(root: string, args: readonly string[]): string[] | null {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) return null;
  return result.stdout.split("\0").filter((line) => line.length > 0);
}

export function changedSince(root: string, base: string): string[] | null {
  const committed = git(root, ["diff", "--name-only", "-z", "--no-renames", `${base}...HEAD`]);
  const working = git(root, ["diff", "--name-only", "-z", "--no-renames", "HEAD"]);
  const untracked = git(root, ["ls-files", "-z", "--others", "--exclude-standard"]);
  if (committed === null || working === null || untracked === null) return null;
  return [...committed, ...working, ...untracked];
}

function parseArgs(argv: readonly string[]): { base?: string; files?: string[]; root: string; json: boolean } {
  const parsed: { base?: string; files?: string[]; root: string; json: boolean } = { root: process.cwd(), json: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === "--json") parsed.json = true;
    else if (flag === "--base" && value !== undefined) {
      parsed.base = value;
      i++;
    } else if (flag === "--files" && value !== undefined) {
      parsed.files = value.split(",");
      i++;
    } else if (flag === "--root" && value !== undefined) {
      parsed.root = path.resolve(value);
      i++;
    } else throw new Error(`Unknown or incomplete argument: ${flag}`);
  }
  return parsed;
}

async function resolveForCli(root: string, changed: readonly string[]): Promise<AffectedResult> {
  const repo = indexRepo(root);
  const triggered = changed.some((file) => GLOBAL_TRIGGERS.some((pattern) => pattern.test(file.trim())));
  const files = triggered ? [] : [...repo.files].filter((file) => CODE_FILE.test(file));
  const parallel = !triggered && process.versions.bun !== undefined && files.length >= MIN_PARALLEL_FILES;
  const prepared = parallel ? await analyzeInParallel(root, files, repo.topNames).catch(() => undefined) : undefined;
  return affectedResolverFor(repo, prepared)(changed);
}

async function main(argv: readonly string[]): Promise<number> {
  const args = parseArgs(argv);
  const started = performance.now();
  let result: AffectedResult;
  const changed = args.files ?? (args.base === undefined ? null : changedSince(args.root, args.base));
  if (changed === null) {
    const all = indexRepo(args.root).tests;
    const reason = args.base === undefined ? "no --base or --files given" : `git diff against ${args.base} failed`;
    result = { fullSuite: true, reason, changed: [], affected: all, total: all.length };
  } else result = await resolveForCli(args.root, changed);
  const elapsedMs = Math.round(performance.now() - started);
  if (args.json) process.stdout.write(`${JSON.stringify({ ...result, elapsedMs })}\n`);
  else {
    for (const file of result.affected) process.stdout.write(`${file}\n`);
    process.stderr.write(`affected-tests: ${result.reason} (${elapsedMs}ms)\n`);
  }
  return 0;
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
