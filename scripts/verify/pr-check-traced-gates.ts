import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FormalCacheSpec } from "./formal-cache.js";
import { formalZ3CacheMap } from "./formal-cache-specs.js";
import { exportGateCacheMap } from "./run-export-gates.js";
import { matchesInputPattern, traceStaticImports } from "./static-import-graph.js";

export type TracedGateName = "export-gates" | "formal-readiness-matrix" | "formal-source-conservation";

export interface TracedGateOptions {
  fallbackRoot?: string;
}

type CacheSpecSlice = Omit<FormalCacheSpec, "name" | "cwd">;

interface TracedGateDefinition {
  specs: () => readonly CacheSpecSlice[];
  runnerEntrypoints?: readonly string[];
  extraPatterns?: readonly RegExp[];
  excludePatterns?: readonly RegExp[];
}

interface ResolvedGateInputs {
  failed: boolean;
  tracedFiles: ReadonlySet<string>;
  extraInputs: readonly string[];
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const EXPORT_GATES_EXTRA_PATTERNS: readonly RegExp[] = [
  /^assets\/forms\//,
  /^config\/forms-\d{4}\.manifest\.json$/,
  /^scripts\/dev\/forms-\d{4}\.sha256$/,
  /^formal\/export\//,
];
const EXPORT_GATES_EXCLUDED_PATTERNS: readonly RegExp[] = [/^src\/tax\//];

const EXPORT_RUNNER_ENTRYPOINTS: readonly string[] = ["scripts/verify/run-export-gates.ts"];
const READINESS_SPEC = "readiness-matrix";

export function exportGateSpecNames(): string[] {
  return Object.keys(exportGateCacheMap("formal")).filter((name) => name !== READINESS_SPEC);
}

const TRACED_GATES: Record<TracedGateName, TracedGateDefinition> = {
  "export-gates": {
    specs: () => {
      const caches = exportGateCacheMap("formal");
      return exportGateSpecNames().flatMap((name) => caches[name] ?? []);
    },
    runnerEntrypoints: EXPORT_RUNNER_ENTRYPOINTS,
    extraPatterns: EXPORT_GATES_EXTRA_PATTERNS,
    excludePatterns: EXPORT_GATES_EXCLUDED_PATTERNS,
  },
  "formal-readiness-matrix": {
    specs: () => {
      const spec = exportGateCacheMap("formal")[READINESS_SPEC];
      return spec ? [spec] : [];
    },
    runnerEntrypoints: EXPORT_RUNNER_ENTRYPOINTS,
  },
  "formal-source-conservation": {
    specs: () => {
      const spec = formalZ3CacheMap("formal", "python3")["source-conservation"];
      return spec ? [spec] : [];
    },
  },
};

const repoRootCache = new Map<TracedGateName, ResolvedGateInputs>();
const specsCache = new Map<TracedGateName, readonly CacheSpecSlice[]>();

function getGateSpecs(gateName: TracedGateName): readonly CacheSpecSlice[] {
  const cached = specsCache.get(gateName);
  if (cached !== undefined) return cached;
  const specs = TRACED_GATES[gateName].specs();
  specsCache.set(gateName, specs);
  return specs;
}

function hasUsableEntrypoint(root: string, entrypoint: string): boolean {
  const abs = path.resolve(root, entrypoint);
  if (!existsSync(abs)) return false;
  const stat = statSync(abs);
  return stat.isFile() && stat.size > 0;
}

function resolveGateInputs(gateName: TracedGateName, root: string, fallbackRoot: string): ResolvedGateInputs {
  const resolvedRoot = path.resolve(root);
  const resolvedFallback = path.resolve(fallbackRoot);
  if (resolvedRoot === REPO_ROOT && resolvedFallback === REPO_ROOT) {
    const cached = repoRootCache.get(gateName);
    if (cached !== undefined) return cached;
  }
  const definition = TRACED_GATES[gateName];
  const specs = getGateSpecs(gateName);
  if (specs.length === 0) return { failed: true, tracedFiles: new Set(), extraInputs: [] };
  const entrypoints = [...(definition.runnerEntrypoints ?? []), ...specs.flatMap((spec) => spec.entrypoints ?? [])];
  const extraInputs = specs.flatMap((spec) => spec.extraInputs ?? []);
  const allFromRepoRoot =
    resolvedFallback === REPO_ROOT && entrypoints.every((ep) => !hasUsableEntrypoint(resolvedRoot, ep) || resolvedRoot === REPO_ROOT);
  if (allFromRepoRoot) {
    const cached = repoRootCache.get(gateName);
    if (cached !== undefined) return cached;
  }
  const tracedFiles = new Set<string>();
  const entrypointsByRoot = new Map<string, string[]>();
  for (const entrypoint of entrypoints) {
    const traceRoot = hasUsableEntrypoint(resolvedRoot, entrypoint)
      ? resolvedRoot
      : hasUsableEntrypoint(resolvedFallback, entrypoint)
        ? resolvedFallback
        : null;
    if (traceRoot === null) return { failed: true, tracedFiles: new Set(), extraInputs: [] };
    const list = entrypointsByRoot.get(traceRoot);
    if (list !== undefined) list.push(entrypoint);
    else entrypointsByRoot.set(traceRoot, [entrypoint]);
  }
  for (const [traceRoot, rootEntrypoints] of entrypointsByRoot) {
    try {
      for (const abs of traceStaticImports(rootEntrypoints, traceRoot)) {
        const rel = path.relative(traceRoot, abs).split(path.sep).join("/");
        if (!rel.startsWith("..") && !path.isAbsolute(rel)) tracedFiles.add(rel);
      }
    } catch {
      return { failed: true, tracedFiles: new Set(), extraInputs: [] };
    }
  }
  const resolved: ResolvedGateInputs = { failed: false, tracedFiles, extraInputs };
  if (allFromRepoRoot) repoRootCache.set(gateName, resolved);
  return resolved;
}

export function isTracedGateTriggered(
  gateName: TracedGateName,
  changed: readonly string[],
  root: string,
  options: TracedGateOptions = {},
): boolean {
  const definition = TRACED_GATES[gateName];
  const inputs = resolveGateInputs(gateName, root, options.fallbackRoot ?? REPO_ROOT);
  if (inputs.failed) return true;
  return changed.some((file) => {
    if (definition.excludePatterns?.some((pattern) => pattern.test(file))) return false;
    if (inputs.tracedFiles.has(file)) return true;
    if (inputs.extraInputs.some((pattern) => matchesInputPattern(file, pattern))) return true;
    return definition.extraPatterns?.some((pattern) => pattern.test(file)) ?? false;
  });
}
