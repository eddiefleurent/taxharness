import path from "node:path";
import { type FormalCacheSpec, withFormalCache } from "./formal-cache.js";
import {
  type FormalCheckResult,
  type FormalCheckSpec,
  formatReport,
  parseRunnerArgs,
  type RunnerOptions,
  runSingleCheck,
} from "./run-formal-z3.js";

export const EXPORT_RECONCILIATION_TEMPLATE_INPUTS = [
  "assets/forms/2025/*.pdf",
  "assets/forms/2025/states/*.pdf",
  "src/export/acroform-manifest.ts",
  "config/forms-2025.manifest.json",
] as const;

const SCHEMA_PARITY_2026_INPUTS = [
  "assets/forms/2025/*.pdf",
  "assets/forms/2026/*.pdf",
  "config/forms-2026.manifest.json",
  "scripts/dev/form-manifest.ts",
] as const;

const PDF_VISUAL_AUDIT_INPUTS = [
  "assets/forms/2025/*.pdf",
  "assets/forms/2025/states/*.pdf",
  "assets/forms/2026/states/*.pdf",
  "config/forms-2026.manifest.json",
  "src/export/acroform-manifest.ts",
  "src/export/**/*.ts",
  "scripts/verify/audit-pdf-visuals*.ts",
] as const;

export function exportGateCacheMap(formalDir: string): Record<string, Omit<FormalCacheSpec, "name" | "cwd">> {
  const formal = (file: string) => path.join(formalDir, file);
  const commonInputs = ["tsconfig.json", "package.json"];
  return {
    "export-reconciliation": {
      entrypoints: [formal("export/check-export-reconciliation.ts"), formal("export/export-reconciliation-worker.ts")],
      extraInputs: [...commonInputs, ...EXPORT_RECONCILIATION_TEMPLATE_INPUTS],
    },
    "export-gate": { entrypoints: [formal("export/check-export-gate.ts")], extraInputs: [...commonInputs] },
    "readiness-matrix": {
      entrypoints: [formal("federal/check-readiness-matrix.ts")],
      extraInputs: [...commonInputs, "src/tax/**/*.ts", "src/mcp/**/*.ts"],
    },
    "schema-parity-2026": {
      entrypoints: ["scripts/verify/check-2026-schema-parity.ts"],
      extraInputs: ["tsconfig.json", "package.json", ...SCHEMA_PARITY_2026_INPUTS],
    },
    "pdf-visual-audit": {
      entrypoints: ["scripts/verify/audit-pdf-visuals.ts"],
      extraInputs: ["tsconfig.json", "package.json", ...PDF_VISUAL_AUDIT_INPUTS],
    },
  };
}

export function defaultExportGateChecks(options: Pick<RunnerOptions, "formalDir" | "bunPath">): FormalCheckSpec[] {
  const formal = (file: string) => path.join(options.formalDir, file);
  const caches = exportGateCacheMap(options.formalDir);
  return [
    {
      name: "export-reconciliation",
      command: options.bunPath,
      args: [formal("export/check-export-reconciliation.ts")],
      env: { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" },
      cache: caches["export-reconciliation"],
    },
    { name: "export-gate", command: options.bunPath, args: [formal("export/check-export-gate.ts")], cache: caches["export-gate"] },
    {
      name: "readiness-matrix",
      command: options.bunPath,
      args: [formal("federal/check-readiness-matrix.ts")],
      cache: caches["readiness-matrix"],
    },
    {
      name: "schema-parity-2026",
      command: options.bunPath,
      args: ["scripts/verify/check-2026-schema-parity.ts"],
      env: { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" },
      cache: caches["schema-parity-2026"],
    },
    {
      name: "pdf-visual-audit",
      command: options.bunPath,
      args: ["scripts/verify/audit-pdf-visuals.ts"],
      env: { TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES: "1" },
      cache: caches["pdf-visual-audit"],
    },
  ];
}

export function selectExportGateChecks(options: Pick<RunnerOptions, "formalDir" | "bunPath" | "specs">): FormalCheckSpec[] {
  const checks = defaultExportGateChecks(options);
  const wanted = (options.specs ?? []).flatMap((entry) => entry.split(",")).map((name) => name.trim());
  if (wanted.length === 0) return checks;
  const known = new Set(checks.map((check) => check.name));
  const unknown = wanted.filter((name) => name.length === 0 || !known.has(name));
  if (unknown.length > 0) {
    throw new Error(`unknown export gate spec: ${unknown.map((name) => name || "<missing>").join(", ")}`);
  }
  return checks.filter((check) => wanted.includes(check.name));
}

export interface RunExportGatesOptions {
  cwd?: string;
  cacheDir?: string;
  env?: NodeJS.ProcessEnv;
  runCheck?: (spec: FormalCheckSpec, cwd: string) => Promise<FormalCheckResult>;
}

async function runCachedExportGate(spec: FormalCheckSpec, options: RunExportGatesOptions): Promise<FormalCheckResult> {
  const cwd = options.cwd ?? process.cwd();
  const runCheck = options.runCheck ?? runSingleCheck;
  if (!spec.cache) {
    return runCheck(spec, cwd);
  }
  const cached = await withFormalCache({ name: spec.name, cwd, cacheDir: options.cacheDir, env: options.env, ...spec.cache }, async () => {
    const result = await runCheck(spec, cwd);
    const passed = result.exitCode === 0 && result.signal === null;
    return { passed, summary: { durationMs: Math.round(result.durationMs), exitCode: result.exitCode }, value: result };
  });
  if (cached.hit) {
    return {
      name: spec.name,
      exitCode: 0,
      signal: null,
      durationMs: 0,
      stdout: `[formal-cache] HIT ${cached.key} (cached ${cached.entry?.timestamp ?? "unknown"})\n`,
      stderr: "",
    };
  }
  return cached.value;
}

export async function runExportGates(
  specs: readonly FormalCheckSpec[],
  options: RunExportGatesOptions = {},
): Promise<{ results: FormalCheckResult[]; wallMs: number; exitCode: number }> {
  const wallStart = performance.now();
  const results = await Promise.all(specs.map((spec) => runCachedExportGate(spec, options)));
  const wallMs = performance.now() - wallStart;
  const firstFailure = results.find((result) => result.exitCode !== 0 || result.signal !== null);
  const exitCode = firstFailure ? (firstFailure.exitCode !== 0 ? firstFailure.exitCode : 1) : 0;
  return { results, wallMs, exitCode };
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseRunnerArgs(argv);
  let specs: FormalCheckSpec[];
  try {
    specs = selectExportGateChecks(options);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`${message}\n`);
    return 2;
  }
  const { results, wallMs, exitCode } = await runExportGates(specs);
  process.stdout.write(formatReport(results, wallMs, "verify-export-gates"));
  return exitCode;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
