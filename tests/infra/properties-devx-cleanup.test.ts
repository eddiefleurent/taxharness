import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { reportGraph, runGraph, type StepResult } from "../../scripts/verify/run-graph.js";
import { buildVerifyAllSteps, resolveMaxWorkers } from "../../scripts/verify/verify-all.js";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const CLEANUP_SCRIPT = join(REPO_ROOT, "scripts/dev/cleanup-worktrees.sh");
const BOOTSTRAP_SCRIPT = join(REPO_ROOT, "scripts/dev/bootstrap-worktree.sh");

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout.trim();
}

function which(tool: string): string {
  const res = spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" });
  if (res.status !== 0 || !res.stdout.trim()) throw new Error(`missing tool: ${tool}`);
  return res.stdout.trim();
}

function setupRepoFixture() {
  const root = makeTempDir("taxharness-cleanup-");
  const remote = join(root, "origin.git");
  const mainRepo = join(root, "main");
  const fakeBin = join(root, "fake-bin");
  mkdirSync(remote, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });

  git(remote, "init", "--bare", "-b", "main");
  git(root, "clone", remote, mainRepo);
  git(mainRepo, "config", "user.name", "Test User");
  git(mainRepo, "config", "user.email", "test@example.com");
  writeFileSync(join(mainRepo, "README.md"), "base\n");
  git(mainRepo, "add", "README.md");
  git(mainRepo, "commit", "-m", "init");
  git(mainRepo, "push", "-u", "origin", "main");

  const fakeGh = join(fakeBin, "gh");
  writeFileSync(
    fakeGh,
    [
      "#!/usr/bin/env bash",
      'case "$*" in',
      '  *"--state open"*)',
      '    printf \'[{"headRefName":"feat/open-pr"},{"headRefName":"chore/orphan-open-pr"}]\\n\'',
      "    ;;",
      '  *"--state closed"*)',
      '    printf \'[{"headRefName":"feat/closed-pr"},{"headRefName":"feat/open-pr"}]\\n\'',
      "    ;;",
      "  *)",
      "    exit 1",
      "    ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  const createBranchWithCommit = (branch: string, file: string, push = true) => {
    git(mainRepo, "checkout", "-b", branch, "main");
    writeFileSync(join(mainRepo, file), `${branch}\n`);
    git(mainRepo, "add", file);
    git(mainRepo, "commit", "-m", branch);
    if (push) git(mainRepo, "push", "-u", "origin", branch);
    git(mainRepo, "checkout", "main");
  };

  createBranchWithCommit("feat/gone", "gone.txt");
  createBranchWithCommit("feat/dirty", "dirty.txt");
  createBranchWithCommit("feat/cwd", "cwd.txt");
  createBranchWithCommit("feat/open-pr", "open-pr.txt");
  createBranchWithCommit("feat/closed-pr", "closed-pr.txt");
  createBranchWithCommit("chore/orphan-gone", "orphan-gone.txt");
  createBranchWithCommit("chore/orphan-open-pr", "orphan-open-pr.txt");

  createBranchWithCommit("feat/merged", "merged.txt", false);
  git(mainRepo, "merge", "--no-ff", "-m", "merge feat/merged", "feat/merged");
  git(mainRepo, "push", "origin", "main");

  for (const gone of ["feat/gone", "feat/dirty", "feat/cwd", "feat/open-pr", "chore/orphan-gone", "chore/orphan-open-pr"]) {
    git(remote, "branch", "-D", gone);
  }

  const wtGone = join(root, "wt-gone");
  const wtDirty = join(root, "wt-dirty");
  const wtCwd = join(root, "wt-cwd");
  const wtMerged = join(root, "wt-merged");
  const wtOpenPr = join(root, "wt-open-pr");
  const wtClosedPr = join(root, "wt-closed-pr");

  git(mainRepo, "worktree", "add", wtGone, "feat/gone");
  git(mainRepo, "worktree", "add", wtDirty, "feat/dirty");
  git(mainRepo, "worktree", "add", wtCwd, "feat/cwd");
  git(mainRepo, "worktree", "add", wtMerged, "feat/merged");
  git(mainRepo, "worktree", "add", wtOpenPr, "feat/open-pr");
  git(mainRepo, "worktree", "add", wtClosedPr, "feat/closed-pr");
  writeFileSync(join(wtDirty, "uncommitted.txt"), "keep me\n");

  const localBranches = () => git(mainRepo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean);

  return { root, remote, mainRepo, fakeBin, wtGone, wtDirty, wtCwd, wtMerged, wtOpenPr, wtClosedPr, localBranches };
}

function captureConsole(fn: () => boolean): { ok: boolean; stdout: string; stderr: string } {
  const out: string[] = [];
  const err: string[] = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args: unknown[]) => out.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => err.push(args.map(String).join(" "));
  try {
    const ok = fn();
    return { ok, stdout: out.join("\n"), stderr: err.join("\n") };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

describe("cleanup-worktrees.sh", () => {
  it("previews removals in --dry-run without deleting worktrees or branches", () => {
    const fx = setupRepoFixture();
    const res = spawnSync("bash", [CLEANUP_SCRIPT, "--dry-run"], {
      cwd: fx.wtCwd,
      encoding: "utf8",
      env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("would remove worktree");
    expect(res.stdout).toContain("feat/gone");
    expect(res.stdout).toContain("feat/merged");
    expect(res.stdout).toContain("feat/closed-pr");
    expect(res.stdout).toContain("chore/orphan-gone");
    for (const wt of [fx.wtGone, fx.wtDirty, fx.wtCwd, fx.wtMerged, fx.wtOpenPr, fx.wtClosedPr]) {
      expect(existsSync(wt), `${wt} should remain in dry-run`).toBe(true);
    }
    expect(fx.localBranches()).toEqual(
      expect.arrayContaining([
        "main",
        "feat/gone",
        "feat/dirty",
        "feat/cwd",
        "feat/merged",
        "feat/open-pr",
        "feat/closed-pr",
        "chore/orphan-gone",
        "chore/orphan-open-pr",
      ]),
    );
  });

  it("removes eligible clean worktrees and branches while protecting main, cwd, dirty trees, and open PRs", () => {
    const fx = setupRepoFixture();
    const run = () =>
      spawnSync("bash", [CLEANUP_SCRIPT, "--skip-cwd"], {
        cwd: fx.wtCwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
      });

    const first = run();
    expect(first.status, first.stderr).toBe(0);
    expect(existsSync(fx.wtGone)).toBe(false);
    expect(existsSync(fx.wtMerged)).toBe(false);
    expect(existsSync(fx.wtClosedPr)).toBe(false);
    expect(existsSync(fx.wtCwd)).toBe(true);
    expect(existsSync(fx.wtDirty)).toBe(true);
    expect(existsSync(fx.wtOpenPr)).toBe(true);
    expect(existsSync(fx.mainRepo)).toBe(true);

    const remaining = fx.localBranches();
    expect(remaining).toEqual(expect.arrayContaining(["main", "feat/cwd", "feat/dirty", "feat/open-pr", "chore/orphan-open-pr"]));
    expect(remaining).not.toContain("feat/gone");
    expect(remaining).not.toContain("feat/merged");
    expect(remaining).not.toContain("feat/closed-pr");
    expect(remaining).not.toContain("chore/orphan-gone");

    const second = run();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain("removed 0 worktree(s), deleted 0 branch(es)");
  });

  it("falls back to cleaning clean [gone] branches when gh is unavailable", () => {
    const fx = setupRepoFixture();
    const noGhBin = makeTempDir("taxharness-nogh-");
    for (const tool of ["bash", "git", "python3", "grep", "dirname", "pwd"]) {
      symlinkSync(which(tool), join(noGhBin, tool));
    }
    const res = spawnSync(join(noGhBin, "bash"), [CLEANUP_SCRIPT], {
      cwd: fx.mainRepo,
      encoding: "utf8",
      env: { PATH: noGhBin, HOME: fx.root },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stderr).toContain("gh unavailable");
    expect(existsSync(fx.wtGone)).toBe(false);
    expect(existsSync(fx.wtCwd)).toBe(false);
    expect(existsSync(fx.wtDirty)).toBe(true);
    expect(existsSync(fx.wtClosedPr)).toBe(true);
    expect(fx.localBranches()).not.toContain("chore/orphan-gone");
    expect(fx.localBranches()).toContain("feat/dirty");
    expect(fx.localBranches()).toContain("feat/closed-pr");
  });

  it("sets fetch.prune true when bootstrapping a linked worktree", () => {
    const root = makeTempDir("taxharness-bootstrap-");
    const mainRepo = join(root, "main");
    const wt = join(root, "wt");
    mkdirSync(mainRepo, { recursive: true });
    git(mainRepo, "init", "-b", "main");
    git(mainRepo, "config", "user.name", "Test User");
    git(mainRepo, "config", "user.email", "test@example.com");
    writeFileSync(join(mainRepo, "bun.lock"), "{}\n");
    git(mainRepo, "add", "bun.lock");
    git(mainRepo, "commit", "-m", "init");
    git(mainRepo, "worktree", "add", wt, "-b", "feat/bootstrap");
    mkdirSync(join(wt, "node_modules"), { recursive: true });

    const res = spawnSync("bash", [BOOTSTRAP_SCRIPT], { cwd: wt, encoding: "utf8" });
    expect(res.status, res.stderr).toBe(0);
    expect(git(wt, "config", "--get", "fetch.prune")).toBe("true");
    expect(git(wt, "config", "--get", "core.hooksPath")).toBe(".githooks");
  });
});

describe("run-graph root-cause failure reporting", () => {
  it("records the triggering failed step and reports SIGTERM-aborted siblings as CANCEL", async () => {
    const results = await runGraph(
      [
        { name: "root-fail", cmd: ["bun", "-e", "setTimeout(() => { console.error('ROOT_BOOM'); process.exit(1); }, 80);"] },
        { name: "slow-sibling", cmd: ["bun", "-e", "console.error('SIBLING_NOISE'); setTimeout(() => process.exit(0), 15000);"] },
        {
          name: "trapping-sibling",
          cmd: [
            "bun",
            "-e",
            "process.on('SIGTERM', () => { console.error('TRAPPED_TERM'); process.exit(143); }); setTimeout(() => process.exit(0), 15000);",
          ],
        },
        { name: "dependent", cmd: ["bun", "-e", "process.exit(0);"], after: ["root-fail"] },
      ],
      { maxConcurrency: 4 },
    );

    const byName = new Map(results.map((r) => [r.name, r]));
    expect(byName.get("root-fail")?.rootFailure).toBe(true);
    expect(byName.get("root-fail")?.aborted).toBeUndefined();
    expect(byName.get("slow-sibling")?.aborted).toBe(true);
    expect(byName.get("trapping-sibling")?.aborted).toBe(true);
    expect(byName.get("dependent")?.skipped).toBe(true);

    const captured = captureConsole(() => reportGraph("test-graph", results, 200));
    expect(captured.ok).toBe(false);
    expect(captured.stdout).toMatch(/FAIL\s+root-fail/);
    expect(captured.stdout).toMatch(/CANCEL\s+slow-sibling/);
    expect(captured.stdout).toMatch(/CANCEL\s+trapping-sibling/);
    expect(captured.stdout).toMatch(/SKIP\s+dependent/);
    expect(captured.stderr).toContain("--- root-fail output ---");
    expect(captured.stderr).toContain("ROOT_BOOM");
    expect(captured.stderr).not.toContain("--- slow-sibling output ---");
    expect(captured.stderr).not.toContain("--- trapping-sibling output ---");
    expect(captured.stderr).toContain("Cancelled 2 sibling step(s) after root-fail failed");
  });

  it("never blames an earlier-ending SIGTERM step when a non-aborted failure exists", () => {
    const synthetic: StepResult[] = [
      { name: "term-sibling", code: 1, startMs: 0, ms: 50, output: "killed", signal: "SIGTERM" },
      { name: "real-failure", code: 1, startMs: 0, ms: 100, output: "REAL_CAUSE" },
      { name: "ok-step", code: 0, startMs: 0, ms: 40, output: "" },
    ];
    const captured = captureConsole(() => reportGraph("synthetic", synthetic, 100));
    expect(captured.ok).toBe(false);
    expect(captured.stdout).toMatch(/CANCEL\s+term-sibling/);
    expect(captured.stdout).toMatch(/FAIL\s+real-failure/);
    expect(captured.stderr).toContain("--- real-failure output ---");
    expect(captured.stderr).toContain("REAL_CAUSE");
    expect(captured.stderr).not.toContain("--- term-sibling output ---");
  });
});

describe("verify-all TAXHARNESS_MAX_WORKERS handling", () => {
  it.each([
    [undefined, 8, 8],
    ["", 8, 8],
    ["0", 8, 8],
    ["-3", 8, 8],
    ["2.5", 8, 8],
    ["many", 8, 8],
    ["1", 8, 1],
    ["3", 8, 3],
    [" 2 ", 8, 2],
    ["32", 4, 4],
    ["2", 0, 1],
  ])("resolves TAXHARNESS_MAX_WORKERS=%j with cores=%d to %d", (raw, cores, expected) => {
    expect(resolveMaxWorkers({ TAXHARNESS_MAX_WORKERS: raw }, cores)).toBe(expected);
  });

  it("passes the resolved worker limit to isolated and shared test steps", () => {
    const steps = buildVerifyAllSteps(3);
    expect(steps.find((s) => s.name === "tests:isolated")?.cmd).toContain("--maxWorkers=3");
    expect(steps.find((s) => s.name === "tests:shared+golden")?.cmd).toContain("--maxWorkers=3");
  });
});
