import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import {
  canonicalizeSystemRootPrefix,
  forbiddenRepositoryRoots,
  isInForbiddenRepositoryRoot,
  validateSafeLocalPath,
} from "../../src/workspace/fs-safe.js";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const REPO_ROOT_REAL = realpathSync(REPO_ROOT);
const FORBIDDEN_SUBDIRS = [".git", "src", join("assets", "forms")] as const;
const SAFE_SIBLING_SUBDIRS = ["src-backup", join("assets", "other"), "data", "out"] as const;

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

const PATH_OPTIONS = {
  label: "path",
  emptyMessage: "empty",
  relativeMessage: "relative",
  forbiddenMessage: "forbidden",
  symlinkMessage: "symlink",
  inspectMessage: "inspect",
} as const;

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("PACKAGE_ROOT canonicalization in forbiddenRepositoryRoots", () => {
  it("returns deduplicated logical and canonical forbidden roots for symlinked package roots", () => {
    const base = makeTempDir("taxharness-pkg-root-");
    const realPkg = join(base, "real-pkg");
    const linkPkg = join(base, "link-pkg");
    mkdirSync(join(realPkg, ".git"), { recursive: true });
    mkdirSync(join(realPkg, "src"), { recursive: true });
    mkdirSync(join(realPkg, "assets", "forms"), { recursive: true });
    symlinkSync(realPkg, linkPkg, "dir");

    const linkedRoots = forbiddenRepositoryRoots(linkPkg);
    expect(new Set(linkedRoots).size).toBe(linkedRoots.length);
    expect(linkedRoots).toHaveLength(FORBIDDEN_SUBDIRS.length * 2);

    const canonicalRoots = forbiddenRepositoryRoots(realPkg);
    expect(canonicalRoots).toHaveLength(FORBIDDEN_SUBDIRS.length);
    expect(new Set(canonicalRoots).size).toBe(FORBIDDEN_SUBDIRS.length);

    const segmentArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,12}$/);
    fc.assert(
      fc.property(
        fc.constantFrom(...FORBIDDEN_SUBDIRS),
        fc.constantFrom(...SAFE_SIBLING_SUBDIRS),
        fc.array(segmentArb, { minLength: 0, maxLength: 3 }),
        (forbiddenSubdir, safeSubdir, segments) => {
          const logicalTarget = resolve(linkPkg, forbiddenSubdir, ...segments);
          const canonicalTarget = resolve(realPkg, forbiddenSubdir, ...segments);
          expect(isInForbiddenRepositoryRoot(logicalTarget, linkedRoots)).toBe(true);
          expect(isInForbiddenRepositoryRoot(canonicalTarget, linkedRoots)).toBe(true);

          const logicalSafe = resolve(linkPkg, safeSubdir, ...segments);
          const canonicalSafe = resolve(realPkg, safeSubdir, ...segments);
          expect(isInForbiddenRepositoryRoot(logicalSafe, linkedRoots)).toBe(false);
          expect(isInForbiddenRepositoryRoot(canonicalSafe, linkedRoots)).toBe(false);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("falls back cleanly when realpathSync fails for a non-existent package root", () => {
    const base = makeTempDir("taxharness-missing-pkg-");
    const missingRoot = join(base, "does-not-exist", "pkg");
    const fallbackBase = canonicalizeSystemRootPrefix(missingRoot);
    const roots = forbiddenRepositoryRoots(missingRoot);
    for (const subdir of FORBIDDEN_SUBDIRS) {
      expect(roots).toContain(resolve(missingRoot, subdir));
      expect(roots).toContain(resolve(fallbackBase, subdir));
    }
    expect(new Set(roots).size).toBe(roots.length);
  });

  it("rejects both symlinked and canonical repository forbidden directories in validateSafeLocalPath", () => {
    const base = makeTempDir("taxharness-alias-repo-");
    const repoAlias = join(base, "repo-alias");
    symlinkSync(REPO_ROOT_REAL, repoAlias, "dir");

    for (const subdir of FORBIDDEN_SUBDIRS) {
      const canonicalFile = join(REPO_ROOT_REAL, subdir, "probe.txt");
      const aliasedFile = join(repoAlias, subdir, "probe.txt");
      expect(validateSafeLocalPath(canonicalFile, { ...PATH_OPTIONS, kind: "file" })).toEqual({
        ok: false,
        error: PATH_OPTIONS.forbiddenMessage,
      });
      expect(validateSafeLocalPath(aliasedFile, { ...PATH_OPTIONS, kind: "file", systemRoots: [repoAlias] })).toEqual({
        ok: false,
        error: PATH_OPTIONS.forbiddenMessage,
      });
      expect(validateSafeLocalPath(aliasedFile, { ...PATH_OPTIONS, kind: "file" })).toEqual({
        ok: false,
        error: PATH_OPTIONS.symlinkMessage,
      });
    }
  });

  it("blocks both logical and canonical forbidden roots when fs-safe is loaded through a symlinked package root", () => {
    const base = makeTempDir("taxharness-symlink-pkg-");
    const linkRepo = join(base, "linked-repo");
    const safeDir = join(base, "safe-work");
    const safeFile = join(safeDir, "return.json");
    mkdirSync(safeDir, { recursive: true });
    writeFileSync(safeFile, "{}");
    symlinkSync(REPO_ROOT_REAL, linkRepo, "dir");

    const moduleUrl = pathToFileURL(join(linkRepo, "src", "workspace", "fs-safe.ts")).href;
    const probeScript = [
      'import { join } from "node:path";',
      `const mod = await import(${JSON.stringify(moduleUrl)});`,
      `const linkRepo = ${JSON.stringify(linkRepo)};`,
      `const realRepo = ${JSON.stringify(REPO_ROOT_REAL)};`,
      `const safeFile = ${JSON.stringify(safeFile)};`,
      `const subdirs = ${JSON.stringify([...FORBIDDEN_SUBDIRS])};`,
      `const opts = ${JSON.stringify({ ...PATH_OPTIONS, kind: "file" })};`,
      "const roots = mod.forbiddenRepositoryRoots();",
      "const checks = subdirs.map((subdir) => {",
      '  const logical = join(linkRepo, subdir, "probe.txt");',
      '  const canonical = join(realRepo, subdir, "probe.txt");',
      "  return {",
      "    subdir,",
      "    logicalInForbidden: mod.isInForbiddenRepositoryRoot(logical),",
      "    canonicalInForbidden: mod.isInForbiddenRepositoryRoot(canonical),",
      "    logicalValidated: mod.validateSafeLocalPath(logical, opts),",
      "    canonicalValidated: mod.validateSafeLocalPath(canonical, opts),",
      "  };",
      "});",
      "const safeValidated = mod.validateSafeLocalPath(safeFile, opts);",
      "console.log(JSON.stringify({ roots, checks, safeValidated }));",
    ].join("\n");

    const proc = spawnSync("bun", ["--preserve-symlinks", "-e", probeScript], { cwd: REPO_ROOT_REAL, encoding: "utf8" });
    expect(proc.status).toBe(0);
    const result = JSON.parse(proc.stdout.trim()) as {
      roots: string[];
      checks: Array<{
        subdir: string;
        logicalInForbidden: boolean;
        canonicalInForbidden: boolean;
        logicalValidated: { ok: boolean; error?: string };
        canonicalValidated: { ok: boolean; error?: string };
      }>;
      safeValidated: { ok: boolean; path?: string };
    };

    expect(result.roots).toHaveLength(FORBIDDEN_SUBDIRS.length * 2);
    expect(new Set(result.roots).size).toBe(result.roots.length);
    for (const check of result.checks) {
      expect(check.logicalInForbidden).toBe(true);
      expect(check.canonicalInForbidden).toBe(true);
      expect(check.logicalValidated).toEqual({ ok: false, error: PATH_OPTIONS.forbiddenMessage });
      expect(check.canonicalValidated).toEqual({ ok: false, error: PATH_OPTIONS.forbiddenMessage });
    }
    expect(result.safeValidated).toEqual({ ok: true, path: safeFile });
  });
});
