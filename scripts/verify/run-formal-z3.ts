import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { FormalCacheSpec } from "./formal-cache.js";
import { formalZ3CacheMap, hasDisallowedRetryOutput, isFormalCheckPassing, runWithFormalCache } from "./formal-cache-specs.js";

export const DEFAULT_CHECK_TIMEOUT_MS = 600_000;
export const DEFAULT_KILL_GRACE_MS = 5_000;

export interface FormalCheckSpec {
  name: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
  cache?: Omit<FormalCacheSpec, "name" | "cwd">;
  timeoutMs?: number;
  killGraceMs?: number;
}

export interface FormalCheckResult {
  name: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  spawnError?: string;
  timedOut?: boolean;
}

export interface RunnerOptions {
  formalDir: string;
  bunPath: string;
  pythonPath: string;
  specs?: string[];
}

export function resolveCheckTimeoutMs(spec: Pick<FormalCheckSpec, "timeoutMs">, env: NodeJS.ProcessEnv = process.env): number {
  if (spec.timeoutMs !== undefined) return Math.max(0, Math.floor(spec.timeoutMs));
  const raw = env.TAXHARNESS_FORMAL_CHECK_TIMEOUT_MS;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return DEFAULT_CHECK_TIMEOUT_MS;
}

export function runSingleCheck(spec: FormalCheckSpec, cwd = process.cwd()): Promise<FormalCheckResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const mergedEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...spec.env };
    for (const key of [
      "TAXHARNESS_BUN_SYNC_CAPTURE",
      "TAXHARNESS_GAPS_SWEEP_CAPTURE",
      "TAXHARNESS_FEDERAL_WORKSHEETS_CAPTURE",
      "TAXHARNESS_DEDUCTION_ELECTIONS_CAPTURE",
    ] as const) {
      const targetPath = mergedEnv[key];
      if (targetPath && targetPath.trim().length > 0) {
        mkdirSync(path.dirname(targetPath), { recursive: true });
      }
    }
    const timeoutMs = resolveCheckTimeoutMs(spec, mergedEnv);
    const killGraceMs = Math.max(1, Math.floor(spec.killGraceMs ?? DEFAULT_KILL_GRACE_MS));

    let settled = false;
    let timedOut = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | undefined;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const finish = (result: FormalCheckResult) => {
      if (settled) return;
      settled = true;
      clearTimers();
      resolve(result);
    };

    const child = spawn(spec.command, spec.args, { cwd, env: mergedEnv, stdio: ["ignore", "pipe", "pipe"] });

    if (timeoutMs > 0) {
      timeoutTimer = setTimeout(() => {
        timedOut = true;
        try {
          child.kill("SIGTERM");
        } catch {
          return;
        }
        killTimer = setTimeout(() => {
          if (!settled) {
            try {
              child.kill("SIGKILL");
            } catch {
              return;
            }
          }
        }, killGraceMs);
      }, timeoutMs);
    }

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    child.on("error", (error) => {
      finish({
        name: spec.name,
        exitCode: 1,
        signal: null,
        durationMs: performance.now() - started,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        spawnError: error.message,
      });
    });

    child.on("close", (code, signal) => {
      const exitCode = timedOut ? (code && code !== 0 ? code : 124) : (code ?? 1);
      finish({
        name: spec.name,
        exitCode,
        signal,
        durationMs: performance.now() - started,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        ...(timedOut ? { timedOut: true, spawnError: `timed out after ${timeoutMs}ms` } : {}),
      });
    });
  });
}

export async function runFormalChecks(
  specs: readonly FormalCheckSpec[],
  options: { cwd?: string } = {},
): Promise<{ results: FormalCheckResult[]; wallMs: number; exitCode: number }> {
  const wallStart = performance.now();
  const cwd = options.cwd ?? process.cwd();
  const results = await Promise.all(specs.map((spec) => runWithFormalCache(spec, cwd, () => runSingleCheck(spec, cwd))));
  const wallMs = performance.now() - wallStart;
  const firstFailure = results.find((result) => !isFormalCheckPassing(result));
  const exitCode = firstFailure ? (firstFailure.exitCode !== 0 ? firstFailure.exitCode : 1) : 0;
  return { results, wallMs, exitCode };
}

export function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatReport(results: readonly FormalCheckResult[], wallMs: number, label = "verify-formal-z3"): string {
  const sections: string[] = [];
  for (const result of results) {
    const ok = isFormalCheckPassing(result);
    const retryFailure = hasDisallowedRetryOutput(result);
    const detail = `exit ${result.exitCode}${result.signal ? `, signal ${result.signal}` : ""}${result.timedOut ? ", timed out" : ""}${retryFailure ? ", disallowed retry" : ""}`;
    const status = ok ? "PASS" : `FAIL (${detail})`;
    const header = `=== [${status}] ${result.name} (${formatSeconds(result.durationMs)}) ===`;
    const bodyParts: string[] = [header];
    if (result.stdout.trimEnd().length > 0) bodyParts.push(result.stdout.trimEnd());
    if (result.stderr.trimEnd().length > 0) bodyParts.push(result.stderr.trimEnd());
    if (result.spawnError && !result.stderr.includes(result.spawnError)) {
      bodyParts.push(`spawn error: ${result.spawnError}`);
    }
    sections.push(bodyParts.join("\n"));
  }

  const summaryLines = [`=== ${label} summary (wall ${formatSeconds(wallMs)}) ===`];
  for (const result of results) {
    const ok = isFormalCheckPassing(result);
    const retryFailure = hasDisallowedRetryOutput(result);
    const tag = ok ? "PASS" : "FAIL";
    const suffix = ok
      ? ""
      : ` (exit ${result.exitCode}${result.signal ? `, signal ${result.signal}` : ""}${result.timedOut ? ", timed out" : ""}${retryFailure ? ", disallowed retry" : ""})`;
    summaryLines.push(`  ${tag}  ${result.name.padEnd(14)} ${formatSeconds(result.durationMs).padStart(7)}${suffix}`);
  }
  sections.push(summaryLines.join("\n"));
  return `${sections.join("\n\n")}\n`;
}

export function parseRunnerArgs(argv: readonly string[], cwd = process.cwd()): RunnerOptions {
  let formalDir = "formal";
  let bunPath = process.execPath;
  let pythonPath: string | undefined;

  const specs: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--formal-dir" && argv[i + 1]) {
      formalDir = argv[++i] ?? formalDir;
    } else if (arg === "--bun" && argv[i + 1]) {
      bunPath = argv[++i] ?? bunPath;
    } else if (arg === "--python" && argv[i + 1]) {
      pythonPath = argv[++i];
    } else if (arg === "--spec") {
      specs.push(argv[++i] ?? "");
    }
  }

  if (!pythonPath) {
    const venvPython = path.join(cwd, formalDir, ".venv", "bin", "python");
    pythonPath = existsSync(venvPython) ? venvPython : "python3";
  }

  return { formalDir, bunPath, pythonPath, specs };
}

export function defaultFormalChecks(options: RunnerOptions): FormalCheckSpec[] {
  const formal = (file: string) => path.join(options.formalDir, file);
  const caches = formalZ3CacheMap(options.formalDir, options.pythonPath);
  const specs: FormalCheckSpec[] = [
    {
      name: "tax-z3",
      command: options.pythonPath,
      args: [formal("z3/check-tax.py")],
      env: { TAXHARNESS_Z3_RETRY_TIMEOUT_MS: "0" },
      cache: caches["tax-z3"],
    },
    { name: "return-merge", command: options.bunPath, args: [formal("pipeline/check-return-merge.ts")], cache: caches["return-merge"] },
    {
      name: "source-conservation",
      command: options.bunPath,
      args: [formal("conservation/check-conservation.ts")],
      cache: caches["source-conservation"],
    },
  ];
  const selected = options.specs ?? [];
  if (selected.length === 0) return specs;
  const known = new Set(specs.map((spec) => spec.name));
  const unknown = selected.filter((name) => name.length === 0 || !known.has(name));
  if (unknown.length > 0) {
    const label = unknown.map((name) => (name.length === 0 ? "<missing>" : name)).join(", ");
    throw new Error(`unknown formal spec: ${label}`);
  }
  return specs.filter((spec) => selected.includes(spec.name));
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseRunnerArgs(argv);
  let specs: FormalCheckSpec[];
  try {
    specs = defaultFormalChecks(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 2;
  }
  if (specs.length === 0) {
    process.stderr.write("no formal specs selected\n");
    return 2;
  }
  const { results, wallMs, exitCode } = await runFormalChecks(specs);
  process.stdout.write(formatReport(results, wallMs));
  return exitCode;
}

if (import.meta.main) {
  process.exitCode = await main(process.argv.slice(2));
}
