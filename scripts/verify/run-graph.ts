import { type ChildProcess, spawn } from "node:child_process";
import { availableParallelism } from "node:os";

export interface Step {
  name: string;
  cmd: string[];
  after?: string[];
  env?: Record<string, string>;
}

export interface StepResult {
  name: string;
  code: number;
  startMs: number;
  ms: number;
  output: string;
  skipped?: boolean;
  signal?: NodeJS.Signals | null;
  aborted?: boolean;
  rootFailure?: boolean;
}

export interface RunGraphOptions {
  failFast?: boolean;
  maxConcurrency?: number;
}

export function defaultConcurrency(): number {
  const override = process.env.TAXHARNESS_CHECK_CONCURRENCY;
  if (override) {
    const parsed = Number.parseInt(override, 10);
    if (Number.isFinite(parsed) && parsed >= 1) return parsed;
  }
  return Math.max(1, Math.min(4, availableParallelism()));
}

export const STATIC_CHECK_STEPS: readonly Step[] = [
  { name: "lint-semguard", cmd: ["make", "lint-semguard"] },
  { name: "typecheck", cmd: ["make", "typecheck"] },
  { name: "check-biome", cmd: ["make", "check-biome"] },
  { name: "lint-python", cmd: ["make", "lint-python"] },
  { name: "check-proof-sync-gate", cmd: ["make", "check-proof-sync-gate"] },
  { name: "check-active-docs", cmd: ["make", "check-active-docs"] },
  { name: "check-coverage-tracker", cmd: ["make", "check-coverage-tracker"] },
  { name: "lint-comments", cmd: ["make", "lint-comments"] },
  { name: "lint-duplicates", cmd: ["make", "lint-duplicates"] },
  { name: "lint-filesize", cmd: ["make", "lint-filesize"] },
  { name: "lint-exports", cmd: ["make", "lint-exports"] },
  { name: "lint-schema-reachability", cmd: ["make", "lint-schema-reachability"] },
  { name: "lint-app-mount", cmd: ["make", "lint-app-mount"] },
  { name: "lint-wall-clock", cmd: ["make", "lint-wall-clock"] },
];

export const CHECK_FAST_STEPS: readonly Step[] = [
  { name: "lint-semguard", cmd: ["make", "lint-semguard"] },
  { name: "typecheck", cmd: ["make", "typecheck"] },
  { name: "build", cmd: ["make", "build"] },
  { name: "check-biome", cmd: ["make", "check-biome"] },
  { name: "secret-scan", cmd: ["make", "secret-scan"] },
  { name: "lint-python", cmd: ["make", "lint-python"] },
  { name: "check-proof-sync-gate", cmd: ["make", "check-proof-sync-gate"] },
  { name: "check-active-docs", cmd: ["make", "check-active-docs"] },
  { name: "check-coverage-tracker", cmd: ["make", "check-coverage-tracker"] },
  { name: "lint-comments", cmd: ["make", "lint-comments"] },
  { name: "lint-duplicates", cmd: ["make", "lint-duplicates"] },
  { name: "lint-filesize", cmd: ["make", "lint-filesize"] },
  { name: "lint-exports", cmd: ["make", "lint-exports"] },
  { name: "lint-schema-reachability", cmd: ["make", "lint-schema-reachability"] },
  { name: "lint-app-mount", cmd: ["make", "lint-app-mount"] },
  { name: "lint-wall-clock", cmd: ["make", "lint-wall-clock"] },
  {
    name: "structural-invariants",
    cmd: ["bunx", "vitest", "run", "--maxWorkers=2", "--reporter=dot", "tests/infra/structural-invariants.test.ts"],
  },
];

function resolveCommand(cmd: readonly string[]): string[] {
  if (cmd[0] === "bunx") {
    return [process.env.BUN?.trim() || process.execPath, "x", ...cmd.slice(1)];
  }
  if (cmd[0] !== "make") return [...cmd];
  const resolved = [...cmd];
  const target = cmd[1];
  if (target === "lint-python" && process.env.RUFF) resolved.push(`RUFF=${process.env.RUFF}`);
  if (target === "lint-semguard" && process.env.SEMGUARD) resolved.push(`SEMGUARD=${process.env.SEMGUARD}`);
  if (process.env.BUN) resolved.push(`BUN=${process.env.BUN}`);
  if (process.env.VERBOSE) resolved.push(`VERBOSE=${process.env.VERBOSE}`);
  return resolved;
}

function launch(step: Step, origin: number, children: Map<ChildProcess, string>): Promise<StepResult> {
  const startMs = Date.now() - origin;
  return new Promise((resolve) => {
    const resolved = resolveCommand(step.cmd);
    const command = resolved[0];
    if (command === undefined) throw new Error(`step ${step.name} has an empty command`);
    const child = spawn(command, resolved.slice(1), {
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, ...step.env },
      detached: true,
    });
    children.set(child, step.name);
    const chunks: Buffer[] = [];
    child.stdout?.on("data", (d: Buffer) => chunks.push(d));
    child.stderr?.on("data", (d: Buffer) => chunks.push(d));
    const finish = (code: number, signal: NodeJS.Signals | null = null) => {
      children.delete(child);
      resolve({
        name: step.name,
        code,
        startMs,
        ms: Date.now() - origin - startMs,
        output: Buffer.concat(chunks).toString("utf8"),
        ...(signal !== null ? { signal } : {}),
      });
    };
    child.on("error", () => finish(1));
    child.on("close", (code, signal) => finish(code ?? 1, signal));
  });
}

function stopAll(children: Map<ChildProcess, string>): Set<string> {
  const signalled = new Set<string>();
  for (const [child, name] of children) {
    if (child.pid === undefined) continue;
    const stillRunning = child.exitCode === null && child.signalCode === null;
    if (stillRunning) signalled.add(name);
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      if (stillRunning) child.kill("SIGTERM");
    }
  }
  return signalled;
}

function createLimiter(maxConcurrency: number | undefined): { acquire: () => Promise<void>; release: () => void } {
  const limit = maxConcurrency !== undefined && maxConcurrency >= 1 ? maxConcurrency : Number.POSITIVE_INFINITY;
  let active = 0;
  const waiters: Array<() => void> = [];
  return {
    acquire: () => {
      if (active < limit) {
        active += 1;
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        waiters.push(() => {
          active += 1;
          resolve();
        });
      });
    },
    release: () => {
      active -= 1;
      const next = waiters.shift();
      if (next) next();
    },
  };
}

export async function runGraph(steps: readonly Step[], options: RunGraphOptions = {}): Promise<StepResult[]> {
  const origin = Date.now();
  const children = new Map<ChildProcess, string>();
  const abortedSteps = new Set<string>();
  const results = new Map<string, Promise<StepResult>>();
  const limiter = createLimiter(options.maxConcurrency);
  let failed = false;
  const schedule = (step: Step): Promise<StepResult> => {
    const existing = results.get(step.name);
    if (existing) return existing;
    const promise = (async () => {
      const deps = await Promise.all(
        (step.after ?? []).map((name) => {
          const dependency = steps.find((candidate) => candidate.name === name);
          if (dependency === undefined) throw new Error(`unknown step dependency ${name}`);
          return schedule(dependency);
        }),
      );
      if (failed || deps.some((dep) => dep.code !== 0)) {
        return { name: step.name, code: 1, startMs: Date.now() - origin, ms: 0, output: "", skipped: true };
      }
      await limiter.acquire();
      try {
        if (failed) {
          return { name: step.name, code: 1, startMs: Date.now() - origin, ms: 0, output: "", skipped: true };
        }
        const result = await launch(step, origin, children);
        if (result.code !== 0 && options.failFast !== false) {
          if (!failed) {
            failed = true;
            result.rootFailure = true;
            for (const name of stopAll(children)) {
              if (name !== step.name) abortedSteps.add(name);
            }
          } else if (result.signal !== undefined && result.signal !== null) {
            result.aborted = true;
          } else if (abortedSteps.has(step.name)) {
            result.aborted = true;
          }
        }
        return result;
      } finally {
        limiter.release();
      }
    })();
    results.set(step.name, promise);
    return promise;
  };
  return Promise.all(steps.map(schedule));
}

function isCancelledResult(result: StepResult): boolean {
  return Boolean(result.aborted || (result.code !== 0 && result.signal === "SIGTERM" && !result.rootFailure));
}

export function reportGraph(label: string, results: readonly StepResult[], totalMs: number): boolean {
  const byEnd = (a: StepResult, b: StepResult) => a.startMs + a.ms - (b.startMs + b.ms);
  const rootFailures = results.filter((r) => r.rootFailure).sort(byEnd);
  const nonAbortedFailures = results.filter((r) => r.code !== 0 && !r.skipped && !isCancelledResult(r)).sort(byEnd);
  const firstFailure = rootFailures[0] ?? nonAbortedFailures[0];
  const cancelled: StepResult[] = [];
  for (const r of [...results].sort(byEnd)) {
    const isCancel = isCancelledResult(r);
    if (isCancel) cancelled.push(r);
    const status = r.skipped ? "SKIP" : r.code === 0 ? "PASS" : isCancel ? "CANCEL" : "FAIL";
    const window = `${(r.startMs / 1000).toFixed(1)}s -> ${((r.startMs + r.ms) / 1000).toFixed(1)}s`;
    console.log(`  ${status}  ${r.name.padEnd(26)} ${(r.ms / 1000).toFixed(1).padStart(6)}s  (${window})`);
    if (process.env.VERBOSE === "1" && r.output) console.log(`\n--- ${r.name} output ---\n${r.output}`);
  }
  const reportedFailures =
    rootFailures.length > 0
      ? [...rootFailures, ...nonAbortedFailures.filter((r) => !r.rootFailure)]
      : firstFailure
        ? [firstFailure, ...nonAbortedFailures.filter((r) => r !== firstFailure)]
        : [];
  for (const failure of reportedFailures) {
    console.error(`\n--- ${failure.name} output ---\n${failure.output}`);
  }
  if (reportedFailures.some((failure) => failure.name === "check-biome")) {
    console.error("\nHint: run `make format` (or `bun run format`) to auto-format.");
  }
  if (cancelled.length > 0 && firstFailure) {
    console.error(
      `\nCancelled ${cancelled.length} sibling step(s) after ${firstFailure.name} failed: ${cancelled.map((r) => r.name).join(", ")}`,
    );
  } else if (cancelled.length > 0) {
    for (const r of cancelled) {
      if (r.output) console.error(`\n--- ${r.name} output ---\n${r.output}`);
    }
    console.error(`\nAborted step(s) terminated by SIGTERM: ${cancelled.map((r) => r.name).join(", ")}`);
  }
  const ok = !firstFailure && results.every((r) => r.code === 0);
  console.log(`\n${label} ${ok ? "PASS" : "FAIL"} (total wall ${(totalMs / 1000).toFixed(1)}s)`);
  return ok;
}

export function resolveKeepGoing(args: readonly string[], env: NodeJS.ProcessEnv = process.env): boolean {
  return args.includes("--keep-going") || env.TAXHARNESS_CHECK_KEEP_GOING === "1";
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const keepGoing = resolveKeepGoing(args);
  const mode = args.find((arg) => !arg.startsWith("--"));
  const steps = mode === "check-static" ? STATIC_CHECK_STEPS : mode === "check-fast" ? CHECK_FAST_STEPS : undefined;
  if (!steps || !mode) {
    console.error("usage: bun scripts/verify/run-graph.ts <check-static|check-fast> [--keep-going]");
    process.exit(2);
  }
  const maxConcurrency = defaultConcurrency();
  const started = Date.now();
  const suffix = keepGoing ? ", keep-going" : "";
  console.log(`=== ${mode}: running ${steps.length} checks (max concurrency ${maxConcurrency}${suffix}) ===`);
  const results = await runGraph(steps, { maxConcurrency, failFast: !keepGoing });
  if (!reportGraph(mode, results, Date.now() - started)) process.exit(1);
}
