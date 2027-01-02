import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const IMPORT_RE =
  /(?:^|\n)[ \t]*(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;
const GLOB_CHARS_RE = /[*?[\]{}]/;
const RESOLVE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"] as const;

export function isNodeModulesPath(filePath: string): boolean {
  return filePath.includes(`${path.sep}node_modules${path.sep}`) || filePath.includes("/node_modules/");
}

export function isGlobPattern(pattern: string): boolean {
  return GLOB_CHARS_RE.test(pattern);
}

const globRegExpCache = new Map<string, RegExp>();

export function globToRegExp(pattern: string): RegExp {
  const cached = globRegExpCache.get(pattern);
  if (cached !== undefined) return cached;
  const literal = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const body = literal
    .replace(/\\\*\\\*\//g, "(?:.*/)?")
    .replace(/\\\*\\\*/g, ".*")
    .replace(/\\\*/g, "[^/]*")
    .replace(/\\\?/g, "[^/]");
  const compiled = new RegExp(`^${body}$`);
  globRegExpCache.set(pattern, compiled);
  return compiled;
}

export function matchesInputPattern(file: string, pattern: string): boolean {
  const normalizedFile = file.split(path.sep).join("/").replace(/^\.\//, "");
  const normalizedPattern = pattern.split(path.sep).join("/").replace(/^\.\//, "");
  if (isGlobPattern(normalizedPattern)) {
    return globToRegExp(normalizedPattern).test(normalizedFile);
  }
  return normalizedFile === normalizedPattern || normalizedFile.startsWith(`${normalizedPattern}/`);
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

export function traceStaticImports(entrypoints: readonly string[], cwd: string): string[] {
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
