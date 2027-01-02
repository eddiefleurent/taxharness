import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
let cachedRepoBiomeIncludes: readonly string[] | null = null;
const biomePatternCache = new Map<string, RegExp>();

const DEFAULT_BIOME_INCLUDES: readonly string[] = [
  "src/**",
  "scripts/**",
  "tests/**",
  "formal/z3/**/*.js",
  "!**/*.md",
  "vite.config.ts",
  "vitest-projects.ts",
  "vitest.config.ts",
  "package.json",
  "tsconfig.json",
  "biome.json",
];

function loadBiomeIncludes(root: string): readonly string[] {
  const isRepoRoot = resolve(root) === REPO_ROOT;
  if (isRepoRoot && cachedRepoBiomeIncludes !== null) return cachedRepoBiomeIncludes;
  const configPath = join(root, "biome.json");
  let resolved: readonly string[] = DEFAULT_BIOME_INCLUDES;
  if (existsSync(configPath)) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
      const files: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "files") : undefined;
      const includes: unknown = typeof files === "object" && files !== null ? Reflect.get(files, "includes") : undefined;
      const patterns = Array.isArray(includes) ? includes.filter((e): e is string => typeof e === "string" && e.length > 0) : [];
      if (patterns.length > 0) resolved = patterns;
    } catch {
      resolved = DEFAULT_BIOME_INCLUDES;
    }
  }
  if (isRepoRoot) cachedRepoBiomeIncludes = resolved;
  return resolved;
}

function biomePatternToRegExp(pattern: string): RegExp {
  const cached = biomePatternCache.get(pattern);
  if (cached !== undefined) return cached;
  const norm = pattern.replace(/^\.\//, "");
  let regex = "^";
  for (let index = 0; index < norm.length; index += 1) {
    const ch = norm[index];
    if (ch === "*") {
      if (norm[index + 1] === "*") {
        index += 1;
        if (norm[index + 1] === "/") {
          index += 1;
          regex += "(?:.*/)?";
        } else if (index === norm.length - 1 && regex.endsWith("/")) {
          regex = `${regex.slice(0, -1)}(?:/.*)?`;
        } else {
          regex += ".*";
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else {
      regex += (ch ?? "").replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const compiled = new RegExp(`${regex}$`);
  biomePatternCache.set(pattern, compiled);
  return compiled;
}

function matchesBiomePattern(file: string, pattern: string): boolean {
  return biomePatternToRegExp(pattern).test(file);
}

export function isBiomeConfiguredPath(file: string, root: string, includes = loadBiomeIncludes(root)): boolean {
  let matched = false;
  for (const raw of includes) {
    if (raw.startsWith("!")) {
      if (matchesBiomePattern(file, raw.slice(1))) return false;
    } else if (matchesBiomePattern(file, raw)) matched = true;
  }
  return matched;
}

export function loadBiomeScope(root: string): readonly string[] {
  return loadBiomeIncludes(root);
}
