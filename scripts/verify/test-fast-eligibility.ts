import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isIsolatedTest } from "../../vitest-projects.js";

declare const Bun: { Transpiler: new (options: { loader: string }) => { scanImports(source: string): { path: string }[] } } | undefined;

let cachedTranspiler: { scanImports(source: string): { path: string }[] } | null | undefined;
function getTranspiler(): { scanImports(source: string): { path: string }[] } | null {
  if (cachedTranspiler === undefined) {
    cachedTranspiler = typeof Bun === "undefined" ? null : new Bun.Transpiler({ loader: "ts" });
  }
  return cachedTranspiler;
}

const supportedMethods = new Set([
  "toBe",
  "toBeCloseTo",
  "toBeFalsy",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeInstanceOf",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toBeNaN",
  "toBeNull",
  "toBeUndefined",
  "toContain",
  "toContainEqual",
  "toEqual",
  "toHaveLength",
  "toHaveProperty",
  "toMatch",
  "toMatchObject",
  "toStrictEqual",
  "toThrow",
  "toFixed",
  "toISOString",
  "toLocaleString",
  "toLowerCase",
  "toString",
  "toUpperCase",
]);

const allowedVitestImports = new Set(["afterAll", "afterEach", "beforeAll", "beforeEach", "describe", "expect", "it", "test"]);
const allowedMemberCalls = new Set([
  "describe.each",
  "it.each",
  "test.each",
  "expect.any",
  "expect.anything",
  "expect.arrayContaining",
  "expect.objectContaining",
  "expect.stringContaining",
  "expect.stringMatching",
]);
const pureImportPattern =
  /^(?:fast-check|zod|\.\.\/(?:\.\.\/)?src\/(?:(?:tax|security|export|pipeline|ai|parsers|redaction|mcp\/core|ui\/(?:shared|draft|review))\/)|\.?\.\/helpers\/[\w.-]+\.js$)/;
const pureTargetPattern = /\/src\/(?:tax|security|export|pipeline|ai|parsers|redaction|mcp\/core|ui\/(?:shared|draft|review))\//;
const unsafeHelperPattern =
  /\b(?:vi|vitest|document|window(?=\s*\.)|jsdom|setTimeout|setInterval|setImmediate|queueMicrotask|MessageChannel|fetch)\b|node:(?:child_process|fs|http|https|net|worker_threads)/;
const helperPurityCache = new Map<string, boolean>();

function helperGraphSafe(fromFile: string, specifier: string, seen: Set<string> = new Set()): boolean {
  const transpiler = getTranspiler();
  if (transpiler === null) return false;
  const abs = resolve(dirname(fromFile), specifier).replace(/\.js$/, ".ts");
  if (seen.has(abs)) return true;
  const cached = helperPurityCache.get(abs);
  if (cached !== undefined) return cached;
  seen.add(abs);
  if (!existsSync(abs)) {
    helperPurityCache.set(abs, false);
    return false;
  }
  const source = readFileSync(abs, "utf8");
  if (unsafeHelperPattern.test(source)) {
    helperPurityCache.set(abs, false);
    return false;
  }
  let ok = false;
  try {
    ok = transpiler.scanImports(source).every((item) => {
      if (item.path === "fast-check" || item.path === "zod") return true;
      if (!item.path.startsWith(".")) return false;
      const target = resolve(dirname(abs), item.path).replace(/\.js$/, ".ts").replaceAll("\\", "/");
      if (target.includes("/tests/helpers/")) return helperGraphSafe(abs, item.path, seen);
      return pureTargetPattern.test(target);
    });
  } catch {
    ok = false;
  }
  if (seen.size === 1 || !ok) helperPurityCache.set(abs, ok);
  return ok;
}

export function eligible(file: string, source: string, root: string = process.cwd()): boolean {
  if (!file.endsWith(".test.ts") || isIsolatedTest(file)) return false;
  const transpiler = getTranspiler();
  if (transpiler === null) return false;
  let matchedImport = false;
  const rest = source.replace(/^import \{([^}]+)\} from ["']vitest["'];?$/m, (full, names: string) => {
    const items = names
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (items.length === 0 || items.some((name) => !allowedVitestImports.has(name))) return full;
    matchedImport = true;
    return "";
  });
  if (
    !matchedImport ||
    /vitest|\b(?:vi|onTestFinished|onTestFailed|require|process|Bun|jest|jsdom|window(?=\s*\.)|document|fetch|setTimeout|setInterval|setImmediate|queueMicrotask|MessageChannel)\b|\bimport\s*\(|\b(?:it|test)\s*\([^\n]*,\s*(?:async\s*)?\(\s*[^)\s]|\.(?:resolves|rejects|soft|poll)\b/.test(
      rest,
    )
  )
    return false;
  for (const match of rest.matchAll(/\b((?:describe|test|it|expect)\s*(?:\.\s*\w+|\[))/g)) {
    const normalized = (match[1] ?? "").replace(/\s+/g, "");
    if (!allowedMemberCalls.has(normalized)) return false;
  }
  for (const [, method] of rest.matchAll(/\.\s*(to[A-Z]\w*)\b/g)) {
    if (!method || !supportedMethods.has(method)) return false;
  }
  const absFile = resolve(root, file);
  try {
    return transpiler.scanImports(rest).every((item) => {
      if (!pureImportPattern.test(item.path)) return false;
      if (item.path.includes("helpers/")) return helperGraphSafe(absFile, item.path);
      return true;
    });
  } catch {
    return false;
  }
}
