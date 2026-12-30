import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";

interface Step {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  run?: string;
}

interface Job {
  if?: string;
  needs?: string[] | string;
  steps: Step[];
}

const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { on: { schedule?: { cron: string }[] }; jobs: Record<string, Job> };

const directories: string[] = [];

afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function tempDir(): string {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-ci-schedule-"));
  directories.push(directory);
  return directory;
}

function step(jobId: string, name: string): Step {
  const found = ci.jobs[jobId]?.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`missing step ${jobId}/${name}`);
  return found;
}

function outputsOf(script: string, cwd: string, env: Record<string, string>): Record<string, string> {
  const output = join(cwd, "github-output");
  writeFileSync(output, "");
  const run = spawnSync("bash", ["--norc", "--noprofile", "-c", script], {
    cwd,
    encoding: "utf8",
    env: { ...env, PATH: `${cwd}:${process.env.PATH ?? ""}`, GITHUB_OUTPUT: output },
  });
  expect(run.status, run.stderr).toBe(0);
  return Object.fromEntries(
    readFileSync(output, "utf8")
      .trim()
      .split("\n")
      .map((line) => line.split("=")),
  );
}

interface PastRun {
  run_number: number;
  head_sha: string;
  event: string;
}

function lookUp(event: string, head: string, passed: readonly PastRun[]): Record<string, string> {
  const dir = tempDir();
  writeFileSync(join(dir, "answer.json"), JSON.stringify({ workflow_runs: passed }));
  writeFileSync(join(dir, "gh"), `#!/usr/bin/env bash\nexec jq -r "$4" "${join(dir, "answer.json")}"\n`, { mode: 0o755 });
  return outputsOf(step("last-passed", "Look up the last main run that passed").run ?? "", dir, {
    EVENT_NAME: event,
    GITHUB_REPOSITORY: "owner/repo",
    GITHUB_RUN_NUMBER: "20",
    GITHUB_SHA: head,
  });
}

describe("hourly main CI", () => {
  it("runs at most hourly", () => {
    const crons = ci.on.schedule?.map((entry) => entry.cron) ?? [];
    expect(crons).toHaveLength(1);
    expect(crons[0]).toMatch(/^\d+ \* \* \* \*$/);
  });

  it.each(["schedule", "workflow_dispatch", "push"])("skips a scheduled run when a %s run already passed HEAD", (event) => {
    expect(lookUp("schedule", "head", [{ run_number: 19, head_sha: "head", event }])).toEqual({ sha: "head", skip: "true" });
  });

  it("runs when HEAD is new, was only checked outside main runs, or the event is not scheduled", () => {
    const older = { run_number: 18, head_sha: "older", event: "schedule" };
    expect(lookUp("schedule", "head", [older])).toEqual({ sha: "older", skip: "false" });
    for (const event of ["pull_request", "merge_group"]) {
      expect(lookUp("schedule", "head", [{ run_number: 19, head_sha: "head", event }, older])).toEqual({ sha: "older", skip: "false" });
    }
    for (const event of ["merge_group", "workflow_dispatch"]) {
      expect(lookUp(event, "head", [{ run_number: 19, head_sha: "head", event: "schedule" }])).toEqual({ sha: "", skip: "false" });
    }
  });

  it("gates every full-suite job on the lookup, directly or through a job it needs", () => {
    const gated = (id: string): boolean => {
      const job = ci.jobs[id];
      if (job?.if?.includes("needs.last-passed.outputs.skip != 'true'")) return true;
      const needs = [job?.needs ?? []].flat();
      return !job?.if?.includes("always()") && !job?.if?.includes("cancelled()") && needs.some(gated);
    };
    const fullSuite = Object.entries(ci.jobs)
      .filter(([, job]) => job.if?.startsWith("github.event_name != 'pull_request'"))
      .map(([id]) => id)
      .filter((id) => id !== "last-passed");
    expect(fullSuite.length).toBeGreaterThan(5);
    expect(fullSuite.filter((id) => !gated(id))).toEqual([]);
  });
});

describe("PR setup cost", () => {
  function formsNeeded(lane: string, steps: { name: string; skipped: boolean }[]): string | undefined {
    const dir = tempDir();
    mkdirSync(join(dir, "scripts", "verify"), { recursive: true });
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(dir, "scripts", "verify", "pr-check.ts"), `console.log(${JSON.stringify(JSON.stringify({ steps }))});\n`);
    writeFileSync(join(dir, "node_modules", ".bin", "agent-browser"), "#!/usr/bin/env bash\necho agent-browser 1.0.0\n", { mode: 0o755 });
    const script = step("pr-check", "Plan PR check lane").run ?? "";
    return outputsOf(script, dir, { PR_BASE_REF: "main", PR_CHECK_LANE: lane }).forms;
  }

  it("restores PDF templates for a formal lane with work and for checks only when E2E is planned", () => {
    expect(formsNeeded("formal", [{ name: "export-gates", skipped: false }])).toBe("true");
    expect(formsNeeded("formal", [{ name: "export-gates", skipped: true }])).toBe("false");
    expect(formsNeeded("checks", [{ name: "typecheck", skipped: false }])).toBe("false");
    expect(formsNeeded("checks", [{ name: "e2e", skipped: false }])).toBe("true");
  });

  it("keeps full blob history for the checks lane and every mutation job", () => {
    const checkout = (id: string) => ci.jobs[id]?.steps.find((candidate) => candidate.uses?.startsWith("actions/checkout@"));
    expect(checkout("pr-check")?.with?.filter).toBe("$" + "{{ matrix.lane != 'checks' && 'blob:none' || '' }}");
    for (const id of ["pr-mutation-oracles", "pr-mutation", "static-checks"]) expect(checkout(id)?.with?.filter).toBeUndefined();
  });

  it("restores from the main run exactly the combined verdict cache that the main run saves", () => {
    const saved = String(step("seed-test-verdicts", "Save combined verdicts").with?.key);
    const restore = step("pr-check", "Restore main test verdicts");
    expect(saved.startsWith(`${String(restore.with?.key)}-`)).toBe(true);
    expect(restore.with?.path).toBe(step("seed-test-verdicts", "Save combined verdicts").with?.path);
    const shards = step("unit-and-acroform", "Cache unit test verdicts");
    for (const shard of [1, 2, 3, 4]) {
      const read = step("seed-test-verdicts", `Restore shard ${shard} verdicts`);
      const written = String(shards.with?.key).replace("$" + "{{ matrix.shard }}", String(shard));
      expect(read.with?.key).toBe(written);
      expect(written.startsWith(String(read.with?.["restore-keys"]))).toBe(true);
    }
  });
});
