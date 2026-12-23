import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { allTestFiles } from "../../vitest-projects.js";
import { fullSuiteCommand, type PrCheckCommand, type PrCheckPlan, type PrCheckStepKind, type PrCheckStepPlan } from "./pr-check-plan.js";

export const HEAVY_GATE_KINDS = new Set<PrCheckStepKind>([
  "formal-z3",
  "formal-return-merge",
  "export-gates",
  "formal-states-txf",
  "formal-mutation",
  "e2e",
]);

export type PrCheckStepStatus = "passed" | "failed" | "skipped";
export type PrCheckMode = "all" | "tests" | "gates";

export const MAX_FAILURE_OUTPUT_CHARS = 20_000;
const FAILURE_OUTPUT_HEAD_CHARS = 2_000;

export function capFailureOutput(output: string, maxChars = MAX_FAILURE_OUTPUT_CHARS): string {
  if (maxChars <= 0) return "";
  if (output.length <= maxChars) return output;
  if (maxChars < 64) return output.slice(output.length - maxChars);
  const headBudget = Math.min(FAILURE_OUTPUT_HEAD_CHARS, Math.floor(maxChars / 4));
  const head = output.slice(0, headBudget);
  const markerReserve = `\n... [${output.length} chars omitted] ...\n`.length;
  const tailBudget = Math.max(1, maxChars - head.length - markerReserve);
  const tail = output.slice(output.length - tailBudget);
  const omitted = output.length - head.length - tail.length;
  return `${head}\n... [${omitted} chars omitted] ...\n${tail}`;
}

export interface PrCheckStepResult {
  name: string;
  status: PrCheckStepStatus;
  durationMs: number;
  skipped: boolean;
  reason: string | null;
  output: string;
}

interface CommandOutcome {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  missing: boolean;
}

interface PreparedCommand {
  command: PrCheckCommand;
  env: NodeJS.ProcessEnv;
  cleanup: () => void;
}

interface AffectedPayload {
  fullSuite: boolean;
  affected: string[];
}

interface StepRun {
  code: number;
  durationMs: number;
  stdout: string;
  stderr: string;
  skipped: boolean;
  reason: string | null;
}

interface ExecutionState {
  root: string;
  plan: PrCheckPlan;
  isCi: boolean;
  promises: Map<string, Promise<PrCheckStepResult>>;
  affected: Map<string, AffectedPayload>;
  heavyQueue: Promise<void>;
}

function enqueueHeavy<T>(state: ExecutionState, task: () => Promise<T>): Promise<T> {
  const run = state.heavyQueue.then(task, task);
  state.heavyQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export function allTopLevelTests(root: string): string[] {
  return allTestFiles(root);
}

function isCiEnvironment(): boolean {
  const value = process.env.CI;
  if (value === undefined || value.length === 0) return process.env.GITHUB_ACTIONS === "true";
  return value !== "0" && value !== "false";
}

function isMissingExecutable(error: Error): boolean {
  return "code" in error && error.code === "ENOENT";
}

function runCommand(command: string, args: readonly string[], root: string, env: NodeJS.ProcessEnv): Promise<CommandOutcome> {
  const started = performance.now();
  return new Promise((done) => {
    let stdout = "";
    let stderr = "";
    let missing = false;
    let settled = false;
    const child = spawn(command, [...args], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      done({ code, stdout, stderr, durationMs: Math.round(performance.now() - started), missing });
    };
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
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

function failOnStderrEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (env.TAXHARNESS_FAIL_ON_STDERR === undefined) env.TAXHARNESS_FAIL_ON_STDERR = "1";
  return env;
}

function prepareCommands(step: PrCheckStepPlan, root: string): PreparedCommand[] {
  if (step.kind !== "vite-build") {
    const env = step.kind === "tests" ? failOnStderrEnv() : process.env;
    return step.commands.map((command) => ({ command: withToolPath(command), env, cleanup: () => undefined }));
  }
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
    env: process.env,
    cleanup: () => rmSync(tempDir, { recursive: true, force: true }),
  }));
}

function combineOutput(stdout: string, stderr: string): string {
  if (stdout.length === 0) return stderr;
  if (stderr.length === 0) return stdout;
  return stdout.endsWith("\n") ? `${stdout}${stderr}` : `${stdout}\n${stderr}`;
}

function finish(
  step: PrCheckStepPlan,
  status: PrCheckStepStatus,
  durationMs: number,
  reason: string | null,
  output: string,
): PrCheckStepResult {
  return {
    name: step.name,
    status,
    durationMs,
    skipped: status === "skipped",
    reason,
    output: status === "failed" ? capFailureOutput(output) : output,
  };
}

async function runCommands(state: ExecutionState, step: PrCheckStepPlan): Promise<StepRun> {
  let durationMs = 0;
  let stdout = "";
  let stderr = "";
  const prepared = prepareCommands(step, state.root);
  try {
    for (const item of prepared) {
      const outcome = await runCommand(item.command.command, item.command.args, state.root, item.env);
      durationMs += outcome.durationMs;
      stdout += outcome.stdout;
      stderr += outcome.stderr;
      if (outcome.missing && step.kind === "gitleaks" && !state.isCi) {
        return { code: 0, durationMs: 0, stdout: "", stderr: "", skipped: true, reason: "gitleaks not found on PATH" };
      }
      if (outcome.missing) {
        stderr += `${item.command.command} not found on PATH${state.isCi ? " (required in CI)" : ""}\n`;
        return { code: 1, durationMs, stdout, stderr, skipped: false, reason: null };
      }
      if (outcome.code !== 0) return { code: outcome.code, durationMs, stdout, stderr, skipped: false, reason: null };
    }
    return { code: 0, durationMs, stdout, stderr, skipped: false, reason: null };
  } finally {
    for (const item of prepared) item.cleanup();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseAffected(raw: string): AffectedPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const fullSuite = parsed.fullSuite;
  const affected = parsed.affected;
  if (typeof fullSuite !== "boolean" || !Array.isArray(affected)) return null;
  const files: string[] = [];
  for (const item of affected) {
    if (typeof item !== "string") return null;
    files.push(item);
  }
  return { fullSuite, affected: files };
}

async function executeAffectedTests(
  state: ExecutionState,
  step: PrCheckStepPlan,
  deps: readonly PrCheckStepResult[],
): Promise<PrCheckStepResult> {
  const resolverPassed = deps.length > 0 && deps.every((dep) => dep.status === "passed");
  const payload = state.affected.get("affected-tests");
  let command: PrCheckCommand;
  if (resolverPassed && payload !== undefined) {
    const files = payload.affected.length > 0 ? payload.affected : payload.fullSuite ? allTopLevelTests(state.root) : [];
    if (files.length === 0 && !payload.fullSuite) return finish(step, "skipped", 0, "no affected tests", "");
    command =
      files.length > 0
        ? { command: "bun", args: ["scripts/verify/run-tests-fast.ts", ...files] }
        : fullSuiteCommand(allTopLevelTests(state.root));
  } else {
    command = fullSuiteCommand(allTopLevelTests(state.root));
  }
  const outcome = await runCommand(command.command, command.args, state.root, failOnStderrEnv());
  if (outcome.missing) {
    const output = combineOutput(outcome.stdout, `${outcome.stderr}${command.command} not found\n`);
    return finish(step, "failed", outcome.durationMs, null, output);
  }
  const output = combineOutput(outcome.stdout, outcome.stderr);
  return finish(step, outcome.code === 0 ? "passed" : "failed", outcome.durationMs, null, output);
}

async function executeStep(state: ExecutionState, step: PrCheckStepPlan): Promise<PrCheckStepResult> {
  if (step.skipped) return finish(step, "skipped", 0, step.skipReason, "");
  try {
    const deps = await Promise.all(
      step.after.map((name) => {
        const dependency = state.plan.steps.find((candidate) => candidate.name === name);
        if (dependency === undefined) throw new Error(`unknown step dependency ${name}`);
        return runStep(state, dependency);
      }),
    );
    if (step.kind === "bundle-budget" && deps.some((dep) => dep.status !== "passed")) {
      return finish(step, "skipped", 0, "vite-build did not pass", "");
    }
    if (step.kind === "e2e" && deps.some((dep) => dep.name === "vite-build" && dep.status === "failed")) {
      return finish(step, "skipped", 0, "vite-build did not pass", "");
    }
    if (step.kind === "tests" && step.after.length > 0) return await executeAffectedTests(state, step, deps);
    let run: StepRun;
    if (HEAVY_GATE_KINDS.has(step.kind)) {
      const testsStep = state.plan.steps.find((candidate) => candidate.kind === "tests" && !candidate.skipped);
      if (testsStep !== undefined) await runStep(state, testsStep);
      run = await enqueueHeavy(state, () => runCommands(state, step));
    } else {
      run = await runCommands(state, step);
    }
    const output = combineOutput(run.stdout, run.stderr);
    if (step.kind === "affected-tests" && !run.skipped) {
      if (run.code !== 0) return finish(step, "failed", run.durationMs, null, output);
      const parsed = parseAffected(run.stdout);
      if (parsed === null) {
        return finish(step, "failed", run.durationMs, null, combineOutput(run.stdout, `${run.stderr}invalid affected-tests JSON\n`));
      }
      state.affected.set(step.name, parsed);
      return finish(step, "passed", run.durationMs, null, output);
    }
    if (run.skipped) return finish(step, "skipped", 0, run.reason, output);
    return finish(step, run.code === 0 ? "passed" : "failed", run.durationMs, null, output);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return finish(step, "failed", 0, null, `${message}\n`);
  }
}

function runStep(state: ExecutionState, step: PrCheckStepPlan): Promise<PrCheckStepResult> {
  const existing = state.promises.get(step.name);
  if (existing !== undefined) return existing;
  const promise = executeStep(state, step);
  state.promises.set(step.name, promise);
  return promise;
}

export async function executePlan(plan: PrCheckPlan, root: string): Promise<PrCheckStepResult[]> {
  const state: ExecutionState = {
    root,
    plan,
    isCi: isCiEnvironment(),
    promises: new Map(),
    affected: new Map(),
    heavyQueue: Promise.resolve(),
  };
  return Promise.all(plan.steps.map((step) => runStep(state, step)));
}
