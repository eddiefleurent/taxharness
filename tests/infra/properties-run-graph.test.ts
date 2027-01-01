import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHECK_FAST_STEPS, reportGraph, resolveKeepGoing, runGraph, type Step, type StepResult } from "../../scripts/verify/run-graph.js";
import { resolveReporters } from "../../scripts/verify/vitest-reporters.js";

afterEach(() => vi.restoreAllMocks());

const nodeStep = (name: string, script: string, after?: string[]): Step => ({
  name,
  cmd: [process.execPath, "-e", script],
  ...(after ? { after } : {}),
});

function report(results: readonly StepResult[]): { ok: boolean; stdout: string; stderr: string } {
  const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const ok = reportGraph("graph", results, 100);
  const text = (spy: typeof out) => spy.mock.calls.map((call) => call.join(" ")).join("\n");
  return { ok, stdout: text(out), stderr: text(err) };
}

const finished = (name: string, code: number, output = ""): StepResult => ({ name, code, startMs: 0, ms: 10, output });

describe("run-graph keep-going mode", () => {
  it.each([
    [["check-fast"], {}, false],
    [["check-fast", "--keep-going"], {}, true],
    [["--keep-going", "check-fast"], {}, true],
    [["check-fast"], { TAXHARNESS_CHECK_KEEP_GOING: "1" }, true],
    [["check-fast"], { TAXHARNESS_CHECK_KEEP_GOING: "0" }, false],
    [["check-fast"], { TAXHARNESS_CHECK_KEEP_GOING: "" }, false],
  ])("resolves args %j with env %j to %s", (args, env, expected) => {
    expect(resolveKeepGoing(args, env)).toBe(expected);
  });

  const steps = [
    nodeStep("first-fail", "console.error('FIRST_BOOM'); process.exit(1)"),
    nodeStep("second-fail", "console.error('SECOND_BOOM'); process.exit(1)"),
    nodeStep("independent", "console.log('done')"),
    nodeStep("dependent", "process.exit(0)", ["first-fail"]),
  ];

  it("runs every independent step and reports all failures when fail-fast is off", async () => {
    const results = await runGraph(steps, { maxConcurrency: 1, failFast: false });
    const captured = report(results);
    expect(captured.ok).toBe(false);
    expect(captured.stdout).toMatch(/FAIL\s+first-fail/);
    expect(captured.stdout).toMatch(/FAIL\s+second-fail/);
    expect(captured.stdout).toMatch(/PASS\s+independent/);
    expect(captured.stdout).toMatch(/SKIP\s+dependent/);
    expect(captured.stderr).toContain("FIRST_BOOM");
    expect(captured.stderr).toContain("SECOND_BOOM");
    expect(captured.stderr).not.toContain("Cancelled");
  });

  it("stops at the first failure by default", async () => {
    const captured = report(await runGraph(steps, { maxConcurrency: 1 }));
    expect(captured.ok).toBe(false);
    expect(captured.stdout).toMatch(/FAIL\s+first-fail/);
    expect(captured.stdout).toMatch(/SKIP\s+second-fail/);
    expect(captured.stdout).toMatch(/SKIP\s+independent/);
    expect(captured.stderr).not.toContain("SECOND_BOOM");
  });
});

describe("run-graph formatting hint", () => {
  it("suggests make format only when check-biome itself failed", () => {
    expect(report([finished("check-biome", 1, "format diff"), finished("typecheck", 0)]).stderr).toContain("make format");
    vi.restoreAllMocks();
    expect(report([finished("typecheck", 1), finished("check-biome", 1)]).stderr).toContain("make format");
    vi.restoreAllMocks();
    expect(report([finished("typecheck", 1), finished("check-biome", 0)]).stderr).not.toContain("make format");
    vi.restoreAllMocks();
    const cancelled: StepResult = { ...finished("check-biome", 1), signal: "SIGTERM", aborted: true };
    expect(report([finished("typecheck", 1), cancelled]).stderr).not.toContain("make format");
  });
});

describe("check-fast coverage", () => {
  it("runs the structural invariants", () => {
    const step = CHECK_FAST_STEPS.find((candidate) => candidate.name === "structural-invariants");
    expect(step?.cmd).toContain("tests/infra/structural-invariants.test.ts");
  });

  it("dispatches bunx steps through BUN when bunx is not on PATH", async () => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-run-graph-bun-"));
    const prevBun = process.env.BUN;
    const prevPath = process.env.PATH;
    try {
      const fakeBun = join(dir, "bun");
      writeFileSync(fakeBun, '#!/bin/sh\nprintf "bun:%s\\n" "$*"\n', "utf8");
      chmodSync(fakeBun, 0o755);
      process.env.BUN = fakeBun;
      process.env.PATH = "";
      const [result] = await runGraph([{ name: "bunx-step", cmd: ["bunx", "vitest", "run", "tests/infra/structural-invariants.test.ts"] }]);
      expect(result?.code).toBe(0);
      expect(result?.output.trim()).toBe("bun:x vitest run tests/infra/structural-invariants.test.ts");
    } finally {
      if (prevBun === undefined) delete process.env.BUN;
      else process.env.BUN = prevBun;
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Vitest reporter selection", () => {
  it("keeps the animated reporter only on a terminal that can redraw", () => {
    expect(resolveReporters(["default"], { isTTY: true, term: "xterm-256color" })).toEqual(["default"]);
    expect(resolveReporters(["default"], { isTTY: false, term: "xterm-256color" })).toEqual(["dot"]);
    expect(resolveReporters(["default"], { isTTY: true, term: "dumb" })).toEqual(["dot"]);
  });

  it("preserves Vitest's agent and GitHub Actions reporters", () => {
    const piped = { isTTY: false, term: undefined };
    expect(resolveReporters(["minimal"], piped)).toEqual(["minimal"]);
    expect(resolveReporters(["default", "github-actions"], piped)).toEqual(["dot", "github-actions"]);
  });
});
