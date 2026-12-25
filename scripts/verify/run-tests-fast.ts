import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parsePositiveInt } from "./pr-check-progress.js";
import { planTestRun, recordTestPasses, type TestCacheOptions, type TestCachePlan } from "./test-cache.js";
import { eligible } from "./test-fast-eligibility.js";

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
  const env: NodeJS.ProcessEnv = { ...process.env, TAXHARNESS_FAIL_ON_STDERR: "1", NO_COLOR: "1" };
  const workers = resolveVitestWorkers(env, availableParallelism(), explicitWorkers);
  const classified = files.map((file) => ({ file, fast: eligible(file, readFileSync(file, "utf8")) }));
  const lanes = await Promise.all(
    ([true, false] as const).map(async (fast) => {
      const runner = fast ? "bun-test" : "vitest";
      const laneFiles = classified.filter((entry) => entry.fast === fast).map((entry) => entry.file);
      const cachePlan = laneFiles.length
        ? tryPlanTestRun(laneFiles, env, runner)
        : { bypassed: false, keys: new Map<string, string>(), cached: [], run: [] };
      const passed =
        !cachePlan.run.length ||
        (await execute(cachePlan.run, fast, env, workers, (batch) => tryRecordTestPasses(cachePlan, batch, env, runner)));
      return { paths: cachePlan.run, cached: cachePlan.cached, passed };
    }),
  );
  const passed = lanes.every((l) => l.passed);
  const cachedSet = new Set(lanes.flatMap((l) => l.cached));
  const cached = files.filter((file) => cachedSet.has(file));
  if (json) console.log(JSON.stringify({ passed, bunFast: lanes[0]?.paths, vitestFallback: lanes[1]?.paths, cached }));
  if (!passed) process.exitCode = 1;
}
if (import.meta.main) await main(process.argv.slice(2));
