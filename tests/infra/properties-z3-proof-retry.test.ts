import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SeededRng } from "../helpers/property-harness.js";

const ROOT = process.cwd();
const FORMAL_DIR = join(ROOT, "formal");
const POLICY = join(FORMAL_DIR, "z3/retry_policy.py");
const CHECK_TAX = join(FORMAL_DIR, "z3", "check-tax.py");
const VENV_PYTHON = join(FORMAL_DIR, ".venv/bin/python");

type AttemptStatus = "pass" | "counterexample" | "timeout" | "error";
type Attempt = { status: AttemptStatus; durationMs: number };
type Decision = { outcome: "pass" | "retry" | "fail"; retry: boolean; reason: string };

function candidates(): string[] {
  return [process.env.TAXHARNESS_PYTHON, VENV_PYTHON, "python3"].filter((candidate): candidate is string => Boolean(candidate));
}

function findPython(probe: string): string | null {
  for (const candidate of candidates()) {
    if (!existsSync(candidate) && candidate.includes("/")) continue;
    if (spawnSync(candidate, ["-c", probe], { encoding: "utf8" }).status === 0) return candidate;
  }
  return null;
}

const policyPython = findPython("pass");
const z3Python = findPython("import z3");

function runPolicy(mode: "--decide" | "--classify", cases: unknown): unknown[] {
  if (!policyPython) throw new Error("no python interpreter available for retry_policy.py");
  const run = spawnSync(policyPython, [POLICY, mode], { cwd: ROOT, encoding: "utf8", input: JSON.stringify({ cases }) });
  if (run.status !== 0) {
    throw new Error(`retry_policy.py ${mode} exited ${run.status}: ${run.stderr}`);
  }
  return JSON.parse(run.stdout) as unknown[];
}

describe("Z3 proof retry policy", () => {
  it("classifies solver timeouts apart from real counterexamples and tooling errors", () => {
    const statuses = runPolicy("--classify", [
      { code: null, message: null },
      { code: 1, message: "solver timeout or unknown: timeout" },
      { code: 1, message: "solver timeout or unknown: canceled" },
      { code: 1, message: "FAIL proof qdcg monotonicity: ti=1 ncg=2" },
      { code: 2, message: "FAIL mutant qdcg without clamp: the broken worksheet still satisfied the property" },
      { code: 3, message: "drift: parsed 19 bracket rows, expected 20" },
    ]);
    expect(statuses).toEqual([
      { status: "pass" },
      { status: "timeout" },
      { status: "timeout" },
      { status: "counterexample" },
      { status: "counterexample" },
      { status: "error" },
    ]);
  });

  it("fails immediately on solver timeouts by default and keeps a real witness terminal", () => {
    const decisions = runPolicy("--decide", [
      [{ status: "counterexample", duration_ms: 120 }],
      [{ status: "timeout", duration_ms: 180_000 }],
      [
        { status: "timeout", duration_ms: 180_000 },
        { status: "pass", duration_ms: 90_000 },
      ],
      [{ status: "pass", duration_ms: 21_500 }],
    ]) as Decision[];
    expect(decisions.map((decision) => [decision.outcome, decision.retry, decision.reason])).toEqual([
      ["fail", false, "counterexample"],
      ["fail", false, "timeout-no-retry"],
      ["fail", false, "timeout-no-retry"],
      ["pass", false, "first-attempt-passed"],
    ]);

    const diagnosticDecisions = runPolicy("--decide", [
      { attempts: [{ status: "timeout", duration_ms: 180_000 }], allow_retry: true },
      {
        attempts: [
          { status: "timeout", duration_ms: 180_000 },
          { status: "pass", duration_ms: 90_000 },
        ],
        allow_retry: true,
      },
      {
        attempts: [
          { status: "timeout", duration_ms: 180_000 },
          { status: "timeout", duration_ms: 600_000 },
        ],
        allow_retry: true,
      },
    ]) as Decision[];
    expect(diagnosticDecisions.map((decision) => [decision.outcome, decision.retry, decision.reason])).toEqual([
      ["retry", true, "timeout-first-attempt"],
      ["pass", true, "retry-passed"],
      ["fail", true, "timeout-after-retry"],
    ]);
  });

  it("holds the zero-retry default laws across seeded attempt sequences", () => {
    const rng = new SeededRng(0x5a17_2b33);
    const statuses: AttemptStatus[] = ["pass", "counterexample", "timeout", "error"];
    const cases: Attempt[][] = [];
    for (let trial = 0; trial < 64; trial++) {
      const first = rng.pick(statuses);
      const attempts: Attempt[] = [{ status: first, durationMs: rng.int(1, 180_000) }];
      if (first === "timeout" ? rng.bool(0.75) : rng.bool(0.2)) {
        attempts.push({ status: rng.pick(statuses), durationMs: rng.int(1, 600_000) });
      }
      cases.push(attempts);
    }
    const decisions = runPolicy("--decide", cases) as Decision[];
    decisions.forEach((decision, index) => {
      const attempts = cases[index]!;
      const first = attempts[0]!;
      if (first.status === "pass") {
        expect(decision).toMatchObject({ outcome: "pass", retry: false });
      } else if (first.status === "timeout") {
        expect(decision).toMatchObject({ outcome: "fail", retry: false, reason: "timeout-no-retry" });
      } else {
        expect(decision).toMatchObject({ outcome: "fail", retry: false, reason: first.status });
      }
    });
  });

  it.skipIf(!z3Python)(
    "passes a real check-tax.py run with TAXHARNESS_Z3_RETRY_TIMEOUT_MS=0 and zero retry lines",
    () => {
      const run = spawnSync(z3Python!, [CHECK_TAX, "--only", "form_2441,qdcg_cents"], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1", TAXHARNESS_Z3_WORKERS: "2", TAXHARNESS_Z3_RETRY_TIMEOUT_MS: "0" },
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("retry timeout 0 ms");
      expect(run.stdout).toContain("RESULT ok");
      expect(run.stdout).not.toMatch(/^retry:/m);
    },
    240_000,
  );

  it.skipIf(!z3Python)(
    "exits non-zero without retrying when TAXHARNESS_Z3_TIMEOUT_MS=1 forces a solver timeout",
    () => {
      const run = spawnSync(z3Python!, [CHECK_TAX, "--only", "form_1116"], {
        cwd: ROOT,
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          PYTHONDONTWRITEBYTECODE: "1",
          TAXHARNESS_Z3_WORKERS: "1",
          TAXHARNESS_Z3_TIMEOUT_MS: "1",
          TAXHARNESS_Z3_RETRY_TIMEOUT_MS: "0",
        },
      });
      expect(run.status, run.stderr).toBe(1);
      expect(run.signal).toBeNull();
      expect(run.stdout).not.toContain("RESULT ok");
      expect(`${run.stdout}\n${run.stderr}`).not.toMatch(/^[ \t]*retry:/m);
      expect(`${run.stdout}\n${run.stderr}`).toContain("solver timeout or unknown");
      expect(run.stdout).toMatch(/solver timeout or unknown[^\n]*\[task form_1116\]/);
    },
    120_000,
  );

  it.skipIf(!z3Python)("prints a failing task last so a later passing task is never blamed for its timeout", () => {
    const code = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("check_tax", ${JSON.stringify(CHECK_TAX)})
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
def attempts(task_specs, workers, allow_retry=False):
    entries = {}
    for name, _ in task_specs:
        failed = name == "state_cliffs"
        error = (1, "solver timeout or unknown: timeout") if failed else None
        entries[name] = (name, None, f"prove: {name} lemma\\n", error, 0.1)
    return entries, {name: {"outcome": "fail" if entry[3] else "pass"} for name, entry in entries.items()}
mod._run_first_attempts = attempts
sys.argv = ["check-tax.py", "--only", "state_cliffs,schedule_d_worksheet"]
try:
    mod.main()
except mod.CheckError as exc:
    print(exc)
`;
    const run = spawnSync(z3Python!, ["-c", code], { cwd: ROOT, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout.trimEnd().split("\n").slice(-3)).toEqual([
      "prove: schedule_d_worksheet lemma",
      "prove: state_cliffs lemma",
      "solver timeout or unknown: timeout [task state_cliffs]",
    ]);
  });

  it.skipIf(!z3Python)("splits a state cliff wage domain without gaps, overlaps, or added wages", () => {
    const rng = new SeededRng(0x2c1f_f500);
    const cases = Array.from({ length: 80 }, () => {
      const lo = rng.int(0, 50);
      const hi = lo + rng.int(0, 60);
      return { lo, hi, cuts: Array.from({ length: rng.int(0, 12) }, () => rng.int(-10, 130)) };
    });
    const code =
      "import json, sys; sys.path.insert(0, 'formal/z3'); from state_cliffs import segments; " +
      "print(json.dumps([segments(c['lo'], c['hi'], c['cuts']) for c in json.load(sys.stdin)]))";
    const run = spawnSync(z3Python!, ["-c", code], { cwd: ROOT, encoding: "utf8", input: JSON.stringify(cases) });
    expect(run.status, run.stderr).toBe(0);
    const parts = JSON.parse(run.stdout) as [number, number][][];
    cases.forEach(({ lo, hi }, index) => {
      const covered = parts[index]!.flatMap(([start, end]) => Array.from({ length: end - start + 1 }, (_, offset) => start + offset));
      expect(covered).toEqual(Array.from({ length: hi - lo + 1 }, (_, offset) => lo + offset));
      expect(parts[index]!.every(([start, end]) => start <= end)).toBe(true);
    });
  });
});
