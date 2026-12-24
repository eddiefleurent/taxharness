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
} from "../../formal/mutation/oracles.ts";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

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

  it("classifies AST probe timeouts as kills while rejecting replay and gap-sweep timeouts", () => {
    const replay = REPLAY;
    expect(astCheckOracle(replay).verdict({ ...proc("", 1), timedOut: true })).toBe("probe failed timed out");
    expect(astCheckOracle(replay).verdict({ ...proc("", 0), timedOut: true })).toBe("probe failed timed out");
    const results = [
      { oracle: replayOracle("z3-replay", replay), name: "z3-replay" },
      { oracle: gapSweepOracle(replay), name: "gap-sweep" },
    ];
    for (const { oracle, name } of results) {
      expect(() => oracle.verdict({ ...proc("", 1), timedOut: true })).toThrow(new RegExp(`${name} timed out`));
      expect(() => oracle.verdict({ ...proc("", 0), timedOut: true })).toThrow(new RegExp(`${name} timed out`));
    }
  });

  it("keeps hanging AST probe timeouts as kills while replay and gap-sweep timeouts fail closed", () => {
    const replay = REPLAY;
    runProperty({
      name: "timed-out process result classification matches independent per-oracle oracle",
      runs: 80,
      baseSeed: 0x713e0a,
      generate: (rng) => ({
        choice: rng.int(0, 2),
        code: rng.pick([null, 0, 1, 2, 137] as const),
        stdout: rng.pick(["", "RESULT ok", "{}", JSON.stringify({ rows: [] })] as const),
        stderr: rng.pick(["", "Error: partial output", "SyntaxError: partial output"] as const),
      }),
      check: (input) => {
        const { oracle } = runtimeOracle(input.choice, replay);
        const timedOut: ProcResult = {
          code: input.code,
          signal: null,
          timedOut: true,
          spawnError: null,
          stdout: input.stdout,
          stderr: input.stderr,
        };
        if (input.choice === 2) {
          let verdict: string | null = null;
          expect(() => {
            verdict = oracle.verdict(timedOut);
          }).not.toThrow();
          expect(verdict).toBe("probe failed timed out");
          return;
        }
        expect(() => oracle.verdict(timedOut)).toThrow(new RegExp(`${oracle.name} timed out`));
      },
    });
  });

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
