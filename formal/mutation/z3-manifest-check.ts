import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { MUTATION_TARGETS, type MutationTarget } from "./mutants.ts";
import { Z3_TARGET_MANIFEST, type Z3TargetManifestEntry } from "./z3-target-manifest.ts";

function isVerificationTuple(value: unknown): value is readonly [string, string] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string";
}

export function loadAnchoredFileVerification(python: string, repoRoot: string): Record<string, readonly [string, string]> {
  const snippet = [
    "import json, sys",
    "sys.path.insert(0, 'formal/z3')",
    "from coverage_ratchet_map import ANCHORED_FILE_VERIFICATION",
    "print(json.dumps({k: list(v) for k, v in ANCHORED_FILE_VERIFICATION.items()}))",
  ].join("; ");
  const out = execFileSync(python, ["-c", snippet], { cwd: repoRoot, encoding: "utf8" });
  const parsed: unknown = JSON.parse(out);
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

const JS_IMPORT_RE = /(?:import|export)\s+(?:type\s+)?(?:[^"']*?\s+from\s+)?["'](\.[^"']+)["']/g;

function resolveZ3JsImport(repoRoot: string, fromRel: string, specifier: string): string | null {
  const baseDir = path.dirname(path.resolve(repoRoot, fromRel));
  const raw = path.resolve(baseDir, specifier);
  const candidates = [raw];
  if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
  if (!path.extname(raw)) candidates.push(`${raw}.ts`, `${raw}.js`, path.join(raw, "index.ts"));
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return path.relative(repoRoot, candidate).split(path.sep).join("/");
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
      const spec = m[1];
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
  emptyEntries: string[];
  unknownTargets: { file: string; target: string }[];
  duplicateTargets: { file: string; target: string }[];
  omittedRunnerTargets: { runner: string; target: string }[];
  ok: boolean;
}

export function evaluateZ3TargetManifest(options: {
  repoRoot: string;
  manifest?: Readonly<Record<string, Z3TargetManifestEntry>>;
  targets?: readonly MutationTarget[];
  anchoredFileVerification?: Readonly<Record<string, readonly [string, string]>>;
}): Z3TargetManifestEvaluation {
  const { repoRoot, manifest = Z3_TARGET_MANIFEST, targets = MUTATION_TARGETS, anchoredFileVerification = {} } = options;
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
  const emptyEntries: string[] = [];
  const unknownTargets: { file: string; target: string }[] = [];
  const duplicateTargets: { file: string; target: string }[] = [];
  const omittedRunnerTargets: { runner: string; target: string }[] = [];

  for (const key of Object.keys(manifest).sort()) {
    const entry = manifest[key];
    if (entry === undefined) continue;
    if (!key.startsWith("formal/z3/")) {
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

  const ok =
    invalidKeys.length === 0 &&
    missingFiles.length === 0 &&
    emptyEntries.length === 0 &&
    unknownTargets.length === 0 &&
    duplicateTargets.length === 0 &&
    omittedRunnerTargets.length === 0;
  return { invalidKeys, missingFiles, emptyEntries, unknownTargets, duplicateTargets, omittedRunnerTargets, ok };
}
