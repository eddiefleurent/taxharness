import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveNodeVersion } from "../../scripts/verify/runtime-version.js";
import { computeTestKeys, planTestRun, recordTestPasses } from "../../scripts/verify/test-cache.js";

const workspaces: string[] = [];

function workspace(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "taxharness-cache-props-"));
  workspaces.push(root);
  for (const [name, text] of Object.entries(files)) write(root, name, text);
  return root;
}

function write(root: string, name: string, text: string): void {
  mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
  writeFileSync(path.join(root, name), text);
}

function findOnPath(name: string): string {
  const extensions = process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const entry of (process.env.PATH ?? "").split(path.delimiter)) {
    const dir = entry.replace(/^"|"$/g, "");
    if (!dir) continue;
    for (const extension of extensions) {
      const candidate = path.join(dir, `${name}${extension}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return name;
}

const BASE = {
  "package.json": "{}\n",
  "src/a.ts": "export const a = 1;\n",
  "tests/helpers/used.ts": "export const used = 1;\n",
  "tests/helpers/unused.ts": "export const unused = 1;\n",
  "tests/plain.test.ts": 'import { a } from "../src/a.js";\nexport const x = a;\n',
  "tests/uses-helper.test.ts": 'import { used } from "./helpers/used.js";\nexport const y = used;\n',
  "tests/scans-repo.test.ts": 'export const listing = ["git", "ls-files", "-z"];\n',
};

const FILES = ["tests/plain.test.ts", "tests/scans-repo.test.ts", "tests/uses-helper.test.ts"];

afterEach(() => {
  for (const root of workspaces.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("test cache invalidation scope", () => {
  it("adding an unrelated test file leaves ordinary keys alone and re-keys only repo-scanning tests", () => {
    const root = workspace(BASE);
    const env = { PATH: "/bin" };
    const before = computeTestKeys(FILES, { cwd: root, env });
    write(root, "tests/brand-new.test.ts", "export const fresh = 1;\n");
    write(root, "docs/new-page.md", "# new\n");
    const after = computeTestKeys(FILES, { cwd: root, env });
    expect(after.get("tests/plain.test.ts")).toBe(before.get("tests/plain.test.ts"));
    expect(after.get("tests/uses-helper.test.ts")).toBe(before.get("tests/uses-helper.test.ts"));
    expect(after.get("tests/scans-repo.test.ts")).not.toBe(before.get("tests/scans-repo.test.ts"));
  });

  it("repo-scanning tests are re-keyed when the tracked file listing changes", () => {
    const root = workspace(BASE);
    const git = (...args: string[]) => spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: root });
    git("init", "-q");
    const env = { PATH: "/bin" };
    git("add", "-A");
    const before = computeTestKeys(FILES, { cwd: root, env });
    write(root, "tests/brand-new.test.ts", "export const fresh = 1;\n");
    git("add", "-A");
    const after = computeTestKeys(FILES, { cwd: root, env });
    expect(after.get("tests/scans-repo.test.ts")).not.toBe(before.get("tests/scans-repo.test.ts"));
    expect(after.get("tests/plain.test.ts")).toBe(before.get("tests/plain.test.ts"));
  });

  it("editing a test helper re-keys only the tests that import it", () => {
    const root = workspace(BASE);
    const env = { PATH: "/bin" };
    const before = computeTestKeys(FILES, { cwd: root, env });
    write(root, "tests/helpers/used.ts", "export const used = 2;\n");
    write(root, "tests/helpers/unused.ts", "export const unused = 2;\n");
    const after = computeTestKeys(FILES, { cwd: root, env });
    expect(after.get("tests/uses-helper.test.ts")).not.toBe(before.get("tests/uses-helper.test.ts"));
    expect(after.get("tests/plain.test.ts")).toBe(before.get("tests/plain.test.ts"));
  });

  it("invalidates directory readers on edits and subprocesses on executable search changes", () => {
    const root = workspace(BASE);
    const scan = "tests/list.test.ts";
    const tool = "tests/tool.test.ts";
    write(root, scan, "export const list = (dir: string) => readdirSync(dir);");
    write(root, tool, 'import { spawnSync } from "node:child_process"; spawnSync("bun");');
    const fixture = "tests/fixture.test.ts";
    write(root, fixture, 'import { readFileSync } from "node:fs"; readFileSync(new URL("./fixtures/input.txt", import.meta.url));');
    const keys = (PATH: string) => computeTestKeys([scan, tool, fixture], { cwd: root, env: { PATH } });
    expect(keys("/bin").get(tool)).not.toBe(keys("/other").get(tool));
    for (const dir of ["tests/fixtures", "scripts", "formal", "migrations", "public", "calculators", "privacy", "refunds", "terms"]) {
      write(root, `${dir}/input.txt`, "before");
      const before = keys("/bin");
      write(root, `${dir}/input.txt`, "after");
      if (dir === "tests/fixtures") expect(keys("/bin").get(fixture)).not.toBe(before.get(fixture));
      expect(keys("/bin").get(scan)).not.toBe(before.get(scan));
    }
  });

  it("ordinary keys are independent of PATH but still depend on other TAXHARNESS_ settings", () => {
    const root = workspace(BASE);
    const a = computeTestKeys(FILES, { cwd: root, env: { PATH: "/usr/bin:/opt/example/bin" } });
    const b = computeTestKeys(FILES, { cwd: root, env: { PATH: "/home/runner/bin" } });
    const c = computeTestKeys(FILES, { cwd: root, env: {} });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
    const d = computeTestKeys(FILES, { cwd: root, env: { TAXHARNESS_SOMETHING: "1" } });
    for (const file of FILES) expect(d.get(file)).not.toBe(a.get(file));
  });

  it("separates bun-test and vitest cache keys and defaults to vitest", () => {
    const root = workspace(BASE);
    const cacheDir = path.join(workspace({}), "runner-cas");
    const env = { PATH: "/bin" };
    const defaultKeys = computeTestKeys(FILES, { cwd: root, env });
    const vitestKeys = computeTestKeys(FILES, { cwd: root, env, runner: "vitest" });
    const bunKeys = computeTestKeys(FILES, { cwd: root, env, runner: "bun-test" });
    expect(vitestKeys).toEqual(defaultKeys);
    for (const file of FILES) expect(bunKeys.get(file)).not.toBe(vitestKeys.get(file));

    const bunPlan = planTestRun(FILES, { cwd: root, cacheDir, env, runner: "bun-test" });
    expect(bunPlan.run).toEqual(FILES);
    expect(recordTestPasses(bunPlan, FILES, { cwd: root, cacheDir, env, runner: "bun-test" })).toBe(FILES.length);

    const bunWarm = planTestRun(FILES, { cwd: root, cacheDir, env, runner: "bun-test" });
    expect(bunWarm.cached).toEqual(FILES);
    expect(bunWarm.run).toEqual([]);

    const vitestPlan = planTestRun(FILES, { cwd: root, cacheDir, env, runner: "vitest" });
    expect(vitestPlan.cached).toEqual([]);
    expect(vitestPlan.run).toEqual(FILES);
  });

  it("keys on NODE_ENV while staying invariant across concurrency knobs", () => {
    const root = workspace(BASE);
    const base = computeTestKeys(FILES, { cwd: root, env: {} });
    const prod = computeTestKeys(FILES, { cwd: root, env: { NODE_ENV: "production" } });
    const testEnv = computeTestKeys(FILES, { cwd: root, env: { NODE_ENV: "test" } });
    for (const file of FILES) {
      expect(prod.get(file)).not.toBe(base.get(file));
      expect(testEnv.get(file)).not.toBe(base.get(file));
      expect(testEnv.get(file)).not.toBe(prod.get(file));
    }

    const tuned = computeTestKeys(FILES, {
      cwd: root,
      env: { TAXHARNESS_TEST_WORKERS: "1", TAXHARNESS_FORMAL_WORKERS: "2", TAXHARNESS_CHECK_CONCURRENCY: "3" },
    });
    const retuned = computeTestKeys(FILES, {
      cwd: root,
      env: { TAXHARNESS_TEST_WORKERS: "8", TAXHARNESS_FORMAL_WORKERS: "4", TAXHARNESS_CHECK_CONCURRENCY: "16" },
    });
    expect(tuned).toEqual(base);
    expect(retuned).toEqual(base);
  });

  it("resolves the real node binary version under Bun and falls back to unknown when node is absent", () => {
    expect(resolveNodeVersion()).toBe(process.version);
    const bunBin = findOnPath("bun");
    const expectedNode = spawnSync("node", ["-v"], { encoding: "utf8" }).stdout.trim();
    const underBun = spawnSync(
      bunBin,
      ["-e", 'import { resolveNodeVersion } from "./scripts/verify/runtime-version.ts"; process.stdout.write(resolveNodeVersion());'],
      { cwd: process.cwd(), encoding: "utf8" },
    );
    expect(underBun.status, underBun.stderr).toBe(0);
    expect(underBun.stdout).toBe(expectedNode);

    const emptyBin = workspace({});
    const missingNode = spawnSync(
      bunBin,
      ["-e", 'import { resolveNodeVersion } from "./scripts/verify/runtime-version.ts"; process.stdout.write(resolveNodeVersion());'],
      { cwd: process.cwd(), env: { ...process.env, PATH: emptyBin }, encoding: "utf8" },
    );
    expect(missingNode.status, missingNode.stderr).toBe(0);
    expect(missingNode.stdout).toBe("unknown");
  });
});

describe("shared test cache directory", () => {
  it("reads and writes verdicts through TAXHARNESS_TEST_CACHE_DIR without leaving temp files", () => {
    const root = workspace(BASE);
    const shared = path.join(workspace({}), "lan", "cas");
    const writer = { cwd: root, env: { TAXHARNESS_TEST_CACHE_DIR: shared } };
    const plan = planTestRun(FILES, writer);
    expect(plan.run).toEqual(FILES);
    expect(recordTestPasses(plan, FILES, writer)).toBe(FILES.length);
    expect(readdirSync(shared).filter((name) => name.includes(".tmp-"))).toEqual([]);
    expect(readdirSync(shared)).toHaveLength(FILES.length);

    const reader = planTestRun(FILES, { cwd: root, env: { TAXHARNESS_TEST_CACHE_DIR: shared, PATH: "/elsewhere" } });
    expect(reader.cached).toEqual(FILES);
    expect(reader.run).toEqual([]);
  });

  it("concurrent recorders on one directory never leave a partial verdict", () => {
    const root = workspace(BASE);
    const shared = path.join(workspace({}), "cas");
    const options = { cwd: root, env: { TAXHARNESS_TEST_CACHE_DIR: shared } };
    const plan = planTestRun(FILES, options);
    for (let i = 0; i < 5; i++) recordTestPasses(plan, FILES, options);
    expect(planTestRun(FILES, options).cached).toEqual(FILES);
    expect(readdirSync(shared).every((name) => name.endsWith(".json"))).toBe(true);
  });
});
