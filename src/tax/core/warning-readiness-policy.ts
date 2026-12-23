import { z } from "zod";
import { FEDERAL_WARNING_READINESS_POLICY } from "./warning-readiness-policy-federal.js";
import {
  STATE_WARNING_READINESS_POLICY,
  type WarningReadinessDisposition,
  type WarningReadinessPolicy,
} from "./warning-readiness-policy-state.js";

export type { WarningReadinessDisposition, WarningReadinessPolicy };
export { STATE_WARNING_READINESS_POLICY };

export const WARNING_READINESS_POLICY = { ...FEDERAL_WARNING_READINESS_POLICY, ...STATE_WARNING_READINESS_POLICY } satisfies Record<
  string,
  WarningReadinessPolicy
>;

export type EngineWarningCode = keyof typeof WARNING_READINESS_POLICY;

const POLICY_ENTRIES: ReadonlyMap<string, WarningReadinessPolicy> = new Map(Object.entries(WARNING_READINESS_POLICY));

export function warningReadinessPolicy(code: string): WarningReadinessPolicy | undefined {
  return POLICY_ENTRIES.get(code);
}

export function isBlockingWarningCode(code: string): boolean {
  return POLICY_ENTRIES.get(code)?.disposition === "blocking";
}

export const ReviewedWarningsSchema = z
  .array(
    z
      .string()
      .min(1)
      .max(120)
      .refine((code) => POLICY_ENTRIES.has(code), "Unknown warning code"),
  )
  .max(200)
  .describe("Warning codes explicitly reviewed by the filer; clears confirmable warnings only.");
