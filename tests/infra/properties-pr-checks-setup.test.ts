import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { isJudgeFile } from "../../formal/mutation/main-judge.ts";
import { failOnStderrEnv } from "../../scripts/verify/pr-check-commands.js";
import { filterPlanByLane, parseLane } from "../../scripts/verify/pr-check-lanes.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { executePlan } from "../../scripts/verify/pr-check-run.js";
import {
  allChecksSetupPlan,
  CHECKS_Z3_STEP_KINDS,
  type ChecksSetupPlan,
  formatChecksSetupOutputs,
  isDelegatedJudgeFile,
  MAX_AFFECTED_TESTS_BYTES,
  POPPLER_TESTS,
  planChecksSetup,
  selectPopplerLanes,
  serializeAffectedTests,
} from "../../scripts/verify/pr-plan-setup.js";
import { runProperty } from "../helpers/property-harness.js";

const ROOT = process.cwd();
const ALL_SHARDS = ["1/3", "2/3", "3/3"];
const ALL_POPPLER_LANES = ["tests:1/3", "tests:2/3", "tests:3/3"];
const directories: string[] = [];

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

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
    expect(docs).toEqual({ run_e2e: false, run_z3: false, poppler_lanes: ALL_POPPLER_LANES, affected_tests: "" });
    expect(formatChecksSetupOutputs(docs)).toBe(
      `run_e2e=false\nrun_z3=false\npoppler_lanes=${JSON.stringify(ALL_POPPLER_LANES)}\naffected_tests=\n`,
    );
    expect(planChecksSetup({ base: "origin/main", changed: ["src/ui/App.tsx"], root: ROOT })).toEqual({
      run_e2e: true,
      run_z3: false,
      poppler_lanes: ALL_POPPLER_LANES,
      affected_tests: "",
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["scripts/verify/shard-spec.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
      poppler_lanes: ALL_POPPLER_LANES,
      affected_tests: "",
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["src/mcp/submit/handler.ts"], root: ROOT })).toEqual({
      run_e2e: false,
      run_z3: true,
      poppler_lanes: ALL_POPPLER_LANES,
      affected_tests: "",
    });
    expect(planChecksSetup({ base: "origin/main", changed: null, root: ROOT })).toEqual(allChecksSetupPlan());
  });

  it("requests the Python and Z3 virtualenv for planner-only edits delegated to main's judge", () => {
    expect(planChecksSetup({ base: "origin/main", changed: ["scripts/verify/pr-plan.ts"], root: ROOT })).toMatchObject({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["./scripts/verify/pr-check-lanes.ts"], root: ROOT })).toMatchObject({
      run_e2e: false,
      run_z3: true,
    });
    expect(planChecksSetup({ base: "origin/main", changed: ["formal/mutation/check-mutation-fidelity.ts"], root: ROOT })).toMatchObject({
      run_e2e: false,
      run_z3: true,
    });
  });

  it("identifies only the test shard owning parsers.test.ts and fails closed when affected tests are unknown", () => {
    const popplerTest = POPPLER_TESTS[0]!;
    expect(selectPopplerLanes({ fullSuite: false, affected: [] }, [], ROOT)).toEqual([]);
    expect(selectPopplerLanes({ fullSuite: false, affected: ["tests/infra/properties-pr-plan.test.ts"] }, ["1/1"], ROOT)).toEqual([]);
    expect(selectPopplerLanes({ fullSuite: false, affected: [popplerTest] }, ["1/1"], ROOT)).toEqual(["tests:1/1"]);
    const fullLanes = selectPopplerLanes({ fullSuite: true, affected: [] }, ALL_SHARDS, ROOT);
    expect(fullLanes).toHaveLength(1);
    expect(ALL_POPPLER_LANES).toContain(fullLanes[0]);
    expect(selectPopplerLanes(null, ALL_SHARDS, ROOT)).toEqual(ALL_POPPLER_LANES);
  });

  it("bounds serialized affected_tests to 16 KiB and compacts full-suite payloads", () => {
    expect(serializeAffectedTests(null)).toBe("");
    expect(serializeAffectedTests({ fullSuite: true, affected: ["tests/a.test.ts", "tests/b.test.ts"] })).toBe(
      '{"fullSuite":true,"affected":[]}',
    );
    const small = { fullSuite: false, affected: ["tests/infra/properties-pr-plan.test.ts"] };
    expect(serializeAffectedTests(small)).toBe(JSON.stringify(small));
    const huge = Array.from(
      { length: 600 },
      (_, index) => `tests/long-directory-name/suite-case-${String(index).padStart(4, "0")}.test.ts`,
    );
    expect(Buffer.byteLength(JSON.stringify({ fullSuite: false, affected: huge }), "utf8")).toBeGreaterThan(MAX_AFFECTED_TESTS_BYTES);
    expect(serializeAffectedTests({ fullSuite: false, affected: huge })).toBe("");
    const formatted = formatChecksSetupOutputs(
      planChecksSetup({ base: "origin/main", changed: ["docs/notes.md"], affected: small, root: ROOT }),
    );
    expect(formatted).toContain(`affected_tests=${JSON.stringify(small)}\n`);
  });

  it("reuses TAXHARNESS_AFFECTED_TESTS_JSON in executePlan without spawning affected-tests.ts and falls back when empty or invalid", async () => {
    const files = ["tests/case-0.test.ts", "tests/case-1.test.ts", "tests/case-2.test.ts"];
    const root = mkdtempSync(join(tmpdir(), "taxharness-pr-plan-reuse-"));
    directories.push(root);
    const write = (file: string, text: string) => {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    for (const file of files) write(file, "export const ok = true;\n");
    write(
      "scripts/verify/run-tests-fast.ts",
      "console.log(JSON.stringify({ args: process.argv.slice(2), leaked: process.env.TAXHARNESS_AFFECTED_TESTS_JSON ?? null }));\n",
    );
    const spawnMarker = join(root, "spawned-affected.txt");
    write(
      "scripts/verify/affected-tests.ts",
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(spawnMarker)}, "ran"); console.log(${JSON.stringify(JSON.stringify({ fullSuite: false, affected: ["tests/case-0.test.ts"] }))});\n`,
    );
    const lane = parseLane("tests:1/1")!;
    const plan = filterPlanByLane(planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts"], root }), lane);
    const previous = process.env.TAXHARNESS_AFFECTED_TESTS_JSON;
    try {
      process.env.TAXHARNESS_AFFECTED_TESTS_JSON = JSON.stringify({ fullSuite: false, affected: ["tests/case-1.test.ts"] });
      const reused = await executePlan(plan, root);
      expect(reused.find((step) => step.name === "affected-tests")?.status).toBe("passed");
      expect(reused.find((step) => step.name === "tests")?.status).toBe("passed");
      expect(JSON.parse(reused.find((step) => step.name === "tests")?.output ?? "")).toEqual({
        args: ["tests/case-1.test.ts"],
        leaked: null,
      });
      expect(() => readFileSync(spawnMarker, "utf8")).toThrow();

      process.env.TAXHARNESS_AFFECTED_TESTS_JSON = JSON.stringify({ fullSuite: true, affected: [] });
      const fullReuse = await executePlan(plan, root);
      const fullOutput = JSON.parse(fullReuse.find((step) => step.name === "tests")?.output ?? "") as {
        args: string[];
        leaked: string | null;
      };
      expect(fullOutput.args.sort()).toEqual(files);
      expect(fullOutput.leaked).toBeNull();
      expect(() => readFileSync(spawnMarker, "utf8")).toThrow();

      for (const bad of ["", "{not-json", '{"fullSuite":"yes","affected":[]}']) {
        rmSync(spawnMarker, { force: true });
        process.env.TAXHARNESS_AFFECTED_TESTS_JSON = bad;
        const fallback = await executePlan(plan, root);
        expect(fallback.find((step) => step.name === "tests")?.status).toBe("passed");
        expect(JSON.parse(fallback.find((step) => step.name === "tests")?.output ?? "")).toEqual({
          args: ["tests/case-0.test.ts"],
          leaked: null,
        });
        expect(readFileSync(spawnMarker, "utf8")).toBe("ran");
      }

      const sourceEnv: NodeJS.ProcessEnv = {
        PATH: "/usr/bin",
        TAXHARNESS_AFFECTED_TESTS_JSON: '{"fullSuite":false,"affected":["tests/a.test.ts"]}',
      };
      const cleanedEnv = failOnStderrEnv(sourceEnv);
      expect(cleanedEnv).toEqual({ PATH: "/usr/bin", TAXHARNESS_FAIL_ON_STDERR: "1" });
      expect("TAXHARNESS_AFFECTED_TESTS_JSON" in cleanedEnv).toBe(false);
      expect(sourceEnv.TAXHARNESS_AFFECTED_TESTS_JSON).toBe('{"fullSuite":false,"affected":["tests/a.test.ts"]}');

      process.env.TAXHARNESS_AFFECTED_TESTS_JSON = JSON.stringify({ fullSuite: false, affected: ["tests/case-1.test.ts"] });
      const probe = await executePlan(
        {
          base: "origin/main",
          changed: [],
          diffFailed: false,
          steps: [
            {
              name: "lint-probe",
              kind: "lint",
              commands: [
                {
                  command: process.execPath,
                  args: ["-e", 'process.stdout.write(String("TAXHARNESS_AFFECTED_TESTS_JSON" in process.env))'],
                },
              ],
              after: [],
              skipped: false,
              skipReason: null,
            },
          ],
        },
        root,
      );
      expect(probe[0]?.status).toBe("passed");
      expect(probe[0]?.output).toBe("false");
    } finally {
      if (previous === undefined) delete process.env.TAXHARNESS_AFFECTED_TESTS_JSON;
      else process.env.TAXHARNESS_AFFECTED_TESTS_JSON = previous;
    }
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
