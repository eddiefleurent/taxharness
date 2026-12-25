import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { resolveFormalCacheMode } from "./cache-mode.js";
import { resolveNodeVersion } from "./runtime-version.js";

export const FORMAL_CACHE_SCHEMA_VERSION = "formal-cache-v1";

export interface FormalCacheSpec {
  name: string;
  entrypoints?: readonly string[];
  extraInputs?: readonly string[];
  toolPins?: Record<string, string | undefined>;
  cwd?: string;
  cacheDir?: string;
  env?: NodeJS.ProcessEnv;
}

export interface FormalCacheEntry {
  schemaVersion: string;
  check: string;
  key: string;
  timestamp: string;
  summary: Record<string, unknown>;
}

export interface FormalCacheRunOutput<T> {
  passed: boolean;
  summary?: Record<string, unknown>;
  value: T;
}

export type FormalCacheResult<T> =
  | { hit: true; bypassed: false; key: string; entry: FormalCacheEntry; value: null }
  | { hit: false; bypassed: boolean; key: string | null; entry: FormalCacheEntry | null; value: T };

interface BunRuntime {
  version?: string;
  build?: (options: {
    entrypoints: string[];
    write: boolean;
    metafile: boolean;
    target: string;
  }) => Promise<{ success: boolean; metafile?: { inputs?: Record<string, unknown> } }>;
  Glob?: new (pattern: string) => { scanSync: (options: { cwd: string; onlyFiles: boolean }) => Iterable<string> };
}

declare const Bun: BunRuntime | undefined;
function getBunRuntime(): BunRuntime | undefined {
  return typeof Bun === "undefined" ? undefined : Bun;
}

const IMPORT_RE =
  /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
const GLOB_CHARS_RE = /[*?[\]{}]/;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"] as const;

export function resolveFormalCacheDir(cacheDir?: string, env: NodeJS.ProcessEnv = process.env): string {
  return cacheDir ?? env.TAXHARNESS_FORMAL_CACHE_DIR ?? path.join(os.homedir(), ".cache", "taxharness-formal");
}

export function shouldBypassFormalCache(env: NodeJS.ProcessEnv = process.env): boolean {
  return resolveFormalCacheMode(env) === "bypass";
}

function safeCheckName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, "_");
}

function isNodeModulesPath(filePath: string): boolean {
  return filePath.includes(`${path.sep}node_modules${path.sep}`) || filePath.includes("/node_modules/");
}

function resolveImportTarget(fromFile: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const raw = path.resolve(path.dirname(fromFile), specifier);
  const candidates: string[] = [raw];
  const stripped = raw.replace(/\.(?:js|mjs|cjs|ts|tsx|mts)$/, "");
  for (const ext of RESOLVE_EXTENSIONS) candidates.push(`${stripped}${ext}`);
  for (const ext of RESOLVE_EXTENSIONS) candidates.push(path.join(stripped, `index${ext}`));
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function traceImportsFallback(entrypoints: readonly string[], cwd: string): string[] {
  const visited = new Set<string>();
  const queue = entrypoints.map((ep) => path.resolve(cwd, ep));
  while (queue.length > 0) {
    const file = queue.pop() ?? "";
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(file) || !statSync(file).isFile()) continue;
    const source = readFileSync(file, "utf8");
    for (const match of source.matchAll(IMPORT_RE)) {
      const specifier = match[1] ?? match[2];
      if (!specifier) continue;
      const target = resolveImportTarget(file, specifier);
      if (target && !isNodeModulesPath(target) && !visited.has(target)) {
        queue.push(target);
      }
    }
  }
  return [...visited];
}

class FormalCacheTraceError extends Error {}

async function traceTsEntrypoints(entrypoints: readonly string[], cwd: string): Promise<string[]> {
  if (entrypoints.length === 0) return [];
  const resolved = entrypoints.map((ep) => path.resolve(cwd, ep));
  const bun = getBunRuntime();
  if (typeof bun?.build === "function") {
    let result: { success: boolean; metafile?: { inputs?: Record<string, unknown> } };
    try {
      result = await bun.build({ entrypoints: resolved, write: false, metafile: true, target: "bun" });
    } catch (error) {
      throw new FormalCacheTraceError(error instanceof Error ? error.message : String(error));
    }
    if (!result.success || !result.metafile?.inputs) throw new FormalCacheTraceError("missing metafile");
    const files = new Set<string>(resolved);
    for (const key of Object.keys(result.metafile.inputs)) {
      const abs = path.resolve(process.cwd(), key);
      if (isNodeModulesPath(abs)) continue;
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        throw new FormalCacheTraceError(`unresolved metafile input: ${key}`);
      }
      files.add(abs);
    }
    return [...files];
  }
  return traceImportsFallback(resolved, cwd);
}

function globToRegExp(pattern: string): RegExp {
  const literal = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = literal
    .replace(/\\\*\\\*\//g, "(?:.*/)?")
    .replace(/\\\*\\\*/g, ".*")
    .replace(/\\\*/g, "[^/]*")
    .replace(/\\\?/g, "[^/]");
  return new RegExp(`^${body}$`);
}

function isIgnoredCachePath(filePath: string): boolean {
  const normalized = filePath.split(path.sep).join("/");
  return /(?:^|\/)(?:node_modules|\.git|__pycache__)(?:\/|$)/.test(normalized) || /\.py[co]$/.test(normalized);
}

function walkFiles(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git" || entry.name === "__pycache__") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile() && !/\.py[co]$/.test(entry.name)) out.push(full);
  }
}

function expandExtraInputs(inputs: readonly string[], cwd: string): string[] {
  const files = new Set<string>();
  let allFiles: string[] | null = null;
  const bun = getBunRuntime();
  for (const raw of inputs) {
    if (GLOB_CHARS_RE.test(raw)) {
      if (typeof bun?.Glob === "function") {
        const glob = new bun.Glob(raw);
        for (const match of glob.scanSync({ cwd, onlyFiles: true })) {
          if (!isIgnoredCachePath(match)) files.add(path.resolve(cwd, match));
        }
      } else {
        allFiles ??= (() => {
          const collected: string[] = [];
          walkFiles(cwd, collected);
          return collected;
        })();
        const re = globToRegExp(raw.split(path.sep).join("/"));
        for (const candidate of allFiles) {
          const rel = path.relative(cwd, candidate).split(path.sep).join("/");
          if (re.test(rel)) files.add(candidate);
        }
      }
    } else {
      const abs = path.resolve(cwd, raw);
      if (existsSync(abs) && statSync(abs).isDirectory()) {
        const collected: string[] = [];
        walkFiles(abs, collected);
        for (const f of collected) files.add(f);
      } else {
        files.add(abs);
      }
    }
  }
  return [...files];
}

function fileLabel(absPath: string, cwd: string): string {
  const rel = path.relative(cwd, absPath);
  if (!rel.startsWith("..") && !path.isAbsolute(rel)) {
    return rel.split(path.sep).join("/");
  }
  return absPath.split(path.sep).join("/");
}

function hashFileOrMissing(hash: ReturnType<typeof createHash>, label: string, absPath: string): void {
  hash.update(`file:${label}\0`);
  if (existsSync(absPath) && statSync(absPath).isFile()) {
    hash.update(readFileSync(absPath));
  } else {
    hash.update("MISSING");
  }
  hash.update("\0");
}

export async function computeFormalCacheKey(spec: FormalCacheSpec): Promise<string> {
  const cwd = path.resolve(spec.cwd ?? process.cwd());
  const hash = createHash("sha256");
  hash.update(`schema:${FORMAL_CACHE_SCHEMA_VERSION}\0`);
  hash.update(`check:${spec.name}\0`);

  const bunVersionPath = path.join(cwd, ".bun-version");
  hash.update("pin:.bun-version\0");
  hash.update(existsSync(bunVersionPath) ? readFileSync(bunVersionPath) : "MISSING");
  hash.update("\0");

  const bunLockPath = path.join(cwd, "bun.lock");
  hash.update("pin:bun.lock\0");
  if (existsSync(bunLockPath)) {
    const lockHash = createHash("sha256").update(readFileSync(bunLockPath)).digest("hex");
    hash.update(lockHash);
  } else {
    hash.update("MISSING");
  }
  hash.update("\0");

  hash.update(`pin:node:${resolveNodeVersion()}\0`);
  hash.update(`pin:bun:${getBunRuntime()?.version ?? "none"}\0`);

  if (spec.toolPins) {
    for (const key of Object.keys(spec.toolPins).sort()) {
      const value = spec.toolPins[key];
      if (value !== undefined) {
        hash.update(`tool:${key}=${value}\0`);
      }
    }
  }

  const traced = await traceTsEntrypoints(spec.entrypoints ?? [], cwd);
  const extras = expandExtraInputs(spec.extraInputs ?? [], cwd);
  const allPaths = new Map<string, string>();
  for (const abs of [...traced, ...extras]) {
    allPaths.set(fileLabel(abs, cwd), abs);
  }

  for (const [label, abs] of [...allPaths.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    hashFileOrMissing(hash, label, abs);
  }

  return hash.digest("hex");
}

function entryFilePath(cacheDir: string, checkName: string, key: string): string {
  return path.join(cacheDir, `${safeCheckName(checkName)}-${key}.json`);
}

export function readFormalCache(cacheDir: string, checkName: string, key: string): FormalCacheEntry | null {
  const target = entryFilePath(cacheDir, checkName, key);
  if (!existsSync(target)) return null;
  try {
    const parsed = z.record(z.string(), z.unknown()).parse(JSON.parse(readFileSync(target, "utf8")));
    if (
      parsed.schemaVersion !== FORMAL_CACHE_SCHEMA_VERSION ||
      parsed.check !== checkName ||
      parsed.key !== key ||
      typeof parsed.timestamp !== "string"
    ) {
      return null;
    }
    return {
      schemaVersion: parsed.schemaVersion,
      check: parsed.check,
      key: parsed.key,
      timestamp: parsed.timestamp,
      summary: z.record(z.string(), z.unknown()).safeParse(parsed.summary).data ?? {},
    };
  } catch {
    return null;
  }
}

export function writeFormalCache(cacheDir: string, entry: FormalCacheEntry): void {
  mkdirSync(cacheDir, { recursive: true });
  const target = entryFilePath(cacheDir, entry.check, entry.key);
  const tmpPath = path.join(cacheDir, `.${safeCheckName(entry.check)}-${entry.key}.tmp-${process.pid}-${randomUUID()}`);
  try {
    writeFileSync(tmpPath, `${JSON.stringify(entry, null, 2)}\n`, "utf8");
    renameSync(tmpPath, target);
  } catch (error) {
    rmSync(tmpPath, { force: true });
    throw error;
  }
}

export async function withFormalCache<T>(
  spec: FormalCacheSpec,
  runFn: () => Promise<FormalCacheRunOutput<T>>,
): Promise<FormalCacheResult<T>> {
  const env = spec.env ?? process.env;
  const mode = resolveFormalCacheMode(env);
  if (mode === "bypass") {
    const out = await runFn();
    return { hit: false, bypassed: true, key: null, entry: null, value: out.value };
  }

  const cacheDir = resolveFormalCacheDir(spec.cacheDir, env);
  let key: string;
  try {
    key = await computeFormalCacheKey(spec);
  } catch (error) {
    if (error instanceof FormalCacheTraceError) {
      const out = await runFn();
      return { hit: false, bypassed: true, key: null, entry: null, value: out.value };
    }
    throw error;
  }
  if (mode === "read-write") {
    const cached = readFormalCache(cacheDir, spec.name, key);
    if (cached) return { hit: true, bypassed: false, key, entry: cached, value: null };
  }

  const out = await runFn();
  if (!out.passed) {
    return { hit: false, bypassed: false, key, entry: null, value: out.value };
  }

  const entry: FormalCacheEntry = {
    schemaVersion: FORMAL_CACHE_SCHEMA_VERSION,
    check: spec.name,
    key,
    timestamp: new Date().toISOString(),
    summary: out.summary ?? {},
  };
  writeFormalCache(cacheDir, entry);
  return { hit: false, bypassed: false, key, entry, value: out.value };
}
