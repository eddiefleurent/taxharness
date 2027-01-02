import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { isJudgeFile } from "../../formal/mutation/main-judge.ts";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import {
  allChecksSetupPlan,
  CHECKS_Z3_STEP_KINDS,
  type ChecksSetupPlan,
  formatChecksSetupOutputs,
  isDelegatedJudgeFile,
  planChecksSetup,
} from "../../scripts/verify/pr-plan-setup.js";
import { runProperty } from "../helpers/property-harness.js";

const ROOT = process.cwd();

interface Step {
  name?: string;
  if?: string;
  with?: Record<string, unknown>;
}

interface Job {
  steps: Step[];
}

const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> };

describe("PR checks setup planner", () => {
  it("plans run_e2e and run_z3 accurately including formal-conservation and fails closed on missing diff", () => {
    const docs: ChecksSetupPlan = planChecksSetup({ base: "origin/main", changed: ["docs/notes.md"], root: ROOT });
    expect(docs).toEqual({ run_e2e: false, run_z3: false });
    expect(formatChecksSetupOutputs(docs)).toBe("run_e2e=false\nrun_z3=false\n");
    expect(planChecksSetup({ base: "origin/main", changed: ["src/ui/App.tsx"], root: ROOT })).toEqual({ run_e2e: true, run_z3: false });
    expect(planChecksSetup({ base: "origin/main", changed: ["scripts/verify/shard-spec.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["src/mcp/submit/handler.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: null, root: ROOT })).toEqual(allChecksSetupPlan());
  });

  it("requests the Python and Z3 virtualenv for planner-only edits delegated to main's judge", () => {
    expect(planChecksSetup({ base: "origin/main", changed: ["scripts/verify/pr-plan.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["./scripts/verify/pr-check-lanes.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["formal/mutation/check-mutation-fidelity.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
    });
  });

  it("uses the same judge-file predicate as main-judge", () => {
    const mutationFiles = readdirSync("formal/mutation", { encoding: "utf8" })
      .filter((file) => file.endsWith(".ts"))
      .map((file) => `formal/mutation/${file}`);
    const candidates = [
      ...mutationFiles,
      "scripts/verify/pr-plan.ts",
      "scripts/verify/pr-check-lanes.ts",
      "scripts/verify/pr-check.ts",
      "scripts/verify/pr-plan-setup.ts",
      "src/tax/engine.ts",
    ];
    for (const file of candidates) expect(isDelegatedJudgeFile(file), file).toBe(isJudgeFile(file));
  });

  it("matches planPrCheck active e2e and checks-lane Z3 steps across arbitrary changed file subsets", () => {
    const pool = [
      "docs/notes.md",
      "src/ui/App.tsx",
      "scripts/e2e/smoke.mjs",
      "scripts/verify/shard-spec.ts",
      "src/mcp/submit/handler.ts",
      "src/tax/engine.ts",
      "formal/z3/a.py",
      "src/mcp/sandbox/code-worker.ts",
    ];
    const z3Kinds = new Set(CHECKS_Z3_STEP_KINDS);
    runProperty({
      name: "checks setup flags match planPrCheck active steps",
      runs: 60,
      baseSeed: 0x71a7_0002,
      generate: (rng) => pool.filter(() => rng.bool(0.3)),
      check: (changed) => {
        const setup = planChecksSetup({ base: "origin/main", changed, root: ROOT });
        const checkPlan = planPrCheck({ base: "origin/main", changed, root: ROOT });
        expect(setup.run_e2e).toBe(checkPlan.steps.some((step) => !step.skipped && step.kind === "e2e"));
        expect(setup.run_z3).toBe(checkPlan.steps.some((step) => !step.skipped && z3Kinds.has(step.kind)));
      },
    });
  });

  it("gates checks-lane Node and Z3 setup steps fail-closed on pr-plan outputs in ci.yml", () => {
    const steps = ci.jobs["pr-check"]?.steps ?? [];
    const byName = (name: string) => steps.find((step) => step.name === name);
    expect(byName("Set up Bun and install dependencies")?.with?.["with-node"]).toBe(
      "$" + "{{ matrix.lane == 'checks' && needs.pr-plan.outputs.run_e2e != 'false' && 'true' || 'false' }}",
    );
    for (const name of ["Detect Python version for Z3 cache", "Cache Z3 Python virtualenv", "Reuse finished Z3 proofs"]) {
      expect(byName(name)?.if).toBe("matrix.lane == 'checks' && needs.pr-plan.outputs.run_z3 != 'false'");
    }
    expect(byName("Install Z3")?.if).toBe(
      "matrix.lane == 'checks' && needs.pr-plan.outputs.run_z3 != 'false' && steps.z3-venv-cache.outputs.cache-hit != 'true'",
    );
    expect(byName("Cache formal verification verdicts")?.if).toBe(
      "$" +
        "{{ (matrix.lane == 'checks' && needs.pr-plan.outputs.run_z3 != 'false') || matrix.lane == 'formal' || matrix.lane == 'cliffs' }}",
    );
  });
});
