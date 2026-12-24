import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_BIOME_INCLUDES: readonly string[] = [
  "src/**",
  "scripts/**",
  "tests/**",
  "!**/*.md",
  "vite.config.ts",
  "vitest-projects.ts",
  "vitest.config.ts",
  "package.json",
  "tsconfig.json",
  "biome.json",
];

function loadBiomeIncludes(root: string): readonly string[] {
  const configPath = join(root, "biome.json");
  if (!existsSync(configPath)) return DEFAULT_BIOME_INCLUDES;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    const files: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "files") : undefined;
    const includes: unknown = typeof files === "object" && files !== null ? Reflect.get(files, "includes") : undefined;
    const patterns = Array.isArray(includes) ? includes.filter((e): e is string => typeof e === "string" && e.length > 0) : [];
    return patterns.length > 0 ? patterns : DEFAULT_BIOME_INCLUDES;
  } catch {
    return DEFAULT_BIOME_INCLUDES;
  }
}

function matchesBiomePattern(file: string, pattern: string): boolean {
  const norm = pattern.replace(/^\.\//, "");
  if (norm.endsWith("/**")) return file === norm.slice(0, -3) || file.startsWith(`${norm.slice(0, -3)}/`);
  if (norm.startsWith("**/")) {
    const suffix = norm.slice(3);
    return suffix.startsWith("*.") ? file.endsWith(suffix.slice(1)) : file === suffix || file.endsWith(`/${suffix}`);
  }
  return file === norm;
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
