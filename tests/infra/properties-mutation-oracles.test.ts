import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { wrapFailFastRows } from "../../formal/mutation/mutant-worker.ts";
import { MUTATION_TARGETS } from "../../formal/mutation/mutants.ts";
import {
  AST_CHECK_RUNNER,
  assertCertifiedPayloadAlignment,
  astCheckOracle,
  CERTIFIED_SIDECAR_RUNNERS,
  type CertifiedReplay,
  GAP_RUNNER,
  gapSweepOracle,
  judge,
  loadReplayCapture,
  type Oracle,
  type ProcResult,
  REPLAY_RUNNER,
  replayOracle,
  resolveOracleCapturePaths,
  run,
  sidecarOracle,
} from "../../formal/mutation/oracles.ts";
import {
  buildStaticReachability,
  evaluateTargetSliceReachability,
  REPLAY_SECTION_ROOTS,
  type StaticReachability,
} from "../../formal/mutation/reachability.ts";
import { instrumentBlockFunctions, type PristineCoverage, planMutantEvaluation } from "../../formal/mutation/worker-pool.ts";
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

const STATE_SCRIPT = [
  'const fs = require("node:fs");',
  'const modes = fs.readFileSync("state.txt", "utf8").trim().split(",");',
  'const runsPath = "runs.txt";',
  'const count = fs.existsSync(runsPath) ? Number(fs.readFileSync(runsPath, "utf8")) : 0;',
  "fs.writeFileSync(runsPath, String(count + 1));",
  "const mode = modes[Math.min(count, modes.length - 1)];",
  'if (mode === "hang") { for (;;) {} }',
  'if (mode === "crash") { process.stderr.write("RangeError: fixture crash\\n"); process.exit(1); }',
  'if (mode === "mismatch") { process.stdout.write("wrong"); process.exit(0); }',
  'process.stdout.write("ok");',
].join(" ");

function scriptedOracle(timeoutMs: number): Oracle {
  return {
    name: "scripted-oracle",
    args: ["-e", STATE_SCRIPT],
    input: "",
    timeoutMs,
    verdict(result) {
      if (result.timedOut) throw new Error("scripted-oracle timed out");
      if (result.spawnError !== null) throw new Error(`scripted-oracle spawn failed: ${result.spawnError}`);
      if (result.signal !== null) throw new Error(`scripted-oracle terminated by signal ${result.signal}`);
      if (result.code !== 0) return `crash ${result.stderr.trim()}`;
      return result.stdout.trim() === "ok" ? null : `mismatch ${result.stdout.trim()}`;
    },
  };
}

function dirWithModes(root: string, name: string, modes: string): string {
  const dir = path.join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "state.txt"), modes);
  return dir;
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

  it("rejects unconfirmed AST probe timeouts while accepting completed RESULT ok probes", () => {
    const replay = REPLAY;
    for (const code of [0, 1, null]) {
      const timedOut: ProcResult = { ...proc("", code ?? 1), code, signal: "SIGKILL", timedOut: true };
      expect(() => astCheckOracle(replay).verdict(timedOut)).toThrow(/ast-check timed out/);
      expect(astCheckOracle(replay).verdict({ ...timedOut, stdout: "RESULT ok\n" })).toBeNull();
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
      name: "unconfirmed AST probe timeouts fail closed, completed probes pass, and other oracle timeouts fail closed",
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
        if (oracle.name === "ast-check" && input.stdout.trim() === "RESULT ok") {
          expect(oracle.verdict(timedOut)).toBeNull();
          return;
        }
        expect(() => oracle.verdict(timedOut)).toThrow(new RegExp(`${oracle.name} timed out`));
      },
    });
  });

  it("counts a timed-out mutant as a kill only after a passing pristine control and repeated timeout", async () => {
    await runAsyncProperty({
      name: "judge timeout classification uses pristine control and repeat evidence",
      runs: 8,
      baseSeed: 0x71e0_a11e,
      generate: (rng) => ({
        mutant: rng.pick(["hang", "ok", "crash", "mismatch"] as const),
        control: rng.pick(["ok", "hang", "crash", "mismatch"] as const),
      }),
      check: async (input) => {
        const root = mkdtempSync(path.join(tmpdir(), "th-judge-timeout-"));
        try {
          const mutantDir = dirWithModes(root, "mutant", input.mutant);
          const controlDir = dirWithModes(root, "control", input.control);
          const oracle = scriptedOracle(500);
          if (input.mutant === "hang") {
            if (input.control === "ok") {
              const result = await judge(mutantDir, [oracle], controlDir);
              expect(result.killer).toBe(oracle.name);
              expect(result.detail).toBe("scripted-oracle timed out after passing pristine control");
            } else {
              await expect(judge(mutantDir, [oracle], controlDir)).rejects.toThrow(
                /scripted-oracle timed out without a passing pristine control/,
              );
            }
            return;
          }
          const result = await judge(mutantDir, [oracle], controlDir);
          if (input.mutant === "ok") {
            expect(result).toEqual({ killer: null, detail: "agrees with every certified Z3 replay row" });
          } else if (input.mutant === "crash") {
            expect(result.killer).toBe(oracle.name);
            expect(result.detail).toBe("crash RangeError: fixture crash");
          } else {
            expect(result.killer).toBe(oracle.name);
            expect(result.detail).toBe("mismatch wrong");
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  }, 30_000);

  it("does not count a transient timeout as a kill when the repeated mutant run completes", async () => {
    await runAsyncProperty({
      name: "transient mutant timeouts defer to the repeated execution verdict",
      runs: 4,
      baseSeed: 0x71e0_b22e,
      generate: (rng) => ({ repeat: rng.pick(["ok", "crash", "mismatch", "hang"] as const) }),
      check: async (input) => {
        const root = mkdtempSync(path.join(tmpdir(), "th-judge-repeat-"));
        try {
          const mutantDir = dirWithModes(root, "mutant", `hang,${input.repeat}`);
          const controlDir = dirWithModes(root, "control", "ok");
          const result = await judge(mutantDir, [scriptedOracle(500)], controlDir);
          if (input.repeat === "ok") {
            expect(result).toEqual({ killer: null, detail: "agrees with every certified Z3 replay row" });
          } else if (input.repeat === "crash") {
            expect(result.killer).toBe("scripted-oracle");
            expect(result.detail).toBe("crash RangeError: fixture crash");
          } else if (input.repeat === "mismatch") {
            expect(result.killer).toBe("scripted-oracle");
            expect(result.detail).toBe("mismatch wrong");
          } else {
            expect(result.killer).toBe("scripted-oracle");
            expect(result.detail).toBe("scripted-oracle timed out after passing pristine control");
          }
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  }, 30_000);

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

  it("prunes only unreachable or provably unexecuted sections while staying conservative for untracked symbols and unknown sections", () => {
    const sections = ["qdcg", "worksheets.scheduleA", "extraForms.form8960", "extraForms.unknownFuture"] as const;
    runProperty({
      name: "planMutantEvaluation matches independent reachability and execution-prefix oracle",
      runs: 80,
      baseSeed: 0x9a1c_0de1,
      generate: (rng) => ({
        tracked: rng.bool(0.65),
        moduleInitHit: rng.bool(0.25),
        gapStatic: rng.bool(0.5),
        gapHit: rng.bool(0.5),
        hasSlice: rng.bool(0.7),
        staticMask: sections.map((_, i) => (i === 3 ? true : rng.bool(0.5))),
        hitMask: sections.map(() => rng.bool(0.5)),
      }),
      check: (input) => {
        const rel = "src/tax/sample.ts";
        const fnName = input.tracked ? "blockFn" : "MODULE_CONST";
        const fnKey = `${rel}|${fnName}`;
        const slice = input.hasSlice ? ["qdcg"] : [];
        const target = { rel, slice };
        const reachability: StaticReachability = {
          gapReachableTargets: input.gapStatic ? new Set([rel]) : new Set(),
          sectionReachableTargets: new Map(
            sections.map((section, idx) => [section, idx === 3 ? "all" : input.staticMask[idx] ? new Set([rel]) : new Set<string>()]),
          ),
          reloadFilesFor: () => [rel],
          isGapReachable: (r) => input.gapStatic && r === rel,
          reachableSectionsFor: (r, all) => all.filter((_, idx) => idx === 3 || (input.staticMask[idx] && r === rel)),
        };
        const executedBySection = new Map<string, Set<string>>();
        sections.forEach((section, idx) => {
          executedBySection.set(section, input.hitMask[idx] ? new Set([fnKey]) : new Set());
        });
        const coverage: PristineCoverage = {
          instrumentedFnKeys: input.tracked ? new Set([fnKey]) : new Set(),
          executedBySection,
          executedByGapSweep: input.gapHit ? new Set([fnKey]) : new Set(),
          moduleInitHits: input.moduleInitHit ? new Set([fnKey]) : new Set(),
        };

        const plan = planMutantEvaluation(target, fnName, sections, reachability, coverage);
        const conservative = !input.tracked || input.moduleInitHit;
        const canHit = (idx: number) => conservative || Boolean(input.hitMask[idx]);
        expect(plan.slice).toEqual(input.hasSlice && canHit(0) ? ["qdcg"] : []);
        expect(plan.runGap).toBe(input.gapStatic && (conservative || input.gapHit));

        const expectedRemaining = sections.filter((section, idx) => {
          if (slice.includes(section)) return false;
          const staticallyReachable = idx === 3 || Boolean(input.staticMask[idx]);
          return staticallyReachable && canHit(idx);
        });
        expect([...plan.fastRemaining, ...plan.slowRemaining].sort()).toEqual([...expectedRemaining].sort());
        expect(plan.slowRemaining).toEqual(expectedRemaining.filter((s) => s === "extraForms.form8960"));
      },
    });
  });

  it("instruments only block-bodied top-level functions and validates replay captures fail-closed", () => {
    const source = [
      "export const CONST = 42;",
      "export const concise = (x: number) => x + 1;",
      "export function blockFn(x: number): number {",
      "  return x * 2;",
      "}",
      "const arrowBlock = (y: number) => {",
      "  return y + CONST;",
      "};",
    ].join("\n");
    const { text, instrumentedNames } = instrumentBlockFunctions("src/tax/demo.ts", source);
    expect(instrumentedNames.sort()).toEqual(["arrowBlock", "blockFn"]);
    expect(text).toContain('globalThis.__thHit?.("src/tax/demo.ts|blockFn")');
    expect(text).toContain('globalThis.__thHit?.("src/tax/demo.ts|arrowBlock")');
    expect(text).not.toContain('concise"');

    const root = mkdtempSync(path.join(tmpdir(), "th-capture-load-"));
    try {
      const missing = path.join(root, "missing.json");
      expect(loadReplayCapture(missing)).toBeNull();
      const corrupt = path.join(root, "corrupt.json");
      writeFileSync(corrupt, "{not-json");
      expect(loadReplayCapture(corrupt)).toBeNull();
      const badShape = path.join(root, "bad.json");
      writeFileSync(badShape, JSON.stringify({ payload: [], certified: {} }));
      expect(loadReplayCapture(badShape)).toBeNull();
      const validReplay = path.join(root, "replay.json");
      const validGap = path.join(root, "gap.json");
      writeFileSync(validReplay, JSON.stringify({ payload: { qdcg: [] }, certified: { qdcg: [] } }));
      writeFileSync(validGap, JSON.stringify([{ kind: "_salt" }]));
      expect(loadReplayCapture(validReplay)).toEqual({ payload: { qdcg: [] }, certified: { qdcg: [] }, gapCases: [] });
      expect(loadReplayCapture(validReplay, validGap)).toEqual({
        payload: { qdcg: [] },
        certified: { qdcg: [] },
        gapCases: [{ kind: "_salt" }],
      });
      expect(loadReplayCapture(validReplay, missing)).toBeNull();

      const missingCertified = path.join(root, "missing-certified.json");
      writeFileSync(
        missingCertified,
        JSON.stringify({ payload: { qdcg: [{}], extraForms: { form8960: [{}] } }, certified: { qdcg: [{}] } }),
      );
      expect(loadReplayCapture(missingCertified)).toBeNull();
      expect(() => assertCertifiedPayloadAlignment({ qdcg: [{}], extraForms: { form8960: [{}] } }, { qdcg: [{}] })).toThrow(
        /missing certified rows for payload section extraForms\.form8960/,
      );

      const rowCountMismatch = path.join(root, "row-mismatch.json");
      writeFileSync(rowCountMismatch, JSON.stringify({ payload: { qdcg: [{}, {}] }, certified: { qdcg: [{}] } }));
      expect(loadReplayCapture(rowCountMismatch)).toBeNull();
      expect(() => assertCertifiedPayloadAlignment({ qdcg: [{}, {}] }, { qdcg: [{}] })).toThrow(/certified row count mismatch/);

      const assertionOnly = path.join(root, "assertion-only.json");
      writeFileSync(
        assertionOnly,
        JSON.stringify({ payload: { qdcg: [{}], extraForms: { nonJointSpouse: [{}] } }, certified: { qdcg: [{}] } }),
      );
      expect(loadReplayCapture(assertionOnly)).toEqual({
        payload: { qdcg: [{}], extraForms: { nonJointSpouse: [{}] } },
        certified: { qdcg: [{}] },
        gapCases: [],
      });

      const relOracleDir = path.relative(process.cwd(), root);
      const resolved = resolveOracleCapturePaths(relOracleDir);
      expect(path.isAbsolute(resolved.replayPath)).toBe(true);
      expect(path.isAbsolute(resolved.gapPath)).toBe(true);
      expect(resolved.replayPath).toBe(path.join(root, "replay-oracle.json"));
      expect(resolved.gapPath).toBe(path.join(root, "gap-oracle.json"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("includes src/tax/states runtime dependents in the worker reload closure so cached state modules cannot retain stale tax helpers", () => {
    const reachability = buildStaticReachability(process.cwd(), ["extraForms.form8960"]);
    const moneyReloads = reachability.reloadFilesFor("src/tax/core/money.ts");
    expect(moneyReloads).toContain("src/tax/states/client.ts");
    expect(moneyReloads).toContain("src/tax/core-engine.ts");
  });

  it("reloads every module on a runtime import chain from the replay runner to a mutated file, wherever the links live", () => {
    const folders = ["src/ai", "src/config", "src/export/shared", "src/pipeline", "src/tax/core", "src/ai/native-pdf"];
    const links = [
      (spec: string) => `import { value } from "${spec}";\nexport const own = value;\n`,
      (spec: string) => `export { value } from "${spec}";\n`,
      (spec: string) => `import type { Shape } from "${spec}";\nexport * from "${spec}";\n`,
    ];
    runProperty({
      name: "worker reload closure covers the generated import chain",
      runs: 25,
      baseSeed: 0x7e10_ad5e,
      generate: (rng) => ({
        chain: Array.from({ length: rng.int(1, 5) }, () => ({
          folder: rng.int(0, folders.length - 1),
          link: rng.int(0, links.length - 1),
        })),
      }),
      check: ({ chain }) => {
        const root = mkdtempSync(path.join(tmpdir(), "taxharness-reload-"));
        try {
          const target = "src/tax/core/target.ts";
          const modules = chain.map(({ folder }, index) => `${folders[folder]}/link${index}.ts`);
          const runner = "formal/z3/runner.js";
          const write = (rel: string, text: string) => {
            mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
            writeFileSync(path.join(root, rel), text);
          };
          const specifier = (from: string, to: string) => {
            const relative = path.relative(path.dirname(from), to).replace(/\.ts$/, ".js");
            return relative.startsWith(".") ? relative : `./${relative}`;
          };
          write(target, "export const value = 1;\nexport interface Shape { value: number }\n");
          write("src/ai/unrelated.ts", "export const other = 2;\n");
          write(runner, `import "${specifier(runner, modules[0] ?? target)}";\nimport "../../src/ai/unrelated.ts";\n`);
          modules.forEach((rel, index) => {
            write(rel, links[chain[index]?.link ?? 0]?.(specifier(rel, modules[index + 1] ?? target)) ?? "");
          });
          expect(buildStaticReachability(root, []).reloadFilesFor(target)).toEqual([...modules, runner, target].sort());
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
    expect(buildStaticReachability(process.cwd(), []).reloadFilesFor("src/tax/core/params.ts")).toContain("src/ai/index.ts");
  });

  it("matches JSON array serialization parity for undefined, -0, and nested rows in wrapFailFastRows", () => {
    const rows = [{ noHsa: true }, { noHsa: false }, { noHsa: false }];
    const outputs: unknown[] = [undefined, { deduction: 0 }, { deduction: -0, note: undefined }];
    const certifiedJson = JSON.parse(JSON.stringify(outputs)).map((item: unknown) => JSON.stringify(item));
    const checked = new Set<string>();
    const wrapped = wrapFailFastRows("hsa", rows, certifiedJson, checked);
    const mapped = wrapped.map((_, idx) => outputs[idx]);
    expect(mapped).toEqual(outputs);
    expect(checked.has("hsa")).toBe(true);

    const mismatchChecked = new Set<string>();
    const wrappedMismatch = wrapFailFastRows("hsa", rows, certifiedJson, mismatchChecked);
    expect(() => wrappedMismatch.map((_, idx) => (idx === 0 ? { deduction: 1 } : outputs[idx]))).toThrow(/hsa\[0\]/);
    expect(mismatchChecked.has("hsa")).toBe(false);
  });

  it("loads multi-sidecar oracle captures fail-closed and plans sidecars by reachability and pristine coverage", () => {
    expect(CERTIFIED_SIDECAR_RUNNERS.map((s) => s.id)).toEqual(["gap-sweep", "federal-worksheets", "deduction-elections"]);
    const wsSpec = CERTIFIED_SIDECAR_RUNNERS[1];
    if (!wsSpec) throw new Error("expected federal-worksheets sidecar spec");
    const wsOracle = sidecarOracle(wsSpec, [{ name: "depreciation" }]);
    expect(wsOracle.verdict({ ...proc("", 0), stdout: "1\n" })).toBeNull();
    expect(wsOracle.verdict({ ...proc("", 0), stdout: "0\n" })).toBe("count 0");
    expect(wsOracle.verdict(proc("Error: depreciation expected 1, got 2"))).toContain("mismatch ");

    const root = mkdtempSync(path.join(tmpdir(), "th-sidecar-capture-"));
    try {
      const paths = resolveOracleCapturePaths(root);
      writeFileSync(paths.replayPath, JSON.stringify({ payload: { qdcg: [] }, certified: { qdcg: [] } }));
      for (const spec of CERTIFIED_SIDECAR_RUNNERS) {
        const filePath = paths.sidecarPaths[spec.id];
        if (!filePath) throw new Error(`missing path for ${spec.id}`);
        writeFileSync(filePath, JSON.stringify([{ runner: spec.id }]));
      }
      const loaded = loadReplayCapture(paths.replayPath, paths.gapPath, paths.sidecarPaths);
      expect(loaded?.sidecarCases).toEqual({
        "gap-sweep": [{ runner: "gap-sweep" }],
        "federal-worksheets": [{ runner: "federal-worksheets" }],
        "deduction-elections": [{ runner: "deduction-elections" }],
      });
      const missingOne = { ...paths.sidecarPaths, "federal-worksheets": path.join(root, "absent.json") };
      expect(loadReplayCapture(paths.replayPath, paths.gapPath, missingOne)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    const rel = "src/tax/form-4562.ts";
    const fnKey = `${rel}|calculateForm4562`;
    const reachability: StaticReachability = {
      gapReachableTargets: new Set(),
      sidecarReachableTargets: new Map([
        ["gap-sweep", new Set()],
        ["federal-worksheets", new Set([rel])],
        ["deduction-elections", new Set([rel])],
      ]),
      sectionReachableTargets: new Map(),
      reloadFilesFor: () => [rel],
      isGapReachable: () => false,
      reachableSidecarsFor: (r) => (r === rel ? ["federal-worksheets", "deduction-elections"] : []),
      reachableSectionsFor: () => [],
    };
    const coverage: PristineCoverage = {
      instrumentedFnKeys: new Set([fnKey]),
      executedBySection: new Map(),
      executedByGapSweep: new Set(),
      executedBySidecar: new Map([
        ["federal-worksheets", new Set([fnKey])],
        ["deduction-elections", new Set()],
      ]),
    };
    const trackedPlan = planMutantEvaluation({ rel, slice: [] }, "calculateForm4562", [], reachability, coverage);
    expect(trackedPlan.sidecars).toEqual(["federal-worksheets"]);
    expect(trackedPlan.runGap).toBe(false);

    const untrackedPlan = planMutantEvaluation({ rel, slice: [] }, "CONST_VALUE", [], reachability, coverage);
    expect(untrackedPlan.sidecars).toEqual(["federal-worksheets", "deduction-elections"]);
  });

  it("validates MUTATION_TARGETS slice reachability and rejects unreachable or unbacked slices", () => {
    const reachability = buildStaticReachability(process.cwd(), Object.keys(REPLAY_SECTION_ROOTS));
    expect(evaluateTargetSliceReachability(MUTATION_TARGETS, reachability)).toEqual([]);

    const badSlices = evaluateTargetSliceReachability(
      [
        { rel: "src/tax/form-4562.ts", slice: ["extraForms.form8582Depreciation"] },
        { rel: "src/tax/core/elective-deferrals.ts", slice: ["worksheets.se"] },
        { rel: "src/tax/core/tapers.ts", slice: ["extraForms.nonexistentSection"] },
        { rel: "src/tax/unbacked-orphan-module.ts", slice: [] },
      ],
      reachability,
    );
    expect(badSlices).toEqual([
      'src/tax/form-4562.ts: slice section "extraForms.form8582Depreciation" does not statically reach src/tax/form-4562.ts',
      'src/tax/core/elective-deferrals.ts: slice section "worksheets.se" does not statically reach src/tax/core/elective-deferrals.ts',
      'src/tax/core/tapers.ts: slice section "extraForms.nonexistentSection" is missing from REPLAY_SECTION_ROOTS',
      "src/tax/unbacked-orphan-module.ts: empty slice is not reachable from any wired certified sidecar runner",
    ]);
  });
});
