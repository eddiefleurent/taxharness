import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { filterPlanByMode } from "../../scripts/verify/pr-check.js";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const ROOT = process.cwd();
const WORKFLOWS_DIR = ".github/workflows";
const ACTIONS_DIR = ".github/actions";
const WORKFLOW_FILE = /\.ya?ml$/;
const ACTION_FILE = /^action\.ya?ml$/;
const BLOCK_SCALAR_HEADER = /^([ \t]*)(?:-\s+)?[^#\n]+:\s*[>|][0-9+-]*\s*(?:#.*)?$/;
const USES_LINE = /^[ \t]*(?:-\s+)?uses:\s*(.+?)\s*$/;
const LOCAL_OR_DOCKER_REF = /^(?:['"])?(?:\.\/|docker:\/\/)/;
const PINNED_ACTION_REF = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*@[0-9a-f]{40}\s+#\s*v\S+$/;

interface UsesReference {
  line: number;
  value: string;
}

function indentWidth(line: string): number {
  let width = 0;
  for (const ch of line) {
    if (ch === " ") width += 1;
    else if (ch === "\t") width += 2;
    else break;
  }
  return width;
}

function extractUsesReferences(yaml: string): UsesReference[] {
  const refs: UsesReference[] = [];
  const lines = yaml.split(/\r\n|\r|\n/);
  let blockIndent: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const trimmed = line.trim();

    if (blockIndent !== null) {
      if (trimmed.length === 0 || indentWidth(line) > blockIndent) continue;
      blockIndent = null;
    }

    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const usesMatch = USES_LINE.exec(line);
    if (usesMatch) {
      refs.push({ line: i + 1, value: usesMatch[1]! });
      continue;
    }

    const blockMatch = BLOCK_SCALAR_HEADER.exec(line);
    if (blockMatch) {
      blockIndent = indentWidth(blockMatch[1]!);
    }
  }

  return refs;
}

function findUnpinnedUses(file: string, yaml: string): string[] {
  const violations: string[] = [];
  for (const ref of extractUsesReferences(yaml)) {
    if (LOCAL_OR_DOCKER_REF.test(ref.value)) continue;
    if (!PINNED_ACTION_REF.test(ref.value)) {
      violations.push(`${file}:${ref.line}: uses: ${ref.value}`);
    }
  }
  return violations;
}

function listWorkflowFiles(): string[] {
  return readdirSync(join(ROOT, WORKFLOWS_DIR))
    .filter((name) => WORKFLOW_FILE.test(name))
    .sort()
    .map((name) => join(WORKFLOWS_DIR, name));
}

function listCompositeActionFiles(dir: string = ACTIONS_DIR): string[] {
  const absolute = join(ROOT, dir);
  if (!existsSync(absolute)) {
    throw new Error(`${dir} is missing; composite action uses: pins would go unscanned`);
  }
  const files: string[] = [];
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listCompositeActionFiles(path));
    else if (ACTION_FILE.test(entry.name)) files.push(path);
  }
  return files.sort();
}

function listPinnedActionFiles(): string[] {
  return [...listWorkflowFiles(), ...listCompositeActionFiles()].sort();
}

describe("CI workflow invariants: external GitHub Actions are pinned to commit SHAs", () => {
  it("pins every external uses: step across workflows and composite actions to a 40-char lowercase SHA with a version comment", () => {
    const files = listPinnedActionFiles();
    expect(files.length).toBeGreaterThan(0);

    let externalUsesCount = 0;
    const violations: string[] = [];

    for (const file of files) {
      const content = readFileSync(join(ROOT, file), "utf8");
      for (const ref of extractUsesReferences(content)) {
        if (!LOCAL_OR_DOCKER_REF.test(ref.value)) externalUsesCount += 1;
      }
      violations.push(...findUnpinnedUses(file, content));
    }

    expect(externalUsesCount).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });

  it("scans composite action.yml files, not only .github/workflows/*.yml", () => {
    const actionFiles = listCompositeActionFiles();
    expect(actionFiles).toContain(".github/actions/setup-bun/action.yml");

    const externalRefs = actionFiles.flatMap((file) =>
      extractUsesReferences(readFileSync(join(ROOT, file), "utf8")).filter((ref) => !LOCAL_OR_DOCKER_REF.test(ref.value)),
    );
    expect(externalRefs.length).toBeGreaterThan(0);
  });

  it("rejects mutable tags, uppercase or short SHAs, and missing version comments while allowing local and docker references", () => {
    const sample = [
      "jobs:",
      "  test:",
      "    steps:",
      "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
      "      - uses: ./local/action",
      "      - uses: docker://alpine:3.20",
      "      # - uses: actions/checkout@v7",
      "      - name: Script mentioning uses",
      "        run: |",
      "          echo 'uses: actions/checkout@v7'",
      "      - uses: actions/checkout@v7",
      "      - uses: actions/cache@55CC8345863C7CC4C66A329AEC7E433D2D1C52A9 # v6.1.0",
      "      - uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "      - uses: oven-sh/setup-bun@0c5077e51419 # v2.2.0",
    ].join("\n");

    expect(findUnpinnedUses("sample.yml", sample)).toEqual([
      "sample.yml:11: uses: actions/checkout@v7",
      "sample.yml:12: uses: actions/cache@55CC8345863C7CC4C66A329AEC7E433D2D1C52A9 # v6.1.0",
      "sample.yml:13: uses: actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9",
      "sample.yml:14: uses: oven-sh/setup-bun@0c5077e51419 # v2.2.0",
    ]);
  });
});

type WorkflowStep = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
};
type WorkflowJob = {
  if?: string;
  needs?: string[] | string;
  env?: Record<string, string>;
  "timeout-minutes"?: number;
  strategy?: { "fail-fast"?: boolean; matrix?: Record<string, unknown> };
  steps?: WorkflowStep[];
};

function workflowJobs(file: string): Record<string, WorkflowJob> {
  return (parse(readFileSync(join(ROOT, file), "utf8")) as { jobs: Record<string, WorkflowJob> }).jobs;
}

function jobSteps(jobs: Record<string, WorkflowJob>, jobId: string): WorkflowStep[] {
  const job = jobs[jobId];
  expect(job, `${jobId} job missing`).not.toBeUndefined();
  return job?.steps ?? [];
}

function jobRuns(jobs: Record<string, WorkflowJob>, jobId: string): string {
  return jobSteps(jobs, jobId)
    .map((step) => step.run ?? "")
    .join("\n");
}

function needsList(job: WorkflowJob): string[] {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

const FIDELITY = "formal/mutation/check-mutation-fidelity.ts";
const CACHE_PIN = "@55cc8345863c7cc4c66a329aec7e433d2d1c52a9";

describe("CI workflow structure: build split, single Bun-cache saver, and Vitest shards", () => {
  const ci = workflowJobs(".github/workflows/ci.yml");

  it("builds dist and checks bundle budgets without running static checks or uploading artifacts, and is downstream jobs' only gate", () => {
    const buildRuns = jobSteps(ci, "build").map((step) => step.run ?? "");
    const buildRunText = buildRuns.join("\n");
    expect(buildRunText).toContain("make build");
    expect(buildRunText).toContain("make bundle-budget");
    expect(jobSteps(ci, "build").some((step) => step.uses?.startsWith("actions/upload-artifact@"))).toBe(false);
    for (const staticRun of [
      "make check-static",
      "make lint",
      "make lint-python",
      "make typecheck",
      "make format-check",
      "make secret-scan",
    ]) {
      expect(
        buildRuns.some((run) => run.includes(staticRun)),
        `build must not run ${staticRun}`,
      ).toBe(false);
    }
    for (const downstream of ["unit-and-acroform", "e2e-browser", "mcp-contracts"]) {
      expect(needsList(ci[downstream]!), `${downstream} needs`).toEqual(["build"]);
    }
  });

  it("runs static-checks independently of build and caches Ruff and Semguard tools and analysis", () => {
    const staticSteps = jobSteps(ci, "static-checks");
    const staticRuns = staticSteps.map((step) => step.run ?? "").join("\n");
    for (const expected of ["make secret-scan", "make install-ruff", "make install-semguard", "make check-static"]) {
      expect(staticRuns, `static-checks missing ${expected}`).toContain(expected);
    }
    for (const moved of ["make build", "make bundle-budget"]) {
      expect(staticRuns, `static-checks should not run ${moved}`).not.toContain(moved);
    }
    expect(needsList(ci["static-checks"]!)).toEqual(["last-passed"]);
    expect(staticSteps.some((step) => step.uses?.startsWith("actions/download-artifact@"))).toBe(false);
    const cachePaths = staticSteps
      .filter((step) => step.uses?.startsWith(`actions/cache${CACHE_PIN}`))
      .map((step) => String(step.with?.path ?? ""));
    expect(cachePaths).toContain("$" + "{{ runner.temp }}/taxharness-ruff");
    expect(cachePaths).toContain("~/.local/bin/semguard");
    expect(cachePaths).toContain("~/.semguard");
  });

  it("shards the unit suite 4-way with write-only main seeding, PR test caching, and dynamic poppler gating", () => {
    const unit = ci["unit-and-acroform"]!;
    expect(unit.strategy?.matrix?.shard).toEqual([1, 2, 3, 4]);
    expect(unit.env?.TAXHARNESS_TEST_CACHE_MODE).toBe("$" + "{{ github.event_name == 'schedule' && 'write-only' || 'read-write' }}");
    expect(unit.env?.TAXHARNESS_TEST_NOCACHE).toBeUndefined();
    const unitSteps = jobSteps(ci, "unit-and-acroform");
    const cacheStep = unitSteps.find((step) => step.name === "Cache unit test verdicts");
    expect(cacheStep, "unit test cache step missing").not.toBeUndefined();
    expect(cacheStep?.if).toBeUndefined();
    expect(cacheStep?.with?.path).toBe("~/.cache/taxharness-tests");
    const unitCacheKey = String(cacheStep?.with?.key ?? "");
    expect(unitCacheKey).toContain("hashFiles(");
    expect(unitCacheKey.endsWith("-$" + "{{ github.run_id }}-$" + "{{ github.run_attempt }}")).toBe(true);
    const popplerFiles = ["tests/isolated/parsers.test.ts"];
    const nonPopplerFiles = [
      "tests/export/form-checksums.test.ts",
      "tests/export/properties-2026-unpinned-voucher-upgrade.test.ts",
      "tests/mcp/mcp-input-diagnostics.test.ts",
    ];
    const popplerUnit = unitSteps.find((step) => step.name === "Install Poppler for the offline return lab");
    for (const file of popplerFiles) expect(popplerUnit?.run).toContain(file);
    for (const file of nonPopplerFiles) expect(popplerUnit?.run).not.toContain(file);
    expect(popplerUnit?.run).toContain("shardTestFiles");
    const testStep = unitSteps.find((step) => step.name === "Unit tests and AcroForm contracts");
    expect(testStep?.run).toBe("make test TEST_SHARD=" + "$" + "{{ matrix.shard }}/4");
    const prSteps = jobSteps(ci, "pr-check");
    const prTestCache = prSteps.find((step) => step.name === "Cache unit test verdicts");
    expect(prTestCache, "pr-check unit test cache step missing").not.toBeUndefined();
    expect(prTestCache?.if).toContain("startsWith(matrix.lane, 'tests:')");
    expect(prTestCache?.uses).toContain(`actions/cache${CACHE_PIN}`);
    expect(prTestCache?.with?.path).toBe("~/.cache/taxharness-tests");
    expect(String(prTestCache?.with?.["restore-keys"] ?? "")).toBe(
      "test-cache-pr-" + "$" + "{{ matrix.lane }}-" + "$" + "{{ runner.os }}-\n",
    );
    const prPoppler = prSteps.find((step) => step.name === "Install Poppler for the offline return lab");
    expect(prPoppler?.if).toBe("$" + "{{ startsWith(matrix.lane, 'tests:') }}");
    for (const file of popplerFiles) expect(prPoppler?.run).toContain(file);
    for (const file of nonPopplerFiles) expect(prPoppler?.run).not.toContain(file);
    expect(prPoppler?.run).toContain("selectShardTests");
  });

  it("requires the PR check job and every push-only job in the verify aggregator", () => {
    const verify = ci.verify!;
    expect(needsList(verify)).toEqual([
      "pr-plan",
      "pr-check",
      "pr-mutation-oracles",
      "pr-mutation",
      "build",
      "static-checks",
      "unit-and-acroform",
      "formal-and-eval",
      "export-gates",
      "e2e-browser",
      "mcp-contracts",
      "formal-verify",
      "last-passed",
      "formal-mutation-oracles",
      "formal-mutation",
      "formal-mutation-summary",
    ]);
    const checkStep = jobSteps(ci, "verify").find((step) => step.name === "Verify all required checks succeeded");
    expect(checkStep, "verify result-check step missing").not.toBeUndefined();
    expect(checkStep?.env?.EVENT_NAME).toBe("$" + "{{ github.event_name }}");
    expect(checkStep?.env?.PR_CHECK).toBe("$" + "{{ needs.pr-check.result }}");
    expect(checkStep?.env?.PR_RUN_MUTATION).toBe("$" + "{{ needs.pr-plan.outputs.run_mutation }}");
    expect(checkStep?.env?.FORMAL_MUTATION_NEEDED).toBe("$" + "{{ needs.formal-mutation-oracles.outputs.needed }}");
    expect(checkStep?.env?.BUILD).toBe("$" + "{{ needs.build.result }}");
    expect(checkStep?.env?.STATIC_CHECKS).toBe("$" + "{{ needs.static-checks.result }}");
    expect(checkStep?.env?.MCP_CONTRACTS).toBe("$" + "{{ needs.mcp-contracts.result }}");
    const runText = checkStep?.run ?? "";
    for (const jobId of needsList(verify)) expect(runText).toContain(`"${jobId}:`);
  });

  it("saves the Bun cache from exactly one CI job (build) and restores it everywhere else", () => {
    const ciText = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciText.match(/cache-mode: save/g)).toHaveLength(1);
    expect(jobSteps(ci, "build").find((step) => step.uses === "./.github/actions/setup-bun")?.with?.["cache-mode"]).toBe("save");

    const setupBun = parse(readFileSync(join(ROOT, ".github/actions/setup-bun/action.yml"), "utf8")) as {
      inputs?: Record<string, { default?: string }>;
      runs: { steps: WorkflowStep[] };
    };
    expect(setupBun.inputs?.["cache-mode"]?.default).toBe("restore");
    expect(setupBun.inputs?.["with-node"]?.default).toBe("false");
    const nodeStep = setupBun.runs.steps.find((step) => step.uses?.startsWith("actions/setup-node@"));
    expect(nodeStep?.if).toBe("inputs.with-node == 'true'");
    for (const [jobId, job] of Object.entries(ci)) {
      const bunStep = (job.steps ?? []).find((step) => step.uses === "./.github/actions/setup-bun");
      if (!bunStep) continue;
      if (jobId === "e2e-browser") expect(bunStep.with?.["with-node"]).toBe("true");
      else if (jobId === "pr-check") expect(bunStep.with?.["with-node"]).toBe("$" + "{{ matrix.lane == 'checks' && 'true' || 'false' }}");
      else expect(bunStep.with?.["with-node"]).toBeUndefined();
    }
    const saveSteps = setupBun.runs.steps.filter((step) => step.uses?.startsWith(`actions/cache/save${CACHE_PIN}`));
    const restoreSteps = setupBun.runs.steps.filter((step) => step.uses?.startsWith(`actions/cache/restore${CACHE_PIN}`));
    expect(saveSteps).toHaveLength(1);
    expect(saveSteps[0]?.if).toContain("inputs.cache-mode == 'save'");
    expect(restoreSteps).toHaveLength(1);
    const names = setupBun.runs.steps.map((step) => step.name);
    expect(names.indexOf("Save Bun package cache")).toBeGreaterThan(names.indexOf("Install dependencies"));
  });

  it("keys the agent-browser Chrome cache on the agent-browser version and runner arch, not bun.lock", () => {
    const e2eSteps = jobSteps(ci, "e2e-browser");
    const versionStep = e2eSteps.find((step) => step.id === "agent-browser-version");
    expect(versionStep?.run).toContain("agent-browser --version");
    const chromeCache = e2eSteps.find((step) => step.id === "agent-browser-cache");
    expect(chromeCache, "agent-browser Chrome cache step missing").not.toBeUndefined();
    expect(chromeCache?.with?.key).toBe(
      "agent-browser-" + "$" + "{{ runner.os }}-" + "$" + "{{ runner.arch }}-" + "$" + "{{ steps.agent-browser-version.outputs.version }}",
    );
    expect(String(chromeCache?.with?.key)).not.toContain("bun.lock");
    const prChromeCache = jobSteps(ci, "pr-check").find((step) => step.name === "Cache agent-browser Chrome binary");
    expect(prChromeCache, "pr-check agent-browser Chrome cache step missing").not.toBeUndefined();
    expect(String(prChromeCache?.with?.key)).toContain("runner.arch");
  });
});

function workflowConcurrency(file: string): { group: string; "cancel-in-progress": string } {
  const parsed: { concurrency: { group: string; "cancel-in-progress": string | boolean } } = parse(
    readFileSync(join(ROOT, WORKFLOWS_DIR, file), "utf8"),
  );
  return { group: parsed.concurrency.group, "cancel-in-progress": String(parsed.concurrency["cancel-in-progress"]) };
}

function evaluateExpression(template: string, context: Readonly<Record<string, string>>): string {
  const operand = (term: string): string => (term.startsWith("'") ? term.slice(1, -1) : (context[term] ?? ""));
  const comparison = (term: string): string => {
    const [left = "", right] = term.split("==").map((side) => side.trim());
    if (right === undefined) return operand(left);
    return operand(left) === operand(right) ? "true" : "false";
  };
  const truthy = (value: string): boolean => value !== "" && value !== "false";
  const all = (terms: string[]): string => terms.map(comparison).reduce((left, right) => (truthy(left) ? right : left));
  return template.replaceAll(/\$\{\{(.+?)\}\}/g, (_, expression: string) =>
    expression
      .split("||")
      .map((part) => all(part.split("&&").map((term) => term.trim())))
      .reduce((left, right) => (truthy(left) ? left : right)),
  );
}

describe("CI workflow invariants: concurrency, dead plumbing removed, and formal wiring", () => {
  it("cancels superseded runs only on pull_request and lets a started main run finish", () => {
    const { "cancel-in-progress": cancel } = workflowConcurrency("ci.yml");
    expect(evaluateExpression(cancel, { "github.event_name": "pull_request" })).toBe("true");
    for (const event of ["schedule", "merge_group", "workflow_dispatch"]) {
      expect(evaluateExpression(cancel, { "github.event_name": event })).toBe("false");
    }
  });

  it("queues scheduled main runs behind each other and keeps every other run out of that queue", () => {
    const { group } = workflowConcurrency("ci.yml");
    const groupOf = (event: string, sha: string, attempt = "1", pr = "") =>
      evaluateExpression(group, {
        "github.event_name": event,
        "github.sha": sha,
        "github.run_attempt": attempt,
        "github.event.pull_request.number": pr,
      });
    const main = groupOf("schedule", "aaa");
    expect(groupOf("schedule", "bbb")).toBe(main);
    const others = [
      groupOf("schedule", "aaa", "2"),
      groupOf("schedule", "bbb", "2"),
      groupOf("pull_request", "ccc", "1", "7"),
      groupOf("pull_request", "ccc", "1", "8"),
      groupOf("merge_group", "ddd"),
      groupOf("workflow_dispatch", "eee"),
      workflowConcurrency("formal-nightly.yml").group,
    ];
    expect(new Set([main, ...others]).size).toBe(others.length + 1);
    expect(groupOf("pull_request", "fff", "3", "7")).toBe(groupOf("pull_request", "ccc", "1", "7"));
  });

  it("never lets a newer nightly run cancel one that is going", () => {
    expect(workflowConcurrency("formal-nightly.yml")["cancel-in-progress"]).toBe("false");
  });

  it("removes the dead select-job action, dead PR_BASE_SHA branches, and stale job names", () => {
    expect(existsSync(join(ROOT, ".github/actions/select-job"))).toBe(false);
    const ciRaw = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(ciRaw).not.toContain("select-job");
    expect(ciRaw).not.toContain("PR_BASE_SHA");
    expect(ciRaw).not.toContain("Build application and upload dist");
    expect(ciRaw).not.toContain("Spock and Z3 formal models");
    expect(ciRaw).toContain("Z3 and state-graph formal checks");
  });

  it("wires manifest and conservation checks into formal-verify and diff-scoped mutant replay into formal-mutation", () => {
    const ci = workflowJobs(".github/workflows/ci.yml");
    const verifyRuns = jobRuns(ci, "formal-verify");
    expect(verifyRuns).toContain("formal/mutation/coverage-manifest.ts");
    expect(verifyRuns).toContain("formal/mutation/federal-conservation.ts");
    expect(verifyRuns).not.toContain(FIDELITY);

    const mutationSteps = jobSteps(ci, "formal-mutation");
    const checkout = mutationSteps.find((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkout?.with?.["fetch-depth"]).toBe(0);
    const mutationStep = mutationSteps.find((step) => step.run?.includes(FIDELITY));
    expect(mutationStep?.env?.EVENT_NAME).toBe("$" + "{{ github.event_name }}");
    expect(needsList(ci["formal-mutation"]!)).toEqual(["last-passed", "formal-mutation-oracles"]);
    expect(needsList(ci["formal-mutation-oracles"]!)).toEqual(["last-passed"]);
    expect(mutationStep?.env?.LAST_PASSED_SHA).toBe("$" + "{{ needs.last-passed.outputs.sha }}");
    expect(mutationStep?.env?.TAXHARNESS_MAIN_JUDGE).toBe("$" + "{{ github.workspace }}");
    expect(mutationStep?.env?.TAXHARNESS_ORACLE_CAPTURE_DIR).toContain("mutation-oracles");
    expect(mutationStep?.env?.TAXHARNESS_REQUIRE_ORACLE_CAPTURE).toBe("1");
    expect(ci["formal-mutation"]?.if).toBe("github.event_name != 'pull_request' && needs.formal-mutation-oracles.outputs.needed == 'true'");
    expect(readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8").split("TAXHARNESS_MAIN_JUDGE")).toHaveLength(2);
    const mutationRuns = jobRuns(ci, "formal-mutation");
    expect(mutationRuns).toContain("--changed-from");
    expect(mutationRuns).toContain(`"${"$"}{EVENT_NAME:-}" != "schedule"`);
    expect(mutationRuns).not.toContain('base_ref="HEAD~1"');
    expect(mutationSteps.some((step) => step.with?.path === "formal/.venv" || (step.run ?? "").includes("formal/.venv"))).toBe(false);
    expect(mutationRuns).toContain("--python python3");
    expect(mutationRuns).not.toContain("formal/.venv/bin/python");
    const prMutationSteps = jobSteps(ci, "pr-mutation");
    expect(prMutationSteps.find((step) => step.name === "Run parallel PR check")?.env?.TAXHARNESS_REQUIRE_ORACLE_CAPTURE).toBe("1");
    expect(prMutationSteps.find((step) => step.id === "judge-diff")?.run).toContain("changedJudgeFiles");
    expect(prMutationSteps.find((step) => step.id === "z3-python-version")?.if).toBe("steps.judge-diff.outputs.needed == 'true'");
    expect(prMutationSteps.find((step) => step.id === "z3-venv-cache")?.if).toBe("steps.judge-diff.outputs.needed == 'true'");
    expect(prMutationSteps.find((step) => step.name === "Install Z3")?.if).toBe(
      "steps.judge-diff.outputs.needed == 'true' && steps.z3-venv-cache.outputs.cache-hit != 'true'",
    );
    const oracleRuns = jobRuns(ci, "formal-mutation-oracles");
    const leafList = /crossfoot\.ts|dedupe(?:-info-returns|-lots)?\.ts|native-pdf-(?:crossfoot|statement)\.ts/;
    expect(oracleRuns).toContain("formal/mutation/target-selection.ts --changed-from");
    expect(oracleRuns).toContain("scripts/verify/shard-spec.ts");
    expect(oracleRuns).not.toMatch(leafList);
    expect(mutationRuns).not.toMatch(leafList);
    expect(mutationRuns).not.toContain("git diff --name-only");
    expect(ci["pr-check"]?.["timeout-minutes"]).toBeGreaterThanOrEqual(45);
    expect(ci["formal-verify"]?.["timeout-minutes"]).toBeGreaterThanOrEqual(30);
  });

  it.each([
    [".github/workflows/ci.yml", 2, ["pr-mutation", "formal-mutation"]],
    [".github/workflows/formal-nightly.yml", 1, ["formal-mutation"]],
  ])("replays every mutant shard exactly once in %s", (file, invocations, summaryNeeds) => {
    const job = workflowJobs(file)["formal-mutation"];
    const shards = job?.strategy?.matrix?.shard;
    if (!Array.isArray(shards)) throw new Error(`${file} formal-mutation has no shard matrix`);
    expect(shards.length).toBeGreaterThanOrEqual(6);
    expect(shards).toEqual(Array.from({ length: shards.length }, (_, index) => index + 1));
    expect(Object.keys(job?.strategy?.matrix ?? {})).toEqual(["shard"]);
    expect(job?.strategy?.["fail-fast"]).toBe(false);
    expect(job?.["timeout-minutes"]).toBeGreaterThanOrEqual(45);
    const replays = (job?.steps ?? []).flatMap((step) =>
      (step.run ?? "")
        .split("\n")
        .filter((line) => line.includes(FIDELITY))
        .map((line) => ({ line, shard: step.env?.MUTATION_SHARD })),
    );
    expect(replays).toHaveLength(invocations);
    for (const { line, shard } of replays) {
      expect(line).toContain('--shard "$MUTATION_SHARD"');
      expect(line).toContain('--summary-out "$SUMMARY_OUT"');
      expect(shard).toBe("$" + "{{ matrix.shard }}/" + "$" + "{{ strategy.job-total }}");
    }
    const summaryJob = workflowJobs(file)["formal-mutation-summary"];
    expect(summaryJob, `${file} formal-mutation-summary job missing`).not.toBeUndefined();
    expect(needsList(summaryJob!)).toEqual(summaryNeeds);
    const summaryRuns = jobRuns(workflowJobs(file), "formal-mutation-summary");
    expect(summaryRuns).toContain("formal/mutation/aggregate-shard-summaries.ts");
    if (file === ".github/workflows/ci.yml") {
      expect(summaryRuns).toContain('--expected-shards "$EXPECTED_SHARDS"');
      const aggStep = jobSteps(workflowJobs(file), "formal-mutation-summary").find((step) =>
        step.run?.includes("aggregate-shard-summaries.ts"),
      );
      const expectedExpr = aggStep?.env?.EXPECTED_SHARDS ?? "";
      expect(evaluateExpression(expectedExpr, { "github.event_name": "pull_request" })).toBe("2");
      for (const event of ["schedule", "merge_group", "workflow_dispatch"]) {
        expect(evaluateExpression(expectedExpr, { "github.event_name": event })).toBe("6");
      }
    } else {
      expect(summaryRuns).toContain("--expected-shards 6");
    }
  });

  it("runs the nightly mutation checks after a failed proof step, uncached and with the same solver strategy as CI", () => {
    const nightly = workflowJobs(".github/workflows/formal-nightly.yml");
    const steps = jobSteps(nightly, "formal-reference");
    const proofIndex = steps.findIndex((step) => step.run === "make verify-formal-z3");
    expect(proofIndex).toBeGreaterThanOrEqual(0);
    expect(steps.some((step) => step.run === "make verify-export-gates")).toBe(true);
    expect(steps.some((step) => step.run === "make verify-formal-states-txf")).toBe(true);
    for (const script of ["formal/mutation/coverage-manifest.ts", "formal/mutation/federal-conservation.ts"]) {
      const index = steps.findIndex((step) => step.run?.includes(script));
      expect(index, script).toBeGreaterThan(proofIndex);
      expect(steps[index]?.if).toBe("$" + "{{ !cancelled() }}");
    }
    expect(needsList(nightly["formal-mutation"]!)).toEqual(["formal-reference"]);
    expect(nightly["formal-mutation"]?.if).toBe("$" + "{{ !cancelled() }}");
    expect(jobRuns(nightly, "formal-mutation")).not.toContain("--changed-from");
    expect(jobRuns(nightly, "formal-mutation")).toContain('--oracle-dir "$RUNNER_TEMP/mutation-oracles"');
    for (const jobId of ["formal-reference", "formal-mutation"]) {
      expect(nightly[jobId]?.env?.TAXHARNESS_FORMAL_NOCACHE).toBe("1");
      expect(nightly[jobId]?.env).not.toHaveProperty("TAXHARNESS_FORMAL_REFERENCE");
    }
    expect(steps.map((step) => step.name ?? "").join("\n")).not.toContain("Spock");
  });

  it("keeps scripts/dev/bootstrap-worktree.sh present and executable", () => {
    const scriptPath = join(ROOT, "scripts/dev/bootstrap-worktree.sh");
    expect(existsSync(scriptPath)).toBe(true);
    expect((statSync(scriptPath).mode & 0o111) !== 0).toBe(true);
  });

  it("partitions pr-check steps between tests and gates and rejects invalid --mode values", () => {
    const taxPlan = planPrCheck({ base: "origin/main", changed: ["src/tax/calc.ts"], root: ROOT });
    const testsOnly = filterPlanByMode(taxPlan, "tests").steps;
    const taxGates = filterPlanByMode(taxPlan, "gates").steps;
    expect(testsOnly.some((s) => s.name === "tests")).toBe(true);
    expect(testsOnly.some((s) => s.name === "formal-z3" || s.name === "e2e")).toBe(false);
    expect(taxGates.some((s) => s.name === "formal-z3" && !s.skipped)).toBe(true);
    expect(taxGates.some((s) => s.name === "tests" || s.name === "vite-build")).toBe(false);

    const uiGates = filterPlanByMode(planPrCheck({ base: "origin/main", changed: ["src/ui/App.tsx"], root: ROOT }), "gates").steps;
    expect(uiGates.some((s) => s.name === "e2e" && !s.skipped)).toBe(true);
    expect(uiGates.some((s) => s.name === "vite-build" && !s.skipped)).toBe(true);

    const docsGates = filterPlanByMode(planPrCheck({ base: "origin/main", changed: ["README.md"], root: ROOT }), "gates").steps;
    expect(docsGates.every((s) => s.skipped)).toBe(true);

    const bad = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--mode=bogus", "--dry-run"], {
      cwd: ROOT,
      encoding: "utf8",
    });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain("--mode all|tests|gates");
  });

  it("caches and fetches all configured multi-year form manifests in CI and skips fetch-forms on exact cache hits", () => {
    const ci = workflowJobs(".github/workflows/ci.yml");
    for (const jobId of ["pr-check", "build", "unit-and-acroform", "export-gates", "e2e-browser"]) {
      const steps = jobSteps(ci, jobId);
      const cacheStep = steps.find((step) => step.uses?.startsWith("actions/cache") && step.with?.path === "assets/forms");
      expect(cacheStep, `${jobId} missing multi-year assets/forms cache step`).not.toBeUndefined();
      expect(cacheStep?.id).toBe("irs-forms-cache");
      const key = String(cacheStep?.with?.key ?? "");
      expect(key).toContain("config/forms-*.manifest.json");
      expect(key).toContain("scripts/dev/forms-*.sha256");
      expect(key).not.toContain("github.run_id");
      expect(key).not.toContain("github.run_attempt");
      const fetchStep = steps.find((step) => step.name === "Fetch IRS form templates");
      expect(fetchStep?.if).toContain("steps.irs-forms-cache.outputs.cache-hit != 'true'");
      expect(fetchStep?.env?.REPAIR_CACHED_FORMS).toBe("1");
    }
  });
});
