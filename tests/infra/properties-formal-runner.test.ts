import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computeFormalCacheKey } from "../../scripts/verify/formal-cache.js";
import { formalZ3CacheMap } from "../../scripts/verify/formal-cache-specs.js";
import { defaultStatesTxfChecks, statesTxfCacheMap } from "../../scripts/verify/run-formal-states-txf.js";
import {
  defaultFormalChecks,
  type FormalCheckSpec,
  formatReport,
  parseRunnerArgs,
  runFormalChecks,
} from "../../scripts/verify/run-formal-z3.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

describe("parallel formal-z3 runner properties", () => {
  it("propagates non-zero exit for any failing subset and buffers output without interleaving", async () => {
    await runAsyncProperty({
      name: "formal runner exit propagation and buffered ordering",
      runs: 8,
      baseSeed: 0x2026_f001,
      generate: (rng) => {
        const count = rng.int(2, 4);
        const codes = Array.from({ length: count }, () => (rng.bool(0.45) ? rng.int(1, 4) : 0));
        return { codes };
      },
      check: async ({ codes }) => {
        const specs: FormalCheckSpec[] = codes.map((code, idx) => ({
          name: `check-${idx}`,
          command: process.execPath,
          args: [
            "-e",
            `console.log("BEGIN-${idx}"); console.log("LINE2-${idx}"); if (${code} !== 0) console.error("ERR-${idx}"); process.exit(${code});`,
          ],
        }));

        const { results, wallMs, exitCode } = await runFormalChecks(specs);

        expect(results.map((r) => r.name)).toEqual(specs.map((s) => s.name));
        expect(results.map((r) => r.exitCode)).toEqual(codes);

        const firstNonZero = codes.find((code) => code !== 0) ?? 0;
        expect(exitCode).toBe(firstNonZero);

        const report = formatReport(results, wallMs);
        let cursor = -1;
        for (let idx = 0; idx < codes.length; idx++) {
          const block = `BEGIN-${idx}\nLINE2-${idx}`;
          const pos = report.indexOf(block);
          expect(pos).toBeGreaterThan(cursor);
          cursor = pos;
          if (codes[idx] !== 0) {
            expect(report).toContain(`FAIL (exit ${codes[idx]})`);
            expect(report).toContain(`ERR-${idx}`);
          }
        }
      },
    });
  });

  it("delivers the whole report through a slow pipe before a failing runner exits", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "taxharness-formal-flush-"));
    try {
      const fakePython = path.join(root, "python");
      writeFileSync(
        fakePython,
        `#!${process.execPath}\nprocess.stdout.write("x".repeat(4_000_000) + "\\nTAIL-MARKER\\n");\nprocess.exitCode = 3;\n`,
      );
      chmodSync(fakePython, 0o755);
      const child = spawn("bun", ["scripts/verify/run-formal-z3.ts", "--python", fakePython, "--spec", "tax-z3"], {
        env: { ...process.env, TAXHARNESS_FORMAL_NOCACHE: "1" },
        stdio: ["ignore", "pipe", "ignore"],
      });
      const chunks: Buffer[] = [];
      const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
      await new Promise((resolve) => setTimeout(resolve, 1500));
      child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
      expect(await closed).toBe(3);
      const output = Buffer.concat(chunks).toString("utf8");
      expect(output).toContain("TAIL-MARKER");
      expect(output).toContain("verify-formal-z3 summary");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("builds states-txf check specs without TLA jar dependency and formats custom report labels", () => {
    const specs = defaultStatesTxfChecks({ formalDir: "formal", bunPath: "/usr/local/bin/bun" });
    expect(specs.map((s) => s.name)).toEqual(["state-tax", "federal-forms", "txf-export", "broker-ingest-algebra", "state-cliffs"]);
    expect(specs.map((s) => path.basename(s.args[0]!))).toEqual([
      "check-state-tax.ts",
      "check-federal-forms-invariants.ts",
      "check-txf-export.ts",
      "check-broker-ingest-algebra.ts",
      "check-state-cliffs.ts",
    ]);

    const report = formatReport(
      specs.map((s) => ({ name: s.name, exitCode: 0, signal: null, durationMs: 1234, stdout: `RESULT ok\n`, stderr: "" })),
      1500,
      "verify-formal-states-txf",
    );
    expect(report).toContain("=== verify-formal-states-txf summary (wall 1.50s) ===");
  });

  it("pins TAXHARNESS_Z3_RETRY_TIMEOUT_MS=0 on tax-z3 and fails without caching when retry: lines appear", async () => {
    const defaultSpecs = defaultFormalChecks({ formalDir: "formal", bunPath: "/usr/local/bin/bun", pythonPath: "python3" });
    expect(defaultSpecs.map((spec) => spec.name)).toEqual(["tax-z3", "return-merge", "source-conservation"]);
    expect(defaultFormalChecks(parseRunnerArgs([])).map((spec) => spec.name)).toEqual(["tax-z3", "return-merge", "source-conservation"]);
    expect(defaultFormalChecks(parseRunnerArgs(["--spec", "tax-z3"])).map((spec) => spec.name)).toEqual(["tax-z3"]);
    expect(defaultFormalChecks(parseRunnerArgs(["--spec", "source-conservation"])).map((spec) => spec.name)).toEqual([
      "source-conservation",
    ]);
    const taxZ3 = defaultSpecs.find((spec) => spec.name === "tax-z3");
    expect(taxZ3?.env).toEqual({ TAXHARNESS_Z3_RETRY_TIMEOUT_MS: "0" });
    expect(taxZ3?.cache?.toolPins?.retryPolicy).toBe("zero");

    const variants = [
      'console.log("pool: 2 worker(s)"); console.log("retry: qdcg_cents first attempt was undecided"); console.log("RESULT ok");',
      'console.log("pool: 2 worker(s)"); console.log("  retry: replay"); console.log("RESULT ok");',
      'console.log("pool: 2 worker(s)"); console.error("retry: replay"); console.log("RESULT ok");',
    ];
    for (const script of variants) {
      const cacheDir = mkdtempSync(path.join(tmpdir(), "taxharness-formal-retry-cache-"));
      try {
        const retrySpec: FormalCheckSpec = {
          name: "tax-z3",
          command: process.execPath,
          args: ["-e", script],
          cache: { extraInputs: ["package.json"], toolPins: { retryPolicy: "zero" }, cacheDir, env: {} },
        };

        const { results, wallMs, exitCode } = await runFormalChecks([retrySpec]);
        expect(exitCode).toBe(1);
        expect(results[0]!.exitCode).toBe(0);
        expect(readdirSync(cacheDir)).toEqual([]);

        const report = formatReport(results, wallMs);
        expect(report).toContain("=== [FAIL (exit 0, disallowed retry)] tax-z3");
        expect(report).toContain("  FAIL  tax-z3");
      } finally {
        rmSync(cacheDir, { recursive: true, force: true });
      }
    }
  });

  it("rejects unknown --spec names and keeps the unfiltered all-spec list", () => {
    expect(() => defaultFormalChecks(parseRunnerArgs(["--spec", "does-not-exist"]))).toThrow("unknown formal spec");
    expect(() => defaultFormalChecks(parseRunnerArgs(["--spec"]))).toThrow("unknown formal spec");
    expect(() => defaultFormalChecks(parseRunnerArgs(["--spec", "tax-z3", "--spec", "does-not-exist"]))).toThrow("unknown formal spec");
    const unknown = spawnSync("bun", ["scripts/verify/run-formal-z3.ts", "--spec", "does-not-exist"], { encoding: "utf8" });
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("unknown formal spec");
    const missing = spawnSync("bun", ["scripts/verify/run-formal-z3.ts", "--spec"], { encoding: "utf8" });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("unknown formal spec");
  });

  it("fails closed for random unknown formal spec names", () => {
    runProperty({
      name: "unknown formal spec names are rejected",
      runs: 24,
      baseSeed: 0x5bec_f011,
      generate: (rng) => `spec-${rng.int(0, 1_000_000)}`,
      check: (name) => {
        expect(["tax-z3", "return-merge", "source-conservation"]).not.toContain(name);
        expect(() => defaultFormalChecks(parseRunnerArgs(["--spec", name]))).toThrow("unknown formal spec");
      },
    });
  });

  it("invalidates the source-conservation cache key when conservation scenarios or pipeline dedupe change", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "taxharness-conservation-cache-"));
    try {
      for (const rel of [
        "tsconfig.json",
        "package.json",
        "bun.lock",
        "formal/conservation",
        "src/pipeline",
        "src/security/pdf-preflight.ts",
        "src/parsers/txf.ts",
        "src/tax",
      ]) {
        cpSync(path.resolve(rel), path.join(tmp, rel), { recursive: true });
      }
      const cacheSpec = formalZ3CacheMap("formal", "python3")["source-conservation"];
      expect(cacheSpec?.entrypoints).toEqual(["formal/conservation/check-conservation.ts"]);
      if (!cacheSpec) throw new Error("missing source-conservation cache spec");
      const baseKey = await computeFormalCacheKey({ name: "source-conservation", cwd: tmp, ...cacheSpec });

      const scenariosPath = path.join(tmp, "formal/conservation/conservation-scenarios.ts");
      appendFileSync(scenariosPath, "\nexport const cacheProbeScenarios = 1;\n");
      const afterScenarios = await computeFormalCacheKey({ name: "source-conservation", cwd: tmp, ...cacheSpec });
      expect(afterScenarios).not.toBe(baseKey);

      const dedupePath = path.join(tmp, "src/pipeline/dedupe.ts");
      appendFileSync(dedupePath, "\nexport const cacheProbeDedupe = 1;\n");
      const afterDedupe = await computeFormalCacheKey({ name: "source-conservation", cwd: tmp, ...cacheSpec });
      expect(afterDedupe).not.toBe(afterScenarios);
      expect(afterDedupe).not.toBe(baseKey);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("preserves states-txf cache keys on unrelated formal edits while invalidating on traced imports and worker edits", async () => {
    const workspace = mkdtempSync(path.join(tmpdir(), "taxharness-states-txf-cache-"));
    try {
      const formalDir = "formal";
      for (const dir of ["states", "federal", "export", "mutation", "conservation"]) {
        mkdirSync(path.join(workspace, formalDir, dir), { recursive: true });
      }
      writeFileSync(path.join(workspace, "tsconfig.json"), "{}\n");
      writeFileSync(path.join(workspace, "package.json"), '{"name":"fixture"}\n');
      writeFileSync(path.join(workspace, formalDir, "states", "state-dep.ts"), "export const s = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "states", "check-state-tax.ts"),
        'import { s } from "./state-dep.js";\nexport const stateOk = s;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "states", "state-tax-worker.ts"), "export const stw = 1;\n");
      writeFileSync(path.join(workspace, formalDir, "states", "cliff-worker.ts"), "export const cw = 1;\n");
      writeFileSync(path.join(workspace, formalDir, "states", "cliff-dep.ts"), "export const cl = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "states", "check-state-cliffs.ts"),
        'import { cl } from "./cliff-dep.js";\nexport const cliffOk = cl;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "federal", "federal-dep.ts"), "export const f = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "federal", "check-federal-forms-invariants.ts"),
        'import { f } from "./federal-dep.js";\nexport const fedOk = f;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "export", "txf-dep.ts"), "export const t = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "export", "check-txf-export.ts"),
        'import { t } from "./txf-dep.js";\nexport const txfOk = t;\n',
      );
      mkdirSync(path.join(workspace, formalDir, "parsers"), { recursive: true });
      writeFileSync(path.join(workspace, formalDir, "parsers", "parser-dep.ts"), "export const p = 1;\n");
      writeFileSync(
        path.join(workspace, formalDir, "parsers", "check-broker-ingest-algebra.ts"),
        'import { p } from "./parser-dep.js";\nexport const parserOk = p;\n',
      );
      writeFileSync(path.join(workspace, formalDir, "mutation", "equivalent-mutants.ts"), "export const m = 1;\n");
      writeFileSync(path.join(workspace, formalDir, "conservation", "check-conservation.ts"), "export const c = 1;\n");

      const cacheMap = statesTxfCacheMap(formalDir);
      const specs = defaultStatesTxfChecks({ formalDir, bunPath: "/usr/local/bin/bun" });
      const checks = ["state-tax", "federal-forms", "txf-export", "broker-ingest-algebra", "state-cliffs"] as const;
      for (const name of checks) {
        expect(cacheMap[name]?.extraInputs).toEqual(["tsconfig.json", "package.json"]);
        expect(cacheMap[name]?.extraInputs).not.toContain(path.join(formalDir, "**/*.ts"));
        expect(specs.find((spec) => spec.name === name)?.cache).toEqual(cacheMap[name]);
      }

      const initial = Object.fromEntries(
        await Promise.all(
          checks.map(async (name) => [name, await computeFormalCacheKey({ name, cwd: workspace, ...cacheMap[name]! })] as const),
        ),
      );

      writeFileSync(path.join(workspace, formalDir, "mutation", "equivalent-mutants.ts"), "export const m = 2;\n");
      writeFileSync(path.join(workspace, formalDir, "conservation", "check-conservation.ts"), "export const c = 2;\n");
      for (const name of checks) {
        expect(await computeFormalCacheKey({ name, cwd: workspace, ...cacheMap[name]! })).toBe(initial[name]);
      }

      writeFileSync(path.join(workspace, formalDir, "states", "state-tax-worker.ts"), "export const stw = 2;\n");
      const stateAfterWorker = await computeFormalCacheKey({ name: "state-tax", cwd: workspace, ...cacheMap["state-tax"]! });
      expect(stateAfterWorker).not.toBe(initial["state-tax"]);
      expect(await computeFormalCacheKey({ name: "txf-export", cwd: workspace, ...cacheMap["txf-export"]! })).toBe(initial["txf-export"]);

      writeFileSync(path.join(workspace, formalDir, "states", "cliff-worker.ts"), "export const cw = 2;\n");
      const fedAfterCliffWorker = await computeFormalCacheKey({ name: "federal-forms", cwd: workspace, ...cacheMap["federal-forms"]! });
      const cliffsAfterCliffWorker = await computeFormalCacheKey({ name: "state-cliffs", cwd: workspace, ...cacheMap["state-cliffs"]! });
      expect(fedAfterCliffWorker).not.toBe(initial["federal-forms"]);
      expect(cliffsAfterCliffWorker).not.toBe(initial["state-cliffs"]);
      expect(await computeFormalCacheKey({ name: "state-tax", cwd: workspace, ...cacheMap["state-tax"]! })).toBe(stateAfterWorker);
      expect(await computeFormalCacheKey({ name: "txf-export", cwd: workspace, ...cacheMap["txf-export"]! })).toBe(initial["txf-export"]);

      writeFileSync(path.join(workspace, formalDir, "states", "state-dep.ts"), "export const s = 2;\n");
      expect(await computeFormalCacheKey({ name: "state-tax", cwd: workspace, ...cacheMap["state-tax"]! })).not.toBe(stateAfterWorker);

      writeFileSync(path.join(workspace, formalDir, "federal", "federal-dep.ts"), "export const f = 2;\n");
      expect(await computeFormalCacheKey({ name: "federal-forms", cwd: workspace, ...cacheMap["federal-forms"]! })).not.toBe(
        fedAfterCliffWorker,
      );

      writeFileSync(path.join(workspace, formalDir, "states", "cliff-dep.ts"), "export const cl = 2;\n");
      expect(await computeFormalCacheKey({ name: "state-cliffs", cwd: workspace, ...cacheMap["state-cliffs"]! })).not.toBe(
        cliffsAfterCliffWorker,
      );

      writeFileSync(path.join(workspace, formalDir, "export", "txf-dep.ts"), "export const t = 2;\n");
      expect(await computeFormalCacheKey({ name: "txf-export", cwd: workspace, ...cacheMap["txf-export"]! })).not.toBe(
        initial["txf-export"],
      );
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
