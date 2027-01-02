import { execFile, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { MUTATION_TARGETS } from "../../formal/mutation/mutation-targets.ts";

export const ROOT = process.cwd();
export const RULES_CLI = "formal/mutation/check-mutation-rules.ts";
export const LIMITS = "formal/mutation/mutation-limits.ts";
export const RULES = "formal/mutation/mutation-rules.ts";
export const GUARD = "tests/infra/properties-mutation-rules.test.ts";
export const PR_PLAN_GUARD = "tests/infra/properties-pr-plan.test.ts";
export const PR_LANES_GUARD = "tests/infra/properties-pr-check-lanes.test.ts";
export const PR_PLAN = "scripts/verify/pr-plan.ts";
export const PR_LANES = "scripts/verify/pr-check-lanes.ts";

export const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_DIR: undefined,
  GIT_INDEX_FILE: undefined,
  GIT_WORK_TREE: undefined,
};

export function runProcess(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, encoding: "utf8", env }, (error, stdout, stderr) => {
      const status = error === null ? 0 : typeof error.code === "number" ? error.code : null;
      resolve({ status, output: `${stdout}\n${stderr}` });
    });
  });
}

export class Repo {
  readonly dir = mkdtempSync(path.join(tmpdir(), "th-rules-"));

  constructor(directories: string[]) {
    directories.push(this.dir);
  }

  git(...args: string[]): string {
    const run = spawnSync("git", args, { cwd: this.dir, encoding: "utf8", env: GIT_ENV });
    if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`);
    return run.stdout.trim();
  }

  write(file: string, text: string): void {
    mkdirSync(path.dirname(path.join(this.dir, file)), { recursive: true });
    writeFileSync(path.join(this.dir, file), text);
  }

  commit(message: string): void {
    this.git("add", "-A");
    this.git("commit", "-q", "--no-verify", "-m", message);
  }

  change(edits: Readonly<Record<string, (text: string) => string>>): void {
    this.git("checkout", "-q", "--detach", "base");
    for (const [file, edit] of Object.entries(edits)) {
      const before = readFileSync(path.join(this.dir, file), "utf8");
      const after = edit(before);
      expect(after, `${file} must change`).not.toBe(before);
      this.write(file, after);
    }
    this.git("commit", "-q", "--no-verify", "-am", "change");
  }

  runAsync(script: string, ...extra: string[]): Promise<{ status: number | null; output: string }> {
    const env = { ...GIT_ENV, TAXHARNESS_MAIN_JUDGE: undefined };
    return runProcess("bun", [script, "--base", "base", ...extra], this.dir, env);
  }
}

const DEFAULT_TEST = 'import { expect, it } from "vitest";\nit("passes", () => {\n  expect(true).toBe(true);\n});\n';

export interface TemplateGuardTests {
  readonly guard?: string;
  readonly prPlan?: string;
  readonly prLanes?: string;
}

export const raiseProbeCeiling = (text: string): string => text.replace(/("src\/tax\/core\/tapers\.ts": )0/, "$11");

export const blindRules = (text: string): string =>
  text.replace(/(export function compareRules\([^)]*\): string\[\] \{)/, "$1\n  if (main !== undefined) return [];");

export function createMutationRulesTemplate(directories: string[], guardTests: TemplateGuardTests = {}): Repo {
  const template = new Repo(directories);
  for (const entry of [
    ".bun-version",
    "formal/mutation",
    "scripts/verify",
    "package.json",
    "tsconfig.json",
    "vite.config.ts",
    "vitest-projects.ts",
  ]) {
    cpSync(path.join(ROOT, entry), path.join(template.dir, entry), { recursive: true });
  }
  template.write(
    "vitest.config.ts",
    'export default { cacheDir: ".cache/vitest", test: { fsModuleCachePath: ".cache/vitest-modules", include: ["tests/**/*.test.ts"] } };\n',
  );
  for (const entry of new Set(MUTATION_TARGETS.map((target) => target.rel.split("/").slice(0, 2).join("/")))) {
    const targetPath = path.join(template.dir, entry);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    symlinkSync(path.join(ROOT, entry), targetPath, "dir");
  }
  for (const entry of ["config", "formal/z3"]) {
    symlinkSync(path.join(ROOT, entry), path.join(template.dir, entry), "dir");
  }
  template.write(GUARD, guardTests.guard ?? DEFAULT_TEST);
  template.write(PR_PLAN_GUARD, guardTests.prPlan ?? DEFAULT_TEST);
  template.write(PR_LANES_GUARD, guardTests.prLanes ?? DEFAULT_TEST);
  template.write("NOTICE", "taxharness\n");
  template.write(".gitignore", "node_modules\n.cache\nformal/.claim-finds\n");
  symlinkSync(path.join(ROOT, "node_modules"), path.join(template.dir, "node_modules"), "dir");
  template.git("init", "-q");
  template.commit("base");
  template.git("branch", "base");
  return template;
}

export function cloneMutationRulesRepo(template: Repo, directories: string[]): Repo {
  const repo = new Repo(directories);
  cpSync(template.dir, repo.dir, { recursive: true, verbatimSymlinks: true });
  return repo;
}

export function cleanupDirectories(directories: readonly string[]): void {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
}
