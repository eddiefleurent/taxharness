import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { forbiddenRepositoryRoots, isInForbiddenRepositoryRoot, validateSafeLocalPath } from "../../src/workspace/fs-safe.js";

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

function expectedForbiddenRootsFor(...bases: readonly string[]): Set<string> {
  const expected = new Set<string>();
  for (const base of bases) {
    for (const subdir of FORBIDDEN_SUBDIRS) expected.add(resolve(base, subdir));
  }
  return expected;
}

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
    expect(new Set(linkedRoots)).toEqual(expectedForbiddenRootsFor(linkPkg, realPkg));

    const canonicalRoots = forbiddenRepositoryRoots(realPkg);
    expect(canonicalRoots).toHaveLength(FORBIDDEN_SUBDIRS.length);
    expect(new Set(canonicalRoots)).toEqual(expectedForbiddenRootsFor(realPkg));

    const normalizedRoots = forbiddenRepositoryRoots(join(linkPkg, "."));
    expect(new Set(normalizedRoots)).toEqual(new Set(linkedRoots));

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

  it("canonicalizes symlinked ancestors when the package root is missing, a broken symlink, or a symlink loop", () => {
    const base = makeTempDir("taxharness-missing-pkg-");
    const realParent = join(base, "real-parent");
    const linkParent = join(base, "link-parent");
    mkdirSync(realParent, { recursive: true });
    symlinkSync(realParent, linkParent, "dir");

    const missingDirect = join(base, "does-not-exist", "pkg");
    const missingDirectRoots = forbiddenRepositoryRoots(missingDirect);
    expect(missingDirectRoots).toHaveLength(FORBIDDEN_SUBDIRS.length);
    expect(new Set(missingDirectRoots)).toEqual(expectedForbiddenRootsFor(missingDirect));

    const missingUnderLink = join(linkParent, "does-not-exist", "pkg");
    const missingUnderReal = join(realParent, "does-not-exist", "pkg");
    const missingUnderLinkRoots = forbiddenRepositoryRoots(missingUnderLink);
    expect(new Set(missingUnderLinkRoots).size).toBe(missingUnderLinkRoots.length);
    expect(new Set(missingUnderLinkRoots)).toEqual(expectedForbiddenRootsFor(missingUnderLink, missingUnderReal));

    const brokenTarget = join(base, "nonexistent-target");
    const brokenReal = join(realParent, "broken-pkg");
    const brokenViaLink = join(linkParent, "broken-pkg");
    symlinkSync(brokenTarget, brokenReal, "dir");

    const brokenRealRoots = forbiddenRepositoryRoots(brokenReal);
    expect(brokenRealRoots).toHaveLength(FORBIDDEN_SUBDIRS.length);
    expect(new Set(brokenRealRoots)).toEqual(expectedForbiddenRootsFor(brokenReal));

    const brokenViaLinkRoots = forbiddenRepositoryRoots(brokenViaLink);
    expect(new Set(brokenViaLinkRoots).size).toBe(brokenViaLinkRoots.length);
    expect(new Set(brokenViaLinkRoots)).toEqual(expectedForbiddenRootsFor(brokenViaLink, brokenReal));

    const loopA = join(realParent, "loop-a");
    const loopB = join(realParent, "loop-b");
    symlinkSync(loopB, loopA, "dir");
    symlinkSync(loopA, loopB, "dir");
    const loopViaLink = join(linkParent, "loop-a");
    const loopRoots = forbiddenRepositoryRoots(loopViaLink);
    expect(new Set(loopRoots).size).toBe(loopRoots.length);
    expect(new Set(loopRoots)).toEqual(expectedForbiddenRootsFor(loopViaLink, loopA));
  });

  it("enforces cross-platform boundary matching for logical and canonical Windows and Linux root sets", () => {
    const winRoots = [
      "C:\\link\\repo\\.git",
      "C:\\link\\repo\\src",
      "C:\\link\\repo\\assets\\forms",
      "D:\\real\\repo\\.git",
      "D:\\real\\repo\\src",
      "D:\\real\\repo\\assets\\forms",
    ];
    expect(isInForbiddenRepositoryRoot("c:\\LINK\\REPO\\SRC\\index.ts", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("d:\\REAL\\REPO\\assets\\forms\\f1040.pdf", winRoots, "win32")).toBe(true);
    expect(isInForbiddenRepositoryRoot("D:\\real\\repo\\src-backup\\index.ts", winRoots, "win32")).toBe(false);

    const linuxRoots = [
      "/link/repo/.git",
      "/link/repo/src",
      "/link/repo/assets/forms",
      "/real/repo/.git",
      "/real/repo/src",
      "/real/repo/assets/forms",
    ];
    expect(isInForbiddenRepositoryRoot("/real/repo/src/index.ts", linuxRoots, "linux")).toBe(true);
    expect(isInForbiddenRepositoryRoot("/link/repo/.git/HEAD", linuxRoots, "linux")).toBe(true);
    expect(isInForbiddenRepositoryRoot("/real/repo/SRC/index.ts", linuxRoots, "linux")).toBe(false);
    expect(isInForbiddenRepositoryRoot("/real/repo/SRC/index.ts", linuxRoots, "darwin")).toBe(true);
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
        error: process.platform === "win32" ? PATH_OPTIONS.symlinkMessage : PATH_OPTIONS.forbiddenMessage,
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
      '    canonicalOutputDir: mod.validateOutputDir(join(realRepo, subdir, "nested")),',
      "  };",
      "});",
      "const safeValidated = mod.validateSafeLocalPath(safeFile, opts);",
      "console.log(JSON.stringify({ roots, checks, safeValidated }));",
    ].join("\n");

    const proc = spawnSync("bun", ["--preserve-symlinks", "-e", probeScript], { cwd: REPO_ROOT_REAL, encoding: "utf8" });
    expect(proc.status, proc.stderr).toBe(0);
    const result = JSON.parse(proc.stdout.trim()) as {
      roots: string[];
      checks: Array<{
        subdir: string;
        logicalInForbidden: boolean;
        canonicalInForbidden: boolean;
        logicalValidated: { ok: boolean; error?: string };
        canonicalValidated: { ok: boolean; error?: string };
        canonicalOutputDir: { ok: boolean; error?: string };
      }>;
      safeValidated: { ok: boolean; path?: string };
    };

    expect(new Set(result.roots).size).toBe(result.roots.length);
    expect(new Set(result.roots)).toEqual(expectedForbiddenRootsFor(linkRepo, REPO_ROOT_REAL));
    for (const check of result.checks) {
      expect(check.logicalInForbidden).toBe(true);
      expect(check.canonicalInForbidden).toBe(true);
      expect(check.logicalValidated).toEqual({ ok: false, error: PATH_OPTIONS.forbiddenMessage });
      expect(check.canonicalValidated).toEqual({ ok: false, error: PATH_OPTIONS.forbiddenMessage });
      expect(check.canonicalOutputDir).toEqual({
        ok: false,
        error: "Invalid outputDir: cannot write into repository source or template directories.",
      });
    }
    expect(result.safeValidated).toEqual({ ok: true, path: safeFile });
  });
});
