import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { type PrCheckPlan, type PrCheckStepPlan, planPrCheck } from "../../scripts/verify/pr-check-plan.js";
import { capFailureOutput, executePlan, MAX_FAILURE_OUTPUT_CHARS } from "../../scripts/verify/pr-check-run.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const CONSERVATION = { command: "bun", args: ["formal/mutation/federal-conservation.ts", "formal/.venv/bin/python"] };
const STATES_TXF = { command: "make", args: ["verify-formal-states-txf", "SPECS=state-tax,federal-forms,txf-export"] };
const STATE_CLIFFS = { command: "make", args: ["verify-formal-states-txf", "SPECS=state-cliffs"] };
const PATH_GATE_NAMES = [
  "mcp-live",
  "formal-z3",
  "formal-return-merge",
  "formal-source-conservation",
  "export-gates",
  "formal-states-txf",
  "formal-state-cliffs",
  "formal-mutation",
] as const;
const workspaces: string[] = [];

afterAll(() => {
  for (const root of workspaces) rmSync(root, { recursive: true, force: true });
});

function workspace(files: readonly string[]): string {
  const root = mkdtempSync(join(tmpdir(), "taxharness-pr-check-"));
  workspaces.push(root);
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

function jsStringLiteral(value: string): string {
  return JSON.stringify(value).replace(/[<>&/\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function step(plan: PrCheckPlan, name: string): PrCheckStepPlan {
  const found = plan.steps.find((candidate) => candidate.name === name);
  if (found === undefined) throw new Error(`missing step ${name}`);
  return found;
}

function biomeArgs(plan: PrCheckPlan): string[] {
  return step(plan, "biome").commands[0]?.args ?? [];
}

function expectCoreLints(plan: PrCheckPlan): void {
  for (const [name, script] of [
    ["lint-secrets", "scripts/lint/lint-secrets.ts"],
    ["lint-semguard-baseline", "scripts/lint/lint-semguard-baseline.ts"],
  ] as const) {
    const lint = step(plan, name);
    expect(lint.skipped).toBe(false);
    expect(lint.kind).toBe("lint");
    expect(lint.commands).toEqual([{ command: "bun", args: [script] }]);
  }
}

describe("pr-check planning contracts", () => {
  it("scopes biome and skips ruff and UI build for a TypeScript-only backend change", () => {
    const root = workspace(["src/ai/gateway.ts"]);
    const plan = planPrCheck({ base: "origin/main", changed: ["src/ai/gateway.ts"], root });
    expect(plan.diffFailed).toBe(false);
    expect(step(plan, "typecheck").commands).toEqual([{ command: "bun", args: ["check", "--no-script"] }]);
    expect(step(plan, "biome").skipped).toBe(false);
    expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", "src/ai/gateway.ts"]);
    expect(biomeArgs(plan)).not.toContain(".");
    expect(step(plan, "ruff").skipped).toBe(true);
    expect(step(plan, "ruff").commands).toEqual([]);
    expectCoreLints(plan);
    expect(step(plan, "vite-build").skipped).toBe(true);
    expect(step(plan, "bundle-budget").skipped).toBe(true);
    expect(step(plan, "affected-tests").skipped).toBe(false);
    expect(step(plan, "tests").skipped).toBe(false);
    expect(step(plan, "tests").after).toEqual(["affected-tests"]);
  });

  it("scopes biome to existing changed files and skips when none exist", () => {
    const root = workspace(["src/tax/engine.ts"]);
    const plan = planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts", "README.md", "deleted.ts"], root });
    expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", "src/tax/engine.ts"]);
    const none = planPrCheck({ base: "origin/main", changed: ["README.md"], root });
    expect(step(none, "biome").skipped).toBe(true);
    expect(step(none, "biome").commands).toEqual([]);
  });

  it("enables Ruff only for changed Python files or pyproject.toml", () => {
    const pyRoot = workspace(["formal/model.py", "scripts/dev/tool.py"]);
    const formal = planPrCheck({ base: "origin/main", changed: ["formal/model.py"], root: pyRoot });
    expect(step(formal, "ruff").skipped).toBe(false);
    expect(step(formal, "ruff").commands).toEqual([{ command: "ruff", args: ["check", "formal/model.py"] }]);
    expect(step(formal, "biome").skipped).toBe(true);

    const scripts = planPrCheck({ base: "origin/main", changed: ["scripts/dev/tool.py"], root: pyRoot });
    expect(step(scripts, "ruff").commands).toEqual([{ command: "ruff", args: ["check", "scripts/dev/tool.py"] }]);

    const project = workspace(["pyproject.toml"]);
    const full = planPrCheck({ base: "origin/main", changed: ["pyproject.toml"], root: project });
    expect(step(full, "ruff").skipped).toBe(false);
    expect(step(full, "ruff").commands).toEqual([{ command: "ruff", args: ["check", "formal", "scripts"] }]);

    const deleted = planPrCheck({ base: "origin/main", changed: ["formal/deleted.py"], root: pyRoot });
    expect(step(deleted, "ruff").skipped).toBe(true);
    expect(step(deleted, "ruff").commands).toEqual([]);
  });

  it("enables vite build and bundle checks for every UI, tax engine, or build input", () => {
    const triggers = ["src/ui/App.tsx", "src/tax/engine.ts", "index.html", "vite.config.ts", "package.json", "bun.lock"];
    for (const trigger of triggers) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const vite = step(plan, "vite-build");
      expect(vite.skipped).toBe(false);
      expect(vite.commands[0]).toEqual({ command: "bunx", args: ["vite", "build", "--logLevel", "warn"] });
      expect(step(plan, "bundle-budget").skipped).toBe(false);
      expect(step(plan, "bundle-budget").after).toEqual(["vite-build"]);
    }
  });

  it("runs full-repo biome when biome config or package.json changes", () => {
    for (const trigger of ["biome.json", "package.json"]) {
      const root = workspace(["src/tax/engine.ts", trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts", trigger], root });
      expect(step(plan, "biome").skipped).toBe(false);
      expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "."]);
    }
  });

  it("fails closed to full static checks and full tests when git diff fails", () => {
    const plan = planPrCheck({
      base: "missing-ref",
      changed: [],
      diffFailed: true,
      root: process.cwd(),
      allTests: ["tests/a.test.ts", "tests/b.test.ts"],
    });
    expect(plan.diffFailed).toBe(true);
    expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "."]);
    expect(step(plan, "gitleaks").commands[0]?.args).toContain("--no-git");
    expect(step(plan, "gitleaks").commands[0]?.args).toContain(".gitleaks.worktree.toml");
    expectCoreLints(plan);
    expect(step(plan, "ruff").skipped).toBe(false);
    expect(step(plan, "ruff").commands).toEqual([{ command: "ruff", args: ["check", "formal", "scripts"] }]);
    expect(step(plan, "vite-build").skipped).toBe(false);
    expect(step(plan, "affected-tests").skipped).toBe(true);
    expect(step(plan, "tests").skipped).toBe(false);
    expect(step(plan, "tests").commands).toEqual([
      { command: "bun", args: ["scripts/verify/run-tests-fast.ts", "tests/a.test.ts", "tests/b.test.ts"] },
    ]);
  });
});

describe("pr-check path-gated pre-merge checks", () => {
  it("triggers mcp-live on MCP, server, dev MCP scripts, and return-merge changes only", () => {
    const triggers = ["src/mcp/server.ts", "scripts/dev/test-mcp-live.ts", "src/mcp/core/tool.ts", "src/pipeline/return-merge.ts"];
    for (const trigger of triggers) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const mcp = step(plan, "mcp-live");
      expect(mcp.skipped).toBe(false);
      expect(mcp.commands).toEqual([{ command: "bun", args: ["scripts/dev/test-mcp-live.ts"] }]);
    }
    const root = workspace(["src/tax/engine.ts", "README.md"]);
    const unrelated = planPrCheck({ base: "origin/main", changed: ["src/tax/engine.ts", "README.md"], root });
    expect(step(unrelated, "mcp-live").skipped).toBe(true);
    expect(step(unrelated, "mcp-live").commands).toEqual([]);
  });

  it("triggers formal-z3 on formal or tax changes only", () => {
    for (const trigger of ["formal/z3/check-tax.py", "src/tax/engine.ts"]) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const formal = step(plan, "formal-z3");
      expect(formal.skipped).toBe(false);
      expect(formal.commands).toEqual([{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "tax-z3"] }]);
    }
    const root = workspace(["src/export/reader.ts"]);
    const unrelated = planPrCheck({ base: "origin/main", changed: ["src/export/reader.ts"], root });
    expect(step(unrelated, "formal-z3").skipped).toBe(true);
    expect(step(unrelated, "formal-z3").commands).toEqual([]);
  });

  it("triggers export-gates on export, form manifest/checksum/asset, tax, or formal changes only", () => {
    const triggers = [
      "src/export/reader.ts",
      "assets/forms/2025/f1040.pdf",
      "config/forms-2025.manifest.json",
      "scripts/dev/forms-2025.sha256",
      "src/tax/filing-readiness.ts",
      "formal/federal/check-readiness-matrix.ts",
      "formal/export/check-export-gate.ts",
    ];
    for (const trigger of triggers) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const gates = step(plan, "export-gates");
      expect(gates.skipped).toBe(false);
      expect(gates.commands).toEqual([{ command: "make", args: ["verify-export-gates"] }]);
    }
    const root = workspace(["src/ui/App.tsx", "src/pipeline/return-merge.ts"]);
    const unrelated = planPrCheck({ base: "origin/main", changed: ["src/ui/App.tsx", "src/pipeline/return-merge.ts"], root });
    expect(step(unrelated, "export-gates").skipped).toBe(true);
    expect(step(unrelated, "export-gates").commands).toEqual([]);
  });

  it("triggers formal-return-merge on return-merge, formal/pipeline, or tax changes only", () => {
    const triggers = [
      "src/pipeline/return-merge.ts",
      "src/pipeline/return-merge-helpers.ts",
      "formal/pipeline/check-return-merge.ts",
      "src/tax/engine.ts",
    ];
    for (const trigger of triggers) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const gate = step(plan, "formal-return-merge");
      expect(gate.skipped).toBe(false);
      expect(gate.commands).toEqual([{ command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "return-merge"] }]);
    }
    const mergeRoot = workspace(["src/pipeline/return-merge.ts"]);
    const mergePlan = planPrCheck({ base: "origin/main", changed: ["src/pipeline/return-merge.ts"], root: mergeRoot });
    expect(step(mergePlan, "mcp-live").skipped).toBe(false);
    expect(step(mergePlan, "formal-return-merge").skipped).toBe(false);
    for (const skipped of ["formal-z3", "export-gates", "formal-states-txf", "formal-state-cliffs", "formal-mutation"]) {
      expect(step(mergePlan, skipped).skipped).toBe(true);
      expect(step(mergePlan, skipped).commands).toEqual([]);
    }
    const unrelatedFiles = ["src/export/reader.ts", "formal/z3/check-tax.py"];
    const unrelated = planPrCheck({ base: "origin/main", changed: unrelatedFiles, root: workspace(unrelatedFiles) });
    expect(step(unrelated, "formal-return-merge").skipped).toBe(true);
    expect(step(unrelated, "formal-return-merge").commands).toEqual([]);
  });

  it("triggers every states-txf check on tax, export, or formal changes only", () => {
    for (const trigger of ["src/tax/filing-readiness.ts", "src/export/reader.ts", "formal/states/check-state-tax.ts"]) {
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root: workspace([trigger]) });
      expect(step(plan, "formal-states-txf").commands).toEqual([STATES_TXF]);
      expect(step(plan, "formal-state-cliffs").commands).toEqual([STATE_CLIFFS]);
    }
    const files = ["src/pipeline/return-merge.ts", "assets/forms/2025/f1040.pdf"];
    const unrelated = planPrCheck({ base: "origin/main", changed: files, root: workspace(files) });
    const gates = ["formal-states-txf", "formal-state-cliffs"].map((name) => step(unrelated, name));
    expect(gates.map((gate) => [gate.skipped, gate.commands])).toEqual(gates.map(() => [true, []]));
  });

  it("triggers diff-scoped formal-mutation on tax or formal changes only", () => {
    for (const trigger of ["src/tax/filing-readiness.ts", "src/tax/core/tapers.ts", "formal/mutation/mutants.ts"]) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const mutation = step(plan, "formal-mutation");
      expect(mutation.skipped).toBe(false);
      expect(mutation.commands).toEqual([
        { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "formal/.venv/bin/python"] },
        {
          command: "bun",
          args: ["formal/mutation/check-mutation-fidelity.ts", "--python", "formal/.venv/bin/python", "--changed-from", "origin/main"],
        },
      ]);
    }
    const readinessRoot = workspace(["src/tax/filing-readiness.ts"]);
    const readinessPlan = planPrCheck({ base: "origin/main", changed: ["src/tax/filing-readiness.ts"], root: readinessRoot });
    for (const active of PATH_GATE_NAMES.slice(1)) {
      expect(step(readinessPlan, active).skipped).toBe(false);
    }
    const root = workspace(["src/export/reader.ts", "src/pipeline/return-merge.ts"]);
    const unrelated = planPrCheck({ base: "origin/main", changed: ["src/export/reader.ts", "src/pipeline/return-merge.ts"], root });
    expect(step(unrelated, "formal-mutation").skipped).toBe(true);
    expect(step(unrelated, "formal-mutation").commands).toEqual([]);
  });

  it("triggers e2e on UI, server, vite.config.ts, index.html, or scripts/e2e changes only", () => {
    for (const trigger of ["src/ui/App.tsx", "src/server/local-server.ts", "vite.config.ts", "index.html", "scripts/e2e/e2e-a11y.ts"]) {
      const root = workspace([trigger]);
      const plan = planPrCheck({ base: "origin/main", changed: [trigger], root });
      const e2e = step(plan, "e2e");
      expect(e2e.skipped).toBe(false);
      expect(e2e.commands).toEqual([{ command: "make", args: ["e2e", "E2E_PREBUILT=1"] }]);
      expect(e2e.after).toEqual(["vite-build", "bundle-budget"]);
      expect(step(plan, "vite-build").skipped).toBe(false);
    }
    const unrelatedFiles = ["src/parsers/csv.ts", "docs/guide.md", "src/tax/engine.ts", "src/export/reader.ts", "package.json"];
    const root = workspace(unrelatedFiles);
    const unrelated = planPrCheck({ base: "origin/main", changed: unrelatedFiles, root });
    expect(step(unrelated, "e2e").skipped).toBe(true);
    expect(step(unrelated, "e2e").commands).toEqual([]);
  });

  it("skips all formal, export, and mutation path gates for unrelated docs, parser, or UI changes", () => {
    for (const file of ["docs/guide.md", "src/parsers/csv.ts", "src/ui/App.tsx"]) {
      const root = workspace([file]);
      const plan = planPrCheck({ base: "origin/main", changed: [file], root });
      for (const name of PATH_GATE_NAMES) {
        expect(step(plan, name).skipped).toBe(true);
        expect(step(plan, name).commands).toEqual([]);
      }
      expect(step(plan, "e2e").skipped).toBe(file !== "src/ui/App.tsx");
    }
  });

  it("enables all path gates when git diff fails and omits --changed-from for formal-mutation", () => {
    const plan = planPrCheck({ base: "missing-ref", changed: [], diffFailed: true, root: process.cwd() });
    const expected: readonly [string, { command: string; args: string[] }][] = [
      ["mcp-live", { command: "bun", args: ["scripts/dev/test-mcp-live.ts"] }],
      ["formal-z3", { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "tax-z3"] }],
      ["formal-return-merge", { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "return-merge"] }],
      ["formal-source-conservation", { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "source-conservation"] }],
      ["export-gates", { command: "make", args: ["verify-export-gates"] }],
      ["formal-states-txf", STATES_TXF],
      ["formal-state-cliffs", STATE_CLIFFS],
      ["check-active-docs", { command: "bun", args: ["--no-env-file", "scripts/verify/check-active-docs.ts"] }],
      ["check-coverage-tracker", { command: "bun", args: ["scripts/verify/check-coverage-tracker.ts"] }],
      ["e2e", { command: "make", args: ["e2e", "E2E_PREBUILT=1"] }],
    ];
    for (const [name, command] of expected) {
      expect(step(plan, name).skipped).toBe(false);
      expect(step(plan, name).commands).toEqual([command]);
    }
    expect(step(plan, "formal-mutation").skipped).toBe(false);
    expect(step(plan, "formal-mutation").commands).toEqual([
      { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", "formal/.venv/bin/python"] },
      { command: "bun", args: ["formal/mutation/check-mutation-fidelity.ts", "--python", "formal/.venv/bin/python"] },
    ]);
    expect(step(plan, "formal-conservation").commands).toEqual([CONSERVATION]);
  });
});

describe("pr-check CLI dry-run contract", () => {
  it("prints the plan as JSON without executing steps", () => {
    const result = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--dry-run", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toBe("");
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toMatchObject({ base: "HEAD", diffFailed: false });
    if (typeof parsed !== "object" || parsed === null) throw new Error("expected plan object");
    const stepsValue: unknown = Reflect.get(parsed, "steps");
    if (!Array.isArray(stepsValue)) throw new Error("expected steps array");
    const names = stepsValue.map((item) => (typeof item === "object" && item !== null ? Reflect.get(item, "name") : undefined));
    expect(names).toContain("typecheck");
    expect(names).toContain("biome");
    expect(names).toContain("gitleaks");
    expect(names).toContain("affected-tests");
    expect(names).toContain("tests");
  });

  it("reports diff failure in dry-run without executing the full suite", () => {
    const result = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "refs/heads/taxharness-missing-base", "--dry-run", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
    });
    expect(result.status).toBe(0);
    const parsed: unknown = JSON.parse(result.stdout);
    expect(parsed).toMatchObject({ diffFailed: true });
    if (typeof parsed !== "object" || parsed === null) throw new Error("expected plan object");
    const stepsValue: unknown = Reflect.get(parsed, "steps");
    if (!Array.isArray(stepsValue)) throw new Error("expected steps array");
    const testsStep = stepsValue.find((item) => typeof item === "object" && item !== null && Reflect.get(item, "name") === "tests");
    if (typeof testsStep !== "object" || testsStep === null) throw new Error("missing tests step");
    expect(Reflect.get(testsStep, "skipped")).toBe(false);
    const commands: unknown = Reflect.get(testsStep, "commands");
    if (!Array.isArray(commands) || commands.length === 0) throw new Error("expected full suite command");
    const args: unknown = Reflect.get(commands[0], "args");
    expect(Array.isArray(args)).toBe(true);
    if (Array.isArray(args)) expect(args).toContain("scripts/verify/run-tests-fast.ts");
  });

  it("rejects missing or unknown arguments", () => {
    const missing = spawnSync("bun", ["scripts/verify/pr-check.ts", "--dry-run"], { cwd: process.cwd(), encoding: "utf8" });
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain("usage:");
    const unknown = spawnSync("bun", ["scripts/verify/pr-check.ts", "--base", "HEAD", "--bogus"], { cwd: process.cwd(), encoding: "utf8" });
    expect(unknown.status).toBe(2);
  });
});

describe("pr-check failure output tail preservation", () => {
  it("keeps the Vitest FAIL summary when a failing step emits more than the print cap", async () => {
    const failTail = "FAIL tests/properties-pr-check.test.ts > keeps failure tail visible\nAssertionError: expected 1 to be 2\n";
    const filler = "✓ passing check line\n".repeat(3_000);
    const script = `process.stdout.write(${jsStringLiteral(filler)}); process.stderr.write(${jsStringLiteral(failTail)}); process.exitCode = 1;`;
    const plan: PrCheckPlan = {
      base: "HEAD",
      changed: [],
      diffFailed: false,
      steps: [
        {
          name: "tests",
          kind: "typecheck",
          commands: [{ command: process.execPath, args: ["-e", script] }],
          after: [],
          skipped: false,
          skipReason: null,
        },
      ],
    };
    const results = await executePlan(plan, process.cwd());
    const result = results[0];
    if (result === undefined) throw new Error("expected one step result");
    expect(result.status).toBe("failed");
    expect(result.output.length).toBeLessThanOrEqual(MAX_FAILURE_OUTPUT_CHARS);
    expect(result.output).toContain("chars omitted");
    expect(result.output).toContain("FAIL tests/properties-pr-check.test.ts > keeps failure tail visible");
    expect(result.output).toContain("AssertionError: expected 1 to be 2");
    expect(result.output.endsWith(failTail)).toBe(true);
  });

  it("preserves the trailing FAIL line across arbitrary output sizes", () => {
    runProperty({
      name: "capped failure output always ends with the FAIL summary",
      runs: 30,
      baseSeed: 0xfa11_7a11,
      generate: (rng) => ({ lines: rng.int(1, 4_000), failLine: `FAIL tests/case-${rng.digits(4)}.test.ts > assertion ${rng.digits(3)}` }),
      check: (input) => {
        const output = `${"✓ passed case\n".repeat(input.lines)}${input.failLine}`;
        const capped = capFailureOutput(output);
        expect(capped.endsWith(input.failLine)).toBe(true);
        if (output.length > MAX_FAILURE_OUTPUT_CHARS) {
          expect(capped.length).toBeLessThanOrEqual(MAX_FAILURE_OUTPUT_CHARS);
          expect(capped).toContain("chars omitted");
          expect(capped.startsWith("✓ passed case\n")).toBe(true);
        } else {
          expect(capped).toBe(output);
        }
      },
    });
  });
  it("runs heavy formal, export, and mutation gates sequentially after tests settle", async () => {
    const dir = workspace([]);
    const logFile = join(dir, "events.log");
    const stepScript = (name: string, delayMs: number, fail = false): string =>
      [
        `const fs = require("node:fs");`,
        `fs.appendFileSync(${jsStringLiteral(logFile)}, ${jsStringLiteral(`start:${name}\n`)});`,
        `setTimeout(() => { fs.appendFileSync(${jsStringLiteral(logFile)}, ${jsStringLiteral(`end:${name}\n`)}); ${fail ? "process.exitCode = 1;" : ""} }, ${delayMs});`,
      ].join(" ");
    const makeStep = (name: string, kind: PrCheckStepPlan["kind"], delayMs: number, fail = false): PrCheckStepPlan => ({
      name,
      kind,
      commands: [{ command: process.execPath, args: ["-e", stepScript(name, delayMs, fail)] }],
      after: [],
      skipped: false,
      skipReason: null,
    });
    const plan: PrCheckPlan = {
      base: "HEAD",
      changed: [],
      diffFailed: false,
      steps: [
        makeStep("formal-z3", "formal-z3", 40),
        makeStep("export-gates", "export-gates", 40),
        makeStep("formal-mutation", "formal-mutation", 40),
        makeStep("e2e", "e2e", 40),
        makeStep("tests", "tests", 60, true),
      ],
    };
    const results = await executePlan(plan, dir);
    expect(results.find((item) => item.name === "tests")?.status).toBe("failed");
    const heavyOrder = ["formal-z3", "export-gates", "formal-mutation", "e2e"];
    for (const heavy of heavyOrder) expect(results.find((item) => item.name === heavy)?.status).toBe("passed");
    const events = readFileSync(logFile, "utf8").trim().split("\n");
    const testsEnd = events.indexOf("end:tests");
    expect(testsEnd).toBeGreaterThan(0);
    for (const heavy of heavyOrder) {
      const startIndex = events.indexOf(`start:${heavy}`);
      expect(startIndex).toBeGreaterThan(testsEnd);
      expect(events.indexOf(`end:${heavy}`)).toBe(startIndex + 1);
    }
  });
});

const CHANGE_POOL = [
  "src/tax/engine.ts",
  "src/parsers/csv.ts",
  "src/ai/gateway.ts",
  "src/server/local-server.ts",
  "src/ui/App.tsx",
  "index.html",
  "vite.config.ts",
  "scripts/e2e/e2e-a11y.ts",
  "package.json",
  "bun.lock",
  "scripts/verify/check-bundle-budget.ts",
  "scripts/lint/lint-comments.ts",
  "formal/model.py",
  "scripts/dev/tool.py",
  "pyproject.toml",
  "biome.json",
  "README.md",
  "docs/guide.md",
] as const;

function generateChangeCase(rng: SeededRng): { files: string[]; root: string } {
  const files = CHANGE_POOL.filter(() => rng.bool(0.35));
  if (files.length === 0) files.push("README.md");
  return { files, root: workspace(files) };
}

function expectsUiBuild(files: readonly string[]): boolean {
  return files.some((file) =>
    /^(?:src\/(?:ui|tax|server)\/|scripts\/(?:e2e\/|verify\/check-[^/]*bundle))|^(?:index\.html|vite\.config\.ts|package\.json|bun\.lock)$/.test(
      file,
    ),
  );
}

function expectsE2e(files: readonly string[]): boolean {
  return files.some((file) => /^(?:src\/(?:ui|server)\/|scripts\/e2e\/)|^(?:vite\.config\.ts|index\.html)$/.test(file));
}

describe("pr-check planning properties", () => {
  it("classifies random changed-file sets independently of order", () => {
    runProperty({
      name: "pr-check plan predicates match file categories",
      runs: 40,
      baseSeed: 0x2c1_5eed,
      generate: generateChangeCase,
      check: (input) => {
        const shuffled = [...input.files].reverse();
        const plan = planPrCheck({ base: "origin/main", changed: shuffled, root: input.root });
        const expectedChanged = [...new Set(input.files)].sort();
        expect(plan.changed).toEqual(expectedChanged);
        expect(plan.diffFailed).toBe(false);

        const biomeFull = input.files.some((file) => file === "biome.json" || file === "biome.jsonc" || file === "package.json");
        const biome = step(plan, "biome");
        if (biomeFull) {
          expect(biome.skipped).toBe(false);
          expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "."]);
        } else {
          const biomeFiles = expectedChanged.filter((file) => /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css)$/.test(file));
          if (biomeFiles.length === 0) {
            expect(biome.skipped).toBe(true);
            expect(biome.commands).toEqual([]);
          } else {
            expect(biome.skipped).toBe(false);
            expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", ...biomeFiles]);
          }
        }

        const pythonTrigger = input.files.some((file) => file.endsWith(".py") || file === "pyproject.toml");
        expect(step(plan, "ruff").skipped).toBe(!pythonTrigger);
        if (pythonTrigger) {
          expect(step(plan, "ruff").commands.length).toBe(1);
          expect(step(plan, "ruff").commands[0]?.command).toBe("ruff");
        }

        expectCoreLints(plan);

        const uiBuild = expectsUiBuild(input.files);
        expect(step(plan, "vite-build").skipped).toBe(!uiBuild);
        expect(step(plan, "bundle-budget").skipped).toBe(!uiBuild);
        expect(step(plan, "e2e").skipped).toBe(!expectsE2e(input.files));
        expect(step(plan, "affected-tests").skipped).toBe(false);
        expect(step(plan, "tests").after).toEqual(["affected-tests"]);

        for (const item of plan.steps) {
          if (item.skipped) expect(item.commands).toEqual([]);
          for (const dependency of item.after) {
            expect(plan.steps.some((candidate) => candidate.name === dependency)).toBe(true);
          }
        }
      },
    });
  });

  it("always fails closed for diff failures regardless of the changed set", () => {
    runProperty({
      name: "diff failures run full static checks and full tests",
      runs: 20,
      baseSeed: 0xfa11_c105,
      generate: (rng) => ({ files: CHANGE_POOL.filter(() => rng.bool(0.5)), root: process.cwd() }),
      check: (input) => {
        const allTests = ["tests/one.test.ts", "tests/two.test.ts"];
        const plan = planPrCheck({ base: "missing", changed: input.files, diffFailed: true, root: input.root, allTests });
        expect(plan.diffFailed).toBe(true);
        expect(biomeArgs(plan)).toEqual(["biome", "check", "--error-on-warnings", "."]);
        expectCoreLints(plan);
        expect(step(plan, "ruff").skipped).toBe(false);
        expect(step(plan, "ruff").commands).toEqual([{ command: "ruff", args: ["check", "formal", "scripts"] }]);
        expect(step(plan, "vite-build").skipped).toBe(false);
        expect(step(plan, "bundle-budget").skipped).toBe(false);
        expect(step(plan, "affected-tests").skipped).toBe(true);
        expect(step(plan, "tests").skipped).toBe(false);
        expect(step(plan, "tests").commands[0]?.args).toEqual(["scripts/verify/run-tests-fast.ts", ...allTests]);
        for (const gate of [...PATH_GATE_NAMES, "e2e"]) {
          expect(step(plan, gate).skipped).toBe(false);
        }
        expect(step(plan, "formal-mutation").commands.flatMap((item) => item.args)).not.toContain("--changed-from");
      },
    });
  });
});
