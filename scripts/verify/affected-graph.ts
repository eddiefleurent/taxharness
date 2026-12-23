import { readdirSync } from "node:fs";
import path from "node:path";
import { CODE_FILE, type FileAnalysis, hitsFor, REPO_TOOLING, readAnalysis, slicesFor, TEST_FILE } from "./affected-analyze.js";
import { type ModuleFacts, summarizeHits, type TokenFacts, type TokenHit, WHOLE } from "./affected-parse.js";
import { baseSlice, type ModuleSlices, sliceOf } from "./affected-slice.js";

const SKIPPED_DIRS = new Set(["node_modules", ".git", ".cache", "dist", "reports", ".venv", "__pycache__"]);
const RESOLVE_SUFFIXES = [".ts", ".tsx", ".mts", ".cts", ".d.ts", ".js", ".mjs", ".cjs", ".jsx", ".json"];

export interface RepoIndex {
  root: string;
  files: Set<string>;
  dirs: Set<string>;
  topNames: Set<string>;
  tests: string[];
}

const LOAD = "<load>";
type Status = "yes" | "no" | "unknown";

interface ExportSurface {
  names: Set<string>;
  uncertain: boolean;
}

export function indexRepo(root: string): RepoIndex {
  const files = new Set<string>();
  const dirs = new Set<string>([""]);
  const walk = (rel: string): void => {
    for (const entry of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      const child = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) {
        dirs.add(child);
        walk(child);
      } else if (entry.isFile()) files.add(child);
    }
  };
  walk("");
  const topNames = new Set(readdirSync(root).filter((name) => !SKIPPED_DIRS.has(name)));
  const tests = [...files].filter((file) => TEST_FILE.test(file)).sort();
  return { root, files, dirs, topNames, tests };
}

function normalize(fromDir: string, target: string): string | null {
  const joined = path.posix.normalize(path.posix.join(fromDir, target));
  if (joined === "." || joined === "./") return "";
  if (joined.startsWith("../") || joined === ".." || path.posix.isAbsolute(joined)) return null;
  return joined.replace(/\/$/, "");
}

export class DemandGraph {
  private readonly analyses = new Map<string, FileAnalysis | null>();
  private readonly chunkHits = new Map<string, Map<number, TokenHit[]>>();
  private readonly surfaces = new Map<string, ExportSurface>();
  private readonly resolutions = new Map<string, { file: string } | { missing: string } | null>();
  private readonly reverse = new Map<string, Set<string>>();
  private readonly fileNodes = new Map<string, Set<string>>();
  private readonly refNodes = new Map<string, string>();
  private readonly roots = new Map<string, string>();

  constructor(
    private readonly repo: RepoIndex,
    prepared: ReadonlyMap<string, FileAnalysis> = new Map(),
  ) {
    for (const [file, analysis] of prepared) this.analyses.set(file, analysis);
  }

  private analysisOf(file: string): FileAnalysis | null {
    let analysis = this.analyses.get(file);
    if (analysis === undefined) {
      analysis = CODE_FILE.test(file) && this.repo.files.has(file) ? readAnalysis(this.repo.root, file) : null;
      this.analyses.set(file, analysis);
    }
    return analysis;
  }

  specifiersOf(file: string): string[] {
    const facts = this.analysisOf(file)?.facts ?? null;
    if (facts === null) return [];
    return [...facts.imports.map((use) => use.spec), ...facts.reExports.map((entry) => entry.spec), ...facts.stars, ...facts.sideEffects];
  }

  resolve(from: string, spec: string): { file: string } | { missing: string } | null {
    const cacheKey = `${from}\u0000${spec}`;
    const cached = this.resolutions.get(cacheKey);
    if (cached !== undefined) return cached;
    const resolved = this.resolveUncached(path.posix.dirname(from), spec);
    this.resolutions.set(cacheKey, resolved);
    return resolved;
  }

  private resolveUncached(dir: string, spec: string): { file: string } | { missing: string } | null {
    const clean = spec.replace(/[?#].*$/, "");
    if (!clean.startsWith(".") && !clean.startsWith("/")) return null;
    const base = normalize(dir, clean);
    if (base === null) return null;
    const stem = base.replace(/\.(?:[cm]?[jt]sx?)$/, "");
    const candidates = [base, ...RESOLVE_SUFFIXES.map((ext) => `${stem}${ext}`), ...RESOLVE_SUFFIXES.map((ext) => `${base}/index${ext}`)];
    for (const candidate of candidates) if (this.repo.files.has(candidate)) return { file: candidate };
    return { missing: stem };
  }

  private nodeKey(file: string, name: string): string {
    return `${file}\u0000${name}`;
  }

  private link(from: string, to: string, queue: string[]): void {
    let sources = this.reverse.get(to);
    if (sources === undefined) {
      sources = new Set();
      this.reverse.set(to, sources);
      queue.push(to);
    }
    sources.add(from);
  }

  private demand(from: string, owner: string, spec: string, name: string, queue: string[]): void {
    const target = this.resolve(owner, spec);
    if (target === null) return;
    if ("missing" in target) this.linkRef(from, `stem:${target.missing}`, queue);
    else this.linkFile(from, target.file, name, queue);
  }

  private linkFile(from: string, file: string, name: string, queue: string[]): void {
    const key = this.nodeKey(file, name);
    let nodes = this.fileNodes.get(file);
    if (nodes === undefined) {
      nodes = new Set();
      this.fileNodes.set(file, nodes);
    }
    nodes.add(key);
    this.link(from, key, queue);
  }

  private linkRef(from: string, ref: string, queue: string[]): void {
    const key = `ref\u0000${ref}`;
    this.refNodes.set(key, ref);
    this.link(from, key, queue);
  }

  private exportSurface(file: string, visiting: Set<string> = new Set()): ExportSurface {
    const cached = this.surfaces.get(file);
    if (cached) return cached;
    const facts = this.analysisOf(file)?.facts ?? null;
    if (facts === null || visiting.has(file)) return { names: new Set(), uncertain: true };
    visiting.add(file);
    const surface: ExportSurface = {
      names: new Set([...facts.locals, ...facts.reExports.map((entry) => entry.exported)]),
      uncertain: facts.uncertain,
    };
    for (const spec of facts.stars) {
      const target = this.resolve(file, spec);
      if (target === null || "missing" in target) {
        surface.uncertain = true;
        continue;
      }
      const nested = this.exportSurface(target.file, visiting);
      for (const name of nested.names) if (name !== "default") surface.names.add(name);
      if (nested.uncertain) surface.uncertain = true;
    }
    visiting.delete(file);
    this.surfaces.set(file, surface);
    return surface;
  }

  exportStatus(file: string, name: string): Status {
    const surface = this.exportSurface(file);
    if (surface.names.has(name)) return "yes";
    return surface.uncertain ? "unknown" : "no";
  }

  private slicesOf(file: string): ModuleSlices | null {
    const analysis = this.analysisOf(file);
    if (analysis === null) return null;
    if (analysis.slices === undefined) analysis.slices = slicesFor(analysis);
    return analysis.slices;
  }

  private expandWhole(key: string, file: string, facts: ModuleFacts, queue: string[]): void {
    for (const use of facts.imports) for (const binding of use.bindings) this.demand(key, file, use.spec, binding.imported, queue);
    for (const entry of facts.reExports) this.demand(key, file, entry.spec, entry.imported, queue);
    for (const spec of [...facts.stars, ...facts.sideEffects]) this.demand(key, file, spec, WHOLE, queue);
    this.expandTokens(key, file, summarizeHits(this.hitsOf(file)), queue, file.startsWith("tests/"));
  }

  private expandSlice(key: string, file: string, name: string, facts: ModuleFacts, queue: string[]): boolean {
    const slices = this.slicesOf(file);
    const slice = slices === null ? null : name === LOAD ? baseSlice(slices) : sliceOf(slices, name);
    if (slice === null) return false;
    const reached = slice.idents;
    for (const use of facts.imports) {
      for (const binding of use.bindings) {
        if (binding.local === "" || reached.has(binding.local)) this.demand(key, file, use.spec, binding.imported, queue);
      }
    }
    for (const spec of facts.sideEffects) this.demand(key, file, spec, WHOLE, queue);
    const byChunk = this.hitsByChunk(file, slices);
    const hits = slice.chunks.flatMap((index) => byChunk.get(index) ?? []);
    this.expandTokens(key, file, summarizeHits(hits), queue, file.startsWith("tests/"));
    return true;
  }

  private hitsByChunk(file: string, slices: ModuleSlices | null): Map<number, TokenHit[]> {
    const cached = this.chunkHits.get(file);
    if (cached) return cached;
    const grouped = new Map<number, TokenHit[]>();
    const ranges = slices?.ranges ?? [];
    for (const hit of this.hitsOf(file)) {
      let low = 0;
      let high = ranges.length - 1;
      while (low <= high) {
        const middle = (low + high) >> 1;
        const [from = 0, to = 0] = ranges[middle] ?? [];
        if (hit.at < from) high = middle - 1;
        else if (hit.at >= to) low = middle + 1;
        else {
          const bucket = grouped.get(middle);
          if (bucket) bucket.push(hit);
          else grouped.set(middle, [hit]);
          break;
        }
      }
    }
    this.chunkHits.set(file, grouped);
    return grouped;
  }

  private hitsOf(file: string): TokenHit[] {
    const analysis = this.analysisOf(file);
    if (analysis === null) return [];
    if (analysis.hits === undefined) analysis.hits = hitsFor(analysis, file, this.repo.topNames);
    return analysis.hits;
  }

  private expandTokens(key: string, file: string, tokens: TokenFacts, queue: string[], inTests: boolean): void {
    const dir = path.posix.dirname(file);
    const walks = inTests || (tokens.walks && REPO_TOOLING.test(file));
    const computedLoads = tokens.computedLoads;
    if (computedLoads) this.linkRef(key, "code-dir:", queue);
    for (const token of tokens.pathTokens) {
      const target = token.startsWith("/") ? normalize("", token.slice(1)) : normalize(dir, token);
      if (target === null) continue;
      if (this.repo.files.has(target) && CODE_FILE.test(target)) {
        this.linkFile(key, target, WHOLE, queue);
        continue;
      }
      const resolved = /^(?:\.\.?\/)+[\w@-]/.test(token) ? this.resolve(file, token) : null;
      if (resolved && "file" in resolved) this.linkFile(key, resolved.file, WHOLE, queue);
      else if (resolved && "missing" in resolved && CODE_FILE.test(token)) this.linkRef(key, `stem:${resolved.missing}`, queue);
      else if (!this.repo.dirs.has(target)) this.linkRef(key, `prefix:${target}`, queue);
      else if (walks) this.linkRef(key, `dir:${target}`, queue);
    }
    for (const token of tokens.bareTokens) {
      if (!this.repo.dirs.has(token)) this.linkRef(key, `prefix:${token}`, queue);
      else if (walks) this.linkRef(key, `dir:${token}`, queue);
    }
  }

  private expandNamed(key: string, file: string, name: string, facts: ModuleFacts, queue: string[]): void {
    const direct = facts.reExports.filter((entry) => entry.exported === name);
    if (direct.length === 0 && facts.locals.has(name) && !facts.uncertain && this.expandSlice(key, file, name, facts, queue)) return;
    const viaStars: string[] = [];
    if (direct.length === 0 && !facts.locals.has(name) && !facts.uncertain && name !== "default") {
      for (const spec of facts.stars) {
        const target = this.resolve(file, spec);
        if (target === null || "missing" in target || this.exportStatus(target.file, name) !== "no") viaStars.push(spec);
      }
    }
    if (direct.length === 0 && viaStars.length === 0) {
      this.linkFile(key, file, WHOLE, queue);
      return;
    }
    for (const entry of direct) this.demand(key, file, entry.spec, entry.imported, queue);
    for (const spec of viaStars) this.demand(key, file, spec, name, queue);
    for (const spec of facts.sideEffects) this.demand(key, file, spec, WHOLE, queue);
  }

  build(): void {
    const queue: string[] = [];
    for (const test of this.repo.tests) {
      const key = this.nodeKey(test, WHOLE);
      this.roots.set(key, test);
      this.linkFile(`root\u0000${test}`, test, WHOLE, queue);
    }
    while (queue.length > 0) {
      const key = queue.pop();
      if (key === undefined || key.startsWith("ref\u0000")) continue;
      const [file = "", name = WHOLE] = key.split("\u0000");
      const facts = this.analysisOf(file)?.facts ?? null;
      if (facts === null) continue;
      if (name === WHOLE) this.expandWhole(key, file, facts, queue);
      else if (name === LOAD) {
        for (const spec of this.specifiersOf(file)) {
          const target = this.resolve(file, spec);
          if (target && "file" in target) this.link(key, this.nodeKey(target.file, LOAD), queue);
        }
        const slices = this.slicesOf(file);
        if (!slices) this.linkFile(key, file, WHOLE, queue);
        else if (slices.always.length || facts.sideEffects.length) {
          this.fileNodes.set(file, new Set([...(this.fileNodes.get(file) ?? []), key]));
          this.expandSlice(key, file, LOAD, facts, queue);
        }
      } else {
        this.link(key, this.nodeKey(file, LOAD), queue);
        this.expandNamed(key, file, name, facts, queue);
      }
    }
  }

  private refHit(ref: string, changed: readonly string[]): boolean {
    const split = ref.indexOf(":");
    const kind = ref.slice(0, split);
    const target = ref.slice(split + 1);
    return changed.some((file) => {
      if (kind === "code-dir") {
        return (CODE_FILE.test(file) || file.endsWith(".json")) && (target === "" || file === target || file.startsWith(`${target}/`));
      }
      if (kind === "dir") return target === "" || file === target || file.startsWith(`${target}/`);
      if (kind === "stem") return file.startsWith(`${target}.`) || file.startsWith(`${target}/`);
      return file === target || file.startsWith(target);
    });
  }

  affectedBy(changed: readonly string[]): string[] {
    const frontier: string[] = [];
    for (const file of changed) for (const key of this.fileNodes.get(file) ?? []) frontier.push(key);
    for (const [key, ref] of this.refNodes) if (this.refHit(ref, changed)) frontier.push(key);
    const seen = new Set<string>(frontier);
    const hits = new Set<string>();
    while (frontier.length > 0) {
      const key = frontier.pop();
      if (key === undefined) continue;
      const root = this.roots.get(key);
      if (root !== undefined) hits.add(root);
      for (const source of this.reverse.get(key) ?? []) {
        if (!seen.has(source)) {
          seen.add(source);
          frontier.push(source);
        }
      }
    }
    return [...hits].sort();
  }
}
