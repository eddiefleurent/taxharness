import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { changedEquivalenceModules, isEquivalenceFile } from "./equivalence-diff.ts";
import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";
import { extractRuntimeRelativeImports } from "./reachability.ts";
import { Z3_TARGET_MANIFEST, type Z3TargetManifestEntry } from "./z3-target-manifest.ts";

export const INDEXED_SOURCE_ROOTS = ["src/tax/", "src/pipeline/", "src/ai/native-pdf/"] as const;

function normalizeRel(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join("/");
}

function isIndexedSourcePath(rel: string): boolean {
  return INDEXED_SOURCE_ROOTS.some((prefix) => rel.startsWith(prefix));
}

function listIndexedTsFiles(root: string, dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (normalizeRel(root, full) === "src/tax/states") continue;
      out.push(...listIndexedTsFiles(root, full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      out.push(normalizeRel(root, full));
    }
  }
  return out;
}

function resolveRelativeTsImport(root: string, fromRel: string, specifier: string): string | null {
  const baseDir = path.dirname(path.join(root, fromRel));
  const raw = path.resolve(baseDir, specifier);
  const candidates = [raw];
  if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
  if (!raw.endsWith(".ts")) candidates.push(`${raw}.ts`, path.join(raw, "index.ts"));
  for (const candidate of candidates) {
    if (existsSync(candidate)) return normalizeRel(root, candidate);
  }
  return null;
}

function addDependent(reverse: Map<string, Set<string>>, imported: string, dependent: string): void {
  let deps = reverse.get(imported);
  if (!deps) {
    deps = new Set<string>();
    reverse.set(imported, deps);
  }
  deps.add(dependent);
}

function indexedImports(root: string, rel: string, cache?: Map<string, string[]>): string[] {
  const cached = cache?.get(rel);
  if (cached !== undefined) return cached;
  const text = readFileSync(path.join(root, rel), "utf8");
  const imports = extractRuntimeRelativeImports(rel, text)
    .map((spec) => resolveRelativeTsImport(root, rel, spec))
    .filter((imported): imported is string => imported !== null && isIndexedSourcePath(imported));
  cache?.set(rel, imports);
  return imports;
}

function addStateTargetClosure(
  root: string,
  reverse: Map<string, Set<string>>,
  targetRel: string,
  cache: Map<string, string[]>,
): void {
  if (!existsSync(path.join(root, targetRel))) return;
  const queue = [targetRel];
  const seen = new Set(queue);
  for (const current of queue) {
    for (const imported of indexedImports(root, current, cache)) {
      if (seen.has(imported)) continue;
      seen.add(imported);
      queue.push(imported);
      addDependent(reverse, imported, targetRel);
    }
  }
}

export function buildReverseTaxImportGraph(
  root: string,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): Map<string, Set<string>> {
  const reverse = new Map<string, Set<string>>();
  const importCache = new Map<string, string[]>();
  for (const prefix of INDEXED_SOURCE_ROOTS) {
    const dir = path.join(root, prefix.slice(0, -1));
    if (!existsSync(dir)) continue;
    for (const rel of listIndexedTsFiles(root, dir)) {
      for (const imported of indexedImports(root, rel, importCache)) addDependent(reverse, imported, rel);
    }
  }
  for (const target of targets) {
    if (target.rel.startsWith("src/tax/states/")) addStateTargetClosure(root, reverse, target.rel, importCache);
  }
  return reverse;
}

export function gitChangedFiles(root: string, ref: string): string[] {
  const runDiff = (range: string): string | null => {
    try {
      return execFileSync("git", ["diff", "--name-only", range], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      return null;
    }
  };
  const output = runDiff(`${ref}...HEAD`) ?? runDiff(ref);
  if (output === null) throw new Error(`git diff failed for ref "${ref}"`);
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

const targetMapCache = new WeakMap<readonly MutationTarget[], Map<string, MutationTarget>>();

function targetByRelMap(targets: readonly MutationTarget[]): Map<string, MutationTarget> {
  let cached = targetMapCache.get(targets);
  if (cached === undefined) {
    cached = new Map(targets.map((t) => [t.rel, t]));
    targetMapCache.set(targets, cached);
  }
  return cached;
}

export function selectTargetsForChangedFiles(
  changedFiles: readonly string[],
  targets: readonly MutationTarget[],
  reverseTaxImports: ReadonlyMap<string, ReadonlySet<string>>,
  z3Manifest: Readonly<Record<string, Z3TargetManifestEntry>> = Z3_TARGET_MANIFEST,
  equivalenceModules: readonly string[] | null = null,
): { targets: MutationTarget[]; reason: string } {
  const byRel = targetByRelMap(targets);
  const selected = new Set<string>();
  const visited = new Set<string>();
  let touchedFormalHarness = false;

  for (const rel of changedFiles) {
    if (isIndexedSourcePath(rel)) {
      if (visited.has(rel)) continue;
      const queue: string[] = [rel];
      visited.add(rel);
      for (let i = 0; i < queue.length; i++) {
        const current = queue[i];
        if (current === undefined) continue;
        if (byRel.has(current)) selected.add(current);
        const dependents = reverseTaxImports.get(current);
        if (!dependents) continue;
        for (const dep of dependents) {
          if (visited.has(dep)) continue;
          visited.add(dep);
          queue.push(dep);
        }
      }
      continue;
    }
    if (rel.startsWith("formal/z3/")) {
      const entry = Object.hasOwn(z3Manifest, rel) ? z3Manifest[rel] : undefined;
      if (entry === undefined || entry === "full-suite") {
        touchedFormalHarness = true;
      } else if (entry !== "none") {
        if (entry.length === 0) {
          touchedFormalHarness = true;
        } else {
          for (const targetRel of entry) {
            if (byRel.has(targetRel)) selected.add(targetRel);
            else touchedFormalHarness = true;
          }
        }
      }
      continue;
    }
    if (equivalenceModules !== null && isEquivalenceFile(rel)) {
      for (const targetRel of equivalenceModules) {
        if (byRel.has(targetRel)) selected.add(targetRel);
        else touchedFormalHarness = true;
      }
      continue;
    }
    if (rel.startsWith("formal/mutation/") || rel === "scripts/verify/shard-spec.ts") {
      touchedFormalHarness = true;
    }
  }

  if (touchedFormalHarness) {
    return { targets: [...targets], reason: "full suite (formal harness changed)" };
  }
  if (selected.size === 0) {
    return { targets: [], reason: "diff-scoped targets" };
  }

  return { targets: targets.filter((t) => selected.has(t.rel)), reason: "diff-scoped targets" };
}

export function selectTargetsByOnlyFilters(filters: readonly string[], targets: readonly MutationTarget[]): MutationTarget[] {
  const tokens = filters
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (tokens.length === 0) return [...targets];
  const matched = new Map<string, MutationTarget>();
  for (const token of tokens) {
    const hits = targets.filter((t) => t.rel.includes(token));
    if (hits.length === 0) throw new Error(`--only "${token}" matched no mutation targets`);
    for (const hit of hits) matched.set(hit.rel, hit);
  }
  return [...matched.values()];
}

export async function evaluateMutationSelectionForRef(
  root: string,
  changedFrom: string,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): Promise<{ needed: boolean; targets: MutationTarget[]; reason: string; changedCount: number }> {
  const changed = gitChangedFiles(root, changedFrom);
  const reverse = buildReverseTaxImportGraph(root, targets);
  const equivalenceModules = await changedEquivalenceModules(root, changedFrom, changed);
  const selection = selectTargetsForChangedFiles(changed, targets, reverse, undefined, equivalenceModules);
  return {
    needed: selection.targets.length > 0,
    targets: selection.targets,
    reason: selection.reason,
    changedCount: changed.length,
  };
}

export function evaluateMutationSelectionForFiles(
  root: string,
  changed: readonly string[],
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): { needed: boolean; targets: MutationTarget[]; reason: string; changedCount: number } {
  const direct = selectTargetsForChangedFiles(changed, targets, new Map());
  if (direct.targets.length > 0) {
    return { needed: true, targets: direct.targets, reason: direct.reason, changedCount: changed.length };
  }
  const reverse = buildReverseTaxImportGraph(root, targets);
  const selection = selectTargetsForChangedFiles(changed, targets, reverse);
  return {
    needed: selection.targets.length > 0,
    targets: selection.targets,
    reason: selection.reason,
    changedCount: changed.length,
  };
}

export function listSelectingSourceFiles(
  root: string,
  targets: readonly MutationTarget[] = MUTATION_TARGETS,
): string[] {
  const reverse = buildReverseTaxImportGraph(root, targets);
  const selecting = new Set<string>();
  for (const target of targets) {
    if (isIndexedSourcePath(target.rel)) selecting.add(target.rel);
  }
  for (const rel of reverse.keys()) {
    if (selectTargetsForChangedFiles([rel], targets, reverse).targets.length > 0) {
      selecting.add(rel);
    }
  }
  return [...selecting].sort();
}

function cliArgValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function parseChangedFilesJson(raw: string): string[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed) || !parsed.every((item): item is string => typeof item === "string")) {
    throw new Error("--changed-files-json must be a JSON array of file paths");
  }
  return parsed;
}

if (import.meta.main) {
  try {
    const argv = process.argv.slice(2);
    const rootArg = cliArgValue(argv, "--root");
    const root = rootArg ? path.resolve(rootArg) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    if (argv.includes("--list-selecting-sources-json")) {
      process.stdout.write(`${JSON.stringify(listSelectingSourceFiles(root))}\n`);
    } else {
      const changedFrom = cliArgValue(argv, "--changed-from")?.trim();
      const changedFilesJson = cliArgValue(argv, "--changed-files-json");
      if (!changedFrom && changedFilesJson === undefined) {
        throw new Error("--changed-from <ref>, --changed-files-json <json>, or --list-selecting-sources-json is required");
      }
      const result =
        changedFilesJson !== undefined
          ? evaluateMutationSelectionForFiles(root, parseChangedFilesJson(changedFilesJson))
          : await evaluateMutationSelectionForRef(root, changedFrom ?? "");
      if (argv.includes("--json")) {
        process.stdout.write(
          `${JSON.stringify({ needed: result.needed, targetCount: result.targets.length, reason: result.reason, changedCount: result.changedCount })}\n`,
        );
      } else {
        process.stdout.write(`needed=${result.needed ? "true" : "false"}\n`);
      }
    }
  } catch (error: unknown) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
