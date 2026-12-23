import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { chunkTestFiles } from "../../scripts/verify/run-tests-fast.js";

const root = mkdtempSync(join(tmpdir(), "taxharness-fast-executor-"));
mkdirSync(join(root, "tests"));
for (const entry of readdirSync(process.cwd())) {
  if (entry !== "tests" && entry !== ".git") symlinkSync(join(process.cwd(), entry), join(root, entry));
}
afterAll(() => rmSync(root, { recursive: true, force: true }));

const at = (path: string) => join(root, path);

function childEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    TAXHARNESS_FAIL_ON_STDERR: "1",
    TAXHARNESS_TEST_NOCACHE: "0",
    TAXHARNESS_FORMAL_NOCACHE: "0",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_ACTIONS: "true",
    CLAUDECODE: undefined,
    REPL_ID: undefined,
  };
}

async function invoke(files: string[]) {
  const child = spawn("bun", ["scripts/verify/run-tests-fast.ts", "--json", "--files-from", "-"], { cwd: root, env: childEnv() });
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

    expect(chunkTestFiles([], 200)).toEqual([]);
    const atLimit = makeFiles(200);
    expect(chunkTestFiles(atLimit, 200)).toEqual([atLimit]);

    const overLimit = makeFiles(585);
    const batches = chunkTestFiles(overLimit, 200);
    expect(batches.map((batch) => batch.length)).toEqual([200, 200, 185]);
    expect(batches.flat()).toEqual(overLimit);
    expect(new Set(batches.flat()).size).toBe(overLimit.length);
  });
});
