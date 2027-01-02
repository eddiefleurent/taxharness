import { spawnSync } from "node:child_process";
import path from "node:path";
import { type FormalCacheSpec, withFormalCache } from "./formal-cache.js";

export interface CacheableCheckSpec {
  name: string;
  args: string[];
  cache?: Omit<FormalCacheSpec, "name" | "cwd">;
}

export interface CacheableCheckResult {
  name: string;
  exitCode: number;
  signal: NodeJS.Signals | null;
  durationMs: number;
  stdout: string;
  stderr: string;
}

const Z3_RETRY_LINE_RE = /^[ \t]*retry:/m;

export function hasDisallowedRetryOutput(result: Pick<CacheableCheckResult, "name" | "stdout" | "stderr">): boolean {
  return result.name === "tax-z3" && (Z3_RETRY_LINE_RE.test(result.stdout) || Z3_RETRY_LINE_RE.test(result.stderr));
}

export function isFormalCheckPassing(result: Pick<CacheableCheckResult, "name" | "exitCode" | "signal" | "stdout" | "stderr">): boolean {
  return result.exitCode === 0 && result.signal === null && !hasDisallowedRetryOutput(result);
}

function resolvePythonVersion(pythonPath: string): string {
  const result = spawnSync(pythonPath, ["-c", "import sys; print(sys.version)"], { encoding: "utf8" });
  const version = result.status === 0 && typeof result.stdout === "string" ? result.stdout.trim() : "";
  return version.length > 0 ? version : "unknown";
}

export function formalZ3CacheMap(formalDir: string, pythonPath: string): Record<string, Omit<FormalCacheSpec, "name" | "cwd">> {
  const formal = (file: string) => path.join(formalDir, file);
  const commonConfig = ["tsconfig.json", "package.json", "bun.lock"];
  const normalizedPython =
    pythonPath.includes("/") || pythonPath.includes(path.sep)
      ? path.relative(process.cwd(), path.resolve(pythonPath)).split(path.sep).join("/")
      : pythonPath;
  const z3Pins = {
    z3Version: process.env.Z3_SOLVER_VERSION ?? "local",
    pythonPath: normalizedPython,
    pythonVersion: resolvePythonVersion(pythonPath),
    retryPolicy: "zero",
  };
  return {
    "tax-z3": {
      extraInputs: [
        ...commonConfig,
        formal("z3/check-tax.py"),
        path.join(formalDir, "z3/**/*.py"),
        path.join(formalDir, "z3/**/*.js"),
        "src/tax/**",
        "src/pipeline/**",
        "src/ai/**",
        "src/parsers/**",
        "src/security/**",
        "config/forms-*.manifest.json",
      ],
      toolPins: z3Pins,
    },
    "return-merge": {
      entrypoints: [formal("pipeline/check-return-merge.ts")],
      extraInputs: [
        ...commonConfig,
        path.join(formalDir, "conservation/**"),
        "src/pipeline/return-merge.ts",
        "src/pipeline/return-merge-schedule-a.ts",
        "src/ui/draft/return-merge.ts",
        "src/mcp/submit/**",
        "src/tax/prior-return-summary.ts",
        "src/tax/core/schemas-forms.ts",
        "src/tax/core/schemas-form-2210.ts",
        "src/tax/core/schemas.ts",
        "src/tax/core/schemas-business-investor.ts",
        "src/tax/core/continuity.ts",
      ],
    },
    "source-conservation": {
      entrypoints: [formal("conservation/check-conservation.ts")],
      extraInputs: [
        ...commonConfig,
        path.join(formalDir, "conservation/**"),
        "src/pipeline/**",
        "src/ui/draft/return-merge.ts",
        "src/mcp/submit/**",
        "src/mcp/ingest/merge.ts",
        "src/mcp/workspace/merge.ts",
        "src/workspace/three-way-merge.ts",
        "src/workspace/revisions.ts",
        "src/security/pdf-preflight.ts",
        "src/parsers/txf.ts",
        "src/tax/**",
      ],
    },
  };
}

export async function runWithFormalCache(
  spec: CacheableCheckSpec,
  cwd: string,
  run: () => Promise<CacheableCheckResult>,
): Promise<CacheableCheckResult> {
  if (!spec.cache) return run();
  const cached = await withFormalCache({ name: spec.name, cwd, ...spec.cache }, async () => {
    const result = await run();
    const passed = isFormalCheckPassing(result);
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
