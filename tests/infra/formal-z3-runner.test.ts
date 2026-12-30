import { execFile, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CHECK_TIMEOUT_MS, formatReport, resolveCheckTimeoutMs, runSingleCheck } from "../../scripts/verify/run-formal-z3.js";

const ROOT = process.cwd();
const FORMAL_DIR = join(ROOT, "formal");
const CHECK_TAX = join(FORMAL_DIR, "z3", "check-tax.py");
const Z3_DIR = join(FORMAL_DIR, "z3");
const VENV_PYTHON = join(FORMAL_DIR, ".venv/bin/python");

function candidates(): string[] {
  return [process.env.TAXHARNESS_PYTHON, VENV_PYTHON, "python3"].filter((candidate): candidate is string => Boolean(candidate));
}

function findZ3Python(): string | null {
  for (const candidate of candidates()) {
    if (!existsSync(candidate) && candidate.includes("/")) continue;
    if (spawnSync(candidate, ["-c", "import z3"], { encoding: "utf8" }).status === 0) return candidate;
  }
  return null;
}

const z3Python = findZ3Python();

function runPythonSnippet(code: string, extraEnv: Record<string, string> = {}): { status: number; stdout: string; stderr: string } {
  if (!z3Python) throw new Error("no python interpreter with z3 available");
  const env: Record<string, string | undefined> = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", ...extraEnv };
  const run = spawnSync(z3Python, ["-c", code], { cwd: ROOT, encoding: "utf8", timeout: 60_000, env });
  return { status: run.status ?? -1, stdout: run.stdout, stderr: run.stderr };
}

function runProofConvergence(): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    if (!z3Python) throw new Error("no python interpreter with z3 available");
    const workers = Math.max(2, Math.min(6, availableParallelism()));
    execFile(
      z3Python,
      [CHECK_TAX, "--only", "obbb,qdcg_cents,form_8863,qbi_sstb_loss,qbi_multi,deduction_credit_worksheets"],
      {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 90_000,
        maxBuffer: 16 * 1024 * 1024,
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          TAXHARNESS_Z3_RETRY_TIMEOUT_MS: "0",
          TAXHARNESS_Z3_TIMEOUT_MS: "30000",
          TAXHARNESS_Z3_WORKERS: String(workers),
        },
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : typeof error.code === "number" ? error.code : 1;
        resolve({ status: code, stdout: stdout ?? "", stderr: stderr ?? "" });
      },
    );
  });
}

let proofRun: Promise<{ status: number; stdout: string; stderr: string }> | undefined;

describe("Z3 formal runner speedup and soundness", () => {
  beforeAll(() => {
    if (z3Python) proofRun = runProofConvergence();
  });

  it.skipIf(!z3Python)("formats retry durations in seconds without dividing by 1000 and sets max_tasks_per_child=1", () => {
    const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("check_tax", ${JSON.stringify(CHECK_TAX)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
out = {
    "start": mod.format_retry_start("qdcg_cents", 90.0, "solver timeout or unknown: timeout", 600000),
    "summary_pass": mod.format_retry_summary("qdcg_cents", 90.0, "pass", 12.5),
    "summary_fail": mod.format_retry_summary("qdcg_cents", 180.0, "fail", 600.0),
    "pool_kwargs": mod._executor_kwargs(8),
    "py_minor": sys.version_info[:2],
}
print(json.dumps(out))
`;
    const run = runPythonSnippet(code);
    expect(run.status, run.stderr).toBe(0);
    const parsed = JSON.parse(run.stdout) as {
      start: string;
      summary_pass: string;
      summary_fail: string;
      pool_kwargs: Record<string, unknown>;
      py_minor: [number, number];
    };
    expect(parsed.start).toContain("after 90.00s");
    expect(parsed.start).not.toContain("0.09s");
    expect(parsed.summary_pass).toContain("after 90.00s");
    expect(parsed.summary_pass).toContain("proved after 12.50s");
    expect(parsed.summary_fail).toContain("after 180.00s");
    expect(parsed.summary_fail).toContain("still fail after 600.00s");
    expect(parsed.pool_kwargs.max_workers).toBe(8);
    if (parsed.py_minor[0] > 3 || (parsed.py_minor[0] === 3 && parsed.py_minor[1] >= 11)) {
      expect(parsed.pool_kwargs.max_tasks_per_child).toBe(1);
    }
  });

  it.skipIf(!z3Python)("lazy-imports proof modules on task execution instead of eagerly importing all tasks at startup", () => {
    const code = `
import importlib, importlib.util, json, sys
spec = importlib.util.spec_from_file_location("check_tax", ${JSON.stringify(CHECK_TAX)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
eager = sorted(m for m in ("form_1116", "qdcg", "bun_sync", "state_ostc", "wash_sale_chains", "schedule_a") if m in sys.modules)
unresolvable = []
for name, (m, fn) in {**mod._PROVE_PAIR_TASKS, **mod._ZERO_ARG_TASKS, **mod._TABLE_ARG_TASKS}.items():
    if not callable(getattr(importlib.import_module(m), fn, None)):
        unresolvable.append(name)
for name, (m, fn1, fn2) in mod._REPLAY_TASKS.items():
    lm = importlib.import_module(m)
    if not (callable(getattr(lm, fn1, None)) and callable(getattr(lm, fn2, None))):
        unresolvable.append(name)
print(json.dumps({"eager": eager, "unresolvable": unresolvable, "total": len(mod._PROVE_PAIR_TASKS) + len(mod._ZERO_ARG_TASKS) + len(mod._TABLE_ARG_TASKS) + len(mod._REPLAY_TASKS)}))
`;
    const run = runPythonSnippet(code);
    expect(run.status, run.stderr).toBe(0);
    const parsed = JSON.parse(run.stdout) as { eager: string[]; unresolvable: string[]; total: number };
    expect(parsed.eager).toEqual([]);
    expect(parsed.unresolvable).toEqual([]);
    expect(parsed.total).toBeGreaterThanOrEqual(80);
  });

  it.skipIf(!z3Python)("verifies every sat model and translates raced worker models back to main_ctx queries", () => {
    const code = `
import json, sys, threading, time
sys.path.insert(0, ${JSON.stringify(Z3_DIR)})
from z3 import Int, Solver, main_ctx, sat, unsat
import common
from common import CheckError, _verify_sat_model, solve

x = Int("runnerX")
res, slv = solve([x > 10, x < 20])
assert res == sat
m = slv.model()
eval_val = m.eval(x, model_completion=True)
decl_val = m[x.decl()]
assert eval_val.ctx == main_ctx()
assert decl_val is not None and decl_val.ctx == main_ctx()
val = eval_val.as_long()
assert 10 < val < 20
assert decl_val.as_long() == val

res_u, _ = solve([x > 10, x < 5])
assert res_u == unsat

bad_solver = Solver()
bad_solver.add(x == 5)
assert bad_solver.check() == sat
rejected = False
try:
    _verify_sat_model(bad_solver.model(), [x == 6])
except CheckError as exc:
    rejected = "unsound sat model" in str(exc)

orig_thread = common.threading.Thread
class DelayedThread(orig_thread):
    _seq = 0
    def start(self):
        DelayedThread._seq += 1
        idx = DelayedThread._seq
        orig_run = self.run
        def wrapped():
            if idx > 1:
                time.sleep(0.05)
            orig_run()
        self.run = wrapped
        return super().start()

common.threading.Thread = DelayedThread
try:
    t0 = time.perf_counter()
    res_late, _ = solve([x > 10, x < 20], timeout_ms=5000)
    late_elapsed_ms = (time.perf_counter() - t0) * 1000.0
    assert res_late == sat
finally:
    common.threading.Thread = orig_thread

print(json.dumps({"val": val, "rejected": rejected, "late_elapsed_ms": late_elapsed_ms}))
`;
    const run = runPythonSnippet(code, { TAXHARNESS_Z3_FAST_PATH_MS: "0" });
    expect(run.status, run.stderr).toBe(0);
    const parsed = JSON.parse(run.stdout) as { val: number; rejected: boolean; late_elapsed_ms: number };
    expect(parsed.val).toBeGreaterThan(10);
    expect(parsed.val).toBeLessThan(20);
    expect(parsed.rejected).toBe(true);
    expect(parsed.late_elapsed_ms).toBeLessThan(2000);
  });

  it.skipIf(!z3Python)("bounds fallback solver threads to sequential execution when TAXHARNESS_Z3_RACE_THREADS=1", () => {
    const code = `
import json, sys
sys.path.insert(0, ${JSON.stringify(Z3_DIR)})
from z3 import Int, sat, unsat
import common
from common import set_race_threads, solve

spawned = 0
orig_thread = common.threading.Thread
class CountingThread(orig_thread):
    def start(self):
        global spawned
        spawned += 1
        return super().start()

common.threading.Thread = CountingThread
try:
    x = Int("seqX")
    set_race_threads(1)
    res_s, slv_s = solve([x > 10, x < 20], timeout_ms=5000)
    assert res_s == sat
    val = slv_s.model().eval(x, model_completion=True).as_long()
    assert 10 < val < 20
    res_u, _ = solve([x > 10, x < 5], timeout_ms=5000)
    assert res_u == unsat
finally:
    set_race_threads(None)
    common.threading.Thread = orig_thread

print(json.dumps({"spawned": spawned, "val": val}))
`;
    const run = runPythonSnippet(code, { TAXHARNESS_Z3_FAST_PATH_MS: "0" });
    expect(run.status, run.stderr).toBe(0);
    const parsed = JSON.parse(run.stdout) as { spawned: number; val: number };
    expect(parsed.spawned).toBe(0);
    expect(parsed.val).toBeGreaterThan(10);
    expect(parsed.val).toBeLessThan(20);
  });

  it("terminates timed-out subprocesses with SIGTERM and escalates to SIGKILL when SIGTERM is ignored", async () => {
    expect(resolveCheckTimeoutMs({}, {})).toBe(DEFAULT_CHECK_TIMEOUT_MS);
    expect(resolveCheckTimeoutMs({}, { TAXHARNESS_FORMAL_CHECK_TIMEOUT_MS: "45000" })).toBe(45_000);
    expect(resolveCheckTimeoutMs({ timeoutMs: 250 }, { TAXHARNESS_FORMAL_CHECK_TIMEOUT_MS: "45000" })).toBe(250);

    const [termResult, killResult] = await Promise.all([
      runSingleCheck({
        name: "hang-term",
        command: process.execPath,
        args: ["-e", "setInterval(() => {}, 1000);"],
        timeoutMs: 120,
        killGraceMs: 200,
      }),
      runSingleCheck({
        name: "hang-kill",
        command: process.execPath,
        args: ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'],
        env: { TAXHARNESS_FORMAL_CHECK_TIMEOUT_MS: "120" },
        killGraceMs: 100,
      }),
    ]);
    expect(termResult.timedOut).toBe(true);
    expect(termResult.exitCode).toBe(124);
    expect(termResult.signal).toBe("SIGTERM");
    expect(termResult.spawnError).toContain("timed out after 120ms");
    const termReport = formatReport([termResult], termResult.durationMs);
    expect(termReport).toContain("timed out");
    expect(termReport).toContain("spawn error: timed out after 120ms");
    expect(killResult.timedOut).toBe(true);
    expect(killResult.exitCode).toBe(124);
    expect(killResult.signal).toBe("SIGKILL");
    expect(killResult.spawnError).toContain("timed out after 120ms");
  }, 15_000);

  it.skipIf(!z3Python)(
    "converges on default and explicit-tactic proofs with zero retries",
    async () => {
      const run = await proofRun;
      if (run === undefined) throw new Error("proof convergence run was not started");
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("retry timeout 0 ms");
      expect(run.stdout).not.toMatch(/^[ \t]*retry:/m);
      expect(run.stdout).toContain("RESULT ok");
    },
    120_000,
  );
});
