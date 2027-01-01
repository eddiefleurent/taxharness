import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { filterPlanByMode } from "../../scripts/verify/pr-check.js";
import { laneForStep } from "../../scripts/verify/pr-check-lanes.js";
import { type PrCheckPlan, type PrCheckStepPlan, planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { isTracedGateTriggered } from "../../scripts/verify/pr-check-traced-gates.js";
import { planPrLanes } from "../../scripts/verify/pr-plan.js";
import { selectExportGateChecks } from "../../scripts/verify/run-export-gates.js";
import { parseRunnerArgs } from "../../scripts/verify/run-formal-z3.js";
import { runProperty } from "../helpers/property-harness.js";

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

const EXPORT_GATES_COMMAND = {
  command: "make",
  args: ["verify-export-gates", "SPECS=export-reconciliation,export-gate,schema-parity-2026,pdf-visual-audit"],
};
const EXPORT_RUNNER_FILES = [
  "scripts/verify/run-export-gates.ts",
  "scripts/verify/run-formal-z3.ts",
  "scripts/verify/formal-cache.ts",
  "scripts/verify/formal-cache-specs.ts",
  "scripts/verify/static-import-graph.ts",
  "scripts/verify/cache-mode.ts",
  "scripts/verify/runtime-version.ts",
];

function plannedExportSpecs(plan: PrCheckPlan): string[] {
  return plan.steps
    .flatMap((candidate) => candidate.commands)
    .flatMap(({ command, args }) => {
      const viaMake = command === "make" && args[0] === "verify-export-gates";
      if (!viaMake && !args.includes("scripts/verify/run-export-gates.ts")) return [];
      const runnerArgs = viaMake
        ? args.flatMap((arg) => (arg.startsWith("SPECS=") ? ["--spec", arg.slice("SPECS=".length)] : []))
        : args.slice(1);
      return selectExportGateChecks(parseRunnerArgs(runnerArgs)).map((check) => check.name);
    });
}

describe("pr-check path triggers", () => {
  it("triggers both export runner gates when the runner or any module it imports changes", () => {
    for (const file of EXPORT_RUNNER_FILES) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      expect(step(plan, "export-gates").skipped, file).toBe(false);
      expect(step(plan, "formal-readiness-matrix").skipped, file).toBe(false);
    }
  });

  it("never plans any export runner spec twice and always plans readiness-matrix for its inputs", () => {
    const pool = [...EXPORT_RUNNER_FILES, "src/mcp/server.ts", "src/tax/engine.ts", "src/export/acroform-manifest.ts", "README.md"];
    const root = workspace([]);
    runProperty<{ changed: string[]; diffFailed: boolean }>({
      name: "export runner specs are planned at most once",
      baseSeed: 836,
      runs: 50,
      generate: (rng) => ({ changed: pool.filter(() => rng.int(0, 3) === 0), diffFailed: rng.int(0, 9) === 0 }),
      check: ({ changed, diffFailed }) => {
        const specs = plannedExportSpecs(planPrCheck({ base: "origin/main", changed, diffFailed, root }));
        expect(new Set(specs).size).toBe(specs.length);
        if (diffFailed || changed.includes("src/mcp/server.ts")) expect(specs).toContain("readiness-matrix");
      },
    });
  });

  it("forwards SPECS from make verify-export-gates to the runner", () => {
    const dryRun = spawnSync("make", ["-n", "verify-export-gates", "SPECS=export-gate"], { encoding: "utf8" });
    expect(dryRun.status).toBe(0);
    expect(dryRun.stdout).toContain("--spec export-gate");
  });

  it("triggers export-gates on form manifest and checksum changes", () => {
    for (const file of ["config/forms-2025.manifest.json", "scripts/dev/forms-2025.sha256"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "export-gates");
      expect(gate.skipped).toBe(false);
      expect(gate.commands).toEqual([EXPORT_GATES_COMMAND]);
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

  it("triggers formal state checks on src/tax/core/params.ts changes", () => {
    const file = "src/tax/core/params.ts";
    const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
    expect(step(plan, "export-gates").skipped).toBe(true);
    expect(step(plan, "formal-states-txf").skipped).toBe(false);
    expect(step(plan, "formal-state-cliffs").skipped).toBe(false);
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
    expect(step(z3Plan, "formal-state-cliffs").skipped).toBe(true);
    expect(step(z3Plan, "formal-return-merge").skipped).toBe(true);

    const cliffFile = "formal/states/cliff-catalog.ts";
    const cliffPlan = planPrCheck({ base: "origin/main", changed: [cliffFile], root: workspace([cliffFile]) });
    expect(step(cliffPlan, "export-gates").skipped).toBe(false);
    expect(step(cliffPlan, "formal-states-txf").skipped).toBe(false);
    expect(step(cliffPlan, "formal-state-cliffs").skipped).toBe(false);
  });

  it("skips biome when only biome-ignored JS/TS/JSON files under formal/ or config/ change", () => {
    const ignored = ["formal/mutation/manifest-allowlist.ts", "formal/states/cliff-catalog.ts", "config/forms-2025.manifest.json"];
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
        { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "python3"] },
        { command: "bun", args: ["formal/mutation/check-mutation-fidelity.ts", "--changed-from", "origin/main"] },
      ]);
      expect(step(plan, "formal-conservation").commands).toEqual(CONSERVATION);
    }

    const redactionFile = "src/redaction/tax-ids.ts";
    const redactionPlan = planPrCheck({ base: "origin/main", changed: [redactionFile], root: workspace([redactionFile]) });
    expect(step(redactionPlan, "formal-mutation").skipped).toBe(true);
    expect(step(redactionPlan, "formal-mutation").commands).toEqual([]);
  });

  it("triggers formal-mutation on scripts/verify/shard-spec.ts and formal-z3 on formal runner and cache scripts", () => {
    const shardFile = "scripts/verify/shard-spec.ts";
    const shardPlan = planPrCheck({ base: "origin/main", changed: [shardFile], root: workspace([shardFile]) });
    expect(step(shardPlan, "formal-mutation").skipped).toBe(false);
    expect(step(shardPlan, "formal-z3").skipped).toBe(true);

    for (const file of ["scripts/verify/run-formal-z3.ts", "scripts/verify/formal-cache.ts", "scripts/verify/formal-cache-specs.ts"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      expect(step(plan, "formal-z3").skipped, file).toBe(false);
      expect(step(plan, "formal-z3").commands, file).toEqual([
        { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "tax-z3"] },
      ]);
    }
  });

  it("fails closed to full check-mutation-fidelity.ts without --changed-from when diffFailed is true or base is empty", () => {
    const expectedFull = [
      { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "python3"] },
      { command: "bun", args: ["formal/mutation/check-mutation-fidelity.ts"] },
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
    expect(step(plan, "formal-state-cliffs").skipped).toBe(true);

    const exportFormal = planPrCheck({
      base: "origin/main",
      changed: ["formal/export/check-txf-export.ts"],
      root: workspace(["formal/export/check-txf-export.ts"]),
    });
    expect(step(exportFormal, "export-gates").skipped).toBe(false);
    expect(step(exportFormal, "formal-states-txf").skipped).toBe(false);
    expect(step(exportFormal, "formal-state-cliffs").skipped).toBe(true);

    const federalFormal = planPrCheck({
      base: "origin/main",
      changed: ["formal/federal/check-readiness-matrix.ts"],
      root: workspace(["formal/federal/check-readiness-matrix.ts"]),
    });
    expect(step(federalFormal, "export-gates").skipped).toBe(true);
    expect(step(federalFormal, "formal-states-txf").skipped).toBe(false);
    expect(step(federalFormal, "formal-state-cliffs").skipped).toBe(true);

    const statesOnly = planPrCheck({
      base: "origin/main",
      changed: ["formal/states/check-state-tax.ts"],
      root: workspace(["formal/states/check-state-tax.ts"]),
    });
    expect(step(statesOnly, "formal-states-txf").skipped).toBe(false);
    expect(step(statesOnly, "formal-state-cliffs").skipped).toBe(false);
    expect(step(statesOnly, "export-gates").skipped).toBe(true);
  });

  it("scopes export-gates, formal-readiness-matrix, formal-states-txf, and formal-state-cliffs across random subsets", () => {
    const tagged: readonly { file: string; exportGates: boolean; readiness: boolean; statesTxf: boolean; stateCliffs: boolean }[] = [
      { file: "src/export/reader.ts", exportGates: true, readiness: false, statesTxf: true, stateCliffs: false },
      { file: "assets/forms/2025/f1040.pdf", exportGates: true, readiness: false, statesTxf: false, stateCliffs: false },
      { file: "config/forms-2025.manifest.json", exportGates: true, readiness: true, statesTxf: false, stateCliffs: false },
      { file: "scripts/dev/forms-2025.sha256", exportGates: true, readiness: false, statesTxf: false, stateCliffs: false },
      { file: "formal/export/check-txf-export.ts", exportGates: true, readiness: false, statesTxf: true, stateCliffs: false },
      { file: "formal/federal/check-readiness-matrix.ts", exportGates: false, readiness: true, statesTxf: true, stateCliffs: false },
      { file: "formal/states/check-state-tax.ts", exportGates: false, readiness: false, statesTxf: true, stateCliffs: true },
      { file: "src/tax/states/ca.ts", exportGates: false, readiness: true, statesTxf: true, stateCliffs: true },
      { file: "src/tax/engine.ts", exportGates: false, readiness: true, statesTxf: false, stateCliffs: false },
      { file: "src/mcp/server.ts", exportGates: true, readiness: true, statesTxf: false, stateCliffs: false },
      { file: "src/mcp/sandbox/code-worker.ts", exportGates: false, readiness: true, statesTxf: false, stateCliffs: false },
      { file: "docs/guide.md", exportGates: false, readiness: false, statesTxf: false, stateCliffs: false },
    ];
    runProperty({
      name: "tiered export and state formal triggers match independent oracle",
      runs: 50,
      baseSeed: 0x71e4_ed01,
      generate: (rng) => {
        const picked = tagged.filter(() => rng.bool(0.35));
        return picked.length > 0 ? picked : [tagged[tagged.length - 1]!];
      },
      check: (picked) => {
        const files = picked.map((entry) => entry.file);
        const plan = planPrCheck({ base: "origin/main", changed: files, root: workspace(files) });
        expect(step(plan, "export-gates").skipped).toBe(!picked.some((entry) => entry.exportGates));
        expect(step(plan, "formal-readiness-matrix").skipped).toBe(!picked.some((entry) => entry.readiness));
        expect(step(plan, "formal-states-txf").skipped).toBe(!picked.some((entry) => entry.statesTxf));
        expect(step(plan, "formal-state-cliffs").skipped).toBe(!picked.some((entry) => entry.stateCliffs));
      },
    });
  });

  it("activates export-gates and formal lane for server, MCP, UI readiness, and workspace review deps", () => {
    const deps = [
      "src/server/export-pdf.ts",
      "src/server/export-1040x.ts",
      "src/server/app.ts",
      "src/server/hub-routes.ts",
      "src/mcp/packet/filing-packet.ts",
      "src/mcp/packet/amend.ts",
      "src/mcp/core/export-tools.ts",
      "src/ui/draft/return-state.ts",
      "src/workspace/extraction-review.ts",
    ];
    for (const file of deps) {
      const root = workspace([file]);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root });
      expect(step(plan, "export-gates").skipped, file).toBe(false);
      const lanes = planPrLanes({ base: "origin/main", changed: [file], affected: { fullSuite: false, affected: [] }, root });
      expect(lanes.run_formal, file).toBe(true);
    }
  });

  it("activates formal-readiness-matrix in checks lane without PDF-template export checks on tax and federal edits", () => {
    expect(laneForStep("formal-readiness-matrix")).toBe("checks");
    for (const file of [
      "src/tax/scope-fences.ts",
      "src/tax/filing-readiness.ts",
      "src/tax/engine.ts",
      "formal/federal/check-readiness-matrix.ts",
    ]) {
      const root = workspace([file]);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root });
      const readiness = step(plan, "formal-readiness-matrix");
      expect(readiness.skipped, file).toBe(false);
      expect(readiness.commands, file).toEqual([
        { command: "bun", args: ["scripts/verify/run-export-gates.ts", "--spec", "readiness-matrix"] },
      ]);
      expect(step(plan, "export-gates").skipped, file).toBe(true);
      expect(filterPlanByMode(plan, "gates").steps.some((candidate) => candidate.name === "formal-readiness-matrix")).toBe(true);
    }
  });

  it("skips export-gates, formal-readiness-matrix, and formal-source-conservation on unrelated files and fails closed on trace errors", () => {
    for (const file of ["docs/guide.md", "src/parsers/csv.ts", "formal/z3/state_brackets.py"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      expect(step(plan, "export-gates").skipped, file).toBe(true);
      expect(step(plan, "formal-readiness-matrix").skipped, file).toBe(true);
      expect(step(plan, "formal-source-conservation").skipped, file).toBe(true);
    }
    const emptyRoot = workspace(["docs/guide.md"]);
    for (const gate of ["export-gates", "formal-readiness-matrix", "formal-source-conservation"] as const) {
      expect(isTracedGateTriggered(gate, ["docs/guide.md"], emptyRoot, { fallbackRoot: emptyRoot }), gate).toBe(true);
    }
  });

  it("triggers formal-source-conservation on every conservation runtime surface and skips unrelated paths", () => {
    const triggers = [
      "formal/conservation/check-conservation.ts",
      "formal/conservation/conservation-scenarios.ts",
      "src/pipeline/ingest.ts",
      "src/pipeline/dedupe.ts",
      "src/pipeline/return-merge.ts",
      "src/ai/native-pdf/native-pdf-statement.ts",
      "src/ai/extracted.ts",
      "src/redaction/tax-ids.ts",
      "src/redaction/encoding.ts",
      "src/security/pdf-preflight.ts",
      "src/security/pdf-preflight-streams.ts",
      "src/security/pdf-unlock.ts",
      "src/security/pdf-tree.ts",
      "src/security/document-format.ts",
      "src/security/limits.ts",
      "src/security/index.ts",
      "src/parsers/txf.ts",
      "src/parsers/amount.ts",
      "src/parsers/row-limit.ts",
      "src/parsers/income-identity.ts",
      "src/parsers/index.ts",
      "src/parsers/zip.ts",
      "src/parsers/zip-entries.ts",
      "src/tax/engine.ts",
      "src/tax/core/info-return-totals.ts",
      "src/ui/draft/return-merge.ts",
      "src/mcp/ingest/merge.ts",
      "src/mcp/workspace/merge.ts",
      "src/workspace/three-way-merge.ts",
      "src/workspace/revisions.ts",
      "src/workspace/store.ts",
    ];
    for (const file of triggers) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "formal-source-conservation");
      expect(gate.skipped, file).toBe(false);
      expect(gate.commands, file).toEqual([{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "source-conservation"] }]);
      expect(filterPlanByMode(plan, "gates").steps.some((candidate) => candidate.name === "formal-source-conservation")).toBe(true);
      expect(filterPlanByMode(plan, "tests").steps.some((candidate) => candidate.name === "formal-source-conservation")).toBe(false);
    }
    for (const file of [
      "src/ui/draft/return-merge.ts",
      "src/mcp/ingest/merge.ts",
      "src/mcp/workspace/merge.ts",
      "formal/conservation/conservation-registry.ts",
    ]) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      expect(step(plan, "formal-return-merge").skipped, file).toBe(false);
    }
    expect(laneForStep("formal-source-conservation")).toBe("checks");

    const nonTriggers = [
      "src/parsers/csv.ts",
      "src/ai/gateway.ts",
      "src/ui/App.tsx",
      "src/mcp/server.ts",
      "src/export/reader.ts",
      "formal/z3/state_brackets.py",
      "docs/guide.md",
    ];
    for (const file of nonTriggers) {
      const plan = planPrCheck({ base: "origin/main", changed: [file], root: workspace([file]) });
      const gate = step(plan, "formal-source-conservation");
      expect(gate.skipped, file).toBe(true);
      expect(gate.commands, file).toEqual([]);
    }
  });

  it("plans formal-source-conservation iff any conservation-surface file changed, independent of file order", () => {
    const tagged: readonly { file: string; triggers: boolean }[] = [
      { file: "formal/conservation/conservation-oracle.ts", triggers: true },
      { file: "src/pipeline/broker-pdf-lifecycle.ts", triggers: true },
      { file: "src/ai/native-pdf/native-pdf-schema.ts", triggers: true },
      { file: "src/redaction/normalize.ts", triggers: true },
      { file: "src/security/pdf-preflight-xref.ts", triggers: true },
      { file: "src/security/limits.ts", triggers: true },
      { file: "src/parsers/txf.ts", triggers: true },
      { file: "src/parsers/amount.ts", triggers: true },
      { file: "src/parsers/zip-entries.ts", triggers: true },
      { file: "src/workspace/revisions.ts", triggers: true },
      { file: "src/workspace/store.ts", triggers: true },
      { file: "src/tax/core/info-return-totals.ts", triggers: true },
      { file: "src/parsers/csv.ts", triggers: false },
      { file: "src/ai/gateway.ts", triggers: false },
      { file: "src/mcp/server.ts", triggers: false },
      { file: "src/ui/App.tsx", triggers: false },
      { file: "docs/guide.md", triggers: false },
    ];
    runProperty({
      name: "formal-source-conservation trigger monotonicity and order independence",
      runs: 50,
      baseSeed: 0xc0a5_e27a,
      generate: (rng) => {
        const picked = tagged.filter(() => rng.bool(0.3));
        return picked.length > 0 ? picked : [tagged[tagged.length - 1]!];
      },
      check: (picked) => {
        const files = picked.map((entry) => entry.file);
        const expectedActive = picked.some((entry) => entry.triggers);
        const root = workspace(files);
        const forward = step(planPrCheck({ base: "origin/main", changed: files, root }), "formal-source-conservation");
        const reversed = step(planPrCheck({ base: "origin/main", changed: [...files].reverse(), root }), "formal-source-conservation");
        expect(forward).toEqual(reversed);
        expect(forward.skipped).toBe(!expectedActive);
        expect(forward.commands).toEqual(
          expectedActive ? [{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "source-conservation"] }] : [],
        );
      },
    });
  });
});
