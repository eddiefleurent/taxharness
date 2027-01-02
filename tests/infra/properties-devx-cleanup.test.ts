import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { reportGraph, runGraph, type StepResult } from "../../scripts/verify/run-graph.js";
import { buildVerifyAllSteps, resolveMaxWorkers } from "../../scripts/verify/verify-all.js";

const REPO_ROOT = process.cwd();
const CLEANUP_SCRIPT = join(REPO_ROOT, "scripts/dev/cleanup-worktrees.sh");
const BOOTSTRAP_SCRIPT = join(REPO_ROOT, "scripts/dev/bootstrap-worktree.sh");
const PRUNE_WORKFLOW = join(REPO_ROOT, ".github/workflows/prune-branches.yml");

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
  writeFileSync(join(mainRepo, "init.txt"), "base\n");
  git(mainRepo, "add", "init.txt");
  git(mainRepo, "commit", "-m", "init");
  git(mainRepo, "push", "-u", "origin", "main");

  const createBranchWithCommit = (branch: string, file: string, push = true) => {
    git(mainRepo, "checkout", "-b", branch, "main");
    writeFileSync(join(mainRepo, file), `${branch}\n`);
    git(mainRepo, "add", file);
    git(mainRepo, "commit", "-m", branch);
    if (push) git(mainRepo, "push", "-u", "origin", branch);
    const sha = git(mainRepo, "rev-parse", "HEAD");
    git(mainRepo, "checkout", "main");
    return sha;
  };

  const gonePrSha = createBranchWithCommit("feat/gone-pr-match", "gone-pr.txt");
  createBranchWithCommit("feat/gone-unpushed", "gone-unpushed.txt");
  createBranchWithCommit("feat/dirty", "dirty.txt");
  createBranchWithCommit("feat/cwd", "cwd.txt");
  createBranchWithCommit("feat/open-pr", "open-pr.txt");
  const closedPrSha = createBranchWithCommit("feat/closed-pr", "closed-pr.txt");
  const closedExtraOldSha = createBranchWithCommit("feat/closed-pr-extra", "closed-extra.txt");
  const forkCollisionSha = createBranchWithCommit("feat/fork-collision", "fork-collision.txt");
  createBranchWithCommit("chore/orphan-gone-unpushed", "orphan-unpushed.txt");
  const orphanPrSha = createBranchWithCommit("chore/orphan-gone-pr-match", "orphan-pr.txt");
  createBranchWithCommit("chore/orphan-open-pr", "orphan-open-pr.txt");

  const cherrySha = createBranchWithCommit("feat/gone-cherry", "cherry.txt");
  git(mainRepo, "cherry-pick", cherrySha);
  git(mainRepo, "push", "origin", "main");

  createBranchWithCommit("feat/merged", "merged.txt", false);
  git(mainRepo, "merge", "--no-ff", "-m", "merge feat/merged", "feat/merged");
  git(mainRepo, "push", "origin", "main");

  createBranchWithCommit("feat/fork-open-merged", "fork-open-merged.txt", false);
  git(mainRepo, "merge", "--no-ff", "-m", "merge feat/fork-open-merged", "feat/fork-open-merged");
  git(mainRepo, "push", "origin", "main");

  git(mainRepo, "checkout", "feat/closed-pr-extra");
  writeFileSync(join(mainRepo, "closed-extra-local.txt"), "unpushed\n");
  git(mainRepo, "add", "closed-extra-local.txt");
  git(mainRepo, "commit", "-m", "unpushed local commit after PR close");
  git(mainRepo, "checkout", "main");

  for (const gone of [
    "feat/gone-pr-match",
    "feat/gone-unpushed",
    "feat/gone-cherry",
    "feat/dirty",
    "feat/cwd",
    "feat/open-pr",
    "chore/orphan-gone-unpushed",
    "chore/orphan-gone-pr-match",
    "chore/orphan-open-pr",
  ]) {
    git(remote, "branch", "-D", gone);
  }

  const openPrsJson = JSON.stringify([
    { headRefName: "feat/open-pr", isCrossRepository: false },
    { headRefName: "chore/orphan-open-pr", isCrossRepository: false },
    { headRefName: "feat/fork-open-merged", isCrossRepository: true },
  ]);
  const closedPrsJson = JSON.stringify([
    { headRefName: "feat/gone-pr-match", headRefOid: gonePrSha, isCrossRepository: false },
    { headRefName: "feat/closed-pr", headRefOid: closedPrSha, isCrossRepository: false },
    { headRefName: "feat/closed-pr-extra", headRefOid: closedExtraOldSha, isCrossRepository: false },
    { headRefName: "chore/orphan-gone-pr-match", headRefOid: orphanPrSha, isCrossRepository: false },
    { headRefName: "feat/fork-collision", headRefOid: forkCollisionSha, isCrossRepository: true },
    { headRefName: "feat/open-pr", headRefOid: "0000000000000000000000000000000000000000", isCrossRepository: false },
  ]);

  const fakeGh = join(fakeBin, "gh");
  writeFileSync(
    fakeGh,
    [
      "#!/usr/bin/env bash",
      'case "$*" in',
      '  *"--state open"*)',
      `    printf '%s\\n' '${openPrsJson}'`,
      "    ;;",
      '  *"--state closed"*)',
      `    printf '%s\\n' '${closedPrsJson}'`,
      "    ;;",
      "  *)",
      "    exit 1",
      "    ;;",
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );

  const worktrees = {
    gonePrMatch: join(root, "wt-gone-pr-match"),
    goneUnpushed: join(root, "wt-gone-unpushed"),
    goneCherry: join(root, "wt-gone-cherry"),
    dirty: join(root, "wt-dirty"),
    cwd: join(root, "wt-cwd"),
    merged: join(root, "wt-merged"),
    openPr: join(root, "wt-open-pr"),
    closedPr: join(root, "wt-closed-pr"),
    closedPrExtra: join(root, "wt-closed-pr-extra"),
    forkCollision: join(root, "wt-fork-collision"),
    forkOpenMerged: join(root, "wt-fork-open-merged"),
  };

  git(mainRepo, "worktree", "add", worktrees.gonePrMatch, "feat/gone-pr-match");
  git(mainRepo, "worktree", "add", worktrees.goneUnpushed, "feat/gone-unpushed");
  git(mainRepo, "worktree", "add", worktrees.goneCherry, "feat/gone-cherry");
  git(mainRepo, "worktree", "add", worktrees.dirty, "feat/dirty");
  git(mainRepo, "worktree", "add", worktrees.cwd, "feat/cwd");
  git(mainRepo, "worktree", "add", worktrees.merged, "feat/merged");
  git(mainRepo, "worktree", "add", worktrees.openPr, "feat/open-pr");
  git(mainRepo, "worktree", "add", worktrees.closedPr, "feat/closed-pr");
  git(mainRepo, "worktree", "add", worktrees.closedPrExtra, "feat/closed-pr-extra");
  git(mainRepo, "worktree", "add", worktrees.forkCollision, "feat/fork-collision");
  git(mainRepo, "worktree", "add", worktrees.forkOpenMerged, "feat/fork-open-merged");
  writeFileSync(join(worktrees.dirty, "uncommitted.txt"), "keep me\n");

  const localBranches = () => git(mainRepo, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n").filter(Boolean);

  return { root, remote, mainRepo, fakeBin, worktrees, localBranches };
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
  it("previews eligible removals in --dry-run without deleting worktrees or branches", () => {
    const fx = setupRepoFixture();
    const res = spawnSync("bash", [CLEANUP_SCRIPT, "--dry-run"], {
      cwd: fx.worktrees.cwd,
      encoding: "utf8",
      env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain("would remove worktree");
    expect(res.stdout).toContain("feat/gone-pr-match");
    expect(res.stdout).toContain("feat/gone-cherry");
    expect(res.stdout).toContain("feat/merged");
    expect(res.stdout).toContain("feat/closed-pr");
    expect(res.stdout).toContain("chore/orphan-gone-pr-match");
    expect(res.stdout).not.toContain(`would remove worktree ${fx.worktrees.goneUnpushed}`);
    expect(res.stdout).not.toContain(`would remove worktree ${fx.worktrees.forkCollision}`);
    for (const wt of Object.values(fx.worktrees)) {
      expect(existsSync(wt), `${wt} should remain in dry-run`).toBe(true);
    }
    expect(fx.localBranches()).toEqual(
      expect.arrayContaining(["main", "feat/gone-pr-match", "feat/gone-unpushed", "feat/closed-pr-extra", "feat/fork-collision"]),
    );
  });

  it("protects unpushed commits, fork PR collisions, main, cwd, dirty trees, and same-repo open PRs", () => {
    const fx = setupRepoFixture();
    const run = () =>
      spawnSync("bash", [CLEANUP_SCRIPT, "--skip-cwd"], {
        cwd: fx.worktrees.cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
      });

    const first = run();
    expect(first.status, first.stderr).toBe(0);

    for (const removedWt of [
      fx.worktrees.gonePrMatch,
      fx.worktrees.goneCherry,
      fx.worktrees.merged,
      fx.worktrees.closedPr,
      fx.worktrees.forkOpenMerged,
    ]) {
      expect(existsSync(removedWt), `${removedWt} should be removed`).toBe(false);
    }

    for (const keptWt of [
      fx.worktrees.cwd,
      fx.worktrees.dirty,
      fx.worktrees.openPr,
      fx.worktrees.goneUnpushed,
      fx.worktrees.closedPrExtra,
      fx.worktrees.forkCollision,
      fx.mainRepo,
    ]) {
      expect(existsSync(keptWt), `${keptWt} should be kept`).toBe(true);
    }

    const remaining = fx.localBranches();
    expect(remaining).toEqual(
      expect.arrayContaining([
        "main",
        "feat/cwd",
        "feat/dirty",
        "feat/open-pr",
        "chore/orphan-open-pr",
        "feat/gone-unpushed",
        "chore/orphan-gone-unpushed",
        "feat/closed-pr-extra",
        "feat/fork-collision",
      ]),
    );
    for (const deleted of [
      "feat/gone-pr-match",
      "feat/gone-cherry",
      "feat/merged",
      "feat/closed-pr",
      "feat/fork-open-merged",
      "chore/orphan-gone-pr-match",
    ]) {
      expect(remaining).not.toContain(deleted);
    }

    const second = run();
    expect(second.status, second.stderr).toBe(0);
    expect(second.stdout).toContain("removed 0 worktree(s), deleted 0 branch(es)");
  });

  it("removes and deletes a closed-PR branch matched at index 0 of 600 closed PRs with regex/glob metacharacters", () => {
    const fx = setupRepoFixture();
    const branch = "fix/a.b+c";
    const wt = join(fx.root, "wt-special");
    git(fx.mainRepo, "checkout", "-b", branch, "main");
    writeFileSync(join(fx.mainRepo, "special.txt"), "special\n");
    git(fx.mainRepo, "add", "special.txt");
    git(fx.mainRepo, "commit", "-m", "special branch");
    const sha = git(fx.mainRepo, "rev-parse", "HEAD");
    git(fx.mainRepo, "checkout", "main");
    git(fx.mainRepo, "worktree", "add", wt, branch);
    const wtReal = realpathSync(wt);

    const closedPrs = [
      { headRefName: branch, headRefOid: sha, isCrossRepository: false },
      ...Array.from({ length: 600 }, (_, i) => ({
        headRefName: `closed/filler-${"x".repeat(160)}-${i}`,
        headRefOid: "0000000000000000000000000000000000000000",
        isCrossRepository: false,
      })),
    ];
    writeFileSync(
      join(fx.fakeBin, "gh"),
      [
        "#!/usr/bin/env bash",
        'case "$*" in',
        "  *\"--state open\"*) printf '%s\\n' '[]' ;;",
        `  *"--state closed"*) printf '%s\\n' '${JSON.stringify(closedPrs)}' ;;`,
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const res = spawnSync("bash", [CLEANUP_SCRIPT, "--skip-cwd"], {
      cwd: fx.worktrees.cwd,
      encoding: "utf8",
      env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`removed worktree ${wtReal} (${branch}: pr-closed)`);
    expect(res.stdout).toContain(`deleted branch ${branch} (pr-closed)`);
    expect(existsSync(wt)).toBe(false);
    expect(fx.localBranches()).not.toContain(branch);
  });

  it("cleans merged/cherry-equivalent [gone] branches offline while protecting unmerged [gone] commits", () => {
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
    expect(existsSync(fx.worktrees.goneCherry)).toBe(false);
    expect(existsSync(fx.worktrees.merged)).toBe(false);
    expect(existsSync(fx.worktrees.goneUnpushed)).toBe(true);
    expect(existsSync(fx.worktrees.gonePrMatch)).toBe(true);
    expect(existsSync(fx.worktrees.dirty)).toBe(true);
    expect(existsSync(fx.worktrees.closedPr)).toBe(true);
    expect(fx.localBranches()).toContain("feat/gone-unpushed");
    expect(fx.localBranches()).toContain("chore/orphan-gone-unpushed");
    expect(fx.localBranches()).not.toContain("feat/gone-cherry");
  });

  it("never removes T3-managed worktrees or t3/* branches even when clean at origin/main", () => {
    const fx = setupRepoFixture();
    const t3BranchWt = join(fx.root, "wt-t3-branch");
    const t3PathWt = join(fx.root, ".t3", "worktrees", "taxharness", "wt-t3-path");
    git(fx.mainRepo, "worktree", "add", "-b", "t3/fresh-research", t3BranchWt, "origin/main");
    git(fx.mainRepo, "worktree", "add", "-b", "feat/in-t3-dir", t3PathWt, "origin/main");
    git(fx.mainRepo, "branch", "t3/orphan-at-main", "origin/main");
    const res = spawnSync("bash", [CLEANUP_SCRIPT, "--skip-cwd"], {
      cwd: fx.worktrees.cwd,
      encoding: "utf8",
      env: { ...process.env, PATH: `${fx.fakeBin}:${process.env.PATH ?? ""}` },
    });
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain(`skip worktree ${realpathSync(t3BranchWt)} (t3/fresh-research): managed by t3`);
    expect(res.stdout).toContain(`skip worktree ${realpathSync(t3PathWt)} (feat/in-t3-dir): managed by t3`);
    expect(existsSync(t3BranchWt)).toBe(true);
    expect(existsSync(t3PathWt)).toBe(true);
    expect(existsSync(fx.worktrees.merged)).toBe(false);
    expect(fx.localBranches()).toEqual(expect.arrayContaining(["t3/fresh-research", "feat/in-t3-dir", "t3/orphan-at-main"]));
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

describe("prune-branches.yml workflow logic", () => {
  it("skips replacement branches with mismatched SHAs and continues deleting after a rejected branch", () => {
    const workflow = parse(readFileSync(PRUNE_WORKFLOW, "utf8")) as { jobs: { prune: { steps: Array<{ run: string }> } } };
    const runBlock = workflow.jobs.prune.steps[0]?.run ?? "";
    const pythonScript = runBlock.split("<<'PY'\n")[1]?.split("\nPY")[0] ?? "";
    expect(pythonScript.length).toBeGreaterThan(0);

    const root = makeTempDir("taxharness-prune-wf-");
    const fakeBin = join(root, "bin");
    const deletedLog = join(root, "deleted.log");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(deletedLog, "");

    const oldUpdated = "2020-01-01T00:00:00Z";
    const recentUpdated = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const repo = "owner/repo";

    const branches = [
      { name: "a-rejected", commit: { sha: "sha-rejected" } },
      { name: "b-reused", commit: { sha: "sha-new-replacement" } },
      { name: "c-stale", commit: { sha: "sha-stale" } },
      { name: "d-recent", commit: { sha: "sha-recent" } },
      { name: "e-open", commit: { sha: "sha-open" } },
      { name: "stitch/pr-assets", commit: { sha: "sha-assets" } },
    ];
    const openPrs = [{ head: { ref: "e-open" } }];
    const closedPrs = [
      { number: 1, merged_at: null, updated_at: oldUpdated, head: { ref: "a-rejected", sha: "sha-rejected", repo: { full_name: repo } } },
      { number: 2, merged_at: null, updated_at: oldUpdated, head: { ref: "b-reused", sha: "sha-old-pr", repo: { full_name: repo } } },
      { number: 3, merged_at: null, updated_at: oldUpdated, head: { ref: "c-stale", sha: "sha-stale", repo: { full_name: repo } } },
      { number: 4, merged_at: null, updated_at: recentUpdated, head: { ref: "d-recent", sha: "sha-recent", repo: { full_name: repo } } },
      { number: 5, merged_at: null, updated_at: oldUpdated, head: { ref: "e-open", sha: "sha-open", repo: { full_name: repo } } },
      {
        number: 6,
        merged_at: null,
        updated_at: oldUpdated,
        head: { ref: "stitch/pr-assets", sha: "sha-assets", repo: { full_name: repo } },
      },
    ];

    writeFileSync(join(root, "branches.json"), JSON.stringify([branches]));
    writeFileSync(join(root, "open.json"), JSON.stringify([openPrs]));
    writeFileSync(join(root, "closed.json"), JSON.stringify([closedPrs]));
    writeFileSync(
      join(fakeBin, "gh"),
      [
        "#!/usr/bin/env bash",
        'if [ "$2" = "-X" ] && [ "$3" = "DELETE" ]; then',
        `  printf '%s\\n' "$4" >> "${deletedLog}"`,
        '  if [[ "$4" == *"a-rejected" ]]; then',
        '    echo "ruleset rejected deletion" >&2',
        "    exit 1",
        "  fi",
        "  exit 0",
        "fi",
        'case "$*" in',
        `  *"/branches?"*) cat "${join(root, "branches.json")}" ;;`,
        `  *"state=open"*) cat "${join(root, "open.json")}" ;;`,
        `  *"state=closed"*) cat "${join(root, "closed.json")}" ;;`,
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
      { mode: 0o755 },
    );

    const res = spawnSync("python3", ["-c", pythonScript], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}`, REPOSITORY: repo, DEFAULT_BRANCH: "main", DRY_RUN: "false" },
    });
    expect(res.status).toBe(1);
    const attempted = readFileSync(deletedLog, "utf8").trim().split("\n").filter(Boolean);
    expect(attempted).toEqual([`/repos/${repo}/git/refs/heads/a-rejected`, `/repos/${repo}/git/refs/heads/c-stale`]);
    expect(res.stdout).toContain("deleted=1 skipped_recent=1 skipped_sha_mismatch=1 failed=1");
    expect(res.stderr).toContain("failed branches: a-rejected");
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

  it("reports a sibling that already exited non-zero while close was pending as FAIL and reaps its descendant", async () => {
    const syncDir = makeTempDir("taxharness-graph-sync-");
    const marker = join(syncDir, "exited.marker");
    const started = Date.now();
    const results = await runGraph(
      [
        {
          name: "root-fail",
          cmd: [
            "bun",
            "-e",
            "import { existsSync } from 'node:fs'; const marker = process.env.SYNC_MARKER ?? ''; const wait = () => { if (existsSync(marker)) { setTimeout(() => { console.error('FIRST_FAIL'); process.exit(1); }, 30); } else { setTimeout(wait, 5); } }; wait();",
          ],
          env: { SYNC_MARKER: marker },
        },
        {
          name: "pending-close-fail",
          cmd: [
            "bun",
            "-e",
            "import { spawn } from 'node:child_process'; import { writeFileSync } from 'node:fs'; console.error('SECOND_FAIL'); spawn('bun', ['-e', 'setTimeout(() => {}, 15000)'], { stdio: 'inherit' }).unref(); writeFileSync(process.env.SYNC_MARKER ?? '', '1'); process.exit(1);",
          ],
          env: { SYNC_MARKER: marker },
        },
        { name: "slow-sibling", cmd: ["bun", "-e", "setTimeout(() => process.exit(0), 15000);"] },
      ],
      { maxConcurrency: 3 },
    );

    expect(Date.now() - started).toBeLessThan(5000);
    const byName = new Map(results.map((r) => [r.name, r]));
    expect(byName.get("root-fail")?.rootFailure).toBe(true);
    expect(byName.get("pending-close-fail")?.aborted).toBeUndefined();
    expect(byName.get("slow-sibling")?.aborted).toBe(true);

    const captured = captureConsole(() => reportGraph("close-race", results, 250));
    expect(captured.ok).toBe(false);
    expect(captured.stdout).toMatch(/FAIL\s+root-fail/);
    expect(captured.stdout).toMatch(/FAIL\s+pending-close-fail/);
    expect(captured.stdout).toMatch(/CANCEL\s+slow-sibling/);
    expect(captured.stderr).toContain("FIRST_FAIL");
    expect(captured.stderr).toContain("SECOND_FAIL");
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
