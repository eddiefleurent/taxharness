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

  it("uses blobless checkouts for mutation jobs while keeping full blob history for checks and static-checks", () => {
    const checkout = (id: string) => ci.jobs[id]?.steps.find((candidate) => candidate.uses?.startsWith("actions/checkout@"));
    expect(checkout("pr-check")?.with?.filter).toBe("$" + "{{ matrix.lane != 'checks' && 'blob:none' || '' }}");
    expect(checkout("static-checks")?.with?.filter).toBeUndefined();
    for (const id of ["pr-mutation-oracles", "pr-mutation", "formal-mutation-oracles", "formal-mutation"]) {
      expect(checkout(id)?.with?.filter).toBe("blob:none");
    }
  });

  it("hydrates base commit blobs on blobless clones so offline git show and worktree add succeed", () => {
    const git = (cwd: string, args: readonly string[]): string => {
      const run = spawnSync("git", args, { cwd, encoding: "utf8" });
      expect(run.status, `git ${args.join(" ")}: ${run.stderr}`).toBe(0);
      return run.stdout.trim();
    };
    const root = tempDir();
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    mkdirSync(origin, { recursive: true });
    mkdirSync(seed, { recursive: true });
    git(origin, ["init", "--bare"]);
    git(origin, ["config", "uploadpack.allowFilter", "true"]);
    git(origin, ["config", "uploadpack.allowAnySHA1InWant", "true"]);
    git(seed, ["init", "-b", "main"]);
    git(seed, ["config", "user.email", "test@example.com"]);
    git(seed, ["config", "user.name", "Test"]);
    writeFileSync(join(seed, "judge.ts"), "export const version = 1;\n");
    writeFileSync(join(seed, "unchanged.ts"), "export const steady = true;\n");
    git(seed, ["add", "judge.ts", "unchanged.ts"]);
    git(seed, ["commit", "-m", "base"]);
    const baseSha = git(seed, ["rev-parse", "HEAD"]);
    git(seed, ["remote", "add", "origin", origin]);
    git(seed, ["push", "origin", "main"]);
    git(seed, ["checkout", "-b", "feature"]);
    writeFileSync(join(seed, "judge.ts"), "export const version = 2;\n");
    git(seed, ["add", "judge.ts"]);
    git(seed, ["commit", "-m", "head"]);
    git(seed, ["push", "origin", "feature"]);

    const cases: Array<{ jobId: string; branch: string; env: Record<string, string> }> = [
      { jobId: "pr-mutation", branch: "feature", env: { PR_BASE_REF: "main", GH_TOKEN: "" } },
      { jobId: "formal-mutation", branch: "feature", env: { EVENT_NAME: "schedule", LAST_PASSED_SHA: baseSha, GH_TOKEN: "" } },
      { jobId: "formal-mutation-oracles", branch: "feature", env: { EVENT_NAME: "schedule", LAST_PASSED_SHA: baseSha, GH_TOKEN: "" } },
    ];

    for (const { jobId, branch, env } of cases) {
      const clone = join(root, `clone-${jobId}`);
      git(root, ["clone", "--filter=blob:none", "--branch", branch, `file://${origin}`, clone]);
      const before = git(clone, ["rev-list", "--objects", "--missing=print", "--no-walk", baseSha]);
      const missingOids = before
        .split("\n")
        .filter((line) => line.startsWith("?"))
        .map((line) => line.slice(1));
      expect(missingOids.length).toBeGreaterThan(0);

      const shimDir = join(root, `shim-${jobId}`);
      const logPath = join(shimDir, "git-fetch.log");
      const stdinPath = join(shimDir, "git-fetch.stdin");
      mkdirSync(shimDir, { recursive: true });
      const realGit = spawnSync("which", ["git"], { encoding: "utf8" }).stdout.trim();
      writeFileSync(
        join(shimDir, "git"),
        [
          "#!/usr/bin/env bash",
          "set -euo pipefail",
          'if [[ " $* " == *" fetch "* ]]; then',
          `  printf '%s\\n' "$@" > "${logPath}"`,
          `  cat > "${stdinPath}"`,
          `  exec "${realGit}" "$@" < "${stdinPath}"`,
          "fi",
          `exec "${realGit}" "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      );

      const hydrate = step(jobId, "Hydrate base commit blobs");
      const run = spawnSync("bash", ["--norc", "--noprofile", "-c", hydrate.run ?? ""], {
        cwd: clone,
        encoding: "utf8",
        env: { PATH: `${shimDir}:${process.env.PATH ?? ""}`, ...env, GH_TOKEN: "stub-token" },
      });
      expect(run.status, run.stderr).toBe(0);
      expect(git(clone, ["rev-list", "--objects", "--missing=print", "--no-walk", baseSha])).not.toContain("?");

      const fetchArgs = readFileSync(logPath, "utf8").trim().split("\n");
      const fetchStdin = readFileSync(stdinPath, "utf8").trim().split("\n").filter(Boolean);
      const expectedAuth = `AUTHORIZATION: basic ${Buffer.from("x-access-token:stub-token").toString("base64")}`;
      expect(fetchArgs).toContain("fetch.negotiationAlgorithm=noop");
      expect(fetchArgs).toContain(`http.https://github.com/.extraheader=${expectedAuth}`);
      expect(fetchArgs).toContain("--stdin");
      expect(fetchArgs).toContain("--filter=blob:none");
      expect(fetchArgs).toContain("--recurse-submodules=no");
      expect(fetchArgs).toContain("--no-tags");
      expect(fetchArgs).toContain("--no-write-fetch-head");
      expect(fetchArgs.filter((arg) => missingOids.includes(arg))).toEqual([]);
      expect(fetchStdin).toEqual(missingOids);

      rmSync(logPath, { force: true });
      rmSync(stdinPath, { force: true });
      git(clone, ["remote", "set-url", "origin", "file:///nonexistent-remote"]);
      expect(git(clone, ["show", `${baseSha}:judge.ts`])).toBe("export const version = 1;");
      const worktree = join(root, `wt-${jobId}`);
      git(clone, ["worktree", "add", "--quiet", "--detach", worktree, baseSha]);
      expect(readFileSync(join(worktree, "judge.ts"), "utf8")).toBe("export const version = 1;\n");
      expect(readFileSync(join(worktree, "unchanged.ts"), "utf8")).toBe("export const steady = true;\n");

      const rerun = spawnSync("bash", ["--norc", "--noprofile", "-c", hydrate.run ?? ""], {
        cwd: clone,
        encoding: "utf8",
        env: { PATH: `${shimDir}:${process.env.PATH ?? ""}`, ...env, GH_TOKEN: "stub-token" },
      });
      expect(rerun.status, rerun.stderr).toBe(0);
    }

    const formalHydrate = step("formal-mutation", "Hydrate base commit blobs").run ?? "";
    const skippedClone = join(root, "clone-formal-skip");
    git(root, ["clone", "--filter=blob:none", "--branch", "feature", `file://${origin}`, skippedClone]);
    git(skippedClone, ["remote", "set-url", "origin", "file:///nonexistent-remote"]);
    for (const env of [
      { EVENT_NAME: "workflow_dispatch", LAST_PASSED_SHA: baseSha, GH_TOKEN: "" },
      { EVENT_NAME: "schedule", LAST_PASSED_SHA: "", GH_TOKEN: "" },
      { EVENT_NAME: "schedule", LAST_PASSED_SHA: "0000000000000000000000000000000000000000", GH_TOKEN: "" },
    ]) {
      const skipped = spawnSync("bash", ["--norc", "--noprofile", "-c", formalHydrate], {
        cwd: skippedClone,
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "", ...env },
      });
      expect(skipped.status, skipped.stderr).toBe(0);
    }
  });

  it.each(["formal-mutation-oracles", "formal-mutation"])("hydrates %s before any later step can read base blobs", (jobId) => {
    const names = ci.jobs[jobId]?.steps.map((candidate) => candidate.uses?.split("@")[0] ?? candidate.name) ?? [];
    expect(names.slice(0, 2)).toEqual(["actions/checkout", "Hydrate base commit blobs"]);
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
