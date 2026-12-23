import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";

export const DEFAULT_SEMGUARD_BASELINE_PATH = ".semguard/baseline.json";

export const ZERO_TARGET_SAFETY_RULES = [
  "typescript/no-non-null-assertion",
  "structure/no-module-cycles",
  "typescript/no-as-cast",
] as const;

export type ZeroTargetSafetyRule = (typeof ZERO_TARGET_SAFETY_RULES)[number];

const ZERO_TARGET_SAFETY_RULE_SET = new Set<string>(ZERO_TARGET_SAFETY_RULES);

export const SemguardBaselineSchema = z.object({
  version: z.number().int().positive(),
  violations: z.array(z.object({ rule: z.string().min(1) }).passthrough()),
});

export interface SemguardBaselineCheckResult {
  readonly ok: boolean;
  readonly baselinePath: string;
  readonly totalViolations: number;
  readonly trackedTotal: number;
  readonly counts: Readonly<Record<string, number>>;
  readonly failedRules: readonly ZeroTargetSafetyRule[];
  readonly error?: string;
}

export function countZeroTargetSafetyViolations(violations: readonly { readonly rule: string }[]): Record<string, number> {
  const counts: Record<string, number> = Object.fromEntries(ZERO_TARGET_SAFETY_RULES.map((rule) => [rule, 0]));
  for (const violation of violations) {
    if (ZERO_TARGET_SAFETY_RULE_SET.has(violation.rule)) {
      counts[violation.rule] = (counts[violation.rule] ?? 0) + 1;
    }
  }
  return counts;
}

export function checkSemguardSafetyBaseline(baselinePath = DEFAULT_SEMGUARD_BASELINE_PATH): SemguardBaselineCheckResult {
  const emptyCounts = countZeroTargetSafetyViolations([]);
  const resolvedPath = resolve(baselinePath);
  if (!existsSync(resolvedPath)) {
    return {
      ok: false,
      baselinePath,
      totalViolations: 0,
      trackedTotal: 0,
      counts: emptyCounts,
      failedRules: [],
      error: `missing Semguard baseline file: ${baselinePath}`,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(resolvedPath, "utf8"));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      baselinePath,
      totalViolations: 0,
      trackedTotal: 0,
      counts: emptyCounts,
      failedRules: [],
      error: `invalid JSON in ${baselinePath}: ${message}`,
    };
  }
  const parsed = SemguardBaselineSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      baselinePath,
      totalViolations: 0,
      trackedTotal: 0,
      counts: emptyCounts,
      failedRules: [],
      error: `invalid Semguard baseline schema in ${baselinePath}: ${parsed.error.message}`,
    };
  }
  const counts = countZeroTargetSafetyViolations(parsed.data.violations);
  const failedRules = ZERO_TARGET_SAFETY_RULES.filter((rule) => (counts[rule] ?? 0) > 0);
  const trackedTotal = ZERO_TARGET_SAFETY_RULES.reduce((sum, rule) => sum + (counts[rule] ?? 0), 0);
  return { ok: trackedTotal === 0, baselinePath, totalViolations: parsed.data.violations.length, trackedTotal, counts, failedRules };
}

export function runSemguardBaselineGuard(argv: readonly string[]): number {
  const baselinePath = argv[0] ?? DEFAULT_SEMGUARD_BASELINE_PATH;
  const result = checkSemguardSafetyBaseline(baselinePath);
  if (result.error) {
    console.error(`lint-semguard-baseline: ${result.error}`);
    return 1;
  }
  if (!result.ok) {
    const breakdown = result.failedRules.map((rule) => `${rule}=${result.counts[rule] ?? 0}`).join(", ");
    console.error(
      `lint-semguard-baseline: ${result.baselinePath} contains ${result.trackedTotal} forbidden zero-target safety violation(s): ${breakdown}`,
    );
    return 1;
  }
  console.log(
    `lint-semguard-baseline ok: 0 zero-target safety violations in ${result.baselinePath} (${result.totalViolations} non-safety entries)`,
  );
  return 0;
}

if (import.meta.main) process.exit(runSemguardBaselineGuard(process.argv.slice(2)));
