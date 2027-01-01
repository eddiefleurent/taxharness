import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

const ROOT = process.cwd();
const PRE_COMMIT_HOOK = join(ROOT, ".githooks/pre-commit");
const tempDirs: string[] = [];
let sharedRepoDir = "";
let sharedBinDir = "";
let sharedLogFile = "";

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runIn(cwd: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env) {
  return spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
}

function writeExecutable(path: string, content: string): void {
  writeFileSync(path, content, "utf8");
  chmodSync(path, 0o755);
}

beforeAll(() => {
  sharedRepoDir = mkdtempSync(join(tmpdir(), "taxharness-precommit-repo-"));
  sharedBinDir = mkdtempSync(join(tmpdir(), "taxharness-precommit-bin-"));
  sharedLogFile = join(sharedRepoDir, "invocations.log");

  const init = runIn(sharedRepoDir, "git", ["init", "-q"]);
  expect(init.status).toBe(0);
  expect(runIn(sharedRepoDir, "git", ["config", "user.email", "test@example.com"]).status).toBe(0);
  expect(runIn(sharedRepoDir, "git", ["config", "user.name", "Test User"]).status).toBe(0);

  writeFileSync(join(sharedRepoDir, "seed.txt"), "seed\n", "utf8");
  expect(runIn(sharedRepoDir, "git", ["add", "seed.txt"]).status).toBe(0);
  expect(runIn(sharedRepoDir, "git", ["commit", "-q", "-m", "seed"]).status).toBe(0);

  writeExecutable(join(sharedBinDir, "bunx"), `#!/usr/bin/env bash\nprintf 'bunx %s\\n' "$*" >> "${sharedLogFile}"\n`);
  writeExecutable(join(sharedBinDir, "make"), `#!/usr/bin/env bash\nprintf 'make %s\\n' "$*" >> "${sharedLogFile}"\n`);
});

afterAll(() => {
  if (sharedRepoDir) rmSync(sharedRepoDir, { recursive: true, force: true });
  if (sharedBinDir) rmSync(sharedBinDir, { recursive: true, force: true });
});

function runPreCommitWithStagedFiles(files: string[], options: { installRuffInVenv?: boolean } = {}): { calls: string[]; stderr: string } {
  expect(runIn(sharedRepoDir, "git", ["reset", "--hard", "-q", "HEAD"]).status).toBe(0);
  expect(runIn(sharedRepoDir, "git", ["clean", "-fdx", "-q"]).status).toBe(0);
  rmSync(join(sharedRepoDir, ".local"), { recursive: true, force: true });
  rmSync(sharedLogFile, { force: true });

  for (const relPath of files) {
    const absPath = join(sharedRepoDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, "# staged change\n", "utf8");
  }
  expect(runIn(sharedRepoDir, "git", ["add", ...files]).status).toBe(0);

  if (options.installRuffInVenv) {
    const ruffDir = join(sharedRepoDir, ".local", "share", "taxharness", "ruff-venv", "bin");
    mkdirSync(ruffDir, { recursive: true });
    writeExecutable(join(ruffDir, "ruff"), '#!/usr/bin/env bash\necho "ruff 0.15.1"\n');
  }

  const result = runIn(sharedRepoDir, "bash", [PRE_COMMIT_HOOK], {
    ...process.env,
    RUFF_VENV: "",
    HOME: sharedRepoDir,
    PATH: `${sharedBinDir}:/usr/bin:/bin`,
  });
  expect(result.status, result.stderr).toBe(0);

  return { calls: readFileSync(sharedLogFile, "utf8").trim().split("\n"), stderr: result.stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("pre-commit Python lint scoping and pinned Ruff guard", () => {
  it("fails closed with exit code 1 and pinned install instructions when ruff is missing", () => {
    const result = runIn(ROOT, "make", ["lint-python", "RUFF=/nonexistent/taxharness-ruff"]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).not.toContain("Error 127");
    expect(result.stderr).toContain("0.15.1");
    expect(result.stderr).toContain("make install-ruff");
  });

  it("skips make lint-python when only non-Python files are staged", () => {
    const { calls } = runPreCommitWithStagedFiles(["README.md", "src/example.ts"]);
    expect(calls).toEqual([
      "make secret-scan-staged",
      "bunx biome check --staged --error-on-warnings --no-errors-on-unmatched",
      "make typecheck",
      "make lint-comments",
      "make lint-filesize",
      "make lint-exports",
      "bunx vitest run --reporter=dot tests/infra/structural-invariants.test.ts",
    ]);
  });

  it("skips make lint-python when a Python file outside scripts/ and formal/ is staged", () => {
    const { calls } = runPreCommitWithStagedFiles(["docs/example.py"]);
    expect(calls).not.toContain("make lint-python");
  });

  it("skips make lint-python with a note when Python files are staged and ruff is not installed", () => {
    const { calls, stderr } = runPreCommitWithStagedFiles(["scripts/demo.py"]);
    expect(calls).not.toContain("make lint-python");
    expect(stderr).toContain("skipping make lint-python");
    expect(stderr).toContain("make install-ruff");
  });

  it("fails closed when ruff reports a mismatched version", () => {
    const binDir = makeTempDir("taxharness-ruff-mismatch-");
    const fakeRuff = join(binDir, "ruff");
    writeExecutable(
      fakeRuff,
      '#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo "ruff 0.9.0"; else echo "should-not-run-check"; fi\n',
    );
    const result = runIn(ROOT, "make", ["lint-python", `RUFF=${fakeRuff}`]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Error 1");
    expect(result.stderr).toContain("0.15.1");
    expect(result.stderr).toContain("ruff 0.9.0");
    expect(result.stderr).toContain("make install-ruff");
    expect(result.stdout).not.toContain("should-not-run-check");
  });

  it("prefers the managed RUFF_VENV ruff over a mismatched ruff on PATH", () => {
    const venvDir = makeTempDir("taxharness-ruff-venv-");
    const pathBinDir = makeTempDir("taxharness-ruff-path-");
    const managedBinDir = join(venvDir, "bin");
    mkdirSync(managedBinDir, { recursive: true });
    writeExecutable(
      join(managedBinDir, "ruff"),
      '#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo "ruff 0.15.1"; else echo "managed-ruff-used $*"; fi\n',
    );
    writeExecutable(
      join(pathBinDir, "ruff"),
      '#!/usr/bin/env bash\nif [ "$1" = "--version" ]; then echo "ruff 0.9.0"; else echo "path-ruff-used $*"; fi\n',
    );
    const result = runIn(ROOT, "make", ["lint-python", `RUFF_VENV=${venvDir}`], {
      ...process.env,
      PATH: `${pathBinDir}:${process.env.PATH ?? ""}`,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("managed-ruff-used");
    expect(result.stdout).not.toContain("path-ruff-used");
  });

  it("does not overwrite a pre-existing ~/.local/bin/ruff when installing Ruff", () => {
    const homeDir = makeTempDir("taxharness-ruff-home-");
    const stubBinDir = makeTempDir("taxharness-ruff-stub-bin-");
    const venvDir = join(homeDir, "ruff-venv");
    const userBinDir = join(homeDir, ".local", "bin");
    mkdirSync(userBinDir, { recursive: true });
    const preExisting = join(userBinDir, "ruff");
    writeExecutable(preExisting, '#!/usr/bin/env bash\necho "user-ruff-sentinel"\n');
    writeExecutable(
      join(stubBinDir, "python3"),
      `#!/usr/bin/env bash\nvenv="$3"\nmkdir -p "$venv/bin"\nprintf '#!/usr/bin/env bash\\nexit 0\\n' > "$venv/bin/pip"\nprintf '#!/usr/bin/env bash\\necho "ruff 0.15.1"\\n' > "$venv/bin/ruff"\nchmod +x "$venv/bin/pip" "$venv/bin/ruff"\n`,
    );
    const result = runIn(ROOT, "make", ["install-ruff", `RUFF_VENV=${venvDir}`], {
      ...process.env,
      HOME: homeDir,
      PATH: `${stubBinDir}:${process.env.PATH ?? ""}`,
    });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(preExisting, "utf8")).toContain("user-ruff-sentinel");
    expect(readFileSync(join(venvDir, "bin", "ruff"), "utf8")).toContain("ruff 0.15.1");
    expect(result.stdout).toContain(`installed ruff 0.15.1 at ${venvDir}/bin/ruff`);
  });

  it.each([
    "scripts/demo.py",
    "scripts/e2e/demo.py",
    "scripts/demo.pyi",
    "scripts/e2e/demo.pyi",
    "scripts/notebook.ipynb",
    "scripts/e2e/notebook.ipynb",
    "formal/demo.py",
    "formal/z3/demo.py",
    "formal/demo.pyi",
    "formal/z3/demo.pyi",
    "formal/notebook.ipynb",
    "formal/z3/notebook.ipynb",
    "pyproject.toml",
  ])("runs make lint-python when %s is staged and ruff is installed", (stagedFile) => {
    const { calls } = runPreCommitWithStagedFiles([stagedFile], { installRuffInVenv: true });
    expect(calls).toEqual([
      "make secret-scan-staged",
      "bunx biome check --staged --error-on-warnings --no-errors-on-unmatched",
      "make lint-python",
      "make typecheck",
      "make lint-comments",
      "make lint-filesize",
      "make lint-exports",
      "bunx vitest run --reporter=dot tests/infra/structural-invariants.test.ts",
    ]);
  });

  it("keeps Makefile RUFF_VERSION pinned to 0.15.1 and delegates CI installation to make install-ruff", () => {
    const makefile = readFileSync(join(ROOT, "Makefile"), "utf8");
    const ciWorkflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
    expect(makefile).toMatch(/^RUFF_VERSION := 0\.15\.1$/m);
    expect(makefile).not.toContain("RUFF_BIN_DIR");
    expect(makefile).not.toContain("ln -sf");
    expect(ciWorkflow).toMatch(/make install-ruff RUFF_VENV="\$RUNNER_TEMP\/taxharness-ruff"/);
    expect(ciWorkflow).not.toContain("RUFF_BIN_DIR");
    expect(ciWorkflow).toContain('make check-static RUFF="$RUNNER_TEMP/taxharness-ruff/bin/ruff"');
  });
});
