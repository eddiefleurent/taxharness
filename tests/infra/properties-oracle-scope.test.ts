import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import ts from "typescript5";
import { afterAll, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { MUTATION_TARGETS } from "../../formal/mutation/mutants.ts";
import { oracleScopeForChangedFiles, sidecarIdsForTargets } from "../../formal/mutation/oracle-scope.ts";
import {
  CERTIFIED_SIDECAR_RUNNERS,
  certify,
  loadReplayCapture,
  resolveCertifiedOracles,
  resolveOracleCapturePaths,
} from "../../formal/mutation/oracles.ts";

const ROOT = process.cwd();
const ALL_IDS = CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.id);
const SCRATCH = mkdtempSync(path.join(tmpdir(), "taxharness-oracle-scope-"));

afterAll(() => rmSync(SCRATCH, { recursive: true, force: true }));

function freshDir(): string {
  return mkdtempSync(path.join(SCRATCH, "case-"));
}

function resolveImport(from: string, specifier: string): string | null {
  const rootRelative = specifier.startsWith("./src/") || specifier.startsWith("./formal/");
  const base = path.resolve(rootRelative ? ROOT : path.dirname(from), specifier);
  const candidates = [base.replace(/\.js$/, ".ts"), base, `${base}.ts`, `${base}.js`, path.join(base, "index.ts")];
  return candidates.find((file) => /\.(ts|js)$/.test(file) && existsSync(file)) ?? null;
}

function runtimeClosure(entry: string): Set<string> {
  const queue = [path.join(ROOT, entry)];
  const seen = new Set(queue);
  for (const file of queue) {
    const options = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.Latest };
    const emitted = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions: options, fileName: file }).outputText;
    for (const found of ts.preProcessFile(emitted, true, true).importedFiles) {
      const next = found.fileName.startsWith(".") ? resolveImport(file, found.fileName) : null;
      if (next === null || seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return new Set([...seen].map((file) => path.relative(ROOT, file)));
}

const RUNNER_CLOSURES = CERTIFIED_SIDECAR_RUNNERS.map((spec) => ({ id: spec.id, files: runtimeClosure(spec.runnerPath) }));

function writeCaptures(dir: string, ids: readonly string[]): void {
  writeFileSync(path.join(dir, "replay-oracle.json"), JSON.stringify({ payload: { rows: [] }, certified: { rows: [] } }));
  for (const spec of CERTIFIED_SIDECAR_RUNNERS) {
    if (ids.includes(spec.id)) writeFileSync(path.join(dir, spec.captureFile), JSON.stringify([{ id: spec.id }]));
  }
}

describe("diff-scoped mutation oracle certification", () => {
  it("selects every sidecar oracle whose runner executes a selected target", () => {
    fc.assert(
      fc.property(fc.subarray([...MUTATION_TARGETS], { minLength: 1, maxLength: 4 }), (targets) => {
        const selected = sidecarIdsForTargets(ROOT, targets);
        for (const runner of RUNNER_CLOSURES) {
          if (targets.some((target) => runner.files.has(target.rel))) expect(selected).toContain(runner.id);
        }
        for (const id of selected) expect(ALL_IDS).toContain(id);
      }),
      { numRuns: 6 },
    );
  }, 60_000);

  it("narrows to the changed module and certifies everything when the shared harness changes", () => {
    const narrow = MUTATION_TARGETS.filter((target) => RUNNER_CLOSURES.every((runner) => !runner.files.has(target.rel)));
    expect(narrow.length).toBeGreaterThan(0);
    for (const target of narrow.slice(0, 3)) expect(sidecarIdsForTargets(ROOT, [target])).toEqual([]);

    for (const harness of ["formal/mutation/oracles.ts", "formal/z3/common.py", "scripts/verify/shard-spec.ts"]) {
      const scope = oracleScopeForChangedFiles(ROOT, [harness, "docs/ROADMAP.md"]);
      expect(scope.targets, harness).toHaveLength(MUTATION_TARGETS.length);
      expect(scope.sidecarIds, harness).toEqual(ALL_IDS);
    }

    expect(oracleScopeForChangedFiles(ROOT, ["docs/ROADMAP.md", "src/ui/App.tsx"])).toEqual({ targets: [], sidecarIds: [] });
  }, 60_000);

  it("loads exactly the requested captures and rejects a directory missing one of them", () => {
    fc.assert(
      fc.property(fc.subarray(ALL_IDS), fc.subarray(ALL_IDS), (written, wanted) => {
        const dir = freshDir();
        writeCaptures(dir, written);
        const { replayPath, gapPath, sidecarPaths } = resolveOracleCapturePaths(dir, wanted);
        const loaded = loadReplayCapture(replayPath, gapPath, sidecarPaths);
        if (!wanted.every((id) => written.includes(id))) {
          expect(loaded).toBeNull();
          return;
        }
        expect(Object.keys(loaded?.sidecarCases ?? {}).sort()).toEqual([...wanted].sort());
        expect(loaded?.gapCases).toEqual(wanted.includes("gap-sweep") ? [{ id: "gap-sweep" }] : []);
      }),
      { numRuns: 40 },
    );
  });

  it("runs only the Z3 tasks behind the requested sidecars", async () => {
    for (const wanted of [[], ["federal-worksheets"], ALL_IDS]) {
      const dir = freshDir();
      const python = path.join(dir, "fake-python");
      const captures = [{ env: "TAXHARNESS_BUN_SYNC_CAPTURE", json: '{"payload":{"rows":[]},"certified":{"rows":[]}}' }];
      for (const spec of CERTIFIED_SIDECAR_RUNNERS) captures.push({ env: spec.captureEnvVar, json: "[]" });
      const writes = captures.map(({ env, json }) => `[ -z "$${env}" ] || printf '%s' '${json}' > "$${env}"`);
      writeFileSync(python, ["#!/bin/sh", `printf '%s' "$3" > "${dir}/tasks"`, ...writes, "echo 'RESULT ok'"].join("\n"));
      chmodSync(python, 0o755);
      const scratch = path.join(dir, "out");
      mkdirSync(scratch);
      await certify(python, ROOT, scratch, wanted);
      const tasks = readFileSync(path.join(dir, "tasks"), "utf8").split(",");
      const expected = CERTIFIED_SIDECAR_RUNNERS.filter((spec) => wanted.includes(spec.id));
      expect(tasks).toEqual(["minimal_drop_and_bun_check", ...expected.map((spec) => spec.z3Task)]);
      expect(readdirSync(scratch).sort()).toEqual(["replay-oracle.json", ...expected.map((spec) => spec.captureFile)].sort());
    }
  });

  it("removes stale unselected sidecar captures from an existing output directory", async () => {
    for (const wanted of [[], ["federal-worksheets"]]) {
      const dir = freshDir();
      const python = path.join(dir, "fake-python");
      const captures = [{ env: "TAXHARNESS_BUN_SYNC_CAPTURE", json: '{"payload":{"rows":[]},"certified":{"rows":[]}}' }];
      for (const spec of CERTIFIED_SIDECAR_RUNNERS) captures.push({ env: spec.captureEnvVar, json: "[]" });
      const writes = captures.map(({ env, json }) => `[ -z "$${env}" ] || printf '%s' '${json}' > "$${env}"`);
      writeFileSync(python, ["#!/bin/sh", ...writes, "echo 'RESULT ok'"].join("\n"));
      chmodSync(python, 0o755);
      const scratch = path.join(dir, "out");
      mkdirSync(scratch);
      writeCaptures(scratch, ALL_IDS);
      await certify(python, ROOT, scratch, wanted);
      const expected = CERTIFIED_SIDECAR_RUNNERS.filter((spec) => wanted.includes(spec.id)).map((spec) => spec.captureFile);
      expect(readdirSync(scratch).sort()).toEqual(["replay-oracle.json", ...expected].sort());
    }
  });

  it("skips certification when the diff selects no mutation target", () => {
    const out = path.join(freshDir(), "oracles");
    mkdirSync(out);
    writeCaptures(out, ALL_IDS);
    const result = spawnSync(
      "bun",
      ["formal/mutation/certify-oracles.ts", "--python", "/nonexistent-python", "--out-dir", out, "--changed-from", "HEAD"],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readdirSync(out)).toEqual(["oracle-scope.json"]);
    expect(JSON.parse(readFileSync(path.join(out, "oracle-scope.json"), "utf8"))).toEqual({ targets: [], sidecars: [] });
  }, 60_000);

  it("scopes certification on pull requests and valid scheduled runs while falling back to full sweep otherwise", () => {
    type Step = { env?: Record<string, string>; run?: string };
    const ci = parse(readFileSync(".github/workflows/ci.yml", "utf8")) as { jobs: Record<string, { steps: Step[] }> };
    const certifyStep = (job: string) => ci.jobs[job]?.steps.find((step) => step.run?.includes("certify-oracles.ts"));
    expect(certifyStep("pr-mutation-oracles")?.run).toContain('--changed-from "origin/$' + '{PR_BASE_REF}"');

    const mainStep = certifyStep("formal-mutation-oracles");
    expect(mainStep?.env?.EVENT_NAME).toBe("$" + "{{ github.event_name }}");
    expect(mainStep?.env?.LAST_PASSED_SHA).toBe("$" + "{{ needs.last-passed.outputs.sha }}");
    const script = mainStep?.run ?? "";

    const dir = freshDir();
    const repo = path.join(dir, "repo");
    const shimDir = path.join(dir, "shim");
    const runnerTemp = path.join(dir, "tmp");
    const logPath = path.join(dir, "bun-args.log");
    mkdirSync(repo, { recursive: true });
    mkdirSync(shimDir, { recursive: true });
    mkdirSync(runnerTemp, { recursive: true });
    const git = (args: readonly string[]) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
      expect(res.status, res.stderr).toBe(0);
      return res.stdout.trim();
    };
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test"]);
    writeFileSync(path.join(repo, "a.txt"), "one\n");
    git(["add", "a.txt"]);
    git(["commit", "-m", "base"]);
    const baseSha = git(["rev-parse", "HEAD"]);
    writeFileSync(path.join(shimDir, "bun"), ["#!/usr/bin/env bash", `printf '%s\\n' "$@" > "${logPath}"`, ""].join("\n"));
    chmodSync(path.join(shimDir, "bun"), 0o755);

    const runStep = (env: Record<string, string>) => {
      rmSync(logPath, { force: true });
      const res = spawnSync("bash", ["--norc", "--noprofile", "-c", script], {
        cwd: repo,
        encoding: "utf8",
        env: { PATH: `${shimDir}:${process.env.PATH ?? ""}`, RUNNER_TEMP: runnerTemp, ...env },
      });
      expect(res.status, res.stderr).toBe(0);
      return readFileSync(logPath, "utf8").trim().split("\n");
    };

    const baseArgs = [
      "formal/mutation/certify-oracles.ts",
      "--python",
      "formal/.venv/bin/python",
      "--out-dir",
      `${runnerTemp}/mutation-oracles`,
    ];
    expect(runStep({ EVENT_NAME: "schedule", LAST_PASSED_SHA: baseSha })).toEqual([...baseArgs, "--changed-from", baseSha]);
    for (const env of [
      { EVENT_NAME: "workflow_dispatch", LAST_PASSED_SHA: baseSha },
      { EVENT_NAME: "merge_group", LAST_PASSED_SHA: baseSha },
      { EVENT_NAME: "push", LAST_PASSED_SHA: baseSha },
      { EVENT_NAME: "schedule", LAST_PASSED_SHA: "" },
      { EVENT_NAME: "schedule", LAST_PASSED_SHA: "nonexistent-ref" },
    ]) {
      expect(runStep(env), JSON.stringify(env)).toEqual(baseArgs);
    }
  });

  it("fails fast without rebuilding when a required pre-certified oracle capture is missing or invalid", async () => {
    const missingDir = freshDir();
    writeCaptures(missingDir, ["gap-sweep"]);
    const scratch = freshDir();
    const sentinel = path.join(scratch, "certify-ran");
    const fakePython = path.join(scratch, "fake-python");
    writeFileSync(fakePython, ["#!/bin/sh", `echo ran > "${sentinel}"`, "exit 1"].join("\n"));
    chmodSync(fakePython, 0o755);

    await expect(resolveCertifiedOracles(fakePython, ROOT, scratch, ["gap-sweep", "federal-worksheets"], missingDir, true)).rejects.toThrow(
      /missing required file\(s\): federal-worksheets-oracle\.json/,
    );
    expect(existsSync(sentinel)).toBe(false);

    const corruptDir = freshDir();
    writeCaptures(corruptDir, ["gap-sweep", "federal-worksheets"]);
    writeFileSync(path.join(corruptDir, "federal-worksheets-oracle.json"), "{not-json");
    await expect(resolveCertifiedOracles(fakePython, ROOT, scratch, ["gap-sweep", "federal-worksheets"], corruptDir, true)).rejects.toThrow(
      /invalid or misaligned oracle capture JSON/,
    );
    expect(existsSync(sentinel)).toBe(false);

    const valid = await resolveCertifiedOracles(fakePython, ROOT, scratch, ["gap-sweep"], missingDir, true);
    expect(valid.fromCaptureDir).toBe(path.resolve(missingDir));
    expect(existsSync(sentinel)).toBe(false);

    await expect(
      resolveCertifiedOracles(fakePython, ROOT, scratch, ["gap-sweep", "federal-worksheets"], missingDir, false),
    ).rejects.toThrow(/pristine Z3 replay did not certify/);
    expect(existsSync(sentinel)).toBe(true);
  });
});
