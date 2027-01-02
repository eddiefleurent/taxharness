import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type ts from "typescript5";
import type { MutationTarget } from "./mutants.ts";
import { CERTIFIED_SIDECAR_RUNNERS, type CertifiedSidecarSpec } from "./oracles.ts";
import { REPLAY_SECTION_ROOTS, SLOW_SECTIONS } from "./replay-sections.ts";

export { REPLAY_SECTION_ROOTS, SLOW_SECTIONS };

let cachedTs: typeof ts | null = null;

function loadTs(): typeof ts {
  if (cachedTs === null) {
    const mod: typeof ts = createRequire(import.meta.url)("typescript5");
    cachedTs = mod;
  }
  return cachedTs;
}

export function extractRuntimeRelativeImports(fileName: string, text: string): string[] {
  if (!text.includes("import") && !text.includes("export")) return [];
  const tsMod = loadTs();
  const kind = fileName.endsWith(".js") ? tsMod.ScriptKind.JS : tsMod.ScriptKind.TS;
  const sf = tsMod.createSourceFile(fileName, text, tsMod.ScriptTarget.Latest, false, kind);
  const specifiers: string[] = [];

  for (const stmt of sf.statements) {
    if (tsMod.isImportDeclaration(stmt) && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith(".")) continue;
      const clause = stmt.importClause;
      if (!clause) {
        specifiers.push(spec);
        continue;
      }
      if (clause.isTypeOnly) continue;
      if (!clause.name && clause.namedBindings && tsMod.isNamedImports(clause.namedBindings)) {
        const elems = clause.namedBindings.elements;
        if (elems.length > 0 && elems.every((el) => el.isTypeOnly)) continue;
      }
      specifiers.push(spec);
    } else if (tsMod.isExportDeclaration(stmt) && stmt.moduleSpecifier && tsMod.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith(".")) continue;
      if (stmt.isTypeOnly) continue;
      if (stmt.exportClause && tsMod.isNamedExports(stmt.exportClause)) {
        const elems = stmt.exportClause.elements;
        if (elems.length > 0 && elems.every((el) => el.isTypeOnly)) continue;
      }
      specifiers.push(spec);
    }
  }

  if (text.includes("import(")) {
    const visitDynamic = (node: ts.Node): void => {
      if (
        tsMod.isCallExpression(node) &&
        node.expression.kind === tsMod.SyntaxKind.ImportKeyword &&
        node.arguments.length >= 1
      ) {
        const first = node.arguments[0];
        if (first && tsMod.isStringLiteral(first) && first.text.startsWith(".")) {
          specifiers.push(first.text);
        }
      }
      tsMod.forEachChild(node, visitDynamic);
    };
    visitDynamic(sf);
  }

  return specifiers;
}

function normalizeRel(root: string, filePath: string): string {
  return path.relative(root, filePath).split(path.sep).join("/");
}

export function resolveModuleSpecifier(root: string, fromRel: string, specifier: string): string | null {
  const baseDir = path.dirname(path.resolve(root, fromRel));
  const rawBases = [path.resolve(baseDir, specifier)];
  if (fromRel.startsWith("formal/z3/") && (specifier.startsWith("./src/") || specifier.startsWith("./formal/"))) {
    rawBases.unshift(path.resolve(root, specifier.slice(2)));
  }
  for (const raw of rawBases) {
    const candidates = [raw];
    if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
    if (!path.extname(raw)) {
      candidates.push(`${raw}.ts`, `${raw}.js`, path.join(raw, "index.ts"), path.join(raw, "index.js"));
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return normalizeRel(root, candidate);
    }
  }
  return null;
}

const SKIP_DIRS = new Set(["__pycache__", "node_modules", "dist"]);

function listCodeFiles(root: string, dirRel: string, excludeDirRels: ReadonlySet<string>): string[] {
  const start = path.resolve(root, dirRel);
  if (!existsSync(start)) return [];
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        if (excludeDirRels.has(normalizeRel(root, full))) continue;
        walk(full);
      } else if (entry.isFile() && (entry.name.endsWith(".ts") || entry.name.endsWith(".js"))) {
        out.push(normalizeRel(root, full));
      }
    }
  };
  walk(start);
  return out;
}

export interface ModuleImportGraphs {
  forward: Map<string, Set<string>>;
  reverse: Map<string, Set<string>>;
}

export function buildRuntimeModuleGraphs(root: string): ModuleImportGraphs {
  const forward = new Map<string, Set<string>>();
  const reverse = new Map<string, Set<string>>();
  const exclude = new Set<string>();
  const files = [
    ...listCodeFiles(root, "src/tax", exclude),
    ...listCodeFiles(root, "src/pipeline", exclude),
    ...listCodeFiles(root, "src/ai/native-pdf", exclude),
    ...listCodeFiles(root, "formal/z3", exclude),
  ];

  const queued = new Set(files);
  for (const rel of files) {
    const text = readFileSync(path.resolve(root, rel), "utf8");
    let fwd = forward.get(rel);
    if (!fwd) {
      fwd = new Set<string>();
      forward.set(rel, fwd);
    }
    for (const spec of extractRuntimeRelativeImports(rel, text)) {
      const imported = resolveModuleSpecifier(root, rel, spec);
      if (!imported) continue;
      if (!queued.has(imported) && /\.(?:ts|js)$/.test(imported)) {
        queued.add(imported);
        files.push(imported);
      }
      fwd.add(imported);
      let rev = reverse.get(imported);
      if (!rev) {
        rev = new Set<string>();
        reverse.set(imported, rev);
      }
      rev.add(rel);
    }
  }
  return { forward, reverse };
}

export function transitiveClosure(graph: ReadonlyMap<string, ReadonlySet<string>>, seeds: readonly string[]): Set<string> {
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const seed of seeds) {
    if (!visited.has(seed)) {
      visited.add(seed);
      queue.push(seed);
    }
  }
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    if (current === undefined) continue;
    const neighbors = graph.get(current);
    if (!neighbors) continue;
    for (const next of neighbors) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return visited;
}

const CORE_CHECKS_SHARED_ROOTS = ["src/tax/core/line-math.ts", "src/tax/core/params.ts"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function listPayloadSectionKeys(payload: Record<string, unknown>): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(payload)) {
    if (Array.isArray(v)) {
      keys.push(k);
    } else if (isRecord(v)) {
      for (const [subKey, subVal] of Object.entries(v)) {
        if (Array.isArray(subVal)) keys.push(`${k}.${subKey}`);
      }
    }
  }
  return keys;
}

export interface StaticReachability {
  gapReachableTargets: Set<string>;
  sidecarReachableTargets?: Map<string, Set<string>>;
  sectionReachableTargets: Map<string, Set<string> | "all">;
  reloadFilesFor(targetRel: string): string[];
  isGapReachable(targetRel: string): boolean;
  reachableSidecarsFor?(targetRel: string): string[];
  reachableSectionsFor(targetRel: string, allSections: readonly string[]): string[];
}

export function buildStaticReachability(
  root: string,
  allSections: readonly string[],
  sidecars: readonly CertifiedSidecarSpec[] = CERTIFIED_SIDECAR_RUNNERS,
): StaticReachability {
  const graphs = buildRuntimeModuleGraphs(root);
  const sidecarReachableTargets = new Map<string, Set<string>>();
  for (const spec of sidecars) {
    sidecarReachableTargets.set(spec.id, transitiveClosure(graphs.forward, [spec.runnerPath]));
  }
  const gapReachableTargets = sidecarReachableTargets.get("gap-sweep") ?? new Set<string>();
  const sectionReachableTargets = new Map<string, Set<string> | "all">();

  for (const section of allSections) {
    const roots = REPLAY_SECTION_ROOTS[section];
    if (roots === undefined) {
      sectionReachableTargets.set(section, "all");
    } else {
      sectionReachableTargets.set(section, transitiveClosure(graphs.forward, [...CORE_CHECKS_SHARED_ROOTS, ...roots]));
    }
  }

  const reloadCache = new Map<string, string[]>();
  return {
    gapReachableTargets,
    sidecarReachableTargets,
    sectionReachableTargets,
    reloadFilesFor(targetRel: string): string[] {
      let cached = reloadCache.get(targetRel);
      if (cached === undefined) {
        cached = [...transitiveClosure(graphs.reverse, [targetRel])].sort();
        reloadCache.set(targetRel, cached);
      }
      return cached;
    },
    isGapReachable(targetRel: string): boolean {
      return gapReachableTargets.has(targetRel);
    },
    reachableSidecarsFor(targetRel: string): string[] {
      const matched: string[] = [];
      for (const spec of sidecars) {
        if (sidecarReachableTargets.get(spec.id)?.has(targetRel)) matched.push(spec.id);
      }
      return matched;
    },
    reachableSectionsFor(targetRel: string, sections: readonly string[]): string[] {
      const fast: string[] = [];
      const slow: string[] = [];
      for (const section of sections) {
        const reach = sectionReachableTargets.get(section);
        if (reach === undefined || reach === "all" || reach.has(targetRel)) {
          if (SLOW_SECTIONS.has(section)) slow.push(section);
          else fast.push(section);
        }
      }
      return [...fast, ...slow];
    },
  };
}

export function evaluateTargetSliceReachability(
  targets: readonly MutationTarget[],
  reachability: StaticReachability,
): string[] {
  const errors: string[] = [];
  for (const target of targets) {
    if (target.slice.length === 0) {
      const sidecars = reachability.reachableSidecarsFor
        ? reachability.reachableSidecarsFor(target.rel)
        : reachability.isGapReachable(target.rel)
          ? ["gap-sweep"]
          : [];
      if (sidecars.length === 0) {
        errors.push(`${target.rel}: empty slice is not reachable from any wired certified sidecar runner`);
      }
      continue;
    }
    for (const section of target.slice) {
      const reach = reachability.sectionReachableTargets.get(section);
      if (reach === undefined) {
        errors.push(`${target.rel}: slice section "${section}" is missing from REPLAY_SECTION_ROOTS`);
        continue;
      }
      if (reach !== "all" && !reach.has(target.rel)) {
        errors.push(`${target.rel}: slice section "${section}" does not statically reach ${target.rel}`);
      }
    }
  }
  return errors;
}
