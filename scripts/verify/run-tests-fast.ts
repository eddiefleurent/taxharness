import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parsePositiveInt } from "./pr-check-progress.js";
import { planTestRun, recordTestPasses, type TestCachePlan } from "./test-cache.js";
import { eligible } from "./test-fast-eligibility.js";

const BUN_REPORT_STRICT =
  /^([.]+)\n\n(\d+) pass\n(?:(\d+) skip\n)?0 fail\n(?:\d+ expect\(\) calls\n)?Ran (\d+) tests? across (\d+) files?\. \[[\d.]+m?s\]\n$/;
const BUN_REPORT_TAIL =
  /(?:^|\n)([.]+)\n\n(\d+) pass\n(?:(\d+) skip\n)?0 fail\n(?:\d+ expect\(\) calls\n)?Ran (\d+) tests? across (\d+) files?\. \[[\d.]+m?s\]\n$/;

function isValidBunReport(stderr: string, expectedFiles: number, failOnStderr: boolean): boolean {
  const report = (failOnStderr ? BUN_REPORT_STRICT : BUN_REPORT_TAIL).exec(stderr);
  if (!report) return false;
  const totalTests = Number(report[2]) + Number(report[3] ?? 0);
  return report[1]?.length === totalTests && totalTests === Number(report[4]) && Number(report[5]) === expectedFiles;
}

export function resolveBunExecutable(env: NodeJS.ProcessEnv = process.env): string {
  if ("Bun" in globalThis || process.versions?.bun) return process.execPath;
  return env.BUN || "bun";
}

export function runBunFastLane(
  files: readonly string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; failOnStderr?: boolean; stdoutStream?: NodeJS.WritableStream } = {},
): Promise<{ exitCode: number; passed: string[] }> {
  if (files.length === 0) return Promise.resolve({ exitCode: 0, passed: [] });
  const sourceEnv = options.env ?? process.env;
  const env = Object.fromEntries(Object.entries(sourceEnv).filter(([key]) => key !== "GITHUB_ACTIONS"));
  const failOnStderr = options.failOnStderr ?? true;
  const stdoutStream = options.stdoutStream ?? process.stderr;
  const args = ["test", "--dots", ...files.map((file) => `./${file}`)];
  return new Promise((done) => {
    const child = spawn(resolveBunExecutable(sourceEnv), args, { cwd: options.cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.on("data", (chunk) => stdoutStream.write(chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      console.error(error.message);
      done({ exitCode: 1, passed: [] });
    });
    child.on("close", (code) => {
      if (code === 0 && isValidBunReport(stderr, files.length, failOnStderr)) {
        return done({ exitCode: 0, passed: [...files] });
      }
      console.error(stderr || "Missing test report");
      done({ exitCode: code && code !== 0 ? code : 1, passed: [] });
    });
  });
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
      if (code === 0 && !stderr) return done(true);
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
    const result = await runBunFastLane(files, { env, failOnStderr: true });
    if (result.exitCode === 0) onPass?.(result.passed);
    return result.exitCode === 0;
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
