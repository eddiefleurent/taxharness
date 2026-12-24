import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type PrCheckPlan, type PrCheckStepPlan, planPrCheck } from "../../scripts/verify/pr-check-plan.js";

const workspaces: string[] = [];

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workspace(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "taxharness-pr-triggers-"));
  workspaces.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

function step(plan: PrCheckPlan, name: string): PrCheckStepPlan {
  const found = plan.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`missing step ${name}`);
  return found;
}

describe("pr-check path triggers", () => {
  it("triggers export-gates on form manifest and checksum changes", () => {
    for (const file of ["config/forms-2025.manifest.json", "scripts/dev/forms-2025.sha256"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "export-gates");
      expect(gate.skipped).toBe(false);
      expect(gate.commands).toEqual([{ command: "make", args: ["verify-export-gates"] }]);
    }
  });

  it("triggers mcp-live on scripts/dev/test-mcp-live.ts changes", () => {
    const file = "scripts/dev/test-mcp-live.ts";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
    const gate = step(plan, "mcp-live");
    expect(gate.skipped).toBe(false);
    expect(gate.commands).toEqual([{ command: "bun", args: ["scripts/dev/test-mcp-live.ts"] }]);
  });

  it("triggers mcp-live, vite-build, bundle-budget, and e2e on src/server/local-server.ts changes", () => {
    const file = "src/server/local-server.ts";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
    expect(step(plan, "mcp-live").skipped).toBe(false);
    expect(step(plan, "vite-build").skipped).toBe(false);
    expect(step(plan, "bundle-budget").skipped).toBe(false);
    expect(step(plan, "e2e").skipped).toBe(false);
  });

  it("triggers check-active-docs on README.md and skips it on unrelated files", () => {
    const plan = planPrCheck({ base: "origin/main", changed: ["README.md"], root: workspace(["README.md"]) });
    const gate = step(plan, "check-active-docs");
    expect(gate.skipped).toBe(false);
    expect(gate.commands).toEqual([{ command: "bun", args: ["--no-env-file", "scripts/verify/check-active-docs.ts"] }]);

    const unrelated = planPrCheck({ base: "origin/main", changed: ["src/parsers/csv.ts"], root: workspace(["src/parsers/csv.ts"]) });
    expect(step(unrelated, "check-active-docs").skipped).toBe(true);
  });

  it("triggers vite-build and bundle-budget on src/tax/engine.ts changes", () => {
    const file = "src/tax/engine.ts";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
    expect(step(plan, "vite-build").skipped).toBe(false);
    expect(step(plan, "bundle-budget").skipped).toBe(false);
  });

  it("triggers check-coverage-tracker on coverage catalog changes and skips it on unrelated files", () => {
    const file = "data/reference/everytaxbreak-coverage.json";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
    const gate = step(plan, "check-coverage-tracker");
    expect(gate.skipped).toBe(false);
    expect(gate.commands).toEqual([{ command: "bun", args: ["scripts/verify/check-coverage-tracker.ts"] }]);

    const unrelated = planPrCheck({ base: "origin/main", changed: ["README.md"], root: workspace(["README.md"]) });
    expect(step(unrelated, "check-coverage-tracker").skipped).toBe(true);
  });

  it("passes --config .gitleaks.worktree.toml in the diffFailed fallback", () => {
    const plan = planPrCheck({ base: "missing-ref", changed: [], diffFailed: true, root: process.cwd() });
    expect(step(plan, "gitleaks").commands).toEqual([
      {
        command: "gitleaks",
        args: ["detect", "--source", ".", "--config", ".gitleaks.worktree.toml", "--no-git", "--no-banner", "--redact"],
      },
    ]);
  });

  it("skips unrelated export-gates and formal-states-txf on formal/z3-only changes while keeping formal/states triggers", () => {
    const z3File = "formal/z3/state_brackets.py";
    const z3Plan = planPrCheck({ base: "origin/main", changed: [z3File], root: workspace([z3File]) });
    expect(step(z3Plan, "formal-z3").skipped).toBe(false);
    expect(step(z3Plan, "formal-mutation").skipped).toBe(false);
    expect(step(z3Plan, "export-gates").skipped).toBe(true);
    expect(step(z3Plan, "formal-states-txf").skipped).toBe(true);
    expect(step(z3Plan, "formal-return-merge").skipped).toBe(true);

    const cliffFile = "formal/states/cliff-catalog.ts";
    const cliffPlan = planPrCheck({ base: "origin/main", changed: [cliffFile], root: workspace([cliffFile]) });
    expect(step(cliffPlan, "export-gates").skipped).toBe(false);
    expect(step(cliffPlan, "formal-states-txf").skipped).toBe(false);
  });

  it("skips scoped biome for changed files ignored by biome.json and runs it for included files", () => {
    const ignored = "formal/federal/check-readiness-matrix.ts";
    const ignoredPlan = planPrCheck({ base: "origin/main", changed: [ignored], root: process.cwd() });
    const ignoredBiome = step(ignoredPlan, "biome");
    expect(ignoredBiome.skipped).toBe(true);
    expect(ignoredBiome.commands).toEqual([]);

    const included = "scripts/verify/pr-check-plan.ts";
    const includedPlan = planPrCheck({ base: "origin/main", changed: [included], root: process.cwd() });
    const biomeStep = step(includedPlan, "biome");
    expect(biomeStep.skipped).toBe(false);
    const args = biomeStep.commands[0]?.args ?? [];
    expect(args).toEqual(["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", included]);
    const biomeBin = join(process.cwd(), "node_modules", ".bin", "biome");
    const run = spawnSync(biomeBin, args.slice(1), { cwd: process.cwd(), encoding: "utf8" });
    expect(run.status).toBe(0);
  });

  it("triggers formal-mutation on all 6 anchored pipeline and native-pdf modules and excludes src/redaction/", () => {
    const anchored = [
      "src/pipeline/crossfoot.ts",
      "src/pipeline/dedupe.ts",
      "src/pipeline/dedupe-info-returns.ts",
      "src/pipeline/dedupe-lots.ts",
      "src/ai/native-pdf/native-pdf-crossfoot.ts",
      "src/ai/native-pdf/native-pdf-statement.ts",
    ];
    for (const file of anchored) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "formal-mutation");
      expect(gate.skipped).toBe(false);
      expect(gate.commands).toEqual([
        { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "formal/.venv/bin/python"] },
        {
          command: "bun",
          args: ["formal/mutation/check-mutation-fidelity.ts", "--python", "formal/.venv/bin/python", "--changed-from", "origin/main"],
        },
        { command: "bun", args: ["formal/mutation/federal-conservation.ts", "formal/.venv/bin/python"] },
      ]);
    }

    const redactionFile = "src/redaction/tax-ids.ts";
    const redactionPlan = planPrCheck({ base: "origin/main", changed: [redactionFile], root: workspace([redactionFile]) });
    expect(step(redactionPlan, "formal-mutation").skipped).toBe(true);
    expect(step(redactionPlan, "formal-mutation").commands).toEqual([]);
  });

  it("fails closed to full check-mutation-fidelity.ts without --changed-from when diffFailed is true or base is empty", () => {
    const expectedFull = [
      { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "formal/.venv/bin/python"] },
      { command: "bun", args: ["formal/mutation/check-mutation-fidelity.ts", "--python", "formal/.venv/bin/python"] },
      { command: "bun", args: ["formal/mutation/federal-conservation.ts", "formal/.venv/bin/python"] },
    ];

    const diffFailedPlan = planPrCheck({ base: "origin/main", changed: [], diffFailed: true, root: process.cwd() });
    expect(step(diffFailedPlan, "formal-mutation").skipped).toBe(false);
    expect(step(diffFailedPlan, "formal-mutation").commands).toEqual(expectedFull);

    const file = "src/tax/core/tapers.ts";
    const emptyBasePlan = planPrCheck({ base: "   ", changed: [file], diffFailed: false, root: workspace([file]) });
    expect(step(emptyBasePlan, "formal-mutation").skipped).toBe(false);
    expect(step(emptyBasePlan, "formal-mutation").commands).toEqual(expectedFull);
  });
});
