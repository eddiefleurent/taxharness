import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { isIsolatedTest } from "../../vitest-projects.js";
import { parsePositiveInt } from "./pr-check-progress.js";
import { planTestRun, recordTestPasses, type TestCachePlan } from "./test-cache.js";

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

function run(command: string, args: string[], env: NodeJS.ProcessEnv) {
  return new Promise<boolean>((done) => {
    const child = spawn(command, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.on("data", (chunk) => process.stderr.write(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      console.error(error.message);
      done(false);
    });
    child.on("close", (code) => {
      if (command === "bun") {
        const report =
          /^([.]+)\n\n(\d+) pass\n0 fail\n(?:\d+ expect\(\) calls\n)?Ran (\d+) tests? across (\d+) files?\. \[[\d.]+m?s\]\n$/.exec(stderr);
        if (
          code === 0 &&
          report &&
          report[1]?.length === Number(report[2]) &&
          report[2] === report[3] &&
          Number(report[4]) === args.length - 2
        )
          return done(true);
      } else if (code === 0 && !stderr) return done(true);
      console.error(stderr || "Missing test report");
      done(false);
    });
  });
}

export const VITEST_BATCH_SIZE = 400;
export const DEFAULT_MAX_VITEST_WORKERS = 4;

export function resolveVitestWorkers(
  env: NodeJS.ProcessEnv = process.env,
  cpus: number = availableParallelism(),
  explicit?: number,
): number {
  if (explicit !== undefined) {
    if (!Number.isInteger(explicit) || explicit <= 0) throw new RangeError(`maxWorkers must be a positive integer: ${explicit}`);
    return explicit;
  }
  const override = parsePositiveInt(env.TAXHARNESS_TEST_WORKERS);
  if (override !== undefined) return override;
  return Math.max(1, Math.min(DEFAULT_MAX_VITEST_WORKERS, cpus));
}

export function chunkTestFiles(files: readonly string[], batchSize: number): string[][] {
  if (!Number.isInteger(batchSize) || batchSize <= 0) throw new RangeError(`batchSize must be a positive integer: ${batchSize}`);
  const batches: string[][] = [];
  for (let i = 0; i < files.length; i += batchSize) batches.push(files.slice(i, i + batchSize));
  return batches;
}

async function execute(
  files: string[],
  fast: boolean,
  env: NodeJS.ProcessEnv,
  workers: number,
  onPass?: (passedFiles: readonly string[]) => void,
) {
  if (fast) {
    const ok = await run(
      "bun",
      ["test", "--dots", ...files.map((file) => `./${file}`)],
      Object.fromEntries(Object.entries(env).filter(([key]) => key !== "GITHUB_ACTIONS")),
    );
    if (ok) onPass?.(files);
    return ok;
  }
  const dir = mkdtempSync(join(tmpdir(), "taxharness-vite-"));
  try {
    const config = join(dir, "config.mts");
    writeFileSync(
      config,
      `import config from ${JSON.stringify(resolve("vitest.config.ts"))};
      const original = config.test.onConsoleLog;
      config.test.onConsoleLog = (log, type) => {
        if (original(log, type) === false) return false;
        if (type === "stderr") {
          process.stderr.write(log);
          return false;
        }
      };
      export default {...config,cacheDir:${JSON.stringify(dir)}}`,
    );
    const vitest = resolve("node_modules/vitest/vitest.mjs");
    for (const batch of chunkTestFiles(files, VITEST_BATCH_SIZE)) {
      if (
        !(await run("node", [vitest, "run", "--config", config, "--no-cache", "--silent=false", `--maxWorkers=${workers}`, ...batch], env))
      )
        return false;
      onPass?.(batch);
    }
    return true;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function tryPlanTestRun(files: readonly string[], env: NodeJS.ProcessEnv): TestCachePlan {
  try {
    return planTestRun(files, { env });
  } catch {
    return { bypassed: true, keys: new Map(), cached: [], run: [...files] };
  }
}

function tryRecordTestPasses(plan: TestCachePlan, batch: readonly string[], env: NodeJS.ProcessEnv): void {
  try {
    recordTestPasses(plan, batch, { env });
  } catch {
    return;
  }
}

async function main(args: string[]) {
  const paths: string[] = [];
  let json = false;
  let explicitWorkers: number | undefined;
  while (args.length) {
    const arg = args.shift();
    if (arg === "--json") json = true;
    else if (arg === "--maxWorkers") {
      const parsed = parsePositiveInt(args.shift());
      if (parsed === undefined) throw new Error("Invalid --maxWorkers value");
      explicitWorkers = parsed;
    } else if (arg?.startsWith("--maxWorkers=")) {
      const parsed = parsePositiveInt(arg.slice("--maxWorkers=".length));
      if (parsed === undefined) throw new Error("Invalid --maxWorkers value");
      explicitWorkers = parsed;
    } else if (arg === "--files-from" || arg === "-") {
      const input = arg === "-" ? "-" : args.shift();
      if (!input) throw new Error("Missing file list");
      paths.push(
        ...readFileSync(input === "-" ? 0 : input, "utf8")
          .split(/\s+/)
          .filter(Boolean),
      );
    } else if (arg) paths.push(arg);
  }
  const files = [...new Set(paths.map((file) => relative(process.cwd(), resolve(file))))];
  if (!files.length) throw new Error("Expected test paths or --files-from <path|->");
  for (const file of files)
    if (!/^tests\/(?:[\w-]+\/)*[\w.-]+\.test\.tsx?$/.test(file) || !statSync(file).isFile()) throw new Error(`Invalid test path: ${file}`);
  const env: NodeJS.ProcessEnv = { ...process.env, TAXHARNESS_FAIL_ON_STDERR: "1", NO_COLOR: "1" };
  const workers = resolveVitestWorkers(env, availableParallelism(), explicitWorkers);
  const cachePlan = tryPlanTestRun(files, env);
  const entries = cachePlan.run.map((file) => ({ file, fast: eligible(file, readFileSync(file, "utf8")) }));
  const lanes = await Promise.all(
    [true, false].map(async (fast) => {
      const lanePaths = entries.filter((e) => e.fast === fast).map((e) => e.file);
      const passed =
        !lanePaths.length || (await execute(lanePaths, fast, env, workers, (batch) => tryRecordTestPasses(cachePlan, batch, env)));
      return { paths: lanePaths, passed };
    }),
  );
  const passed = lanes.every((l) => l.passed);
  if (json) console.log(JSON.stringify({ passed, bunFast: lanes[0]?.paths, vitestFallback: lanes[1]?.paths, cached: cachePlan.cached }));
  if (!passed) process.exitCode = 1;
}
if (import.meta.main) await main(process.argv.slice(2));
