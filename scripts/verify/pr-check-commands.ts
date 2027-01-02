import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { PrCheckCommand, PrCheckStepPlan } from "./pr-check-plan.js";
import { type HeartbeatHandle, type PrCheckProgress, startHeartbeat } from "./pr-check-progress.js";

export interface CommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  missing: boolean;
}

export interface StepRun {
  code: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  skipped: boolean;
  reason: string | null;
}

export interface CommandRunContext {
  root: string;
  isCi: boolean;
  progress: PrCheckProgress;
  z3CapturePath?: string;
  formalConcurrency?: number;
}

interface CommandHooks {
  onChunk?: (chunk: string) => void;
}

interface PreparedCommand {
  command: PrCheckCommand;
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

function isMissingExecutable(error: Error): boolean {
  return "code" in error && error.code === "ENOENT";
}

function stripAffectedTestsEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { TAXHARNESS_AFFECTED_TESTS_JSON: _affectedTestsJson, ...env } = baseEnv;
  return env;
}

function runCommand(
  command: string,
  args: readonly string[],
  root: string,
  env: NodeJS.ProcessEnv,
  hooks: CommandHooks = {},
): Promise<CommandOutcome> {
  const started = performance.now();
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let missing = false;
    let settled = false;
    const child = spawn(command, [...args], { cwd: root, env: stripAffectedTestsEnv(env), stdio: ["ignore", "pipe", "pipe"] });
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      done({ code, stdout, stderr, durationMs: Math.round(performance.now() - started), missing });
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      hooks.onChunk?.(chunk);
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      hooks.onChunk?.(chunk);
      stderr += chunk;
    });
    child.on("error", (error: Error) => {
      if (isMissingExecutable(error)) missing = true;
      stderr += `${error.message}\n`;
      finish(1);
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
  });
}

function withToolPath(command: PrCheckCommand): PrCheckCommand {
  if (command.command === "ruff") {
    const bin = process.env.RUFF;
    if (bin !== undefined && bin.length > 0) return { command: bin, args: command.args };
  }
  if (command.command === "semguard") {
    const bin = process.env.SEMGUARD;
    if (bin !== undefined && bin.length > 0) return { command: bin, args: command.args };
  }
  return command;
}

export function failOnStderrEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = stripAffectedTestsEnv(baseEnv);
  if (env.TAXHARNESS_FAIL_ON_STDERR === undefined) env.TAXHARNESS_FAIL_ON_STDERR = "1";
  return env;
}

export function viteBuildEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const { VITEST: _vitest, VITEST_POOL_ID: _poolId, VITEST_WORKER_ID: _workerId, ...env } = baseEnv;
  return env;
}

const MAX_FORMAL_WORKERS = 4;

export function resolveFormalWorkers(cpus: number = availableParallelism(), concurrentSteps = 1): number {
  const total = Math.max(1, Math.min(MAX_FORMAL_WORKERS, cpus));
  return Math.max(1, Math.floor(total / Math.max(1, concurrentSteps)));
}

function formalWorkerEnv(context: CommandRunContext): NodeJS.ProcessEnv {
  return {
    TAXHARNESS_FORMAL_WORKERS: String(resolveFormalWorkers(availableParallelism(), context.formalConcurrency ?? 1)),
    ...process.env,
  };
}

function stepEnv(step: PrCheckStepPlan, context: CommandRunContext): NodeJS.ProcessEnv {
  if (step.kind === "tests") return failOnStderrEnv();
  if (step.kind === "export-gates" || step.kind === "formal-states-txf") return formalWorkerEnv(context);
  if (step.kind === "formal-state-cliffs") return formalWorkerEnv({ ...context, formalConcurrency: 1 });
  if (
    (step.kind === "formal-z3" || step.kind === "formal-conservation") &&
    context.z3CapturePath !== undefined &&
    process.env.TAXHARNESS_BUN_SYNC_CAPTURE === undefined
  ) {
    return { ...process.env, TAXHARNESS_BUN_SYNC_CAPTURE: context.z3CapturePath };
  }
  return process.env;
}

function prepareCommands(step: PrCheckStepPlan, context: CommandRunContext): PreparedCommand[] {
  if (step.kind !== "vite-build") {
    const env = stepEnv(step, context);
    return step.commands.map((command) => ({ command: withToolPath(command), env, cleanup: () => undefined }));
  }
  const root = context.root;
  const tempDir = mkdtempSync(join(tmpdir(), "taxharness-pr-check-"));
  const configPath = join(tempDir, "vite.config.mts");
  const cacheDir = join(root, ".cache", "vite-pr-check");
  const configText = [
    `import base from ${JSON.stringify(resolve(root, "vite.config.ts"))};`,
    `export default { ...base, root: ${JSON.stringify(resolve(root))}, cacheDir: ${JSON.stringify(cacheDir)} };`,
    "",
  ].join("\n");
  writeFileSync(configPath, configText);
  return step.commands.map((command) => ({
    command: { command: command.command, args: [...command.args, "--config", configPath] },
    env: viteBuildEnv(),
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  }));
}

export async function runTrackedCommand(
  context: CommandRunContext,
  step: PrCheckStepPlan,
  command: PrCheckCommand,
  env: NodeJS.ProcessEnv,
  index: number,
  total: number,
): Promise<CommandOutcome> {
  if (total > 1) context.progress.onCommandStart?.(step, command, index, total);
  const heartbeat: HeartbeatHandle = startHeartbeat(step, command, context.progress.heartbeatMs, context.progress.onHeartbeat);
  try {
    return await runCommand(command.command, command.args, context.root, env, { onChunk: heartbeat.note });
  } finally {
    heartbeat.stop();
  }
}

export async function runCommands(context: CommandRunContext, step: PrCheckStepPlan): Promise<StepRun> {
  let durationMs = 0;
  let stdout = "";
  let stderr = "";
  const prepared = prepareCommands(step, context);
  try {
    for (let index = 0; index < prepared.length; index++) {
      const item = prepared[index];
      if (item === undefined) continue;
      const outcome = await runTrackedCommand(context, step, item.command, item.env, index, prepared.length);
      durationMs += outcome.durationMs;
      stdout += outcome.stdout;
      stderr += outcome.stderr;
      if (outcome.missing && step.kind === "gitleaks" && !context.isCi) {
        return { code: 0, durationMs: 0, stdout: "", stderr: "", skipped: true, reason: "gitleaks not found on PATH" };
      }
      if (outcome.missing) {
        stderr += `${item.command.command} not found on PATH${context.isCi ? " (required in CI)" : ""}\n`;
        return { code: 1, durationMs, stdout, stderr, skipped: false, reason: null };
      }
      if (outcome.code !== 0) return { code: outcome.code, durationMs, stdout, stderr, skipped: false, reason: null };
    }
    return { code: 0, durationMs, stdout, stderr, skipped: false, reason: null };
  } finally {
    for (const item of prepared) item.cleanup();
  }
}
