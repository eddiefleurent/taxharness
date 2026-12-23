import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { allTestFiles, partitionTestFiles } from "../../vitest-projects.js";
import { planTestRun, recordTestPasses, type TestCacheOptions, type TestCachePlan } from "./test-cache.js";

interface VitestFileResult {
  name: string;
  status: string;
}

export function passedFiles(report: { testResults?: VitestFileResult[] }, cwd = process.cwd()): string[] {
  return (report.testResults ?? [])
    .filter((result) => result.status === "passed")
    .map((result) => path.relative(cwd, result.name).split(path.sep).join("/"));
}

export function resolveVitestExitCode(exitCode: number, stderrText: string, failOnStderr: boolean): number {
  if (exitCode !== 0) return exitCode;
  if (failOnStderr && stderrText.trim().length > 0) return 1;
  return 0;
}

function runVitest(
  files: readonly string[],
  jsonPath: string,
  extraArgs: readonly string[],
  failOnStderr: boolean,
): Promise<{ exitCode: number; unexpectedStderr: boolean }> {
  const bin = path.join(process.cwd(), "node_modules", ".bin", "vitest");
  const args = ["run", "--reporter=dot", "--reporter=json", `--outputFile.json=${jsonPath}`, ...extraArgs, ...files];
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: failOnStderr ? ["inherit", "inherit", "pipe"] : "inherit" });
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
      const finalCode = resolveVitestExitCode(rawCode, stderrText, failOnStderr);
      const unexpectedStderr = rawCode === 0 && finalCode !== 0;
      if (unexpectedStderr) {
        process.stderr.write("::error::Unexpected stderr output during Vitest run\n");
      }
      resolve({ exitCode: finalCode, unexpectedStderr });
    });
  });
}

function readReport(jsonPath: string): { testResults?: VitestFileResult[] } {
  return existsSync(jsonPath)
    ? z
        .object({ testResults: z.array(z.object({ name: z.string(), status: z.string() })).optional() })
        .parse(JSON.parse(readFileSync(jsonPath, "utf8")))
    : {};
}

export type TestGroup = "shared" | "isolated";

export interface TestShard {
  index: number;
  count: number;
}

export function parseShardSpec(raw: string): TestShard {
  const match = /^(\d+)\/(\d+)$/.exec(raw.trim());
  if (!match) throw new Error(`Invalid --shard value "${raw}"; expected <index>/<count> (e.g. 1/3)`);
  const index = Number(match[1]);
  const count = Number(match[2]);
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 1 || index > count) {
    throw new Error(`Invalid --shard range "${raw}"; expected 1 <= index <= count`);
  }
  return { index, count };
}

export function shardTestFiles(files: readonly string[], shard?: TestShard): string[] {
  const sorted = [...files].sort();
  if (!shard) return sorted;
  return sorted.filter((_, idx) => idx % shard.count === shard.index - 1);
}

interface TestPartition {
  isolated: readonly string[];
  shared: readonly string[];
}

const DEFAULT_WORKERS = 2;

export function defaultWorkerArgs(extraArgs: readonly string[]): string[] {
  return extraArgs.some((arg) => arg.startsWith("--maxWorkers")) ? [] : [`--maxWorkers=${DEFAULT_WORKERS}`];
}

async function runProjects(
  files: readonly string[],
  workDir: string,
  extraArgs: readonly string[],
  cwd: string,
  partition: TestPartition,
  failOnStderr: boolean,
) {
  const sharedSet = new Set(partition.shared);
  const projects: TestGroup[] = [];
  if (files.some((file) => sharedSet.has(file))) projects.push("shared");
  if (files.some((file) => !sharedSet.has(file))) projects.push("isolated");
  const workerArgs = defaultWorkerArgs(extraArgs);
  const projectArgs = projects.map((project) => `--project=${project}`);
  const jsonPath = path.join(workDir, "results.json");
  const { exitCode, unexpectedStderr } = await runVitest(files, jsonPath, [...projectArgs, ...workerArgs, ...extraArgs], failOnStderr);
  return { exitCode, passed: unexpectedStderr ? [] : passedFiles(readReport(jsonPath), cwd) };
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
) {
  const started = performance.now();
  const cwd = options.cwd ?? process.cwd();
  const baseFiles = options.files ?? filesForGroups([], cwd, options.partition);
  const files = shardTestFiles(baseFiles, options.shard);
  const failOnStderr = options.failOnStderr ?? (options.env ?? process.env).TAXHARNESS_FAIL_ON_STDERR === "1";
  const plan: TestCachePlan = planTestRun(files, options);
  const planMs = performance.now() - started;
  const shardLabel = options.shard ? ` (shard ${options.shard.index}/${options.shard.count})` : "";
  const mode = plan.bypassed ? "bypassed" : `${plan.cached.length} cached, ${plan.run.length} to run`;
  console.log(`[test-cache] ${files.length} files${shardLabel}: ${mode} (keys ${(planMs / 1000).toFixed(2)}s)`);
  if (plan.run.length === 0) return { exitCode: 0, plan, recorded: 0 };
  const partition = options.partition ?? partitionTestFiles(cwd);
  const workDir = mkdtempSync(path.join(os.tmpdir(), "taxharness-vitest-"));
  try {
    const { exitCode, passed } = await runProjects(plan.run, workDir, options.extraArgs ?? [], cwd, partition, failOnStderr);
    const passedSet = new Set(passed);
    const recorded = recordTestPasses(
      plan,
      plan.run.filter((file) => passedSet.has(file)),
      options,
    );
    if (!plan.bypassed) console.log(`[test-cache] recorded ${recorded} passing files`);
    return { exitCode, plan, recorded };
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
