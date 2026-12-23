import { STATE_WARNING_READINESS_POLICY, type WarningReadinessPolicy } from "./core/index.js";
import type { TaxCalculationResult } from "./results.js";
import { PROVISIONAL_2026_PARAMS, type ProvisionalParamEntry } from "./states/provisional-params.js";

interface StateFenceItem {
  code: string;
  message: string;
}

const STATIC_BLOCKING_STATE_RULES: ReadonlyArray<readonly [string, WarningReadinessPolicy]> = Object.entries(
  STATE_WARNING_READINESS_POLICY,
).filter(([, policy]) => policy.disposition === "blocking");

function isUnconfirmedProvisional(entry: ProvisionalParamEntry): boolean {
  return entry.status === "provisional" || entry.status === "carried_over";
}

function defaultProvisionalManualStep(entry: ProvisionalParamEntry): string {
  return `Verify the official ${entry.taxYear} ${entry.state} ${entry.parameter} before filing.`;
}

function blockingStateRules(
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>>,
): ReadonlyArray<readonly [string, WarningReadinessPolicy]> {
  const rules = new Map<string, WarningReadinessPolicy>(STATIC_BLOCKING_STATE_RULES);
  for (const entry of Object.values(provisionalParams)) {
    if (!isUnconfirmedProvisional(entry)) continue;
    const existing = rules.get(entry.code);
    if (existing) {
      if (!existing.manualStep) {
        rules.set(entry.code, { ...existing, manualStep: defaultProvisionalManualStep(entry) });
      }
      continue;
    }
    rules.set(entry.code, { disposition: "blocking", manualStep: defaultProvisionalManualStep(entry) });
  }
  return [...rules.entries()];
}

function joinUniqueMessages(messages: readonly string[]): string {
  return [...new Set(messages)].join(" ");
}

export function stateScopeFences(
  result: TaxCalculationResult,
  provisionalParams: Readonly<Record<string, ProvisionalParamEntry>> = PROVISIONAL_2026_PARAMS,
): { reasons: StateFenceItem[]; manualSteps: StateFenceItem[] } {
  const entries = [result.state, ...(result.stateReturns ?? [])];
  const reasons: StateFenceItem[] = [];
  const manualSteps: StateFenceItem[] = [];
  for (const [code, policy] of blockingStateRules(provisionalParams)) {
    const matchedMessages: string[] = [];
    if (!policy.requiresTaxableIncome) {
      for (const warning of result.warnings) {
        if (warning.code === code) matchedMessages.push(warning.message);
      }
    }
    for (const entry of entries) {
      if (policy.requiresTaxableIncome && entry.taxableIncomeCents <= 0) continue;
      for (const warning of entry.warnings) {
        if (warning.code === code) matchedMessages.push(warning.message);
      }
    }
    if (matchedMessages.length === 0) continue;
    reasons.push({ code, message: policy.reason ?? joinUniqueMessages(matchedMessages) });
    if (policy.manualStep) {
      manualSteps.push({ code, message: policy.manualStep });
    }
  }
  return { reasons, manualSteps };
}
