import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { allTestFiles, partitionTestFiles } from "../../vitest-projects.js";
import { selectShardTests } from "./pr-check-lanes.js";
import { resolveVitestWorkers, runBunFastLane } from "./run-tests-fast.js";
import { parseShardSpec, type TestShard } from "./shard-spec.js";
import { evaluateVitestStderr, formatUnexpectedStderrAnnotation, isFailOnStderrEnabled } from "./stderr-policy.js";
import { planTestRun, recordTestPasses, type TestCacheOptions, type TestCachePlan } from "./test-cache.js";
import { eligible } from "./test-fast-eligibility.js";

export { parseShardSpec, type TestShard } from "./shard-spec.js";
export { resolveVitestExitCode } from "./stderr-policy.js";

interface VitestFileResult {
  name: string;
  status: string;
  startTime?: number;
  endTime?: number;
}

export function passedFiles(report: { testResults?: VitestFileResult[] }, cwd = process.cwd()): string[] {
  return (report.testResults ?? [])
    .filter((result) => result.status === "passed")
    .map((result) => path.relative(cwd, result.name).split(path.sep).join("/"));
}

export function testTimeLines(report: { testResults?: VitestFileResult[] }, cwd = process.cwd(), minimumSeconds = 0.1): string[] {
  return (report.testResults ?? [])
    .map(({ name, startTime, endTime }) => ({ name, seconds: ((endTime ?? 0) - (startTime ?? 0)) / 1000 }))
    .filter(({ seconds }) => seconds >= minimumSeconds)
    .sort((a, b) => b.seconds - a.seconds)
    .map(({ name, seconds }) => `[test-time] ${seconds.toFixed(1)}s ${path.relative(cwd, name).split(path.sep).join("/")}`);
}

function runVitest(
  files: readonly string[],
  jsonPath: string,
  extraArgs: readonly string[],
  failOnStderr: boolean,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; unexpectedStderr: boolean }> {
  const localBin = path.join(cwd, "node_modules", ".bin", "vitest");
  const bin = existsSync(localBin) ? localBin : path.join(process.cwd(), "node_modules", ".bin", "vitest");
  const args = ["run", "--reporter=dot", "--reporter=json", `--outputFile.json=${jsonPath}`, ...extraArgs, ...files];
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd, env, stdio: failOnStderr ? ["inherit", "inherit", "pipe"] : "inherit" });
    let stderrText = "";
    if (child.stderr) {
      child.stderr.on("data", (chunk: Buffer | string) => {
        process.stderr.write(chunk);
        stderrText += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      });
    }
    child.on("error", () => resolve({ exitCode: 1, unexpectedStderr: false }));
    child.on("close", (code) => {
      const rawCode = code ?? 1;
      const { exitCode: finalCode, unexpectedStderr } = evaluateVitestStderr(rawCode, stderrText, failOnStderr);
      if (unexpectedStderr) {
        process.stderr.write(`${formatUnexpectedStderrAnnotation(stderrText)}\n`);
      }
      resolve({ exitCode: finalCode, unexpectedStderr });
    });
  });
}

function readReport(jsonPath: string): { testResults?: VitestFileResult[] } {
  return existsSync(jsonPath)
    ? z
        .object({
          testResults: z
            .array(z.object({ name: z.string(), status: z.string(), startTime: z.number().optional(), endTime: z.number().optional() }))
            .optional(),
        })
        .parse(JSON.parse(readFileSync(jsonPath, "utf8")))
    : {};
}

export type TestGroup = "shared" | "isolated";

export function shardTestFiles(
  files: readonly string[],
  shard?: TestShard,
  cwd = process.cwd(),
  options: { allowBunFast?: boolean } = {},
): string[] {
  if (!shard || shard.count === 1) return [...files].sort();
  return selectShardTests(files, shard, cwd, options);
}

interface TestPartition {
  isolated: readonly string[];
  shared: readonly string[];
}

export function defaultWorkerArgs(
  extraArgs: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  cpus: number = os.availableParallelism(),
): string[] {
  if (extraArgs.some((arg) => arg === "--maxWorkers" || arg.startsWith("--maxWorkers="))) return [];
  return [`--maxWorkers=${resolveVitestWorkers(env, cpus)}`];
}

function supportsBunFastLane(extraArgs: readonly string[]): boolean {
  for (let i = 0; i < extraArgs.length; i++) {
    const arg = extraArgs[i];
    if (arg === undefined) continue;
    if (arg.startsWith("--maxWorkers=")) continue;
    if (arg === "--maxWorkers") {
      i += 1;
      continue;
    }
    return false;
  }
  return true;
}

function partitionFastLane(
  files: readonly string[],
  cwd: string,
  partition: TestPartition,
  allowBunFast: boolean,
): { bunFast: string[]; vitestFallback: string[] } {
  if (!allowBunFast) return { bunFast: [], vitestFallback: [...files] };
  const sharedSet = new Set(partition.shared);
  const bunFast: string[] = [];
  const vitestFallback: string[] = [];
  for (const file of files) {
    const fullPath = path.join(cwd, file);
    if (sharedSet.has(file) && existsSync(fullPath) && eligible(file, readFileSync(fullPath, "utf8"), cwd)) {
      bunFast.push(file);
    } else {
      vitestFallback.push(file);
    }
  }
  return { bunFast, vitestFallback };
}

function planLane(files: readonly string[], options: TestCacheOptions): TestCachePlan {
  return files.length > 0 ? planTestRun(files, options) : { bypassed: false, keys: new Map(), cached: [], run: [] };
}

function mergePlans(files: readonly string[], ...lanes: readonly TestCachePlan[]): TestCachePlan {
  const cached = new Set(lanes.flatMap((lane) => lane.cached));
  return {
    bypassed: lanes.some((lane) => lane.bypassed),
    keys: new Map(lanes.flatMap((lane) => [...lane.keys])),
    cached: files.filter((file) => cached.has(file)),
    run: files.filter((file) => !cached.has(file)),
  };
}

async function runProjects(
  files: readonly string[],
  workDir: string,
  extraArgs: readonly string[],
  cwd: string,
  partition: TestPartition,
  failOnStderr: boolean,
  env: NodeJS.ProcessEnv,
): Promise<{ exitCode: number; passed: string[] }> {
  if (files.length === 0) return { exitCode: 0, passed: [] };
  const sharedSet = new Set(partition.shared);
  const projects: TestGroup[] = [];
  if (files.some((file) => sharedSet.has(file))) projects.push("shared");
  if (files.some((file) => !sharedSet.has(file))) projects.push("isolated");
  const workerArgs = defaultWorkerArgs(extraArgs, env);
  const projectArgs = projects.map((project) => `--project=${project}`);
  const jsonPath = path.join(workDir, "results.json");
  const { exitCode, unexpectedStderr } = await runVitest(
    files,
    jsonPath,
    [...projectArgs, ...workerArgs, ...extraArgs],
    failOnStderr,
    cwd,
    env,
  );
  const report = readReport(jsonPath);
  for (const line of testTimeLines(report, cwd)) console.log(line);
  return { exitCode, passed: unexpectedStderr ? [] : passedFiles(report, cwd) };
}

export function parseRunnerArgs(argv: readonly string[]): { groups: TestGroup[]; shard?: TestShard; extraArgs: string[] } {
  const groups: TestGroup[] = [];
  let shard: TestShard | undefined;
  const extraArgs: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    if (arg.startsWith("--group=")) {
      const group = arg.slice(8);
      if (group === "shared" || group === "isolated") groups.push(group);
      else extraArgs.push(arg);
    } else if (arg.startsWith("--shard=")) {
      shard = parseShardSpec(arg.slice(8));
    } else if (arg === "--shard" && i + 1 < argv.length) {
      const nextArg = argv[++i];
      if (nextArg !== undefined) shard = parseShardSpec(nextArg);
    } else {
      extraArgs.push(arg);
    }
  }
  return shard ? { groups, shard, extraArgs } : { groups, extraArgs };
}

export function filesForGroups(groups: readonly TestGroup[], cwd = process.cwd(), partition?: TestPartition): string[] {
  if (groups.length === 0) {
    return partition ? [...partition.shared, ...partition.isolated].sort() : allTestFiles(cwd);
  }
  const resolvedPartition = partition ?? partitionTestFiles(cwd);
  return groups.flatMap((group) => [...resolvedPartition[group]]).sort();
}

export async function runCachedTests(
  options: TestCacheOptions & {
    files?: readonly string[];
    shard?: TestShard;
    extraArgs?: readonly string[];
    partition?: TestPartition;
    failOnStderr?: boolean;
  } = {},
): Promise<{ exitCode: number; plan: TestCachePlan; recorded: number; bunFast: string[]; vitestFallback: string[] }> {
  const started = performance.now();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const baseFiles = options.files ?? filesForGroups([], cwd, options.partition);
  const extraArgs = options.extraArgs ?? [];
  const allowBunFast = supportsBunFastLane(extraArgs);
  const files = shardTestFiles(baseFiles, options.shard, cwd, { allowBunFast });
  const failOnStderr = options.failOnStderr ?? isFailOnStderrEnabled(env);
  const partition = options.partition ?? partitionTestFiles(cwd);
  const lanes = partitionFastLane(files, cwd, partition, allowBunFast);
  const bunPlan = planLane(lanes.bunFast, { ...options, runner: "bun-test" });
  const vitestPlan = planLane(lanes.vitestFallback, { ...options, runner: "vitest" });
  const plan = mergePlans(files, bunPlan, vitestPlan);
  const planMs = performance.now() - started;
  const shardLabel = options.shard ? ` (shard ${options.shard.index}/${options.shard.count})` : "";
  const mode = plan.bypassed ? "bypassed" : `${plan.cached.length} cached, ${plan.run.length} to run`;
  console.log(`[test-cache] ${files.length} files${shardLabel}: ${mode} (keys ${(planMs / 1000).toFixed(2)}s)`);
  if (plan.run.length === 0) return { exitCode: 0, plan, recorded: 0, bunFast: [], vitestFallback: [] };
  const bunFast = bunPlan.run;
  const vitestFallback = vitestPlan.run;
  if (bunFast.length > 0) {
    console.log(`[test-cache] lanes: ${bunFast.length} bun-fast, ${vitestFallback.length} vitest`);
  }
  const workDir = mkdtempSync(path.join(os.tmpdir(), "taxharness-vitest-"));
  try {
    const [bunResult, vitestResult] = await Promise.all([
      runBunFastLane(bunFast, { cwd, env: { ...env, NO_COLOR: "1" }, failOnStderr, stdoutStream: process.stdout }),
      runProjects(vitestFallback, workDir, extraArgs, cwd, partition, failOnStderr, env),
    ]);
    const exitCode = bunResult.exitCode !== 0 ? bunResult.exitCode : vitestResult.exitCode;
    const passedSet = new Set([...bunResult.passed, ...vitestResult.passed]);
    const recorded = [bunPlan, vitestPlan].reduce(
      (total, lane) =>
        total +
        recordTestPasses(
          lane,
          lane.run.filter((file) => passedSet.has(file)),
          options,
        ),
      0,
    );
    if (!plan.bypassed) console.log(`[test-cache] recorded ${recorded} passing files`);
    return { exitCode, plan, recorded, bunFast, vitestFallback };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const { groups, shard, extraArgs } = parseRunnerArgs(process.argv.slice(2));
  const cwd = process.cwd();
  const partition = partitionTestFiles(cwd);
  const { exitCode } = await runCachedTests({ files: filesForGroups(groups, cwd, partition), shard, extraArgs, cwd, partition });
  process.exit(exitCode);
}
