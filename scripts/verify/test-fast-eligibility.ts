import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isIsolatedTest } from "../../vitest-projects.js";

declare const Bun: { Transpiler: new (options: { loader: string }) => { scanImports(source: string): { path: string }[] } } | undefined;

const STATIC_IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s+(?:type\s+)?(?:[^;'"]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

let cachedTranspiler: { scanImports(source: string): { path: string }[] } | null | undefined;
function getTranspiler(): { scanImports(source: string): { path: string }[] } | null {
  if (cachedTranspiler === undefined) {
    cachedTranspiler = typeof Bun === "undefined" ? null : new Bun.Transpiler({ loader: "ts" });
  }
  return cachedTranspiler;
}

function scanImportPaths(source: string): string[] | null {
  const transpiler = getTranspiler();
  if (transpiler !== null) {
    try {
      return transpiler.scanImports(source).map((item) => item.path);
    } catch {
      return null;
    }
  }
  const found: string[] = [];
  for (const match of source.matchAll(STATIC_IMPORT_RE)) {
    const specifier = match[1] ?? match[2];
    if (specifier) found.push(specifier);
  }
  return found;
}

const supportedMethods = new Set([
  "toBe",
  "toBeCloseTo",
  "toBeDefined",
  "toBeFalsy",
  "toBeGreaterThan",
  "toBeGreaterThanOrEqual",
  "toBeInstanceOf",
  "toBeLessThan",
  "toBeLessThanOrEqual",
  "toBeNaN",
  "toBeNull",
  "toBeTruthy",
  "toBeTypeOf",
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
  "describe.skipIf",
  "it.each",
  "it.skipIf",
  "test.each",
  "test.skipIf",
  "expect.any",
  "expect.anything",
  "expect.arrayContaining",
  "expect.objectContaining",
  "expect.stringContaining",
  "expect.stringMatching",
  "expect.unreachable",
]);
const relativeImportPattern = /^(?:\.\/|\.\.\/)/;
const trustedRoots = ["src/", "config/", "formal/", "scripts/"];
const unsafeHelperPattern =
  /\b(?:vi|vitest|document(?=\s*\.)|window(?=\s*\.)|jsdom|setTimeout|setInterval|setImmediate|queueMicrotask|MessageChannel|fetch)\b|node:(?:child_process|fs|http|https|net|worker_threads)/;
const helperPurityCache = new Map<string, boolean>();
const pureBareSpecifiers = new Set(["fast-check", "zod", "node:path", "node:crypto", "node:zlib", "pdf-lib"]);

function stripAllowedVitestImport(source: string): { rest: string; matched: boolean } {
  let matched = false;
  const rest = source.replace(/^import\s*\{([^}]+)\}\s*from\s*["']vitest["'];?$/m, (full, names: string) => {
    const items = names
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (items.length === 0 || items.some((name) => !allowedVitestImports.has(name))) return full;
    matched = true;
    return "";
  });
  return { rest, matched };
}

function trustedTarget(target: string, rootPrefix: string): boolean {
  return trustedRoots.some((dir) => target.startsWith(`${rootPrefix}${dir}`));
}

function normalizedTarget(fromFile: string, specifier: string): string {
  return resolve(dirname(fromFile), specifier).replace(/\.js$/, ".ts").replaceAll("\\", "/");
}

function helperGraphSafe(fromFile: string, specifier: string, rootPrefix: string, seen: Set<string> = new Set()): boolean {
  const abs = normalizedTarget(fromFile, specifier);
  if (!abs.startsWith(rootPrefix)) return false;
  if (seen.has(abs)) return true;
  const cached = helperPurityCache.get(abs);
  if (cached !== undefined) return cached;
  seen.add(abs);
  if (!existsSync(abs)) {
    helperPurityCache.set(abs, false);
    return false;
  }
  const { rest: source } = stripAllowedVitestImport(readFileSync(abs, "utf8"));
  if (unsafeHelperPattern.test(source)) {
    helperPurityCache.set(abs, false);
    return false;
  }
  const imports = scanImportPaths(source);
  const ok =
    imports?.every((importPath) => {
      if (pureBareSpecifiers.has(importPath)) return true;
      if (!relativeImportPattern.test(importPath)) return false;
      const target = normalizedTarget(abs, importPath);
      if (!target.startsWith(rootPrefix)) return false;
      if (target.startsWith(`${rootPrefix}tests/`)) {
        if (target.includes("/tests/isolated/") || target.includes("/tests/fixtures/") || target.endsWith(".test.ts")) return false;
        return helperGraphSafe(abs, importPath, rootPrefix, seen);
      }
      return trustedTarget(target, rootPrefix);
    }) ?? false;
  if (seen.size === 1 || !ok) helperPurityCache.set(abs, ok);
  return ok;
}

export function eligible(file: string, source: string, root: string = process.cwd()): boolean {
  if (!file.endsWith(".test.ts") || isIsolatedTest(file)) return false;
  const { rest, matched: matchedImport } = stripAllowedVitestImport(source);
  if (
    !matchedImport ||
    /vitest|\b(?:vi|onTestFinished|onTestFailed|require|process|Bun|jest|jsdom|window(?=\s*\.)|document(?=\s*\.)|fetch|setTimeout|setInterval|setImmediate|queueMicrotask|MessageChannel)\b|\bimport\s*\(|\b(?:it|test)\s*\([^\n]*,\s*(?:async\s*)?\(\s*[^)\s]|\.(?:soft|poll)\b/.test(
      rest,
    )
  )
    return false;
  for (const match of rest.matchAll(/(?<![.\w$-])((?:describe|test|it|expect)\s*(?:\.\s*\w+\s*(?=[.(])|\[))/g)) {
    const normalized = (match[1] ?? "").replace(/\s+/g, "");
    if (!allowedMemberCalls.has(normalized)) return false;
  }
  for (const [, method] of rest.matchAll(/\.\s*(to[A-Z]\w*)\b/g)) {
    if (!method || !supportedMethods.has(method)) return false;
  }
  const normalizedRoot = resolve(root).replaceAll("\\", "/");
  const rootPrefix = normalizedRoot.endsWith("/") ? normalizedRoot : `${normalizedRoot}/`;
  const absFile = resolve(root, file);
  const imports = scanImportPaths(rest);
  if (imports === null) return false;
  return imports.every((importPath) => {
    if (pureBareSpecifiers.has(importPath)) return true;
    if (!relativeImportPattern.test(importPath)) return false;
    const target = normalizedTarget(absFile, importPath);
    if (!target.startsWith(rootPrefix)) return false;
    if (trustedTarget(target, rootPrefix)) return true;
    if (target.startsWith(`${rootPrefix}tests/`)) {
      if (target.includes("/tests/isolated/") || target.includes("/tests/fixtures/") || target.endsWith(".test.ts")) return false;
      return helperGraphSafe(absFile, importPath, rootPrefix);
    }
    return false;
  });
}
