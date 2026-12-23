import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import {
  collectAstReferences,
  collectFileExports,
  countInternalUses,
  type ParsedSrcFile,
  parseSourceFile,
  WILDCARD_ALL,
  WILDCARD_VALUE,
} from "./export-ast.js";
import { type ScannedExport, scanModule } from "./export-scan.js";
import { parseRatchet as readRatchet } from "./ratchet.js";

export type Ratchet = { files: Record<string, number> };
export type ExportSymbol = { file: string; name: string; line: number; kind: "value" | "type" };
export type RatchetViolation = { file: string; count: number; ceiling: number };
export type ExportAnalysis = {
  srcFiles: string[];
  totalExports: number;
  deadExports: ExportSymbol[];
  unreferencedExternal: Record<string, ExportSymbol[]>;
  unreferencedCounts: Record<string, number>;
};
export type AstParseReason = "dynamic-import" | "uncertain" | "unreferenced-export" | "full-ast";
export type AnalyzeExportsOptions = { forceFullAst?: boolean; onAstParse?: (file: string, reason: AstParseReason) => void };

export const RATCHET_PATH = "config/.export-ratchet.json";
export const EXEMPT_ENTRYPOINTS = new Set(["src/index.ts", "src/server/local-server.ts", "src/mcp/server.ts", "src/ui/main.tsx"]);
const REF_DIRS = ["src", "tests", "scripts", "formal"] as const;
const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", ".git", ".cache", "reports", "__pycache__"]);
const SRC_EXT = /\.tsx?$/;
const REF_EXT = /\.(?:tsx?|mjs|js)$/;

const toPosix = (p: string): string => p.split(sep).join("/");

function walkDir(root: string, dir: string, ext: RegExp, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walkDir(root, full, ext, out);
    } else if (entry.isFile() && ext.test(entry.name) && !entry.name.endsWith(".d.ts")) {
      out.push(toPosix(relative(root, full)));
    }
  }
}

export function listSrcFiles(root: string): string[] {
  const files: string[] = [];
  walkDir(root, join(root, "src"), SRC_EXT, files);
  return files.sort();
}

export function listReferenceFiles(root: string): string[] {
  const files: string[] = [];
  for (const dir of REF_DIRS) walkDir(root, join(root, dir), REF_EXT, files);
  if (existsSync(root)) {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (entry.isFile() && REF_EXT.test(entry.name) && !entry.name.endsWith(".d.ts")) files.push(entry.name);
    }
  }
  return [...new Set(files)].sort();
}

export function createResolver(root: string, knownFiles: ReadonlySet<string>): (fromFile: string, specifier: string) => string | null {
  const cache = new Map<string, string | null>();
  function tryBase(base: string): string | null {
    const rel = toPosix(relative(root, base));
    if (rel.startsWith("..")) return null;
    const stem = rel.replace(REF_EXT, "");
    const prefix = rel.length > 0 ? `${rel}/` : "";
    for (const cand of [
      rel,
      `${stem}.ts`,
      `${stem}.tsx`,
      `${stem}.js`,
      `${stem}.mjs`,
      `${prefix}index.ts`,
      `${prefix}index.tsx`,
      `${prefix}index.js`,
    ]) {
      if (knownFiles.has(cand)) return cand;
    }
    return null;
  }
  return (fromFile, specifier) => {
    const key = `${fromFile}\0${specifier}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let resolved: string | null = null;
    if (specifier.startsWith("./") || specifier.startsWith("../")) {
      resolved = tryBase(resolve(root, dirname(fromFile), specifier));
      if (!resolved && specifier.startsWith("./")) resolved = tryBase(resolve(root, specifier));
    } else if (specifier.startsWith("/src/")) {
      resolved = tryBase(resolve(root, specifier.slice(1)));
    }
    cache.set(key, resolved);
    return resolved;
  };
}

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string): void {
  const set = map.get(key) ?? new Set<string>();
  set.add(value);
  map.set(key, set);
}

function propagateStarExports(refs: Map<string, Set<string>>, starExports: Map<string, Set<string>>): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const [barrel, targets] of starExports) {
      const barrelRefs = refs.get(barrel);
      if (!barrelRefs) continue;
      for (const target of targets) {
        const targetRefs = refs.get(target) ?? new Set<string>();
        refs.set(target, targetRefs);
        for (const name of barrelRefs) {
          if (!targetRefs.has(name)) {
            targetRefs.add(name);
            changed = true;
          }
        }
      }
    }
  }
}

export function analyzeExports(root: string, options?: AnalyzeExportsOptions): ExportAnalysis {
  const refFiles = listReferenceFiles(root);
  const srcFiles = refFiles.filter((file) => file.startsWith("src/") && SRC_EXT.test(file));
  const resolveSpec = createResolver(root, new Set(refFiles));
  const refs = new Map<string, Set<string>>();
  const starExports = new Map<string, Set<string>>();
  const srcExports = new Map<string, ScannedExport[]>();
  const srcSources = new Map<string, string>();
  const parsedSrc = new Map<string, ParsedSrcFile>();
  const forceFullAst = options?.forceFullAst === true;
  const onAstParse = options?.onAstParse;

  const parseWithAst = (file: string, source: string, isTrackedSrc: boolean, reason: AstParseReason): void => {
    onAstParse?.(file, reason);
    const sf = parseSourceFile(file, source);
    collectAstReferences(file, sf, resolveSpec, refs, starExports);
    if (isTrackedSrc) {
      const extracted = collectFileExports(file, sf);
      srcExports.set(file, extracted.exports);
      parsedSrc.set(file, { sf, declNameNodes: extracted.declNameNodes });
    }
  };

  for (const file of refFiles) {
    const source = readFileSync(join(root, file), "utf8");
    const isTrackedSrc = file.startsWith("src/") && SRC_EXT.test(file) && !EXEMPT_ENTRYPOINTS.has(file);
    if (forceFullAst) {
      parseWithAst(file, source, isTrackedSrc, "full-ast");
      continue;
    }
    const scanned = scanModule(file, source, isTrackedSrc);
    if (scanned.hasDynamicImport || scanned.uncertain) {
      parseWithAst(file, source, isTrackedSrc, scanned.hasDynamicImport ? "dynamic-import" : "uncertain");
      continue;
    }
    for (const ref of scanned.refs) {
      const target = resolveSpec(file, ref.spec);
      if (!target) continue;
      if (ref.wildcard) addToMapSet(refs, target, WILDCARD_ALL);
      else for (const name of ref.names) addToMapSet(refs, target, name);
    }
    for (const spec of scanned.starExports) {
      const target = resolveSpec(file, spec);
      if (target) addToMapSet(starExports, file, target);
    }
    if (isTrackedSrc) {
      srcExports.set(file, scanned.exports);
      srcSources.set(file, source);
    }
  }

  propagateStarExports(refs, starExports);

  const deadExports: ExportSymbol[] = [];
  const unreferencedExternal: Record<string, ExportSymbol[]> = {};
  const unreferencedCounts: Record<string, number> = {};
  let totalExports = 0;

  for (const file of srcFiles) {
    if (EXEMPT_ENTRYPOINTS.has(file)) continue;
    const exports = srcExports.get(file) ?? [];
    totalExports += exports.length;
    const ext = refs.get(file);
    const unref = exports.filter(
      (e) => !(ext && (ext.has(WILDCARD_ALL) || ext.has(e.name) || (e.kind === "value" && ext.has(WILDCARD_VALUE)))),
    );
    if (unref.length === 0) continue;
    let parsed = parsedSrc.get(file);
    if (!parsed) {
      onAstParse?.(file, "unreferenced-export");
      const source = srcSources.get(file) ?? readFileSync(join(root, file), "utf8");
      const sf = parseSourceFile(file, source);
      const { declNameNodes } = collectFileExports(file, sf);
      parsed = { sf, declNameNodes };
    }
    const internalUses = countInternalUses(parsed.sf, parsed.declNameNodes);
    const internalOnly: ExportSymbol[] = [];
    for (const exp of unref) {
      const symbol: ExportSymbol = { file: exp.file, name: exp.name, line: exp.line, kind: exp.kind };
      if ((internalUses.get(exp.localName) ?? 0) === 0) deadExports.push(symbol);
      else internalOnly.push(symbol);
    }
    if (internalOnly.length > 0) {
      unreferencedExternal[file] = internalOnly;
      unreferencedCounts[file] = internalOnly.length;
    }
  }
  return { srcFiles, totalExports, deadExports, unreferencedExternal, unreferencedCounts };
}

export function checkExportRatchet(counts: Record<string, number>, ratchet: Ratchet): RatchetViolation[] {
  const violations: RatchetViolation[] = [];
  for (const file of Object.keys(counts).sort()) {
    const count = counts[file] ?? 0;
    const ceiling = ratchet.files[file] ?? 0;
    if (count > ceiling) violations.push({ file, count, ceiling });
  }
  return violations;
}

export function updateExportRatchet(counts: Record<string, number>, ratchet: Ratchet, allowIncrease = false): Ratchet {
  const files: Record<string, number> = {};
  for (const file of Object.keys(counts).sort()) {
    const count = counts[file] ?? 0;
    const ceiling = ratchet.files[file] ?? 0;
    const next = allowIncrease ? count : Math.min(count, ceiling);
    if (next > 0) files[file] = next;
  }
  return { files };
}

function main(argv: string[]): number {
  const root = process.cwd();
  const ratchetPath = join(root, RATCHET_PATH);
  let ratchet: Ratchet = existsSync(ratchetPath) ? readRatchet(ratchetPath) : { files: {} };
  const analysis = analyzeExports(root);
  if (argv.includes("--update")) {
    ratchet = updateExportRatchet(analysis.unreferencedCounts, ratchet, argv.includes("--allow-increase"));
    writeFileSync(ratchetPath, `${JSON.stringify(ratchet, null, 2)}\n`);
    console.log(`lint:exports ratchet updated: ${Object.keys(ratchet.files).length} files with unreferenced external exports`);
  }
  for (const dead of analysis.deadExports) {
    console.error(`lint:exports ${dead.file}:${dead.line} dead ${dead.kind} export "${dead.name}" (delete unused symbol)`);
  }
  const violations = checkExportRatchet(analysis.unreferencedCounts, ratchet);
  for (const { file, count, ceiling } of violations) {
    const names = (analysis.unreferencedExternal[file] ?? []).map((e) => `${e.name}:${e.line}`).join(", ");
    console.error(
      `lint:exports ${file}: ${count} unreferenced external exports exceeds ceiling of ${ceiling} (remove export keyword: ${names})`,
    );
  }
  if (analysis.deadExports.length > 0 || violations.length > 0) return 1;
  const totalUnref = Object.values(analysis.unreferencedCounts).reduce((sum, n) => sum + n, 0);
  console.log(
    `lint:exports ok: ${analysis.srcFiles.length} files, ${analysis.totalExports} exports, 0 dead, ${totalUnref} ratcheted internal-only`,
  );
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
