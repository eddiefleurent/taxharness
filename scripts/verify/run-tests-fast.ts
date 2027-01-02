import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { relative, resolve } from "node:path";
import { TEST_TIMEOUT_MS } from "../../vitest-projects.js";
import { parsePositiveInt } from "./pr-check-progress.js";
import { evaluateVitestStderr, formatUnexpectedStderrAnnotation, isFailOnStderrEnabled } from "./stderr-policy.js";
import { planTestRun, recordTestPasses, type TestCacheOptions, type TestCachePlan } from "./test-cache.js";
import { eligible } from "./test-fast-eligibility.js";

const BUN_SUMMARY =
  /\n(\d+) pass\n(?:(\d+) skip\n)?0 fail\n(?:\d+ expect\(\) calls\n)?Ran (\d+) tests? across (\d+) files?\. \[[\d.]+m?s\]\n/g;

function readBunReport(stderr: string, testPaths: readonly string[]): { noisy: boolean } | null {
  const summary = [...stderr.matchAll(BUN_SUMMARY)].at(-1);
  if (!summary) return null;
  const total = Number(summary[1]) + Number(summary[2] ?? 0);
  if (total !== Number(summary[3]) || Number(summary[4]) !== testPaths.length) return null;
  const headers = new Set(testPaths.map((file) => `${file.replace(/^\.\//, "")}:`));
  const residue = `${stderr.slice(0, summary.index)}${stderr.slice(summary.index + summary[0].length)}`
    .split("\n")
    .filter((line) => !headers.has(line))
    .join("")
    .replace(/\s/g, "");
  return { noisy: residue !== ".".repeat(total) };
}

function forwardStderr(stderr: string): void {
  if (stderr) process.stderr.write(stderr.endsWith("\n") ? stderr : `${stderr}\n`);
}

export function resolveBunExecutable(env: NodeJS.ProcessEnv = process.env): string {
  if ("Bun" in globalThis || process.versions?.bun) return process.execPath;
  return env.BUN || "bun";
}

export function runBunFastLane(
  files: readonly string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    failOnStderr?: boolean;
    stdoutStream?: NodeJS.WritableStream;
    onFailure?: (stderr: string) => void;
  } = {},
): Promise<{ exitCode: number; passed: string[] }> {
  if (files.length === 0) return Promise.resolve({ exitCode: 0, passed: [] });
  const sourceEnv = options.env ?? process.env;
  const env = Object.fromEntries(
    Object.entries(sourceEnv).filter(([key]) => key !== "GITHUB_ACTIONS" && key !== "TAXHARNESS_AFFECTED_TESTS_JSON"),
  );
  const failOnStderr = options.failOnStderr ?? true;
  const stdoutStream = options.stdoutStream ?? process.stderr;
  const args = [
    "test",
    "--preload=./tests/setup-fast-check.ts",
    "--dots",
    `--timeout=${TEST_TIMEOUT_MS}`,
    ...files.map((file) => `./${file}`),
  ];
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
      const report = code === 0 ? readBunReport(stderr, files) : null;
      const passed = report !== null && !(failOnStderr && report.noisy);
      if (!passed) (options.onFailure ?? forwardStderr)(stderr || "Missing test report");
      else if (report.noisy) forwardStderr(stderr);
      done(passed ? { exitCode: 0, passed: [...files] } : { exitCode: code || 1, passed: [] });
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
      const rawCode = code ?? 1;
      const failOnStderr = isFailOnStderrEnabled(env);
      const { exitCode, unexpectedStderr } = evaluateVitestStderr(rawCode, stderr, failOnStderr);
      forwardStderr(stderr);
      if (unexpectedStderr) process.stderr.write(`${formatUnexpectedStderrAnnotation(stderr)}\n`);
      else if (exitCode !== 0 && !stderr) console.error("Missing test report");
      done(exitCode === 0);
    });
  });
}

const REPEATED_FAILURE_CHARS = 4_000;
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
  onFastFailure?: (stderr: string) => void,
) {
  if (fast) {
    const result = await runBunFastLane(files, { env, failOnStderr: isFailOnStderrEnabled(env), onFailure: onFastFailure });
    if (result.exitCode === 0) onPass?.(result.passed);
    return result.exitCode === 0;
  }
  const config = resolve("vitest.config.ts");
  const vitest = resolve("node_modules/vitest/vitest.mjs");
  for (const batch of chunkTestFiles(files, VITEST_BATCH_SIZE)) {
    if (!(await run("node", [vitest, "run", "--config", config, "--no-cache", "--silent=false", `--maxWorkers=${workers}`, ...batch], env)))
      return false;
    onPass?.(batch);
  }
  return true;
}

function tryPlanTestRun(files: readonly string[], env: NodeJS.ProcessEnv, runner: TestCacheOptions["runner"]): TestCachePlan {
  try {
    return planTestRun(files, { env, runner });
  } catch {
    return { bypassed: true, keys: new Map(), cached: [], run: [...files] };
  }
}

function tryRecordTestPasses(
  plan: TestCachePlan,
  batch: readonly string[],
  env: NodeJS.ProcessEnv,
  runner: TestCacheOptions["runner"],
): void {
  try {
    recordTestPasses(plan, batch, { env, runner });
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
  const env: NodeJS.ProcessEnv = { ...process.env, TAXHARNESS_FAIL_ON_STDERR: process.env.TAXHARNESS_FAIL_ON_STDERR ?? "1", NO_COLOR: "1" };
  delete env.TAXHARNESS_AFFECTED_TESTS_JSON;
  const workers = resolveVitestWorkers(env, availableParallelism(), explicitWorkers);
  const classified = files.map((file) => ({ file, fast: eligible(file, readFileSync(file, "utf8")) }));
  const fastFailures: string[] = [];
  const lanes = await Promise.all(
    ([true, false] as const).map(async (fast) => {
      const runner = fast ? "bun-test" : "vitest";
      const laneFiles = classified.filter((entry) => entry.fast === fast).map((entry) => entry.file);
      const cachePlan = laneFiles.length
        ? tryPlanTestRun(laneFiles, env, runner)
        : { bypassed: false, keys: new Map<string, string>(), cached: [], run: [] };
      const passed =
        !cachePlan.run.length ||
        (await execute(
          cachePlan.run,
          fast,
          env,
          workers,
          (batch) => tryRecordTestPasses(cachePlan, batch, env, runner),
          (stderr) => {
            forwardStderr(stderr);
            fastFailures.push(stderr);
          },
        ));
      return { paths: cachePlan.run, cached: cachePlan.cached, passed };
    }),
  );
  for (const stderr of fastFailures)
    forwardStderr(`The bun fast lane failed. The end of its output again:\n${stderr.slice(-REPEATED_FAILURE_CHARS)}`);
  const passed = lanes.every((l) => l.passed);
  const cachedSet = new Set(lanes.flatMap((l) => l.cached));
  const cached = files.filter((file) => cachedSet.has(file));
  if (json) console.log(JSON.stringify({ passed, bunFast: lanes[0]?.paths, vitestFallback: lanes[1]?.paths, cached }));
  if (!passed) process.exitCode = 1;
}
if (import.meta.main) await main(process.argv.slice(2));
