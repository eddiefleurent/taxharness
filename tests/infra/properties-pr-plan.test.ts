import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { computeAffectedTests } from "../../scripts/verify/affected-tests.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import {
  allChecksSetupPlan,
  CHECKS_Z3_STEP_KINDS,
  type ChecksSetupPlan,
  formatChecksSetupOutputs,
  planChecksSetup,
} from "../../scripts/verify/pr-checks-setup-plan.js";
import { allLanesPlan, planPrLanes, selectTestShards } from "../../scripts/verify/pr-plan.js";
import { runProperty } from "../helpers/property-harness.js";

const ROOT = process.cwd();
const ALL_SHARDS = ["1/3", "2/3", "3/3"];
const EVERYTHING = {
  run_formal: true,
  run_cliffs: true,
  run_mutation: true,
  test_shards: ALL_SHARDS,
  lanes: ["checks", "formal", "cliffs", "tests:1/3", "tests:2/3", "tests:3/3"],
};

interface Step {
  name?: string;
  id?: string;
  if?: string;
  run?: string;
  with?: Record<string, unknown>;
}

interface Job {
  if?: string;
  needs?: string[];
  outputs?: Record<string, string>;
  steps: Step[];
}

const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, Job> };

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function lanesFor(changed: string[]) {
  return planPrLanes({ base: "origin/main", changed, affected: computeAffectedTests(ROOT, changed), root: ROOT });
}

describe("PR planner allocates only the runners a diff needs", () => {
  it("gives a docs-only change the checks lane and one test shard", () => {
    expect(lanesFor(["docs/notes.md"])).toEqual({
      run_formal: false,
      run_cliffs: false,
      run_mutation: false,
      test_shards: ["1/1"],
      lanes: ["checks", "tests:1/1"],
    });
  });

  it("skips formal, cliffs, and mutation runners for an MCP change outside the tax engine", () => {
    const plan = lanesFor(["src/mcp/sandbox/code-worker.ts"]);
    expect([plan.run_formal, plan.run_cliffs, plan.run_mutation]).toEqual([false, false, false]);
    expect(plan.lanes[0]).toBe("checks");
    expect(plan.test_shards.length).toBeGreaterThan(0);
  });

  it("allocates the formal lane for traced MCP server edits", () => {
    const server = lanesFor(["src/mcp/server.ts"]);
    expect([server.run_formal, server.run_cliffs, server.run_mutation]).toEqual([true, false, false]);
  });

  it("allocates formal, cliffs, and mutation runners for a state tax change", () => {
    const plan = lanesFor(["src/tax/states/jurisdictions/or.ts"]);
    expect([plan.run_formal, plan.run_cliffs, plan.run_mutation]).toEqual([true, true, true]);
    expect(plan.lanes).toEqual(expect.arrayContaining(["checks", "formal", "cliffs"]));
  });

  it("allocates formal runners for federal tax plus formal changes without state cliffs", () => {
    const plan = lanesFor(["src/tax/engine.ts", "formal/federal/real-emission-fixtures-blocking.ts"]);
    expect([plan.run_formal, plan.run_cliffs, plan.run_mutation]).toEqual([true, false, true]);
    expect(plan.test_shards).toEqual(ALL_SHARDS);
  });

  it("runs every lane when the diff is unavailable", () => {
    expect(planPrLanes({ base: "origin/main", changed: null, affected: null, root: ROOT })).toEqual(EVERYTHING);
    expect(allLanesPlan()).toEqual(EVERYTHING);
  });

  it("runs every test shard when test selection is unknown or global, and none when no test is reached", () => {
    expect(selectTestShards(null, ROOT)).toEqual(ALL_SHARDS);
    expect(selectTestShards({ fullSuite: true, affected: [] }, ROOT)).toEqual(ALL_SHARDS);
    expect(selectTestShards(computeAffectedTests(ROOT, ["package.json"]), ROOT)).toEqual(ALL_SHARDS);
    expect(selectTestShards({ fullSuite: false, affected: [] }, ROOT)).toEqual([]);
  });

  it("always keeps the checks lane and lists exactly the lanes its flags announce", () => {
    const pool = ["docs/notes.md", "src/mcp/server.ts", "src/tax/states/x.ts", "src/export/reader.ts", "formal/z3/a.py", "src/ui/App.tsx"];
    runProperty({
      name: "lane list matches planner flags",
      runs: 60,
      baseSeed: 0x71a7_0001,
      generate: (rng) => ({ changed: pool.filter(() => rng.bool(0.3)), selected: rng.bool(0.5) }),
      check: ({ changed, selected }) => {
        const affected = { fullSuite: false, affected: selected ? ["tests/infra/properties-pr-plan.test.ts"] : [] };
        const plan = planPrLanes({ base: "origin/main", changed, affected, root: ROOT });
        expect(plan.lanes).toEqual([
          "checks",
          ...(plan.run_formal ? ["formal"] : []),
          ...(plan.run_cliffs ? ["cliffs"] : []),
          ...plan.test_shards.map((shard) => `tests:${shard}`),
        ]);
        expect(plan.test_shards).toEqual(selected ? ["1/1"] : []);
      },
    });
  });
});

function runPlanStep(base: string): { status: number | null; outputs: Record<string, unknown> } {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-pr-plan-"));
  directories.push(directory);
  const output = join(directory, "github-output");
  writeFileSync(output, "");
  const script = ci.jobs["pr-plan"]?.steps.find((step) => step.id === "plan")?.run ?? "exit 1";
  const run = spawnSync("bash", ["--norc", "--noprofile", "-e", "-c", script], {
    cwd: ROOT,
    encoding: "utf8",
    env: { PATH: process.env.PATH, PR_BASE_REF: base, GITHUB_OUTPUT: output },
  });
  const outputs = Object.fromEntries(
    readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const at = line.indexOf("=");
        return [line.slice(0, at), JSON.parse(line.slice(at + 1))];
      }),
  );
  return { status: run.status, outputs };
}

describe("PR planner job wiring", () => {
  it("writes every declared job output and fails closed when the base ref does not exist", () => {
    const { status, outputs } = runPlanStep("no-such-branch");
    expect(status).toBe(0);
    expect(outputs).toEqual({ ...EVERYTHING, ...allChecksSetupPlan() });
    expect(Object.keys(outputs)).toEqual(Object.keys(ci.jobs["pr-plan"]?.outputs ?? {}));
  });

  it("fails the step when the planner process itself cannot run", () => {
    const directory = mkdtempSync(join(tmpdir(), "taxharness-pr-plan-broken-"));
    directories.push(directory);
    mkdirSync(join(directory, "bin"));
    writeFileSync(join(directory, "bin", "bun"), "#!/usr/bin/env bash\nexit 1\n");
    chmodSync(join(directory, "bin", "bun"), 0o755);
    const script = ci.jobs["pr-plan"]?.steps.find((step) => step.id === "plan")?.run ?? "";
    const run = spawnSync("bash", ["--norc", "--noprofile", "-e", "-c", script], {
      cwd: directory,
      env: { PATH: `${join(directory, "bin")}:${process.env.PATH ?? ""}`, PR_BASE_REF: "main", GITHUB_OUTPUT: join(directory, "out") },
    });
    expect(run.status).not.toBe(0);
  });

  it("stays light and keeps dependents alive when the planner gives no answer", () => {
    const steps = ci.jobs["pr-plan"]?.steps ?? [];
    expect(steps).toHaveLength(3);
    expect(steps[0]?.with).toMatchObject({ "fetch-depth": 0, filter: "blob:none", "persist-credentials": false });
    for (const id of ["pr-check", "pr-mutation-oracles"]) {
      expect(ci.jobs[id]?.needs).toEqual(["pr-plan"]);
      expect(ci.jobs[id]?.if).toContain("!cancelled()");
    }
  });

  it("keeps the proof sync gate in the lane every pull request allocates", () => {
    const gate = ci.jobs["pr-check"]?.steps.find((step) => step.run?.includes("formal/z3/proof_sync_gate.py"));
    expect(gate?.if).toBe("matrix.lane == 'checks'");
  });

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
