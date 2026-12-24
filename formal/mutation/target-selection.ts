import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { MutationTarget } from "./mutants.ts";

const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.[^"']+)["']/g;
const INDEXED_SOURCE_ROOTS = ["src/tax/", "src/pipeline/", "src/ai/native-pdf/"] as const;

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

export function buildReverseTaxImportGraph(root: string): Map<string, Set<string>> {
  const reverse = new Map<string, Set<string>>();
  for (const prefix of INDEXED_SOURCE_ROOTS) {
    const dir = path.join(root, prefix.slice(0, -1));
    if (!existsSync(dir)) continue;
    for (const rel of listIndexedTsFiles(root, dir)) {
      const text = readFileSync(path.join(root, rel), "utf8");
      IMPORT_RE.lastIndex = 0;
      for (let m = IMPORT_RE.exec(text); m !== null; m = IMPORT_RE.exec(text)) {
        const spec = m[1];
        if (!spec) continue;
        const imported = resolveRelativeTsImport(root, rel, spec);
        if (!imported || !isIndexedSourcePath(imported)) continue;
        let deps = reverse.get(imported);
        if (!deps) {
          deps = new Set<string>();
          reverse.set(imported, deps);
        }
        deps.add(rel);
      }
    }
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

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function matchFormalZ3Targets(changedRel: string, targets: readonly MutationTarget[]): MutationTarget[] {
  const stem = path.basename(changedRel, path.extname(changedRel));
  const token = normalizeToken(stem);
  if (token.length < 3) return [];
  return targets.filter((t) => {
    const fileToken = normalizeToken(path.basename(t.rel, ".ts"));
    if (token.includes(fileToken) || fileToken.includes(token)) return true;
    return t.slice.some((s) => {
      const leaf = normalizeToken(s.split(".").at(-1) ?? s);
      return leaf.length >= 3 && (token.includes(leaf) || leaf.includes(token));
    });
  });
}

export function selectTargetsForChangedFiles(
  changedFiles: readonly string[],
  targets: readonly MutationTarget[],
  reverseTaxImports: ReadonlyMap<string, ReadonlySet<string>>,
): { targets: MutationTarget[]; reason: string } {
  const byRel = new Map(targets.map((t) => [t.rel, t]));
  const selected = new Map<string, MutationTarget>();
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
        const target = byRel.get(current);
        if (target) selected.set(target.rel, target);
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
      const matched = matchFormalZ3Targets(rel, targets);
      for (const target of matched) selected.set(target.rel, target);
      if (matched.length === 0) touchedFormalHarness = true;
      continue;
    }
    if (rel.startsWith("formal/mutation/")) {
      touchedFormalHarness = true;
    }
  }

  if (touchedFormalHarness) {
    return { targets: [...targets], reason: "full suite (formal harness changed)" };
  }

  return { targets: [...selected.values()], reason: "diff-scoped targets" };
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
