import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const ROOT = process.cwd();
const CI_WORKFLOW = join(ROOT, ".github/workflows/ci.yml");
const NIGHTLY_WORKFLOW = join(ROOT, ".github/workflows/formal-nightly.yml");

interface WorkflowStep {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
}

interface WorkflowJob {
  if?: string;
  needs?: string[] | string;
  "runs-on"?: string[] | string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowTrigger {
  branches?: string[];
}

interface Workflow {
  on: Record<string, WorkflowTrigger | null | undefined>;
  permissions?: Record<string, string>;
  jobs: Record<string, WorkflowJob>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseWorkflow(path: string): Workflow {
  const raw: unknown = parse(readFileSync(path, "utf8"));
  if (!isRecord(raw) || !isRecord(raw.on) || !isRecord(raw.jobs)) {
    throw new Error(`invalid workflow structure in ${path}`);
  }
  const on: Record<string, WorkflowTrigger | null | undefined> = {};
  for (const [key, value] of Object.entries(raw.on)) {
    if (value === null || value === undefined) {
      on[key] = value;
    } else if (isRecord(value)) {
      const branches = Array.isArray(value.branches)
        ? value.branches.filter((item): item is string => typeof item === "string")
        : undefined;
      on[key] = branches ? { branches } : {};
    } else {
      on[key] = {};
    }
  }
  const permissions: Record<string, string> | undefined = isRecord(raw.permissions)
    ? Object.fromEntries(Object.entries(raw.permissions).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
    : undefined;
  const jobs: Record<string, WorkflowJob> = {};
  for (const [jobId, jobRaw] of Object.entries(raw.jobs)) {
    if (!isRecord(jobRaw)) continue;
    const steps: WorkflowStep[] = [];
    if (Array.isArray(jobRaw.steps)) {
      for (const stepRaw of jobRaw.steps) {
        if (!isRecord(stepRaw)) continue;
        const env = isRecord(stepRaw.env)
          ? Object.fromEntries(Object.entries(stepRaw.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
          : undefined;
        steps.push({
          name: typeof stepRaw.name === "string" ? stepRaw.name : undefined,
          id: typeof stepRaw.id === "string" ? stepRaw.id : undefined,
          if: typeof stepRaw.if === "string" ? stepRaw.if : undefined,
          uses: typeof stepRaw.uses === "string" ? stepRaw.uses : undefined,
          with: isRecord(stepRaw.with) ? stepRaw.with : undefined,
          env,
          run: typeof stepRaw.run === "string" ? stepRaw.run : undefined,
        });
      }
    }
    const runsOn =
      typeof jobRaw["runs-on"] === "string"
        ? jobRaw["runs-on"]
        : Array.isArray(jobRaw["runs-on"])
          ? jobRaw["runs-on"].filter((item): item is string => typeof item === "string")
          : undefined;
    const needs =
      typeof jobRaw.needs === "string"
        ? jobRaw.needs
        : Array.isArray(jobRaw.needs)
          ? jobRaw.needs.filter((item): item is string => typeof item === "string")
          : undefined;
    const jobPermissions = isRecord(jobRaw.permissions)
      ? Object.fromEntries(Object.entries(jobRaw.permissions).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
      : undefined;
    jobs[jobId] = {
      if: typeof jobRaw.if === "string" ? jobRaw.if : undefined,
      needs,
      "runs-on": runsOn,
      permissions: jobPermissions,
      steps,
    };
  }
  return { on, permissions, jobs };
}

const workflow = parseWorkflow(CI_WORKFLOW);
const nightlyWorkflow = parseWorkflow(NIGHTLY_WORKFLOW);

const PR_ONLY_JOBS = ["pr-plan", "pr-check", "pr-mutation-oracles", "pr-mutation"] as const;
const PUSH_ONLY_JOBS = [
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
] as const;

const GATED_IF = "github.event_name != 'pull_request' && needs.last-passed.outputs.skip != 'true'";
const UNGATED_IF: Record<string, string> = {
  "unit-and-acroform": "github.event_name != 'pull_request'",
  "e2e-browser": "github.event_name != 'pull_request'",
  "mcp-contracts": "github.event_name != 'pull_request'",
  "last-passed": "github.event_name != 'pull_request'",
  "formal-mutation-oracles":
    "$" +
    "{{ !cancelled() && github.event_name != 'pull_request' && needs.last-passed.result == 'success' && needs.last-passed.outputs.skip != 'true' }}",
  "formal-mutation": "github.event_name != 'pull_request' && needs.formal-mutation-oracles.outputs.needed == 'true'",
};

const EVERY_EVENT_JOB = "formal-mutation-summary";
const VERIFIED_JOBS = [...PR_ONLY_JOBS, ...PUSH_ONLY_JOBS, EVERY_EVENT_JOB] as const;

const SHA_PINNED_USES = /^[^@]+@[0-9a-f]{40}$/;

function envVarFor(jobId: string): string {
  return jobId.toUpperCase().replaceAll("-", "_");
}

function jobSteps(jobId: string): WorkflowStep[] {
  const job = workflow.jobs[jobId];
  if (job === undefined) throw new Error(`missing job ${jobId}`);
  return job.steps ?? [];
}

function stepRun(jobId: string, stepName: string): string {
  const step = jobSteps(jobId).find((candidate) => candidate.name === stepName);
  if (step?.run === undefined) throw new Error(`missing run step ${jobId}/${stepName}`);
  return step.run;
}

function needsList(job: WorkflowJob): string[] {
  if (job.needs === undefined) return [];
  return Array.isArray(job.needs) ? job.needs : [job.needs];
}

describe("CI workflow: GitHub-hosted ubuntu-24.04-arm posture and PR fast path", () => {
  it("triggers on pull_request plus the full-suite events for main", () => {
    const triggers = workflow.on;
    expect(Object.keys(triggers).sort()).toEqual(["merge_group", "pull_request", "schedule", "workflow_dispatch"]);
    expect(triggers.pull_request?.branches).toEqual(["main"]);
  });

  it("never uses pull_request_target or self-hosted runners in CI workflows", () => {
    for (const [label, wf] of [
      ["ci.yml", workflow],
      ["formal-nightly.yml", nightlyWorkflow],
    ] as const) {
      expect(Object.keys(wf.on), `${label} must not trigger on pull_request_target`).not.toContain("pull_request_target");
      expect(wf.permissions, `${label} must declare read-only contents permission`).toEqual({ contents: "read" });
      for (const [jobId, job] of Object.entries(wf.jobs)) {
        expect(job["runs-on"], `${label}/${jobId} must run on ubuntu-24.04-arm`).toBe("ubuntu-24.04-arm");
      }
    }
  });

  it("SHA-pins every external action and disables persist-credentials on every checkout", () => {
    for (const [label, wf] of [
      ["ci.yml", workflow],
      ["formal-nightly.yml", nightlyWorkflow],
    ] as const) {
      for (const [jobId, job] of Object.entries(wf.jobs)) {
        for (const step of job.steps ?? []) {
          if (step.uses === undefined) continue;
          if (!step.uses.startsWith("./")) {
            expect(step.uses, `${label}/${jobId}/${step.name ?? step.uses} must be SHA-pinned`).toMatch(SHA_PINNED_USES);
          }
          if (step.uses.startsWith("actions/checkout@")) {
            expect(step.with?.["persist-credentials"], `${label}/${jobId} checkout must disable persist-credentials`).toBe(false);
          }
        }
      }
    }
  });

  it("runs pull_request jobs (pr-plan, pr-check, pr-mutation-oracles, pr-mutation) on ubuntu-24.04-arm", () => {
    const prOnlyJobs = Object.entries(workflow.jobs)
      .filter(([, job]) => job.if?.startsWith("github.event_name == 'pull_request'") ?? false)
      .map(([jobId]) => jobId);
    expect(prOnlyJobs).toEqual([...PR_ONLY_JOBS]);
    for (const jobId of PR_ONLY_JOBS) {
      expect(workflow.jobs[jobId]?.["runs-on"]).toBe("ubuntu-24.04-arm");
    }
    for (const jobId of PUSH_ONLY_JOBS) {
      const expected = UNGATED_IF[jobId] ?? GATED_IF;
      expect(workflow.jobs[jobId]?.if, `${jobId} must be skipped on pull_request`).toBe(expected);
    }
  });

  it("checks out full history and installs dependencies via ./.github/actions/setup-bun in pr-check", () => {
    const steps = jobSteps("pr-check");
    const checkout = steps.filter((step) => step.uses?.startsWith("actions/checkout@") ?? false);
    expect(checkout).toHaveLength(1);
    expect(checkout[0]?.with?.["fetch-depth"]).toBe(0);
    expect(checkout[0]?.with?.["persist-credentials"]).toBe(false);

    const setupBun = steps.filter((step) => step.uses === "./.github/actions/setup-bun");
    expect(setupBun).toHaveLength(1);
    expect(setupBun[0]?.if).toBeUndefined();

    const uses = steps.map((step) => step.uses).filter((value): value is string => value !== undefined);
    expect(uses.some((ref) => ref.startsWith("actions/setup-node@"))).toBe(false);
    expect(uses.some((ref) => ref.startsWith("oven-sh/setup-bun@"))).toBe(false);
  });

  it("caches and repairs IRS form templates before running pr-check", () => {
    const steps = jobSteps("pr-check");
    const names = steps.map((step) => step.name);
    const cacheIndex = names.indexOf("Cache IRS form templates");
    const fetchIndex = names.indexOf("Fetch IRS form templates");
    const runIndex = names.indexOf("Run parallel PR check");
    expect(cacheIndex).toBeGreaterThan(-1);
    expect(fetchIndex).toBeGreaterThan(cacheIndex);
    expect(runIndex).toBeGreaterThan(fetchIndex);
    expect(steps[fetchIndex]?.env?.REPAIR_CACHED_FORMS).toBe("1");
  });

  it("runs the parallel pr-check script against origin/$PR_BASE_REF with stderr failures enabled", () => {
    const step = jobSteps("pr-check").find((candidate) => candidate.name === "Run parallel PR check");
    expect(step?.run).toBe('bun scripts/verify/pr-check.ts --base "origin/$PR_BASE_REF" --lane "$PR_CHECK_LANE"');
    expect(step?.env?.PR_CHECK_LANE).toBe("$" + "{{ matrix.lane }}");
    expect(step?.env?.PR_BASE_REF).toBe("$" + "{{ github.base_ref }}");
    expect(step?.env?.TAXHARNESS_FAIL_ON_STDERR).toBe("1");
    expect(step?.env?.VITEST_FS_MODULE_CACHE).toBe("0");
  });

  it("verifies pr-check on pull_request and every push-only job elsewhere in the aggregator", () => {
    const verify = workflow.jobs.verify;
    expect(verify, "verify job missing").not.toBeUndefined();
    if (verify === undefined) return;
    expect(verify.if).toBe("always() && needs.last-passed.outputs.skip != 'true'");
    expect(verify["runs-on"]).toBe("ubuntu-24.04-arm");
    expect(needsList(verify)).toEqual(VERIFIED_JOBS);
    for (const jobId of needsList(verify)) {
      expect(workflow.jobs[jobId], `verify needs unknown job ${jobId}`).not.toBeUndefined();
    }
    const step = jobSteps("verify").find((candidate) => candidate.name === "Verify all required checks succeeded");
    expect(step?.env?.EVENT_NAME).toBe("$" + "{{ github.event_name }}");
    for (const jobId of VERIFIED_JOBS) {
      expect(step?.env?.[envVarFor(jobId)]).toBe(`\${{ needs.${jobId}.result }}`);
    }
  });
});

describe("verify aggregator behavior: PR accepts only pr-check, full-suite events require every sharded job", () => {
  function verifyRun(eventName: string, overrides: Record<string, string> = {}): { status: number | null; output: string } {
    const script = stepRun("verify", "Verify all required checks succeeded");
    const env: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      EVENT_NAME: eventName,
      PR_LANES: eventName === "pull_request" ? '["checks"]' : "",
    };
    for (const jobId of VERIFIED_JOBS) {
      const isPrJob = (PR_ONLY_JOBS as readonly string[]).includes(jobId);
      const runs = jobId === EVERY_EVENT_JOB || (eventName === "pull_request") === isPrJob;
      const expected = runs ? "success" : "skipped";
      env[envVarFor(jobId)] = expected;
    }
    for (const [jobId, result] of Object.entries(overrides)) env[envVarFor(jobId)] = result;
    const run = spawnSync("bash", ["-c", script], { cwd: ROOT, env, encoding: "utf8" });
    return { status: run.status, output: `${run.stdout}${run.stderr}` };
  }

  it("passes when pull_request pr-check succeeded and all push-only jobs were skipped", () => {
    const result = verifyRun("pull_request");
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain("pr-check: success");
    expect(result.output).toContain("build: skipped");
  });

  it("fails a pull_request when pr-check failed, was cancelled, or a push-only job unexpectedly ran", () => {
    const overridesList: Array<Record<string, string>> = [
      { "pr-check": "failure" },
      { "pr-check": "cancelled" },
      { "pr-check": "skipped" },
      { "pr-plan": "failure" },
      { "pr-plan": "skipped" },
      { build: "success" },
      { "e2e-browser": "failure" },
      { "formal-mutation-summary": "failure" },
      { "formal-mutation-summary": "skipped" },
    ];
    for (const overrides of overridesList) {
      const result = verifyRun("pull_request", overrides);
      expect(result.status, `${JSON.stringify(overrides)} -> ${result.output}`).toBe(1);
      expect(result.output).toContain("::error::");
    }
  });

  it("passes on push, merge_group, and workflow_dispatch when every push-only job succeeded and pr-check was skipped", () => {
    for (const eventName of ["push", "merge_group", "workflow_dispatch"]) {
      const result = verifyRun(eventName);
      expect(result.status, `${eventName}: ${result.output}`).toBe(0);
      expect(result.output).toContain("pr-check: skipped");
      expect(result.output).toContain("unit-and-acroform: success");
    }
  });

  it("fails a full-suite event when any push-only job is not success or pr-check unexpectedly ran", () => {
    const cases: Array<[string, Record<string, string>]> = [
      ["push", { "unit-and-acroform": "failure" }],
      ["push", { "export-gates": "skipped" }],
      ["push", { "pr-check": "success" }],
      ["merge_group", { "formal-verify": "cancelled" }],
      ["push", { "formal-mutation": "cancelled" }],
      ["workflow_dispatch", { "mcp-contracts": "failure" }],
      ["push", { "formal-mutation-summary": "failure" }],
      ["merge_group", { "formal-mutation-summary": "skipped" }],
    ];
    for (const [eventName, overrides] of cases) {
      const result = verifyRun(eventName, overrides);
      expect(result.status, `${eventName} ${JSON.stringify(overrides)} -> ${result.output}`).toBe(1);
      expect(result.output).toContain("::error::");
    }
  });
});

const tempDirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("main runs check everything since the last main commit that passed", () => {
  interface MainRun {
    run_number: number;
    head_sha: string;
  }

  function lookUp(event: string, runNumber: number, passed: readonly MainRun[] | "api error"): string {
    const dir = tempDir("last-passed-");
    const output = join(dir, "output");
    const failed = passed === "api error";
    writeFileSync(
      join(dir, "answer"),
      failed ? '{"message":"down"}\n' : passed.map((row) => `${row.run_number} ${row.head_sha}\n`).join(""),
    );
    const gh = `#!/usr/bin/env bash\necho "$2" > "${join(dir, "url")}"\ncat "${join(dir, "answer")}"\nexit ${failed ? 1 : 0}\n`;
    writeFileSync(join(dir, "gh"), gh, { mode: 0o755 });
    const run = spawnSync("bash", ["--norc", "--noprofile", "-c", stepRun("last-passed", "Look up the last main run that passed")], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        EVENT_NAME: event,
        GITHUB_REPOSITORY: "owner/repo",
        GITHUB_RUN_NUMBER: String(runNumber),
        GITHUB_SHA: "not-yet-passed",
        GITHUB_OUTPUT: output,
      },
    });
    expect(run.status, run.stderr).toBe(0);
    if (event === "schedule") {
      const query = new URL(readFileSync(join(dir, "url"), "utf8").trim(), "https://api.example").searchParams;
      expect([query.get("branch"), query.get("event"), query.get("status")]).toEqual(["main", null, "success"]);
    }
    return readFileSync(output, "utf8").split("\n")[0] ?? "";
  }

  it("starts from the newest earlier run that passed, so replaced and failed runs stay covered", () => {
    const passed = [
      { run_number: 12, head_sha: "ccc" },
      { run_number: 9, head_sha: "bbb" },
      { run_number: 4, head_sha: "aaa" },
    ];
    expect(lookUp("schedule", 15, passed)).toBe("sha=ccc");
    expect(lookUp("schedule", 11, passed)).toBe("sha=bbb");
    expect(lookUp("schedule", 9, passed)).toBe("sha=aaa");
  });

  it("asks for the full sweep when there is no earlier pass, no answer, or no schedule", () => {
    const passed = [{ run_number: 4, head_sha: "aaa" }];
    expect(lookUp("schedule", 3, passed)).toBe("sha=");
    expect(lookUp("schedule", 3, [])).toBe("sha=");
    expect(lookUp("schedule", 9, "api error")).toBe("sha=");
    for (const event of ["merge_group", "workflow_dispatch"]) expect(lookUp(event, 9, passed)).toBe("sha=");
  });

  it("never limits a main check to the previous push, which may have been replaced before it was checked", () => {
    expect(readFileSync(CI_WORKFLOW, "utf8")).not.toContain("github.event.before");
    expect(stepRun("static-checks", "Secret scan")).toContain("GITLEAKS_LOG_OPTS=HEAD");
  });
});

describe("a failed or missing nightly run shows as a warning and never fails a check", () => {
  function warn(answer: string, exitCode = 0): string {
    const dir = tempDir("nightly-warning-");
    writeFileSync(join(dir, "answer"), answer);
    writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash\ncat "${join(dir, "answer")}"\nexit ${exitCode}\n`, { mode: 0o755 });
    const run = spawnSync(
      "bash",
      ["--norc", "--noprofile", "-e", "-c", stepRun("verify", "Warn when the last nightly run failed or is missing")],
      { cwd: dir, encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH ?? ""}`, GITHUB_REPOSITORY: "owner/repo" } },
    );
    expect(run.status, run.stderr).toBe(0);
    return run.stdout;
  }

  it.each(["failure", "cancelled", "timed_out", "startup_failure"])(
    "warns with the run's link when the last night ended as %s",
    (conclusion) => {
      const output = warn(`${conclusion} 5 https://runs.example/1\n`);
      expect(output).toContain("::warning");
      expect(output).toContain(conclusion);
      expect(output).toContain("https://runs.example/1");
    },
  );

  it("warns when nights are being missed and stays quiet after a recent success", () => {
    expect(warn("success 48 https://runs.example/2\n")).toContain("newest finished nightly run started 48 hours ago");
    expect(warn("")).toContain("::warning");
    expect(warn("success 47 https://runs.example/3\n")).not.toContain("::warning");
  });

  it("does not warn or fail when GitHub gives no answer", () => {
    expect(warn('{"message":"down"}\n', 1)).not.toContain("::warning");
  });
});

describe("pr-check conditional agent-browser Chrome setup", () => {
  const planStep = jobSteps("pr-check").find((step) => step.id === "pr-lane-plan");
  const ensureStep = jobSteps("pr-check").find((step) => step.name === "Ensure Chrome for agent-browser when E2E is planned");
  const planScript = planStep?.run ?? "";
  const ensureScript = ensureStep?.run ?? "";

  function setupChromeWorkspace(
    e2eSkipped: boolean,
    preinstalled = false,
  ): { workspace: string; home: string; logFile: string; outputFile: string } {
    const dir = tempDir("taxharness-e2e-chrome-");
    const workspace = join(dir, "ws");
    const home = join(dir, "home");
    const logFile = join(dir, "agent-browser.log");
    const outputFile = join(dir, "github-output.txt");
    mkdirSync(join(workspace, "node_modules", ".bin"), { recursive: true });
    mkdirSync(join(workspace, "scripts", "verify"), { recursive: true });
    mkdirSync(home, { recursive: true });
    writeFileSync(outputFile, "");
    writeFileSync(
      join(workspace, "scripts", "verify", "pr-check.ts"),
      `process.stdout.write(JSON.stringify({ steps: [{ name: "e2e", skipped: ${String(e2eSkipped)} }] }) + "\\n");\n`,
    );
    writeFileSync(
      join(workspace, "node_modules", ".bin", "agent-browser"),
      `#!/usr/bin/env bash
if [ "$1" = "--version" ]; then
  echo "agent-browser 0.25.0"
  exit 0
fi
printf '%s\\n' "$*" >> ${JSON.stringify(logFile)}
`,
      { mode: 0o755 },
    );
    if (preinstalled) {
      mkdirSync(join(home, ".agent-browser", "browsers"), { recursive: true });
      writeFileSync(join(home, ".agent-browser", "browsers", ".version-0.25.0"), "");
    }
    return { workspace, home, logFile, outputFile };
  }

  it("runs pr-check --dry-run --json at most once and gates Chrome setup on pr-lane-plan outputs", () => {
    const dryRunSteps = jobSteps("pr-check").filter(
      (step) => (step.run ?? "").includes("pr-check.ts") && (step.run ?? "").includes("--dry-run --json"),
    );
    expect(dryRunSteps).toHaveLength(1);
    expect(dryRunSteps[0]?.id).toBe("pr-lane-plan");
    expect(ensureStep?.if).toBe("matrix.lane == 'checks' && steps.pr-lane-plan.outputs.needed == 'true'");
    expect(ensureStep?.env?.AGENT_BROWSER_VERSION).toBe("$" + "{{ steps.pr-lane-plan.outputs.version }}");
    expect(ensureScript).not.toContain("pr-check.ts");
    expect(ensureScript).not.toContain("--version");
  });

  it("reports needed=false in pr-lane-plan when e2e is skipped in the pr-check plan", () => {
    const { workspace, home, logFile, outputFile } = setupChromeWorkspace(true);
    const run = spawnSync("bash", ["-c", planScript], {
      cwd: workspace,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, GITHUB_OUTPUT: outputFile, PR_BASE_REF: "public", PR_CHECK_LANE: "checks" },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(readFileSync(outputFile, "utf8").trim()).toBe("needed=false\nforms=false");
    expect(existsSync(logFile)).toBe(false);
  });

  it("skips Chrome install when e2e is planned and the version marker already exists", () => {
    const { workspace, home, logFile } = setupChromeWorkspace(false, true);
    const run = spawnSync("bash", ["-c", ensureScript], {
      cwd: workspace,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, AGENT_BROWSER_VERSION: "0.25.0" },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(existsSync(logFile)).toBe(false);
  });

  it("detects version and installs Chrome with marker when e2e is planned and not cached", () => {
    const { workspace, home, logFile, outputFile } = setupChromeWorkspace(false, false);
    const planRun = spawnSync("bash", ["-c", planScript], {
      cwd: workspace,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, GITHUB_OUTPUT: outputFile, PR_BASE_REF: "public", PR_CHECK_LANE: "checks" },
    });
    expect(planRun.status, `${planRun.stdout}${planRun.stderr}`).toBe(0);
    const outputs = Object.fromEntries(
      readFileSync(outputFile, "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    expect(outputs).toEqual({ needed: "true", forms: "true", version: "0.25.0" });

    const run = spawnSync("bash", ["-c", ensureScript], {
      cwd: workspace,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: home, AGENT_BROWSER_VERSION: outputs.version },
    });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
    expect(readFileSync(logFile, "utf8").trim()).toBe("install");
    expect(existsSync(join(home, ".agent-browser", "browsers", ".version-0.25.0"))).toBe(true);

    const names = jobSteps("pr-check").map((step) => step.name);
    expect(names.indexOf("Ensure Chrome for agent-browser when E2E is planned")).toBeGreaterThan(
      names.indexOf("Set up Bun and install dependencies"),
    );
    expect(names.indexOf("Ensure Chrome for agent-browser when E2E is planned")).toBeLessThan(names.indexOf("Run parallel PR check"));
  });

  it("skips biome when only biome-ignored JS/JSON paths change and scopes mixed changes to included paths", () => {
    const ignoredOnly = planPrCheck({
      base: "origin/main",
      changed: ["formal/mutation/oracles.ts", "formal/states/cliff-catalog.ts", "config/forms-2025.manifest.json"],
      root: ROOT,
    });
    const ignoredBiome = ignoredOnly.steps.find((candidate) => candidate.name === "biome");
    expect(ignoredBiome?.skipped).toBe(true);
    expect(ignoredBiome?.commands).toEqual([]);

    const mixed = planPrCheck({
      base: "origin/main",
      changed: ["formal/mutation/oracles.ts", "formal/z3/bun_sync_continuity.js", "scripts/verify/pr-check-plan.ts"],
      root: ROOT,
    });
    const mixedBiome = mixed.steps.find((candidate) => candidate.name === "biome");
    expect(mixedBiome?.skipped).toBe(false);
    expect(mixedBiome?.commands).toEqual([
      {
        command: "bunx",
        args: [
          "biome",
          "check",
          "--error-on-warnings",
          "--no-errors-on-unmatched",
          "formal/z3/bun_sync_continuity.js",
          "scripts/verify/pr-check-plan.ts",
        ],
      },
    ]);
  });
});
