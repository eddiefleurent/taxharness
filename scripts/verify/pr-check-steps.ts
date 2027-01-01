import type { TestShard } from "./shard-spec.js";

export type PrCheckStepKind =
  | "typecheck"
  | "biome"
  | "gitleaks"
  | "ruff"
  | "semguard"
  | "mcp-live"
  | "formal-z3"
  | "formal-return-merge"
  | "formal-source-conservation"
  | "formal-readiness-matrix"
  | "export-gates"
  | "formal-states-txf"
  | "formal-state-cliffs"
  | "formal-mutation"
  | "mutation-rules"
  | "formal-conservation"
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
  shard?: TestShard;
}

export function activeStep(name: string, kind: PrCheckStepKind, commands: PrCheckCommand[], after: string[] = []): PrCheckStepPlan {
  return { name, kind, commands, after, skipped: false, skipReason: null };
}

export function skippedStep(name: string, kind: PrCheckStepKind, reason: string, after: string[] = []): PrCheckStepPlan {
  return { name, kind, commands: [], after, skipped: true, skipReason: reason };
}
