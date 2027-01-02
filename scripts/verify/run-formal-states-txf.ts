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

export function statesTxfCacheMap(formalDir: string): Record<string, Omit<FormalCacheSpec, "name" | "cwd">> {
  const formal = (file: string) => path.join(formalDir, file);
  const commonInputs = ["tsconfig.json", "package.json"];
  return {
    "state-tax": {
      entrypoints: [formal("states/check-state-tax.ts"), formal("states/state-tax-worker.ts")],
      extraInputs: [...commonInputs],
    },
    "federal-forms": {
      entrypoints: [formal("federal/check-federal-forms-invariants.ts"), formal("states/cliff-worker.ts")],
      extraInputs: [...commonInputs],
    },
    "txf-export": { entrypoints: [formal("export/check-txf-export.ts")], extraInputs: [...commonInputs] },
    "broker-ingest-algebra": { entrypoints: [formal("parsers/check-broker-ingest-algebra.ts")], extraInputs: [...commonInputs] },
    "state-cliffs": {
      entrypoints: [formal("states/check-state-cliffs.ts"), formal("states/cliff-worker.ts")],
      extraInputs: [...commonInputs],
    },
  };
}

export function defaultStatesTxfChecks(options: Pick<RunnerOptions, "formalDir" | "bunPath">): FormalCheckSpec[] {
  const caches = statesTxfCacheMap(options.formalDir);
  return [
    {
      name: "state-tax",
      command: options.bunPath,
      args: [path.join(options.formalDir, "states", "check-state-tax.ts")],
      cache: caches["state-tax"],
    },
    {
      name: "federal-forms",
      command: options.bunPath,
      args: [path.join(options.formalDir, "federal", "check-federal-forms-invariants.ts")],
      cache: caches["federal-forms"],
    },
    {
      name: "txf-export",
      command: options.bunPath,
      args: [path.join(options.formalDir, "export", "check-txf-export.ts")],
      cache: caches["txf-export"],
    },
    {
      name: "broker-ingest-algebra",
      command: options.bunPath,
      args: [path.join(options.formalDir, "parsers", "check-broker-ingest-algebra.ts")],
      cache: caches["broker-ingest-algebra"],
    },
    {
      name: "state-cliffs",
      command: options.bunPath,
      args: [path.join(options.formalDir, "states", "check-state-cliffs.ts")],
      cache: caches["state-cliffs"],
    },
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
  const cacheSpec = spec.cache ?? statesTxfCacheMap(formalDir)[spec.name];
  const entrypoint = spec.args[0];
  const cached = await withFormalCache(
    {
      name: spec.name,
      entrypoints: cacheSpec?.entrypoints ?? (entrypoint ? [entrypoint] : []),
      extraInputs: cacheSpec?.extraInputs ?? ["tsconfig.json", "package.json"],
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
