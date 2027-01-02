import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { chunkTestFiles, resolveVitestWorkers, VITEST_BATCH_SIZE } from "../../scripts/verify/run-tests-fast.js";
import { eligible } from "../../scripts/verify/test-fast-eligibility.js";

const root = mkdtempSync(join(tmpdir(), "taxharness-fast-executor-"));
mkdirSync(join(root, "tests"));
symlinkSync(join(process.cwd(), "tests", "setup-fast-check.ts"), join(root, "tests", "setup-fast-check.ts"));
for (const entry of readdirSync(process.cwd())) {
  if (entry !== "tests" && entry !== ".git") symlinkSync(join(process.cwd(), entry), join(root, entry));
}
afterAll(() => rmSync(root, { recursive: true, force: true }));

const at = (path: string) => join(root, path);

function isExecutableFile(candidate: string): boolean {
  try {
    if (process.platform !== "win32") accessSync(candidate, constants.X_OK);
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function resolveTestBunPath(): string {
  const configured = process.env.BUN?.trim();
  if (configured && isExecutableFile(configured)) return configured;
  if ("Bun" in globalThis || process.versions?.bun) return process.execPath;
  const executable = process.platform === "win32" ? "bun.exe" : "bun";
  const directories = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  if (process.env.HOME) directories.push(join(process.env.HOME, ".bun", "bin"));
  if (process.platform === "win32" && process.env.USERPROFILE) directories.push(join(process.env.USERPROFILE, ".bun", "bin"));
  return directories.map((directory) => join(directory, executable)).find(isExecutableFile) ?? "bun";
}

const bunExecutable = resolveTestBunPath();

function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    TAXHARNESS_FAIL_ON_STDERR: "1",
    TAXHARNESS_TEST_NOCACHE: "0",
    TAXHARNESS_FORMAL_NOCACHE: "0",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_ACTIONS: "true",
    CLAUDECODE: undefined,
    REPL_ID: undefined,
  };
  delete env.TAXHARNESS_TEST_CACHE_MODE;
  delete env.TAXHARNESS_FORMAL_CACHE_MODE;
  delete env.TAXHARNESS_FC_SEED;
  return env;
}

async function invoke(files: string[], extraEnv: NodeJS.ProcessEnv = {}) {
  const child = spawn(bunExecutable, ["scripts/verify/run-tests-fast.ts", "--json", "--files-from", "-"], {
    cwd: root,
    env: { ...childEnv(), ...extraEnv },
  });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  child.stdin.end(files.join("\n"));
  const code = await new Promise<number | null>((done, reject) => {
    child.on("error", reject);
    child.on("close", done);
  });
  return { code, stderr, report: JSON.parse(stdout) };
}

function fixture(statement: string, fallback = false, asyncTest = false) {
  const path = `tests/fast-${randomUUID()}.test.ts`;
  writeFileSync(
    at(path),
    `import { expect, it${fallback ? ", vi" : ""} } from "vitest";
 it("contract", ${asyncTest ? "async " : ""}() => { ${fallback ? "vi.fn();" : ""} ${statement} });`,
  );
  return path;
}

describe("affected test executor", () => {
  it.each([false, true])(
    "rejects assertion failures and unexpected stderr with fallback=%s",
    async (fallback) => {
      for (const statement of ["expect(Math.ceil(0.5)).toBe(2)", 'console.error("unexpected-output"); expect(Math.ceil(0.5)).toBe(1)']) {
        const file = fixture(statement, fallback);
        try {
          const result = await invoke([file]);
          expect(result.report[fallback ? "vitestFallback" : "bunFast"]).toEqual([file]);
          expect(result.code).toBe(1);
          expect(result.stderr).toContain(statement.startsWith("console") ? "unexpected-output" : "expected");
        } finally {
          rmSync(at(file));
        }
      }
    },
    60000,
  );

  it("routes DOM and Vitest API suites away from the fast lane", async () => {
    const pure = fixture("expect(Math.floor(1.5)).toBe(1)");
    const api = fixture('expect(typeof vi.fn()).toBe("function")', true);
    const dom = fixture("expect(Math.floor(1.5)).toBe(1)");
    try {
      writeFileSync(
        at(dom),
        'import { expect, it } from "vitest";\nit("DOM", () => { expect(typeof (() => document.createElement("div"))).toBe("function"); });',
      );
      const result = await invoke([pure, api, dom]);
      expect(result.report.bunFast).toEqual([pure]);
      expect(result.report.vitestFallback).toEqual([api, dom]);
      expect(result.code, result.stderr).toBe(0);
    } finally {
      for (const file of [pure, api, dom]) rmSync(at(file));
    }
  }, 30000);

  it("never reports a pass when an assertion escapes the test via a timer", async () => {
    const file = fixture(
      'setTimeout(() => { throw new Error("late-failure"); }, 0); await new Promise((r) => setTimeout(r, 20)); expect(Math.floor(1.5)).toBe(1)',
      false,
      true,
    );
    try {
      const result = await invoke([file]);
      expect(result.report.bunFast).toEqual([]);
      expect(result.report.passed).toBe(false);
      expect(result.code).toBe(1);
    } finally {
      rmSync(at(file));
    }
  }, 30000);

  it("chunks fallback Vitest suites into bounded ordered batches without loss or duplication", () => {
    const makeFiles = (count: number) => Array.from({ length: count }, (_, index) => `tests/suite-${index}.test.ts`);

    expect(VITEST_BATCH_SIZE).toBe(400);
    expect(chunkTestFiles([], 200)).toEqual([]);
    const atLimit = makeFiles(200);
    expect(chunkTestFiles(atLimit, 200)).toEqual([atLimit]);

    const overLimit = makeFiles(585);
    const batches = chunkTestFiles(overLimit, 200);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 185]);
    expect(batches.flat()).toEqual(overLimit);
    expect(new Set(batches.flat()).size).toBe(overLimit.length);
  });

  it("scales default Vitest workers up to 4 on multi-core runners and honors env and CLI overrides", () => {
    expect(resolveVitestWorkers({}, 1)).toBe(1);
    expect(resolveVitestWorkers({}, 2)).toBe(2);
    expect(resolveVitestWorkers({}, 4)).toBe(4);
    expect(resolveVitestWorkers({}, 16)).toBe(4);
    expect(resolveVitestWorkers({ TAXHARNESS_TEST_WORKERS: "2" }, 16)).toBe(2);
    expect(resolveVitestWorkers({ TAXHARNESS_TEST_WORKERS: "2" }, 16, 3)).toBe(3);
    expect(() => resolveVitestWorkers({}, 4, 0)).toThrow(RangeError);
  });

  it("routes expanded pure suites with hooks, it.each, fast-check, and object matchers to bunFast and caches passing verdicts", async () => {
    const cacheDir = mkdtempSync(join(tmpdir(), "taxharness-fast-cache-"));
    const file = `tests/fast-expanded-${randomUUID()}.test.ts`;
    const body = [
      'import * as fc from "fast-check";',
      'import { afterEach, beforeAll, describe, expect, it } from "vitest";',
      "let seen = 0;",
      "beforeAll(() => { seen = 1; });",
      "afterEach(() => { seen += 1; });",
      'describe("expanded bun fast path", () => {',
      '  it.each([[1, 2], [2, 3]])("adds %i", (a, b) => {',
      "    expect({ a, b, seen }).toEqual(expect.objectContaining({ a, b }));",
      "    expect([{ a }]).toContainEqual({ a });",
      '    expect({ nested: { ok: b } }).toHaveProperty("nested.ok", b);',
      "    expect(new Date(0)).toBeInstanceOf(Date);",
      "    fc.assert(fc.property(fc.integer({ min: 0, max: 50 }), (n) => n + 1 > n), { numRuns: 10 });",
      "  });",
      "});",
    ].join("\n");
    writeFileSync(at(file), body);
    try {
      const first = await invoke([file], { TAXHARNESS_TEST_CACHE_DIR: cacheDir });
      expect(first.code, first.stderr).toBe(0);
      expect(first.report.bunFast).toEqual([file]);
      expect(first.report.vitestFallback).toEqual([]);
      expect(first.report.cached).toEqual([]);

      const second = await invoke([file], { TAXHARNESS_TEST_CACHE_DIR: cacheDir });
      expect(second.code, second.stderr).toBe(0);
      expect(second.report.bunFast).toEqual([]);
      expect(second.report.vitestFallback).toEqual([]);
      expect(second.report.cached).toEqual([file]);

      writeFileSync(at(file), `${body}\n`);
      const third = await invoke([file], { TAXHARNESS_TEST_CACHE_DIR: cacheDir });
      expect(third.code, third.stderr).toBe(0);
      expect(third.report.bunFast).toEqual([file]);
      expect(third.report.cached).toEqual([]);
    } finally {
      rmSync(at(file), { force: true });
      rmSync(cacheDir, { recursive: true, force: true });
    }
  }, 30000);

  it("exits 0 and emits valid --json when TAXHARNESS_TEST_CACHE_DIR is read-only or unwritable", async () => {
    const tempBase = mkdtempSync(join(tmpdir(), "taxharness-ro-cache-"));
    const readOnlyDir = join(tempBase, "readonly");
    const blockerFile = join(tempBase, "not-a-directory");
    mkdirSync(readOnlyDir, { recursive: true });
    chmodSync(readOnlyDir, 0o555);
    writeFileSync(blockerFile, "occupied");
    const fastFile = fixture("expect(Math.floor(2.9)).toBe(2)");
    const fallbackFile = fixture('expect(typeof vi.fn()).toBe("function")', true);
    try {
      for (const cacheDir of [readOnlyDir, join(blockerFile, "nested")]) {
        const result = await invoke([fastFile, fallbackFile], { TAXHARNESS_TEST_CACHE_DIR: cacheDir });
        expect(result.code, result.stderr).toBe(0);
        expect(result.report.passed).toBe(true);
        expect(result.report.bunFast).toEqual([fastFile]);
        expect(result.report.vitestFallback).toEqual([fallbackFile]);
        expect(result.report.cached).toEqual([]);
      }
    } finally {
      chmodSync(readOnlyDir, 0o755);
      rmSync(at(fastFile), { force: true });
      rmSync(at(fallbackFile), { force: true });
      rmSync(tempBase, { recursive: true, force: true });
    }
  }, 60000);

  it("routes tax document names, resolves/rejects, multiline vitest imports, skipIf, test.ts literals, and pure imports to bunFast while keeping isolated suites in vitestFallback", async () => {
    const pureFile = `tests/fast-fp-fixes-${randomUUID()}.test.ts`;
    const pureImportFile = `tests/fast-pure-imports-${randomUUID()}.test.ts`;
    const isolatedDir = join(root, "tests", "isolated");
    mkdirSync(isolatedDir, { recursive: true });
    const isolatedFile = `tests/isolated/fast-isolated-${randomUUID()}.test.ts`;
    writeFileSync(
      at(pureFile),
      [
        "import {",
        "  describe,",
        "  expect,",
        "  it,",
        '} from "vitest";',
        'describe.skipIf(false)("false positive fixes", () => {',
        '  it.skipIf(false)("handles tax document identifiers and string literals", async () => {',
        '    const { document } = { document: "W-2" };',
        '    const meta = { file: "inline-probe-test.ts", field: "test.v_yes" };',
        '    expect(document).toBe("W-2");',
        '    expect(meta.file).toContain("test.ts");',
        '    expect(meta.field).toBe("test.v_yes");',
        "    await expect(Promise.resolve(42)).resolves.toBe(42);",
        '    await expect(Promise.reject(new Error("boom"))).rejects.toThrow("boom");',
        "  });",
        '  it.skipIf(true)("skips disabled case cleanly", () => {',
        "    expect(Math.ceil(0.5)).toBe(2);",
        "  });",
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(pureImportFile),
      [
        'import { createHash } from "node:crypto";',
        'import { basename } from "node:path";',
        'import { expect, it } from "vitest";',
        'it("supports pure node:path and node:crypto imports", () => {',
        '  expect(basename("a/b/return.json")).toBe("return.json");',
        '  expect(createHash("sha256").update("tax").digest("hex")).toHaveLength(64);',
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(isolatedFile),
      ['import { expect, it } from "vitest";', 'it("stays isolated", () => { expect(1 + 1).toBe(2); });'].join("\n"),
    );
    try {
      const result = await invoke([pureFile, pureImportFile, isolatedFile]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.report.passed).toBe(true);
      expect(result.report.bunFast).toEqual([pureFile, pureImportFile]);
      expect(result.report.vitestFallback).toEqual([isolatedFile]);
    } finally {
      rmSync(at(pureFile), { force: true });
      rmSync(at(pureImportFile), { force: true });
      rmSync(at(isolatedFile), { force: true });
    }
  }, 60000);

  it("runs Bun-eligible suites when bun is not on PATH", async () => {
    const emptyPath = join(root, "empty-path");
    mkdirSync(emptyPath, { recursive: true });
    const file = fixture("expect(Math.floor(3.5)).toBe(3)");
    try {
      const result = await invoke([file], { PATH: emptyPath, BUN: "" });
      expect(result.code, result.stderr).toBe(0);
      expect(result.report.passed).toBe(true);
      expect(result.report.bunFast).toEqual([file]);
      expect(result.report.vitestFallback).toEqual([]);
    } finally {
      rmSync(at(file), { force: true });
    }
  }, 30000);

  it("applies the stderr flag to noisy Bun-eligible suites and surfaces their output when allowed", async () => {
    const noisy = fixture('console.error("bun-stderr-leak"); console.warn("..."); expect(Math.ceil(0.5)).toBe(1)');
    const logging = fixture('console.log("bun-stdout-line"); console.error("   "); expect(Math.ceil(0.5)).toBe(1)');
    try {
      const strict = await invoke([noisy], { TAXHARNESS_FAIL_ON_STDERR: "1" });
      expect(strict.report.bunFast).toEqual([noisy]);
      expect(strict.code).toBe(1);
      expect(strict.stderr).toContain("bun-stderr-leak");

      const allowed = await invoke([noisy], { TAXHARNESS_FAIL_ON_STDERR: "0" });
      expect(allowed.report.bunFast).toEqual([noisy]);
      expect(allowed.code, allowed.stderr).toBe(0);
      expect(allowed.stderr).toContain("bun-stderr-leak");

      const quiet = await invoke([logging], { TAXHARNESS_FAIL_ON_STDERR: "1" });
      expect(quiet.report.bunFast).toEqual([logging]);
      expect(quiet.code, quiet.stderr).toBe(0);
      expect(quiet.stderr).toContain("bun-stdout-line");
    } finally {
      for (const file of [noisy, logging]) rmSync(at(file), { force: true });
    }
  }, 60000);

  it("matches run-tests-cached.ts on stderr pass/fail verdicts, CI error annotations, and zero cached passes", async () => {
    const invokeCached = async (file: string, extraEnv: NodeJS.ProcessEnv = {}) => {
      const child = spawn(bunExecutable, ["scripts/verify/run-tests-cached.ts", "--maxWorkers=1", file], {
        cwd: root,
        env: { ...childEnv(), ...extraEnv },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      const code = await new Promise<number | null>((done, reject) => {
        child.on("error", reject);
        child.on("close", done);
      });
      return { code, stdout, stderr };
    };

    const cacheDirFast = mkdtempSync(join(tmpdir(), "taxharness-parity-fast-"));
    const cacheDirCached = mkdtempSync(join(tmpdir(), "taxharness-parity-cached-"));
    const noisyFile = fixture('process.stderr.write("parity-stderr-leak\\n"); expect(Math.ceil(0.5)).toBe(1)', true);
    let whitespaceFile: string | null = null;
    try {
      const [fastNoisy, cachedNoisy] = await Promise.all([
        invoke([noisyFile], { TAXHARNESS_FAIL_ON_STDERR: "1", TAXHARNESS_TEST_CACHE_DIR: cacheDirFast }),
        invokeCached(noisyFile, { TAXHARNESS_FAIL_ON_STDERR: "1", TAXHARNESS_TEST_CACHE_DIR: cacheDirCached }),
      ]);
      expect(fastNoisy.code).toBe(1);
      expect(cachedNoisy.code).toBe(1);
      expect(fastNoisy.stderr).toContain("::error::Unexpected stderr output during Vitest run:");
      expect(fastNoisy.stderr).toContain("parity-stderr-leak");
      expect(cachedNoisy.stderr).toContain("::error::Unexpected stderr output during Vitest run:");
      expect(cachedNoisy.stderr).toContain("parity-stderr-leak");
      expect(cachedNoisy.stdout).toContain("recorded 0 passing files");

      const [fastAllowed, cachedAllowed] = await Promise.all([
        invoke([noisyFile], { TAXHARNESS_FAIL_ON_STDERR: "0", TAXHARNESS_TEST_CACHE_DIR: cacheDirFast }),
        invokeCached(noisyFile, { TAXHARNESS_FAIL_ON_STDERR: "0", TAXHARNESS_TEST_CACHE_DIR: cacheDirCached }),
      ]);
      expect(fastAllowed.code, fastAllowed.stderr).toBe(0);
      expect(cachedAllowed.code, cachedAllowed.stderr).toBe(0);
      expect(fastAllowed.report.vitestFallback).toEqual([noisyFile]);
      expect(fastAllowed.stderr).toContain("parity-stderr-leak");
      expect(cachedAllowed.stderr).toContain("parity-stderr-leak");
      expect(fastAllowed.stderr).not.toContain("::error::Unexpected stderr");

      rmSync(at(noisyFile), { force: true });
      whitespaceFile = fixture('process.stderr.write("   \\n"); expect(Math.ceil(0.5)).toBe(1)', true);
      const [fastBlank, cachedBlank] = await Promise.all([
        invoke([whitespaceFile], { TAXHARNESS_FAIL_ON_STDERR: "1", TAXHARNESS_TEST_CACHE_DIR: cacheDirFast }),
        invokeCached(whitespaceFile, { TAXHARNESS_FAIL_ON_STDERR: "1", TAXHARNESS_TEST_CACHE_DIR: cacheDirCached }),
      ]);
      expect(fastBlank.code, fastBlank.stderr).toBe(0);
      expect(cachedBlank.code, cachedBlank.stderr).toBe(0);
    } finally {
      rmSync(at(noisyFile), { force: true });
      if (whitespaceFile) rmSync(at(whitespaceFile), { force: true });
      rmSync(cacheDirFast, { recursive: true, force: true });
      rmSync(cacheDirCached, { recursive: true, force: true });
    }
  }, 60000);

  it("routes nested pure suites, nested helpers, direct node:zlib, and import-fixtures suites to bunFast while keeping fixture, node:fs, unsafe-helper, and root-escaping suites out", async () => {
    const id = randomUUID();
    const statesDir = join(root, "tests", "tax", "states");
    const parsersDir = join(root, "tests", "parsers");
    const helpersDir = join(root, "tests", "helpers");
    const fixturesDir = join(root, "tests", "fixtures");
    mkdirSync(statesDir, { recursive: true });
    mkdirSync(parsersDir, { recursive: true });
    mkdirSync(helpersDir, { recursive: true });
    mkdirSync(fixturesDir, { recursive: true });

    const importFixturesLink = `tests/helpers/import-fixtures.ts`;
    const unsafeHelperPath = `tests/helpers/unsafe-${id}.ts`;
    const fixtureModulePath = `tests/fixtures/table-${id}.ts`;
    const nestedPureFile = `tests/tax/states/fast-nested-${id}.test.ts`;
    const directZlibFile = `tests/fast-zlib-${id}.test.ts`;
    const importFixturesFile = `tests/parsers/fast-import-fixtures-${id}.test.ts`;
    const nestedFixtureFile = `tests/tax/states/fallback-fixture-${id}.test.ts`;
    const nestedFsFile = `tests/tax/states/fallback-fs-${id}.test.ts`;
    const nestedUnsafeHelperFile = `tests/tax/states/fallback-unsafe-helper-${id}.test.ts`;

    symlinkSync(join(process.cwd(), "tests", "helpers", "import-fixtures.ts"), at(importFixturesLink));
    writeFileSync(
      at(unsafeHelperPath),
      ['import { existsSync } from "node:fs";', "export const hasFile = (p: string) => existsSync(p);"].join("\n"),
    );
    writeFileSync(at(fixtureModulePath), "export const SAMPLE_ROW = 42;\n");

    writeFileSync(
      at(nestedPureFile),
      [
        'import { expect, it } from "vitest";',
        'import { d } from "../../../src/tax/core/params-years.js";',
        'import { makeZip } from "../../helpers/import-fixtures.js";',
        'it("runs nested pure state suite with nested helper", () => {',
        "  expect(d(100)).toBe(10_000);",
        '  expect(makeZip([{ name: "a.txt", content: "hi", method: 8 }]).byteLength).toBeGreaterThan(0);',
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(directZlibFile),
      [
        'import { deflateRawSync, inflateRawSync } from "node:zlib";',
        'import { expect, it } from "vitest";',
        'it("round-trips node:zlib in bunFast", () => {',
        '  const roundTrip = inflateRawSync(deflateRawSync(Buffer.from("taxharness"))).toString("utf8");',
        '  expect(roundTrip).toBe("taxharness");',
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(importFixturesFile),
      [
        'import { expect, it } from "vitest";',
        'import { makeZip } from "../helpers/import-fixtures.js";',
        'it("runs import-fixtures-backed suite in bunFast", () => {',
        '  const zip = makeZip([{ name: "sheet.xml", content: "<x/>", method: 8 }]);',
        "  expect(zip[0]).toBe(0x50);",
        "  expect(zip[1]).toBe(0x4b);",
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(nestedFixtureFile),
      [
        'import { expect, it } from "vitest";',
        `import { SAMPLE_ROW } from "../../fixtures/table-${id}.js";`,
        'it("keeps fixture-backed nested suite on vitestFallback", () => {',
        "  expect(SAMPLE_ROW).toBe(42);",
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(nestedFsFile),
      [
        'import { existsSync } from "node:fs";',
        'import { expect, it } from "vitest";',
        'it("keeps node:fs nested suite on vitestFallback", () => {',
        '  expect(typeof existsSync).toBe("function");',
        "});",
      ].join("\n"),
    );
    writeFileSync(
      at(nestedUnsafeHelperFile),
      [
        'import { expect, it } from "vitest";',
        `import { hasFile } from "../../helpers/unsafe-${id}.js";`,
        'it("keeps unsafe-helper nested suite on vitestFallback", () => {',
        '  expect(typeof hasFile).toBe("function");',
        "});",
      ].join("\n"),
    );

    const safeHelperPath = `tests/helpers/safe-${id}.ts`;
    const viHelperPath = `tests/helpers/vi-${id}.ts`;
    writeFileSync(
      at(safeHelperPath),
      [
        'import { expect } from "vitest";',
        'import { d } from "../../src/tax/core/params-years.js";',
        "export const checked = (value: number) => { expect(d(1)).toBe(100); return value; };",
      ].join("\n"),
    );
    writeFileSync(
      at(viHelperPath),
      ['import { expect, vi } from "vitest";', 'export const checked = () => { expect(typeof vi.fn()).toBe("function"); };'].join("\n"),
    );

    const escapeSource = [
      'import { expect, it } from "vitest";',
      'import { d } from "../../../../src/tax/core/params-years.js";',
      'it("escapes root", () => { expect(d(1)).toBe(100); });',
    ].join("\n");
    expect(eligible(`tests/tax/states/escape-${id}.test.ts`, escapeSource, root)).toBe(false);
    const expandedSource = [
      'import { PDFDocument } from "pdf-lib";',
      'import { expect, it } from "vitest";',
      'import { mergeDraftBatch } from "../../../src/pipeline/return-merge.js";',
      'import { newAppendFiles } from "../../../src/ui/upload/append-files.js";',
      'import { checkModes } from "../../../scripts/verify/check-active-docs.js";',
      `import { checked } from "../../helpers/safe-${id}.js";`,
      'it("expanded eligibility", () => {',
      '  expect(typeof PDFDocument).toBe("function");',
      '  expect(typeof mergeDraftBatch).toBeTypeOf("function");',
      '  expect(typeof newAppendFiles).toBe("function");',
      '  expect(typeof checkModes).toBe("function");',
      "});",
    ].join("\n");
    expect(eligible(`tests/tax/states/expanded-${id}.test.ts`, expandedSource, root)).toBe(true);
    const viHelperSource = [
      'import { expect, it } from "vitest";',
      `import { checked } from "../../helpers/vi-${id}.js";`,
      'it("keeps vi helper on vitestFallback", () => { expect(checked()).toBeUndefined(); });',
    ].join("\n");
    expect(eligible(`tests/tax/states/expanded-vi-${id}.test.ts`, viHelperSource, root)).toBe(false);

    try {
      const result = await invoke([
        nestedPureFile,
        directZlibFile,
        importFixturesFile,
        nestedFixtureFile,
        nestedFsFile,
        nestedUnsafeHelperFile,
      ]);
      expect(result.code, result.stderr).toBe(0);
      expect(result.report.passed).toBe(true);
      expect(result.report.bunFast).toEqual([nestedPureFile, directZlibFile, importFixturesFile]);
      expect(result.report.vitestFallback).toEqual([nestedFixtureFile, nestedFsFile, nestedUnsafeHelperFile]);
    } finally {
      for (const file of [
        nestedPureFile,
        directZlibFile,
        importFixturesFile,
        nestedFixtureFile,
        nestedFsFile,
        nestedUnsafeHelperFile,
        unsafeHelperPath,
        safeHelperPath,
        viHelperPath,
        fixtureModulePath,
        importFixturesLink,
      ]) {
        rmSync(at(file), { force: true });
      }
    }
  }, 60000);
});
