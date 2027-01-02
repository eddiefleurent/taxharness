import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resolveTestCacheMode } from "./cache-mode.js";
import { resolveNodeVersion } from "./runtime-version.js";

export const TEST_CACHE_SCHEMA_VERSION = "test-cache-v2";
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".jsx", ".json"] as const;
const CACHE_SCOPE = z
  .object({
    skipNames: z.array(z.string()),
    rootDocFiles: z.array(z.string()),
    globalDirs: z.array(z.string()),
    conditionalTreeDirs: z.array(z.string()),
  })
  .parse(JSON.parse(readFileSync(new URL("../../config/test-cache-scope.json", import.meta.url), "utf8")));
const SKIP_NAMES = new Set(CACHE_SCOPE.skipNames);
const ROOT_DOC_FILES = new Set(CACHE_SCOPE.rootDocFiles);
const GLOBAL_DIRS = CACHE_SCOPE.globalDirs;
const referencePattern = (dir: string): RegExp => new RegExp(`["'\`](?:\\.\\.?/|/)*${dir}(?:/|["'\`])`);
const rootFilePattern = (file: string): RegExp => new RegExp(`["'\`](?:\\.\\.?/|/)*${file.replace(".", "\\.")}["'\`]`);
const CONDITIONAL_TREES: ReadonlyArray<{ dir: string; pattern: RegExp; file?: true }> = [
  ...CACHE_SCOPE.conditionalTreeDirs.map((dir) => ({
    dir,
    pattern: dir === "src" ? /["'`](?:\.\/)?src(?:\/|["'`])/ : referencePattern(dir),
  })),
  ...CACHE_SCOPE.rootDocFiles.map((file) => ({ dir: file, pattern: rootFilePattern(file), file: true as const })),
];
const REPO_SCAN_PATTERN = /node:fs|Bun\.file|\bls-files\b|\b(?:readdir|glob)(?:Sync)?\b|\bBun\.Glob\b/;
const PROCESS_PATTERN = /child_process|Bun\.spawn|process\.env\.PATH/;
const IGNORED_ENV_KEYS = new Set(["TAXHARNESS_TEST_WORKERS", "TAXHARNESS_FORMAL_WORKERS", "TAXHARNESS_CHECK_CONCURRENCY"]);

export interface TestCacheOptions {
  cwd?: string;
  cacheDir?: string;
  env?: NodeJS.ProcessEnv;
  maxAgeMs?: number;
  now?: number;
  runner?: "bun-test" | "vitest";
}

export interface TestCachePlan {
  bypassed: boolean;
  keys: Map<string, string>;
  cached: string[];
  run: string[];
}

interface TestCacheEntry {
  schemaVersion: string;
  file: string;
  key: string;
  timestamp: string;
}

type Hasher = (abs: string) => string;

interface Transpiler {
  scanImports(code: string): Array<{ path: string }>;
}

declare const Bun: { version?: string; Transpiler: new (options: { loader: string }) => Transpiler } | undefined;
function transpilerFor(loader: "ts" | "tsx"): Transpiler | null {
  const bun = typeof Bun === "undefined" ? undefined : Bun;
  return bun ? new bun.Transpiler({ loader }) : null;
}

const STATIC_IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

function scanSpecifiers(file: string, source: string): string[] {
  const transpiler = /\.[cm]?[jt]sx?$/.test(file) ? transpilerFor(file.endsWith("x") ? "tsx" : "ts") : null;
  const found = new Set<string>();
  if (transpiler) {
    try {
      for (const entry of transpiler.scanImports(source)) found.add(entry.path);
    } catch {
      found.add("\0unparsed");
    }
  }
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) found.add(specifier);
  }
  return [...found];
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  const clean = specifier.replace(/\?.*$/, "");
  if (!clean.startsWith(".")) return null;
  const raw = path.resolve(path.dirname(fromFile), clean);
  const stripped = raw.replace(/\.(?:js|mjs|cjs|jsx|ts|tsx|mts)$/, "");
  const candidates = [
    raw,
    ...SOURCE_EXTENSIONS.map((ext) => `${stripped}${ext}`),
    ...SOURCE_EXTENSIONS.map((ext) => path.join(stripped, `index${ext}`)),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function walkFiles(dir: string, out: string[], filter: (abs: string) => boolean = () => true): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir)) {
    if (SKIP_NAMES.has(entry)) continue;
    const full = path.join(dir, entry);
    let stat: ReturnType<typeof statSync>;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) walkFiles(full, out, filter);
    else if (stat.isFile() && filter(full)) out.push(full);
  }
}

function label(cwd: string, abs: string): string {
  const rel = path.relative(cwd, abs);
  return (rel.startsWith("..") || path.isAbsolute(rel) ? abs : rel).split(path.sep).join("/");
}

function isTestFile(abs: string): boolean {
  return /\.test\.tsx?$/.test(abs);
}

function digestFiles(cwd: string, files: Iterable<string>, hashFile: Hasher): string {
  const hash = createHash("sha256");
  const labelled = [...new Set(files)].map((abs) => [label(cwd, abs), abs] as const).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  for (const [name, abs] of labelled) hash.update(`${name}\0${hashFile(abs)}\0`);
  return hash.digest("hex");
}

function envDigest(env: NodeJS.ProcessEnv): string {
  const relevant = Object.keys(env)
    .filter((key) => key.startsWith("TAXHARNESS_") || key === "TZ" || key === "LANG" || key === "NODE_ENV")
    .filter((key) => !/_(?:CACHE_DIR|NOCACHE|CACHE_MODE)$/.test(key) && !IGNORED_ENV_KEYS.has(key))
    .sort();
  const pairs = relevant.map((key) => `${key}=${env[key]}`).join("\0");
  return createHash("sha256").update(pairs).digest("hex");
}

function trackedPathsDigest(cwd: string): string {
  const listing = spawnSync("git", ["ls-files", "-z"], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return listing.status === 0 ? createHash("sha256").update(listing.stdout).digest("hex") : "untracked";
}

export function resolveTestCacheDir(cacheDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  return cacheDir ?? env.TAXHARNESS_TEST_CACHE_DIR ?? path.join(os.homedir(), ".cache", "taxharness-tests");
}

export function shouldBypassTestCache(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveTestCacheMode(env) === "bypass";
}

export function computeTestKeys(testFiles: readonly string[], options: TestCacheOptions = {}): Map<string, string> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const env = options.env ?? process.env;
  const contentHashes = new Map<string, string>();
  const hashFile: Hasher = (abs) => {
    let digest = contentHashes.get(abs);
    if (digest === undefined) {
      digest = existsSync(abs) ? createHash("sha256").update(readFileSync(abs)).digest("hex") : "MISSING";
      contentHashes.set(abs, digest);
    }
    return digest;
  };
  const sources = new Map<string, string>();
  const read = (abs: string): string => {
    let text = sources.get(abs);
    if (text === undefined) {
      text = existsSync(abs) ? readFileSync(abs, "utf8") : "";
      sources.set(abs, text);
    }
    return text;
  };
  const edges = new Map<string, string[]>();
  const importsOf = (abs: string): string[] => {
    let targets = edges.get(abs);
    if (targets === undefined) {
      targets = scanSpecifiers(abs, read(abs)).flatMap((specifier) => resolveRelative(abs, specifier) ?? []);
      edges.set(abs, targets);
    }
    return targets;
  };

  const globalFiles: string[] = [path.join(cwd, "tests/setup-fast-check.ts")];
  for (const entry of readdirSync(cwd)) {
    const abs = path.join(cwd, entry);
    if (!SKIP_NAMES.has(entry) && !ROOT_DOC_FILES.has(entry) && existsSync(abs) && statSync(abs).isFile()) globalFiles.push(abs);
  }
  for (const dir of GLOBAL_DIRS) walkFiles(path.join(cwd, dir), globalFiles, (abs) => !isTestFile(abs));
  const runtime = [
    TEST_CACHE_SCHEMA_VERSION,
    `runner:${options.runner ?? "vitest"}`,
    `node:${resolveNodeVersion()}`,
    `bun:${typeof Bun === "undefined" ? "none" : (Bun.version ?? "none")}`,
    `platform:${process.platform}-${process.arch}`,
    `env:${envDigest(env)}`,
  ].join("\0");
  const globalDigest = createHash("sha256")
    .update(runtime)
    .update(digestFiles(cwd, globalFiles, hashFile))
    .digest("hex");

  const treeDigests = new Map<string, string>();
  const treeDigest = (dir: string, isFile = false): string => {
    if (isFile) return hashFile(path.join(cwd, dir));
    let digest = treeDigests.get(dir);
    if (digest === undefined) {
      const files: string[] = [];
      walkFiles(path.join(cwd, dir), files);
      digest = digestFiles(cwd, files, hashFile);
      treeDigests.set(dir, digest);
    }
    return digest;
  };

  const allTreesMask = (1 << CONDITIONAL_TREES.length) - 1;
  const fileTreeMask = new Map<string, number>();
  const treeMaskOf = (abs: string): number => {
    let mask = fileTreeMask.get(abs);
    if (mask === undefined) {
      const text = read(abs);
      mask = 0;
      for (let i = 0; i < CONDITIONAL_TREES.length; i++) {
        const tree = CONDITIONAL_TREES[i];
        if (tree?.pattern.test(text)) mask |= 1 << i;
      }
      fileTreeMask.set(abs, mask);
    }
    return mask;
  };

  let trackedDigest: string | undefined;
  const scansRepo = new Map<string, boolean>();
  const scansRepoOf = (abs: string): boolean => {
    let scans = scansRepo.get(abs);
    if (scans === undefined) {
      scans = REPO_SCAN_PATTERN.test(read(abs));
      scansRepo.set(abs, scans);
    }
    return scans;
  };

  const keys = new Map<string, string>();
  for (const testFile of testFiles) {
    const entry = path.resolve(cwd, testFile);
    const visited = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop();
      if (file === undefined || visited.has(file)) continue;
      visited.add(file);
      for (const target of importsOf(file)) if (!visited.has(target)) queue.push(target);
    }
    const hash = createHash("sha256")
      .update(`global:${globalDigest}\0`)
      .update(`traced:${digestFiles(cwd, visited, hashFile)}\0`);
    const launchesProcess = [...visited].some((file) => PROCESS_PATTERN.test(read(file)));
    if (launchesProcess) hash.update(`path:${JSON.stringify(env.PATH)}\0`);
    let matchedTrees = 0;
    if (launchesProcess || [...visited].some(scansRepoOf)) {
      matchedTrees = allTreesMask;
      trackedDigest ??= trackedPathsDigest(cwd);
      hash.update(`tracked:${trackedDigest}\0`);
    }
    for (const file of visited) {
      matchedTrees |= treeMaskOf(file);
      if (matchedTrees === allTreesMask) break;
    }
    for (let i = 0; i < CONDITIONAL_TREES.length; i++) {
      const tree = CONDITIONAL_TREES[i];
      if (tree !== undefined && (matchedTrees & (1 << i)) !== 0) {
        hash.update(`tree:${tree.dir}:${treeDigest(tree.dir, "file" in tree)}\0`);
      }
    }
    keys.set(label(cwd, entry), hash.digest("hex"));
  }
  return keys;
}

function entryPath(cacheDir: string, key: string): string {
  return path.join(cacheDir, `${key}.json`);
}

function readEntry(cacheDir: string, file: string, key: string, now: number, maxAgeMs: number): boolean {
  const target = entryPath(cacheDir, key);
  if (!existsSync(target)) return false;
  try {
    const entry = z
      .object({ schemaVersion: z.string(), file: z.string(), key: z.string(), timestamp: z.string() })
      .parse(JSON.parse(readFileSync(target, "utf8")));
    if (entry.schemaVersion !== TEST_CACHE_SCHEMA_VERSION || entry.file !== file || entry.key !== key) return false;
    const stamped = Date.parse(entry.timestamp ?? "");
    return Number.isFinite(stamped) && now - stamped >= 0 && now - stamped <= maxAgeMs;
  } catch {
    return false;
  }
}

export function listTestFiles(cwd = process.cwd()): string[] {
  const files: string[] = [];
  walkFiles(path.join(cwd, "tests"), files, isTestFile);
  return files.map((abs) => label(cwd, abs)).sort();
}

export function planTestRun(testFiles: readonly string[], options: TestCacheOptions = {}): TestCachePlan {
  const env = options.env ?? process.env;
  const mode = resolveTestCacheMode(env);
  if (mode === "bypass") return { bypassed: true, keys: new Map(), cached: [], run: [...testFiles] };
  const keys = computeTestKeys(testFiles, options);
  if (mode === "write-only") return { bypassed: false, keys, cached: [], run: [...keys.keys()] };
  const cacheDir = resolveTestCacheDir(options.cacheDir, env);
  const now = options.now ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
  const cached: string[] = [];
  const run: string[] = [];
  for (const [file, key] of keys) (readEntry(cacheDir, file, key, now, maxAgeMs) ? cached : run).push(file);
  return { bypassed: false, keys, cached, run };
}

export function recordTestPasses(plan: TestCachePlan, passedFiles: readonly string[], options: TestCacheOptions = {}): number {
  if (plan.bypassed) return 0;
  const cacheDir = resolveTestCacheDir(options.cacheDir, options.env ?? process.env);
  mkdirSync(cacheDir, { recursive: true });
  const timestamp = new Date(options.now ?? Date.now()).toISOString();
  let written = 0;
  for (const file of passedFiles) {
    const key = plan.keys.get(file);
    if (!key) continue;
    const entry: TestCacheEntry = { schemaVersion: TEST_CACHE_SCHEMA_VERSION, file, key, timestamp };
    const tmp = path.join(cacheDir, `.${key}.tmp-${process.pid}-${randomUUID()}`);
    try {
      writeFileSync(tmp, `${JSON.stringify(entry)}\n`, "utf8");
      renameSync(tmp, entryPath(cacheDir, key));
      written++;
    } catch (error) {
      rmSync(tmp, { force: true });
      throw error;
    }
  }
  return written;
}
