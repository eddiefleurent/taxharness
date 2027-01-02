import { mkdtempSync, rmSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { allTestFiles } from "../../vitest-projects.js";
import { type ConcurrencyGate, createConcurrencyGate } from "./concurrency-gate.js";
import { failOnStderrEnv, runCommands, runTrackedCommand, type StepRun } from "./pr-check-commands.js";
import { selectShardTests } from "./pr-check-lanes.js";
import { capFailureOutput } from "./pr-check-output.js";
import { fullSuiteCommand, type PrCheckCommand, type PrCheckPlan, type PrCheckStepKind, type PrCheckStepPlan } from "./pr-check-plan.js";
import { mutationSummaryLines, type PrCheckProgress, parsePositiveInt } from "./pr-check-progress.js";

export { capFailureOutput, MAX_FAILURE_OUTPUT_CHARS } from "./pr-check-output.js";

export const HEAVY_GATE_KINDS = new Set<PrCheckStepKind>([
  "formal-z3",
  "formal-return-merge",
  "formal-source-conservation",
  "formal-readiness-matrix",
  "export-gates",
  "formal-states-txf",
  "formal-state-cliffs",
  "formal-mutation",
  "formal-conservation",
  "e2e",
]);

const PARALLEL_FORMAL_KINDS = new Set<PrCheckStepKind>(["export-gates", "formal-states-txf"]);

export type PrCheckStepStatus = "passed" | "failed" | "skipped";
export type PrCheckMode = "all" | "tests" | "gates";

export interface PrCheckStepResult {
  name: string;
  status: PrCheckStepStatus;
  durationMs: number;
  skipped: boolean;
  reason: string | null;
  output: string;
}

export interface ExecutePlanOptions extends PrCheckProgress {
  lightConcurrency?: number;
}

interface AffectedPayload {
  fullSuite: boolean;
  affected: string[];
}

interface FormalPairSlot {
  remaining: number;
  ready?: Promise<void>;
  finishAll?: () => void;
}

interface ExecutionState {
  root: string;
  plan: PrCheckPlan;
  isCi: boolean;
  progress: PrCheckProgress;
  z3CapturePath?: string;
  formalConcurrency: number;
  formalPair?: FormalPairSlot;
  lightGate: ConcurrencyGate;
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

async function runInFormalPair<T>(state: ExecutionState, task: () => Promise<T>): Promise<T> {
  const slot = state.formalPair;
  if (slot === undefined) return enqueueHeavy(state, task);
  if (slot.ready === undefined) {
    let releaseStart: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => {
      releaseStart = resolve;
    });
    const allDone = new Promise<void>((resolve) => {
      slot.finishAll = resolve;
    });
    slot.ready = ready;
    void enqueueHeavy(state, () => {
      releaseStart();
      return allDone;
    });
  }
  await slot.ready;
  try {
    return await task();
  } finally {
    slot.remaining -= 1;
    if (slot.remaining <= 0) slot.finishAll?.();
  }
}

export function allTopLevelTests(root: string): string[] {
  return allTestFiles(root);
}

function isCiEnvironment(): boolean {
  const value = process.env.CI;
  if (value === undefined || value.length === 0) return process.env.GITHUB_ACTIONS === "true";
  return value !== "0" && value !== "false";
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
  const allTests = () => selectShardTests(allTopLevelTests(state.root), step.shard, state.root);
  const resolverPassed = deps.length > 0 && deps.every((dep) => dep.status === "passed");
  const payload = state.affected.get("affected-tests");
  let command: PrCheckCommand;
  if (resolverPassed && payload !== undefined) {
    const files =
      payload.affected.length > 0 ? selectShardTests(payload.affected, step.shard, state.root) : payload.fullSuite ? allTests() : [];
    if (files.length === 0 && (payload.affected.length > 0 || !payload.fullSuite)) {
      return finish(step, "skipped", 0, step.shard === undefined ? "no affected tests" : "no affected tests in this shard", "");
    }
    command = files.length > 0 ? { command: "bun", args: ["scripts/verify/run-tests-fast.ts", ...files] } : fullSuiteCommand(allTests());
  } else {
    command = fullSuiteCommand(allTests());
  }
  const outcome = await runTrackedCommand(state, step, command, failOnStderrEnv(), 0, 1);
  if (outcome.missing) {
    const output = combineOutput(outcome.stdout, `${outcome.stderr}${command.command} not found\n`);
    return finish(step, "failed", outcome.durationMs, null, output);
  }
  const output = combineOutput(outcome.stdout, outcome.stderr);
  return finish(step, outcome.code === 0 ? "passed" : "failed", outcome.durationMs, null, output);
}

async function executeActiveStep(state: ExecutionState, step: PrCheckStepPlan): Promise<PrCheckStepResult> {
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
  if (step.kind === "affected-tests") {
    const precomputed = state.affected.get(step.name);
    if (precomputed !== undefined) {
      state.progress.onStepStart?.(step);
      return finish(step, "passed", 0, "reused pr-plan affected tests", JSON.stringify(precomputed));
    }
  }
  if (step.kind === "tests" && step.after.length > 0) {
    state.progress.onStepStart?.(step);
    return await executeAffectedTests(state, step, deps);
  }
  const start = async (): Promise<StepRun> => {
    state.progress.onStepStart?.(step);
    return await runCommands(state, step);
  };
  let run: StepRun;
  if (HEAVY_GATE_KINDS.has(step.kind)) {
    const testsStep = state.plan.steps.find((candidate) => candidate.kind === "tests" && !candidate.skipped);
    if (testsStep !== undefined) await runStep(state, testsStep);
    run =
      PARALLEL_FORMAL_KINDS.has(step.kind) && state.formalPair !== undefined
        ? await runInFormalPair(state, start)
        : await enqueueHeavy(state, start);
  } else if (step.kind !== "tests" && step.kind !== "affected-tests") {
    await state.lightGate.acquire();
    try {
      run = await start();
    } finally {
      state.lightGate.release();
    }
  } else {
    run = await start();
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
}

async function executeStep(state: ExecutionState, step: PrCheckStepPlan): Promise<PrCheckStepResult> {
  let result: PrCheckStepResult;
  if (step.skipped) {
    result = finish(step, "skipped", 0, step.skipReason, "");
  } else {
    try {
      result = await executeActiveStep(state, step);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      result = finish(step, "failed", 0, null, `${message}\n`);
    }
  }
  const passedMutation = step.kind === "formal-mutation" && result.status === "passed";
  state.progress.onStepFinish?.(step, {
    name: result.name,
    status: result.status,
    durationMs: result.durationMs,
    reason: result.reason,
    ...(passedMutation && { summary: mutationSummaryLines(result.output) }),
  });
  return result;
}

function runStep(state: ExecutionState, step: PrCheckStepPlan): Promise<PrCheckStepResult> {
  const existing = state.promises.get(step.name);
  if (existing !== undefined) return existing;
  const promise = executeStep(state, step);
  state.promises.set(step.name, promise);
  return promise;
}

function defaultLightConcurrency(): number {
  const override = parsePositiveInt(process.env.TAXHARNESS_PR_CHECK_CONCURRENCY);
  if (override !== undefined) return override;
  const cores = availableParallelism();
  if (cores <= 2) return 1;
  if (cores <= 4) return 2;
  return Math.min(4, cores - 2);
}

export async function executePlan(plan: PrCheckPlan, root: string, options: ExecutePlanOptions = {}): Promise<PrCheckStepResult[]> {
  const needsCapture =
    process.env.TAXHARNESS_BUN_SYNC_CAPTURE === undefined &&
    plan.steps.some((step) => step.kind === "formal-z3" && !step.skipped) &&
    plan.steps.some((step) => step.kind === "formal-conservation" && !step.skipped);
  const formalPairSteps = plan.steps.filter((step) => !step.skipped && PARALLEL_FORMAL_KINDS.has(step.kind) && step.after.length === 0);
  const parallelFormal = formalPairSteps.length === 2;
  const z3CaptureDir = needsCapture ? mkdtempSync(join(tmpdir(), "taxharness-z3-capture-")) : undefined;
  const precomputedRaw = process.env.TAXHARNESS_AFFECTED_TESTS_JSON;
  const precomputed = precomputedRaw !== undefined && precomputedRaw.length > 0 ? parseAffected(precomputedRaw) : null;
  const affected = new Map<string, AffectedPayload>();
  if (precomputed !== null) affected.set("affected-tests", precomputed);
  const state: ExecutionState = {
    root,
    plan,
    isCi: isCiEnvironment(),
    progress: options,
    z3CapturePath: z3CaptureDir !== undefined ? join(z3CaptureDir, "replay-oracle.json") : undefined,
    formalConcurrency: parallelFormal ? 2 : 1,
    formalPair: parallelFormal ? { remaining: formalPairSteps.length } : undefined,
    lightGate: createConcurrencyGate(options.lightConcurrency ?? defaultLightConcurrency()),
    promises: new Map(),
    affected,
    heavyQueue: Promise.resolve(),
  };
  try {
    return await Promise.all(plan.steps.map((step) => runStep(state, step)));
  } finally {
    if (z3CaptureDir !== undefined) rmSync(z3CaptureDir, { recursive: true, force: true });
  }
}
