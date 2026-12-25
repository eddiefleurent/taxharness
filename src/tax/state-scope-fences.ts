import { type WarningReadinessPolicy, warningReadinessPolicy } from "./core/index.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry } from "./states/provisional-params.js";

function isUnconfirmedProvisional(entry: ProvisionalParamEntry): boolean {
  return entry.status === "provisional" || entry.status === "carried_over";
}

function defaultProvisionalManualStep(entry: ProvisionalParamEntry): string {
  return `Verify the official ${entry.taxYear} ${entry.state} ${entry.parameter} before filing.`;
}

function buildProvisionalPolicyOverrides(
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>>,
): ReadonlyMap<string, WarningReadinessPolicy> {
  const overrides = new Map<string, WarningReadinessPolicy>();
  for (const entry of Object.values(provisionalParams)) {
    if (!isUnconfirmedProvisional(entry)) continue;
    const base = warningReadinessPolicy(entry.code);
    overrides.set(entry.code, { ...base, disposition: "blocking", manualStep: base?.manualStep ?? defaultProvisionalManualStep(entry) });
  }
  return overrides;
}

const DEFAULT_PROVISIONAL_POLICY_OVERRIDES = buildProvisionalPolicyOverrides(PROVISIONAL_2026_PARAMS);

export function provisionalWarningPolicyOverrides(
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): ReadonlyMap<string, WarningReadinessPolicy> {
  if (provisionalParams === PROVISIONAL_2026_PARAMS) return DEFAULT_PROVISIONAL_POLICY_OVERRIDES;
  return buildProvisionalPolicyOverrides(provisionalParams);
}
