import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
  return new RegExp(`${regex}$`).test(file);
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
