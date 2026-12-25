import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";
import { Z3_TARGET_MANIFEST, type Z3TargetManifestEntry } from "./z3-target-manifest.ts";

const JS_IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["'](\.[^"']+)["']|\bimport\(\s*["'](\.[^"']+)["']\s*\)/g;
const SKIP_DIRS = new Set(["__pycache__"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVerificationTuple(value: unknown): value is readonly [string, string] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isValidManifestKey(key: string): boolean {
  return key.startsWith("formal/z3/") && key.length > "formal/z3/".length && !key.endsWith("/") && !key.includes("..") && !key.includes("\\");
}

export function listFormalZ3Files(repoRoot: string): string[] {
  const z3Dir = path.resolve(repoRoot, "formal/z3");
  if (!existsSync(z3Dir)) return [];
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(path.join(dir, entry.name));
        continue;
      }
      if (!entry.isFile() || entry.name.endsWith(".pyc") || entry.name.endsWith(".pyo")) continue;
      files.push(path.relative(repoRoot, path.join(dir, entry.name)).split(path.sep).join("/"));
    }
  };
  walk(z3Dir);
  return files.sort();
}

function parseAnchoredFileVerification(parsed: unknown): Record<string, readonly [string, string]> {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("coverage_ratchet_map.ANCHORED_FILE_VERIFICATION did not return a JSON object");
  }
  const result: Record<string, readonly [string, string]> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!isVerificationTuple(value)) {
      throw new Error(`invalid ANCHORED_FILE_VERIFICATION tuple for ${key}`);
    }
    result[key] = value;
  }
  return result;
}

function parseZ3TaskModules(parsed: unknown): Record<string, readonly string[]> {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("coverage_ratchet_tasks._discover_task_modules did not return a JSON object");
  }
  const result: Record<string, readonly string[]> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (!isStringArray(value)) {
      throw new Error(`invalid task module list for ${key}`);
    }
    result[key] = value;
  }
  return result;
}

export interface Z3ManifestMetadata {
  anchoredFiles: string[];
  anchoredFileVerification: Record<string, readonly [string, string]>;
  taskModules: Record<string, readonly string[]>;
}

export function loadZ3ManifestMetadata(python: string, repoRoot: string): Z3ManifestMetadata {
  const snippet = [
    "import json, sys",
    "from pathlib import Path",
    "sys.path.insert(0, 'formal/z3')",
    "from anchor_definitions import _ordered",
    "from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION",
    "from coverage_ratchet_tasks import _discover_task_modules",
    "mods = _discover_task_modules(Path('.').resolve())",
    "print(json.dumps({'anchoredFiles': sorted(_ordered().keys()), 'anchoredFileVerification': {k: list(v) for k, v in ANCHORED_FILE_VERIFICATION.items()}, 'taskModules': {k: sorted(v) for k, v in mods.items()}}))",
  ].join("; ");
  const out = execFileSync(python, ["-S", "-c", snippet], { cwd: repoRoot, encoding: "utf8" });
  const parsed: unknown = JSON.parse(out);
  if (!isRecord(parsed)) {
    throw new Error("combined Z3 manifest metadata loader did not return a JSON object");
  }
  const { anchoredFiles, anchoredFileVerification, taskModules } = parsed;
  if (!isStringArray(anchoredFiles)) {
    throw new Error("anchor_definitions._ordered() did not return a JSON string array");
  }
  return {
    anchoredFiles,
    anchoredFileVerification: parseAnchoredFileVerification(anchoredFileVerification),
    taskModules: parseZ3TaskModules(taskModules),
  };
}

export function loadAnchoredFileVerification(python: string, repoRoot: string): Record<string, readonly [string, string]> {
  const snippet = [
    "import json, sys",
    "sys.path.insert(0, 'formal/z3')",
    "from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION",
    "print(json.dumps({k: list(v) for k, v in ANCHORED_FILE_VERIFICATION.items()}))",
  ].join("; ");
  const out = execFileSync(python, ["-S", "-c", snippet], { cwd: repoRoot, encoding: "utf8" });
  return parseAnchoredFileVerification(JSON.parse(out));
}

export function loadZ3TaskModules(python: string, repoRoot: string): Record<string, readonly string[]> {
  const snippet = [
    "import json, sys",
    "from pathlib import Path",
    "sys.path.insert(0, 'formal/z3')",
    "from coverage_ratchet_tasks import _discover_task_modules",
    "mods = _discover_task_modules(Path('.').resolve())",
    "print(json.dumps({k: sorted(v) for k, v in mods.items()}))",
  ].join("; ");
  const out = execFileSync(python, ["-S", "-c", snippet], { cwd: repoRoot, encoding: "utf8" });
  return parseZ3TaskModules(JSON.parse(out));
}

function resolveZ3JsImport(repoRoot: string, fromRel: string, specifier: string): string | null {
  const baseDir = path.dirname(path.resolve(repoRoot, fromRel));
  const rawPaths = [path.resolve(baseDir, specifier)];
  if (fromRel.startsWith("formal/z3/") && (specifier.startsWith("./src/") || specifier.startsWith("./formal/"))) {
    rawPaths.unshift(path.resolve(repoRoot, specifier.slice(2)));
  }
  for (const raw of rawPaths) {
    const candidates = [raw];
    if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
    if (!path.extname(raw)) candidates.push(`${raw}.ts`, `${raw}.js`, path.join(raw, "index.ts"), path.join(raw, "index.js"));
    for (const candidate of candidates) {
      if (existsSync(candidate)) {
        return path.relative(repoRoot, candidate).split(path.sep).join("/");
      }
    }
  }
  return null;
}

function collectJsRunnerImportedTargets(repoRoot: string, runnerRel: string, targetSet: ReadonlySet<string>): Set<string> {
  const found = new Set<string>();
  const visited = new Set<string>();
  const stack = [runnerRel];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);
    const fullPath = path.resolve(repoRoot, current);
    if (!existsSync(fullPath)) continue;
    const text = readFileSync(fullPath, "utf8");
    JS_IMPORT_RE.lastIndex = 0;
    for (let m = JS_IMPORT_RE.exec(text); m !== null; m = JS_IMPORT_RE.exec(text)) {
      const spec = m[1] ?? m[2];
      if (!spec) continue;
      const resolved = resolveZ3JsImport(repoRoot, current, spec);
      if (!resolved) continue;
      if (targetSet.has(resolved)) found.add(resolved);
      if (resolved.startsWith("formal/z3/") && resolved.endsWith(".js") && !visited.has(resolved)) {
        stack.push(resolved);
      }
    }
  }
  return found;
}

export interface Z3TargetManifestEvaluation {
  invalidKeys: string[];
  missingFiles: string[];
  unmappedFiles: string[];
  emptyEntries: string[];
  unknownTargets: { file: string; target: string }[];
  duplicateTargets: { file: string; target: string }[];
  omittedRunnerTargets: { runner: string; target: string }[];
  omittedTaskTargets: { task: string; file: string; target: string }[];
  ok: boolean;
}

function entryCoversTarget(entry: Z3TargetManifestEntry | undefined, target: string): boolean {
  if (entry === "full-suite") return true;
  return Array.isArray(entry) && entry.includes(target);
}

export function evaluateZ3TargetManifest(options: {
  repoRoot: string;
  manifest?: Readonly<Record<string, Z3TargetManifestEntry>>;
  targets?: readonly MutationTarget[];
  diskFiles?: readonly string[];
  anchoredFileVerification?: Readonly<Record<string, readonly [string, string]>>;
  taskModules?: Readonly<Record<string, readonly string[]>>;
}): Z3TargetManifestEvaluation {
  const {
    repoRoot,
    manifest = Z3_TARGET_MANIFEST,
    targets = MUTATION_TARGETS,
    diskFiles = listFormalZ3Files(repoRoot),
    anchoredFileVerification = {},
    taskModules = {},
  } = options;
  const targetSet = new Set(targets.map((t) => t.rel));
  const runnerRatchetTargets = new Map<string, Set<string>>();
  for (const [srcRel, tuple] of Object.entries(anchoredFileVerification)) {
    const runner = tuple[1];
    if (!targetSet.has(srcRel)) continue;
    let set = runnerRatchetTargets.get(runner);
    if (!set) {
      set = new Set<string>();
      runnerRatchetTargets.set(runner, set);
    }
    set.add(srcRel);
  }

  const invalidKeys: string[] = [];
  const missingFiles: string[] = [];
  const unmappedFiles = [...new Set(diskFiles)].filter((rel) => !Object.hasOwn(manifest, rel)).sort();
  const emptyEntries: string[] = [];
  const unknownTargets: { file: string; target: string }[] = [];
  const duplicateTargets: { file: string; target: string }[] = [];
  const omittedRunnerTargets: { runner: string; target: string }[] = [];
  const omittedTaskTargets: { task: string; file: string; target: string }[] = [];

  for (const key of Object.keys(manifest).sort()) {
    const entry = manifest[key];
    if (entry === undefined) continue;
    if (!isValidManifestKey(key)) {
      invalidKeys.push(key);
    }
    const existsOnDisk = existsSync(path.resolve(repoRoot, key));
    if (!existsOnDisk) {
      missingFiles.push(key);
    }
    if (Array.isArray(entry)) {
      if (entry.length === 0) {
        emptyEntries.push(key);
      }
      const seen = new Set<string>();
      for (const target of entry) {
        if (seen.has(target)) {
          duplicateTargets.push({ file: key, target });
        } else {
          seen.add(target);
        }
        if (!targetSet.has(target)) {
          unknownTargets.push({ file: key, target });
        }
      }
    }
    if (key.startsWith("formal/z3/") && key.endsWith(".js") && existsOnDisk && entry !== "full-suite") {
      const covered = Array.isArray(entry) ? new Set(entry) : new Set<string>();
      const required = collectJsRunnerImportedTargets(repoRoot, key, targetSet);
      const ratchet = runnerRatchetTargets.get(path.basename(key));
      if (ratchet) {
        for (const srcRel of ratchet) required.add(srcRel);
      }
      for (const req of [...required].sort()) {
        if (!covered.has(req)) {
          omittedRunnerTargets.push({ runner: key, target: req });
        }
      }
    }
  }

  for (const [srcRel, [task]] of Object.entries(anchoredFileVerification).sort(([a], [b]) => a.localeCompare(b))) {
    if (!targetSet.has(srcRel)) continue;
    const modules = taskModules[task];
    if (!modules || modules.length === 0) continue;
    const requiredModules = task === "minimal_drop_and_bun_check" ? modules.filter((mod) => mod === "bun_sync") : modules;
    for (const mod of [...requiredModules].sort()) {
      const pyRel = `formal/z3/${mod}.py`;
      if (!Object.hasOwn(manifest, pyRel)) continue;
      if (!entryCoversTarget(manifest[pyRel], srcRel)) {
        omittedTaskTargets.push({ task, file: pyRel, target: srcRel });
      }
    }
  }

  const ok =
    invalidKeys.length === 0 &&
    missingFiles.length === 0 &&
    unmappedFiles.length === 0 &&
    emptyEntries.length === 0 &&
    unknownTargets.length === 0 &&
    duplicateTargets.length === 0 &&
    omittedRunnerTargets.length === 0 &&
    omittedTaskTargets.length === 0;
  return {
    invalidKeys,
    missingFiles,
    unmappedFiles,
    emptyEntries,
    unknownTargets,
    duplicateTargets,
    omittedRunnerTargets,
    omittedTaskTargets,
    ok,
  };
}
