import { describe, expect, it } from "vitest";
import {
  AST_CHECK_RUNNER,
  astCheckOracle,
  type CertifiedReplay,
  GAP_RUNNER,
  gapSweepOracle,
  type Oracle,
  type ProcResult,
  REPLAY_RUNNER,
  replayOracle,
  run,
} from "../../formal/mutation/oracles.ts";
import { runAsyncProperty, runProperty, type SeededRng } from "../helpers/property-harness.js";

const REPLAY: CertifiedReplay = { payload: { rows: [] }, certified: { rows: [] }, gapCases: [] };

function proc(stderr: string, code = 1): ProcResult {
  return { code, signal: null, timedOut: false, spawnError: null, stdout: "", stderr };
}

const RUNTIME_ERRORS = ["SyntaxError", "ReferenceError", "TypeError", "RangeError", "Error"] as const;

const RUNTIME_MESSAGES = [
  "Failed to parse String to BigInt",
  "Cannot read properties of undefined",
  "x is not defined",
  "Not an integer",
  "expected 10, got 11",
] as const;

const INFRA_MESSAGES = [
  "Cannot find module './missing.js'",
  "ResolveMessage: failed to resolve",
  "Failed to resolve import",
  "ENOENT: no such file or directory",
  "Unable to open input file",
  "SyntaxError: Unexpected token }",
  "ParseError: invalid syntax",
] as const;

function runtimeOracle(choice: number, replay: CertifiedReplay): { oracle: Oracle; prefix: string } {
  if (choice === 0) return { oracle: replayOracle("z3-replay", replay), prefix: "crash " };
  if (choice === 1) return { oracle: gapSweepOracle(replay), prefix: "mismatch " };
  return { oracle: astCheckOracle(replay), prefix: "probe failed " };
}

function randomRuntimeInput(rng: SeededRng): { choice: number; stderr: string } {
  const kind = rng.pick(RUNTIME_ERRORS);
  const message = rng.pick(RUNTIME_MESSAGES);
  const suffix = rng.bool(0.5) ? "\n    at run (formal/z3/runner.ts:1:1)" : "";
  return { choice: rng.int(0, 2), stderr: `${kind}: ${message}${suffix}` };
}

describe("mutation oracle crash classification properties", () => {
  it("counts mutant-induced runtime errors as kills while keeping harness failures fatal", () => {
    const replay = REPLAY;
    runProperty({
      name: "runtime and infrastructure error stderr classification matches independent oracle",
      runs: 80,
      baseSeed: 0xb161_17ca,
      generate: (rng) => {
        if (rng.bool(0.55)) return { infra: false, ...randomRuntimeInput(rng) };
        return { infra: true, choice: rng.int(0, 2), stderr: rng.pick(INFRA_MESSAGES) };
      },
      check: (input) => {
        const { oracle, prefix } = runtimeOracle(input.choice, replay);
        if (input.infra) {
          expect(() => oracle.verdict(proc(input.stderr))).toThrow(/runner\/module error/);
          return;
        }
        let verdict: string | null = null;
        expect(() => {
          verdict = oracle.verdict(proc(input.stderr));
        }).not.toThrow();
        expect(verdict).toContain(prefix);
        expect(verdict).toContain(input.stderr.split("\n")[0]!.slice(0, 24));
      },
    });
  });

  it("classifies the BigInt parse crash as a kill instead of an infrastructure failure", () => {
    const replay = REPLAY;
    const stderr = "SyntaxError: Failed to parse String to BigInt\n    at rateToRational (src/tax/core/money.ts:33:24)";
    const results = [
      { oracle: replayOracle("z3-replay", replay), prefix: "crash " },
      { oracle: gapSweepOracle(replay), prefix: "mismatch " },
      { oracle: astCheckOracle(replay), prefix: "probe failed " },
    ];
    for (const { oracle, prefix } of results) {
      let verdict: string | null = null;
      expect(() => {
        verdict = oracle.verdict(proc(stderr));
      }).not.toThrow();
      expect(verdict).toContain(prefix);
      expect(verdict).toContain("Failed to parse String to BigInt");
    }
    expect(() => replayOracle("z3-replay", replay).verdict(proc("SyntaxError: Unexpected token }"))).toThrow(/runner\/module error/);
  });

  it("classifies an AST probe timeout as a kill while rejecting other oracle timeouts", () => {
    const replay = REPLAY;
    for (const code of [0, 1, null]) {
      const timedOut: ProcResult = { ...proc("", code ?? 1), code, signal: "SIGKILL", timedOut: true };
      const verdict = astCheckOracle(replay).verdict(timedOut);
      expect(verdict).toContain("probe failed");
      expect(verdict).toContain("timed out");
    }
    const fatal = [
      { oracle: replayOracle("z3-replay", replay), name: "z3-replay" },
      { oracle: gapSweepOracle(replay), name: "gap-sweep" },
    ];
    for (const { oracle, name } of fatal) {
      expect(() => oracle.verdict({ ...proc("", 1), timedOut: true })).toThrow(new RegExp(`${name} timed out`));
      expect(() => oracle.verdict({ ...proc("", 0), timedOut: true })).toThrow(new RegExp(`${name} timed out`));
    }
  });

  it("applies the independent timeout policy across every oracle and exit shape", () => {
    const replay = REPLAY;
    runProperty({
      name: "timed-out AST probes yield kill verdicts while replay and gap oracles fail closed",
      runs: 96,
      baseSeed: 0x713e0a,
      generate: (rng) => ({
        choice: rng.int(0, 2),
        code: rng.pick([null, 0, 1, 2, 137] as const),
        signal: rng.pick([null, "SIGKILL", "SIGTERM"] as const),
        stdout: rng.pick(["", "RESULT ok", "{}", JSON.stringify({ rows: [] })] as const),
        stderr: rng.pick(["", "Error: partial output", "SyntaxError: partial output"] as const),
      }),
      check: (input) => {
        const { oracle } = runtimeOracle(input.choice, replay);
        const timedOut: ProcResult = {
          code: input.code,
          signal: input.signal,
          timedOut: true,
          spawnError: null,
          stdout: input.stdout,
          stderr: input.stderr,
        };
        const expectedKill = oracle.name === "ast-check";
        if (expectedKill) {
          let verdict: string | null = null;
          expect(() => {
            verdict = oracle.verdict(timedOut);
          }).not.toThrow();
          expect(verdict).not.toBeNull();
          expect(verdict).toContain("timed out");
          return;
        }
        expect(() => oracle.verdict(timedOut)).toThrow(new RegExp(`${oracle.name} timed out`));
      },
    });
  });

  it("does not report timeout for a child that already exited while its pipes remain open", async () => {
    await runAsyncProperty({
      name: "exited child with inherited pipes is never classified as timed out",
      runs: 2,
      baseSeed: 0x51a9_e001,
      generate: (rng) => ({ token: `RESULT ${rng.digits(6)}`, timeoutMs: rng.int(500, 700), holdMs: rng.int(900, 1100) }),
      check: async (input) => {
        const script = [
          'const { spawn } = require("node:child_process");',
          `spawn(process.execPath, ["-e", "setTimeout(() => undefined, ${input.holdMs})"], { stdio: "inherit" }).unref();`,
          `process.stdout.write(${JSON.stringify(input.token)});`,
        ].join(" ");
        const result = await run(process.execPath, ["-e", script], process.cwd(), "", process.env, input.timeoutMs);
        expect(result.code).toBe(0);
        expect(result.signal).toBeNull();
        expect(result.timedOut).toBe(false);
        expect(result.stdout).toBe(input.token);
      },
    });
  }, 10_000);

  it("keeps spawn, signal, and runner path exports covered", () => {
    expect([REPLAY_RUNNER, GAP_RUNNER, AST_CHECK_RUNNER]).toEqual([
      "formal/z3/bun_sync_runner.js",
      "formal/z3/bun_sync_federal_gaps_sweep.js",
      "formal/z3/bun_sync_ast_checks.js",
    ]);
    const oracle = replayOracle("z3-replay", REPLAY);
    expect(() => oracle.verdict({ ...proc("", 1), spawnError: "boom" })).toThrow(/spawn failed/);
    expect(() => oracle.verdict({ ...proc("", 1), signal: "SIGKILL" })).toThrow(/terminated by signal/);
  });
});
