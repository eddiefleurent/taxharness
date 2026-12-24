import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type PrCheckStepKind =
  | "typecheck"
  | "biome"
  | "gitleaks"
  | "ruff"
  | "semguard"
  | "mcp-live"
  | "formal-z3"
  | "formal-return-merge"
  | "export-gates"
  | "formal-states-txf"
  | "formal-mutation"
  | "check-active-docs"
  | "check-coverage-tracker"
  | "e2e"
  | "lint"
  | "vite-build"
  | "bundle-budget"
  | "affected-tests"
  | "tests";

export interface PrCheckCommand {
  command: string;
  args: string[];
}

export interface PrCheckStepPlan {
  name: string;
  kind: PrCheckStepKind;
  commands: PrCheckCommand[];
  after: string[];
  skipped: boolean;
  skipReason: string | null;
}

export interface PrCheckPlanInput {
  base: string;
  changed: readonly string[];
  diffFailed?: boolean;
  root?: string;
  allTests?: readonly string[];
}

export interface PrCheckPlan {
  base: string;
  changed: string[];
  diffFailed: boolean;
  steps: PrCheckStepPlan[];
}

const BIOME_EXTENSIONS = /\.(?:ts|tsx|js|jsx|mjs|cjs|json|css)$/;
const BIOME_FULL_TRIGGERS = new Set(["biome.json", "biome.jsonc", "package.json"]);
const DEFAULT_BIOME_INCLUDES: readonly string[] =
  "src/** scripts/** tests/** !**/*.md vite.config.ts vitest-projects.ts vitest.config.ts package.json tsconfig.json biome.json".split(" ");
const PYPROJECT_FILE = /(?:^|\/)pyproject\.toml$/;
const UI_TRIGGERS: readonly RegExp[] = [
  /^src\/ui\//,
  /^src\/tax\//,
  /^index\.html$/,
  /^vite\.config\.ts$/,
  /^package\.json$/,
  /^bun\.lock$/,
  /^scripts\/verify\/check-[^/]*bundle/,
];
const MCP_LIVE_TRIGGERS: readonly RegExp[] = [
  /^scripts\/dev\/(?:mcp|test-mcp-live)[^/]*$/,
  /^src\/mcp\//,
  /^src\/server\//,
  /^src\/workspace\//,
  /^src\/pipeline\/return-merge[^/]*$/,
];
const FORMAL_Z3_TRIGGERS: readonly RegExp[] = [
  /^formal\//,
  /^src\/tax\//,
  /^src\/pipeline\/(?:crossfoot|dedupe|dedupe-info-returns|dedupe-lots)\.ts$/,
  /^src\/ai\/native-pdf\/(?:native-pdf-crossfoot|native-pdf-statement)\.ts$/,
];
const FORMAL_RETURN_MERGE_TRIGGERS: readonly RegExp[] = [/^src\/pipeline\/return-merge[^/]*$/, /^formal\/pipeline\//, /^src\/tax\//];
const EXPORT_GATES_TRIGGERS: readonly RegExp[] = [
  /^src\/export\//,
  /^assets\/forms\//,
  /^config\/forms-\d{4}\.manifest\.json$/,
  /^scripts\/dev\/forms-\d{4}\.sha256$/,
  /^src\/tax\//,
  /^formal\/(?:export|federal|states)\//,
];
const FORMAL_STATES_TXF_TRIGGERS: readonly RegExp[] = [/^src\/tax\//, /^src\/export\//, /^formal\/(?:states|federal|export)\//];
const FORMAL_MUTATION_TRIGGERS: readonly RegExp[] = FORMAL_Z3_TRIGGERS;
const ACTIVE_DOCS_TRIGGERS: readonly RegExp[] = [/\.md$/, /^src\/mcp\//, /^scripts\/verify\/check-active-docs\.ts$/];
const COVERAGE_TRACKER_TRIGGERS: readonly RegExp[] = [
  /^data\/reference\/everytaxbreak-coverage\.json$/,
  /^scripts\/verify\/check-coverage-tracker\.ts$/,
];
const E2E_TRIGGERS: readonly RegExp[] = [/^src\/ui\//, /^src\/server\//, /^vite\.config\.ts$/, /^index\.html$/, /^scripts\/e2e\//];
const FORMAL_PYTHON = "formal/.venv/bin/python";
const LINT_STEPS: readonly { name: string; script: string }[] = [
  { name: "lint-comments", script: "scripts/lint/lint-comments.ts" },
  { name: "lint-filesize", script: "scripts/lint/lint-filesize.ts" },
  { name: "lint-secrets", script: "scripts/lint/lint-secrets.ts" },
  { name: "lint-exports", script: "scripts/lint/lint-exports.ts" },
  { name: "lint-duplicates", script: "scripts/lint/lint-duplicates.ts" },
  { name: "lint-semguard-baseline", script: "scripts/lint/lint-semguard-baseline.ts" },
];

interface PathGate {
  name: string;
  kind: PrCheckStepKind;
  triggers: readonly RegExp[];
  command: PrCheckCommand;
  skipReason: string;
}

const PATH_GATES: readonly PathGate[] = [
  {
    name: "mcp-live",
    kind: "mcp-live",
    triggers: MCP_LIVE_TRIGGERS,
    command: { command: "bun", args: ["scripts/dev/test-mcp-live.ts"] },
    skipReason: "no MCP or return-merge changes",
  },
  {
    name: "formal-z3",
    kind: "formal-z3",
    triggers: FORMAL_Z3_TRIGGERS,
    command: { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "tax-z3"] },
    skipReason: "no formal or tax changes",
  },
  {
    name: "formal-return-merge",
    kind: "formal-return-merge",
    triggers: FORMAL_RETURN_MERGE_TRIGGERS,
    command: { command: "bun", args: ["scripts/verify/run-formal-z3.ts", "--spec", "return-merge"] },
    skipReason: "no return-merge, formal pipeline, or tax changes",
  },
  {
    name: "export-gates",
    kind: "export-gates",
    triggers: EXPORT_GATES_TRIGGERS,
    command: { command: "make", args: ["verify-export-gates"] },
    skipReason: "no export, form asset, tax, or formal changes",
  },
  {
    name: "formal-states-txf",
    kind: "formal-states-txf",
    triggers: FORMAL_STATES_TXF_TRIGGERS,
    command: { command: "make", args: ["verify-formal-states-txf"] },
    skipReason: "no tax, export, or formal changes",
  },
  {
    name: "check-active-docs",
    kind: "check-active-docs",
    triggers: ACTIVE_DOCS_TRIGGERS,
    command: { command: "bun", args: ["--no-env-file", "scripts/verify/check-active-docs.ts"] },
    skipReason: "no docs or MCP surface changes",
  },
  {
    name: "check-coverage-tracker",
    kind: "check-coverage-tracker",
    triggers: COVERAGE_TRACKER_TRIGGERS,
    command: { command: "bun", args: ["scripts/verify/check-coverage-tracker.ts"] },
    skipReason: "no coverage tracker changes",
  },
];

export function normalizeChangedFiles(changed: readonly string[]): string[] {
  const normalized = new Set<string>();
  for (const raw of changed) {
    const file = raw.trim().replace(/^\.\//, "");
    if (file.length > 0) normalized.add(file);
  }
  return [...normalized].sort();
}

function biomeIncludePatterns(root: string): readonly string[] {
  const configPath = join(root, "biome.json");
  if (!existsSync(configPath)) return DEFAULT_BIOME_INCLUDES;
  try {
    const parsed: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    const files = typeof parsed === "object" && parsed !== null && "files" in parsed ? parsed.files : null;
    const includes = typeof files === "object" && files !== null && "includes" in files ? files.includes : null;
    return Array.isArray(includes) ? includes.filter((entry): entry is string => typeof entry === "string") : DEFAULT_BIOME_INCLUDES;
  } catch {
    return DEFAULT_BIOME_INCLUDES;
  }
}

function matchesBiomePattern(file: string, pattern: string): boolean {
  if (pattern.endsWith("/**")) return file.startsWith(pattern.slice(0, -2));
  if (pattern.startsWith("**/*.")) return file.endsWith(pattern.slice(4));
  return file === pattern;
}

function isBiomeIncluded(file: string, patterns: readonly string[]): boolean {
  let included = false;
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) {
      if (matchesBiomePattern(file, pattern.slice(1))) included = false;
    } else if (matchesBiomePattern(file, pattern)) included = true;
  }
  return included;
}

export function selectBiomeFiles(changed: readonly string[], root = process.cwd()): string[] {
  const patterns = biomeIncludePatterns(root);
  return changed
    .filter((file) => BIOME_EXTENSIONS.test(file) && isBiomeIncluded(file, patterns) && existsSync(join(root, file)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function fullSuiteCommand(allTests: readonly string[]): PrCheckCommand {
  const files = allTests.filter((file) => file.trim().length > 0);
  if (files.length === 0) return { command: "bunx", args: ["vitest", "run", "--maxWorkers=2"] };
  return { command: "bun", args: ["scripts/verify/run-tests-fast.ts", ...files] };
}

function activeStep(name: string, kind: PrCheckStepKind, commands: PrCheckCommand[], after: string[] = []): PrCheckStepPlan {
  return { name, kind, commands, after, skipped: false, skipReason: null };
}

function skippedStep(name: string, kind: PrCheckStepKind, reason: string, after: string[] = []): PrCheckStepPlan {
  return { name, kind, commands: [], after, skipped: true, skipReason: reason };
}

function planBiome(changed: readonly string[], root: string, diffFailed: boolean): PrCheckStepPlan {
  const full = diffFailed || changed.some((file) => BIOME_FULL_TRIGGERS.has(file));
  if (full) {
    return activeStep("biome", "biome", [{ command: "bunx", args: ["biome", "check", "--error-on-warnings", "."] }]);
  }
  const files = selectBiomeFiles(changed, root);
  if (files.length === 0) return skippedStep("biome", "biome", "no changed biome files");
  return activeStep("biome", "biome", [
    { command: "bunx", args: ["biome", "check", "--error-on-warnings", "--no-errors-on-unmatched", ...files] },
  ]);
}

function planGitleaks(base: string, diffFailed: boolean): PrCheckStepPlan {
  if (diffFailed) {
    return activeStep("gitleaks", "gitleaks", [
      {
        command: "gitleaks",
        args: ["detect", "--source", ".", "--config", ".gitleaks.worktree.toml", "--no-git", "--no-banner", "--redact"],
      },
    ]);
  }
  return activeStep("gitleaks", "gitleaks", [
    { command: "gitleaks", args: ["git", `--log-opts=${base}..HEAD`, "--no-banner", "--redact", "."] },
  ]);
}

function planRuff(changed: readonly string[], root: string, diffFailed: boolean): PrCheckStepPlan {
  const pyprojectChanged = changed.some((file) => PYPROJECT_FILE.test(file));
  if (diffFailed || pyprojectChanged) {
    return activeStep("ruff", "ruff", [{ command: "ruff", args: ["check", "formal", "scripts"] }]);
  }
  const pyChanged = changed.filter((file) => file.endsWith(".py"));
  if (pyChanged.length === 0) return skippedStep("ruff", "ruff", "no python changes");
  const existing = pyChanged.filter((file) => existsSync(join(root, file)));
  if (existing.length === 0) return skippedStep("ruff", "ruff", "no existing changed python files");
  return activeStep("ruff", "ruff", [{ command: "ruff", args: ["check", ...existing] }]);
}

function needsUiBuild(changed: readonly string[], diffFailed: boolean): boolean {
  return diffFailed || changed.some((file) => [...UI_TRIGGERS, ...E2E_TRIGGERS].some((pattern) => pattern.test(file)));
}

function planUiSteps(changed: readonly string[], diffFailed: boolean): PrCheckStepPlan[] {
  if (!needsUiBuild(changed, diffFailed)) {
    const reason = "no UI or build inputs changed";
    return [skippedStep("vite-build", "vite-build", reason), skippedStep("bundle-budget", "bundle-budget", reason, ["vite-build"])];
  }
  return [
    activeStep("vite-build", "vite-build", [{ command: "bunx", args: ["vite", "build", "--logLevel", "warn"] }]),
    activeStep(
      "bundle-budget",
      "bundle-budget",
      [{ command: "bun", args: ["scripts/verify/check-bundle-budget.ts", "dist"] }],
      ["vite-build"],
    ),
  ];
}

function planE2e(changed: readonly string[], diffFailed: boolean): PrCheckStepPlan {
  const triggered = diffFailed || changed.some((file) => E2E_TRIGGERS.some((pattern) => pattern.test(file)));
  if (!triggered) return skippedStep("e2e", "e2e", "no UI or E2E changes", ["vite-build", "bundle-budget"]);
  return activeStep("e2e", "e2e", [{ command: "make", args: ["e2e", "E2E_PREBUILT=1"] }], ["vite-build", "bundle-budget"]);
}

function planPathGates(changed: readonly string[], diffFailed: boolean): PrCheckStepPlan[] {
  return PATH_GATES.map((gate) => {
    const triggered = diffFailed || changed.some((file) => gate.triggers.some((pattern) => pattern.test(file)));
    if (!triggered) return skippedStep(gate.name, gate.kind, gate.skipReason);
    return activeStep(gate.name, gate.kind, [gate.command]);
  });
}

function planFormalMutation(base: string, changed: readonly string[], diffFailed: boolean): PrCheckStepPlan {
  const triggered = diffFailed || changed.some((file) => FORMAL_MUTATION_TRIGGERS.some((pattern) => pattern.test(file)));
  if (!triggered) return skippedStep("formal-mutation", "formal-mutation", "no formal or tax changes");
  const fidelityArgs =
    !diffFailed && base.trim().length > 0
      ? ["formal/mutation/check-mutation-fidelity.ts", "--python", FORMAL_PYTHON, "--changed-from", base]
      : ["formal/mutation/check-mutation-fidelity.ts", "--python", FORMAL_PYTHON];
  return activeStep("formal-mutation", "formal-mutation", [
    { command: "bun", args: ["formal/mutation/coverage-manifest.ts", "--python", FORMAL_PYTHON] },
    { command: "bun", args: fidelityArgs },
    { command: "bun", args: ["formal/mutation/federal-conservation.ts", FORMAL_PYTHON] },
  ]);
}

function planTests(base: string, diffFailed: boolean, allTests: readonly string[]): PrCheckStepPlan[] {
  if (diffFailed) {
    return [
      skippedStep("affected-tests", "affected-tests", "git diff failed; running full test suite"),
      activeStep("tests", "tests", [fullSuiteCommand(allTests)]),
    ];
  }
  return [
    activeStep("affected-tests", "affected-tests", [
      { command: "bun", args: ["scripts/verify/affected-tests.ts", "--base", base, "--json"] },
    ]),
    activeStep("tests", "tests", [], ["affected-tests"]),
  ];
}

export function planPrCheck(input: PrCheckPlanInput): PrCheckPlan {
  const base = input.base;
  const diffFailed = input.diffFailed === true;
  const root = input.root ?? process.cwd();
  const changed = normalizeChangedFiles(input.changed);
  const steps: PrCheckStepPlan[] = [
    activeStep("typecheck", "typecheck", [{ command: "bun", args: ["check", "--no-script"] }]),
    planBiome(changed, root, diffFailed),
    planGitleaks(base, diffFailed),
    planRuff(changed, root, diffFailed),
    activeStep("semguard", "semguard", [{ command: "semguard", args: ["check"] }]),
    ...planPathGates(changed, diffFailed),
    planFormalMutation(base, changed, diffFailed),
    ...LINT_STEPS.map((lint) => activeStep(lint.name, "lint", [{ command: "bun", args: [lint.script] }])),
    ...planUiSteps(changed, diffFailed),
    planE2e(changed, diffFailed),
    ...planTests(base, diffFailed, input.allTests ?? []),
  ];
  return { base, changed, diffFailed, steps };
}
