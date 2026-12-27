import path from "node:path";
import { withFormalCache } from "./formal-cache.js";
import {
  type FormalCheckResult,
  type FormalCheckSpec,
  formatReport,
  parseRunnerArgs,
  type RunnerOptions,
  runSingleCheck,
} from "./run-formal-z3.js";

export function defaultStatesTxfChecks(options: Pick<RunnerOptions, "formalDir" | "bunPath">): FormalCheckSpec[] {
  return [
    { name: "state-tax", command: options.bunPath, args: [path.join(options.formalDir, "states", "check-state-tax.ts")] },
    {
      name: "federal-forms",
      command: options.bunPath,
      args: [path.join(options.formalDir, "federal", "check-federal-forms-invariants.ts")],
    },
    { name: "txf-export", command: options.bunPath, args: [path.join(options.formalDir, "export", "check-txf-export.ts")] },
    { name: "state-cliffs", command: options.bunPath, args: [path.join(options.formalDir, "states", "check-state-cliffs.ts")] },
  ];
}

export function selectStatesTxfChecks(options: Pick<RunnerOptions, "formalDir" | "bunPath" | "specs">): FormalCheckSpec[] {
  const checks = defaultStatesTxfChecks(options);
  const wanted = (options.specs ?? []).flatMap((entry) => entry.split(",")).map((name) => name.trim());
  if (wanted.length === 0) return checks;
  const known = new Set(checks.map((check) => check.name));
  const unknown = wanted.filter((name) => !known.has(name));
  if (unknown.length > 0) throw new Error(`unknown formal check: ${unknown.map((name) => name || "<missing>").join(", ")}`);
  return checks.filter((check) => wanted.includes(check.name));
}

async function runCachedCheck(spec: FormalCheckSpec, formalDir: string): Promise<FormalCheckResult> {
  const entrypoint = spec.args[0];
  const cached = await withFormalCache(
    {
      name: spec.name,
      entrypoints: entrypoint ? [entrypoint] : [],
      extraInputs: ["tsconfig.json", "package.json", path.join(formalDir, "**/*.ts")],
    },
    async () => {
      const result = await runSingleCheck(spec);
      const passed = result.exitCode === 0 && result.signal === null;
      return { passed, summary: { durationMs: Math.round(result.durationMs), exitCode: result.exitCode }, value: result };
    },
  );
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

async function main(argv: readonly string[]): Promise<number> {
  const options = parseRunnerArgs(argv);
  const specs = selectStatesTxfChecks(options);
  const wallStart = performance.now();
  const results = await Promise.all(specs.map((spec) => runCachedCheck(spec, options.formalDir)));
  const wallMs = performance.now() - wallStart;
  const firstFailure = results.find((result) => result.exitCode !== 0 || result.signal !== null);
  const exitCode = firstFailure ? (firstFailure.exitCode !== 0 ? firstFailure.exitCode : 1) : 0;
  process.stdout.write(formatReport(results, wallMs, "verify-formal-states-txf"));
  return exitCode;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}
