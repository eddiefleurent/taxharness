import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { filterPlanByMode } from "../../scripts/verify/pr-check.js";
import { laneForStep } from "../../scripts/verify/pr-check-lanes.js";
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

const CONSERVATION = [{ command: "bun", args: ["formal/mutation/federal-conservation.ts", "formal/.venv/bin/python"] }];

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

  it("skips biome when only biome-ignored JS/TS/JSON files under formal/ or config/ change", () => {
    const ignored = [
      "formal/mutation/manifest-allowlist.ts",
      "formal/z3/bun_sync_business_loss_qbi_credit.js",
      "config/forms-2025.manifest.json",
    ];
    const plan = planPrCheck({ base: "origin/main", changed: ignored, root: workspace(ignored) });
    expect(step(plan, "biome").skipped).toBe(true);
    expect(step(plan, "biome").commands).toEqual([]);

    const mixed = [...ignored, "scripts/verify/pr-check-plan.ts"];
    const mixedPlan = planPrCheck({ base: "origin/main", changed: mixed, root: workspace(mixed) });
    expect(step(mixedPlan, "biome").skipped).toBe(false);
    expect(step(mixedPlan, "biome").commands).toEqual([
      { command: "bunx", args: ["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", "scripts/verify/pr-check-plan.ts"] },
    ]);
  });

  it("honors wildcard globs in biome.json files.includes", () => {
    const root = workspace(["src/tax/engine.ts", "src/core/tapers.ts", "formal/tool.ts"]);
    writeFileSync(join(root, "biome.json"), JSON.stringify({ files: { includes: ["src/**/*.ts", "!**/*.md"] } }));
    const plan = planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts", "src/core/tapers.ts", "formal/tool.ts"], root });
    expect(step(plan, "biome").skipped).toBe(false);
    expect(step(plan, "biome").commands).toEqual([
      {
        command: "bunx",
        args: ["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", "src/core/tapers.ts", "src/tax/engine.ts"],
      },
    ]);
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
      ]);
      expect(step(plan, "formal-conservation").commands).toEqual(CONSERVATION);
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
    ];

    const diffFailedPlan = planPrCheck({ base: "origin/main", changed: [], diffFailed: true, root: process.cwd() });
    expect(step(diffFailedPlan, "formal-mutation").skipped).toBe(false);
    expect(step(diffFailedPlan, "formal-mutation").commands).toEqual(expectedFull);
    expect(step(diffFailedPlan, "formal-conservation").commands).toEqual(CONSERVATION);

    const file = "src/tax/core/tapers.ts";
    const emptyBasePlan = planPrCheck({ base: "   ", changed: [file], diffFailed: false, root: workspace([file]) });
    expect(step(emptyBasePlan, "formal-mutation").skipped).toBe(false);
    expect(step(emptyBasePlan, "formal-mutation").commands).toEqual(expectedFull);
  });

  it("skips export-gates and formal-states-txf when only formal/z3 or formal/mutation files change", () => {
    const files = ["formal/z3/business_loss_qbi_credit_calculators.py", "formal/mutation/manifest-allowlist.ts"];
    const plan = planPrCheck({ base: "origin/main", changed: files, root: workspace(files) });
    expect(step(plan, "formal-z3").skipped).toBe(false);
    expect(step(plan, "formal-mutation").skipped).toBe(false);
    expect(step(plan, "export-gates").skipped).toBe(true);
    expect(step(plan, "formal-states-txf").skipped).toBe(true);

    for (const file of ["formal/export/check-txf-export.ts", "formal/federal/check-readiness-matrix.ts"]) {
      const scoped = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      expect(step(scoped, "export-gates").skipped).toBe(false);
      expect(step(scoped, "formal-states-txf").skipped).toBe(false);
    }
    const statesOnly = planPrCheck({
      base: "origin/main",
      changed: ["formal/states/check-state-tax.ts"],
      root: workspace(["formal/states/check-state-tax.ts"]),
    });
    expect(step(statesOnly, "formal-states-txf").skipped).toBe(false);
    expect(step(statesOnly, "export-gates").skipped).toBe(false);
  });

  it("triggers formal-source-conservation on conservation, pipeline, pdf-preflight, txf, and tax changes only", () => {
    const triggers = [
      "formal/conservation/check-conservation.ts",
      "src/pipeline/return-merge.ts",
      "src/security/pdf-preflight.ts",
      "src/parsers/txf.ts",
      "src/tax/engine.ts",
    ];
    for (const file of triggers) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "formal-source-conservation");
      expect(gate.skipped).toBe(false);
      expect(gate.commands).toEqual([{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "source-conservation"] }]);
      expect(filterPlanByMode(plan, "gates").steps.some((candidate) => candidate.name === "formal-source-conservation")).toBe(true);
      expect(filterPlanByMode(plan, "tests").steps.some((candidate) => candidate.name === "formal-source-conservation")).toBe(false);
    }
    expect(laneForStep("formal-source-conservation")).toBe("checks");

    for (const file of ["src/parsers/csv.ts", "src/redaction/tax-ids.ts", "formal/z3/state_brackets.py", "src/security/other.ts"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "formal-source-conservation");
      expect(gate.skipped).toBe(true);
      expect(gate.commands).toEqual([]);
    }
  });
});
